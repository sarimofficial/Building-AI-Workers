// What a browser and an MCP client do to connect, for tests that go through the real endpoints.
import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { type Person, personSql } from "../scripts/people-lib.mjs";
import { portalClientSql } from "../scripts/portal-client-lib.mjs";
import { PORTAL_CLIENT_ID } from "../src/auth-options";

export const BASE = "http://localhost:8787";
export const RESOURCE = `${BASE}/mcp`;
const CALLBACK = "https://chat.example.com/callback";

type Json = Record<string, any>;

const post = (path: string, body: unknown, cookie = "") =>
  exports.default.fetch(`${BASE}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

export const cookiesFrom = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

export function claimsOf(token: string): Json {
  return JSON.parse(atob(token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as Json;
}

export async function register(metadata: Json): Promise<{ status: number; body: Json }> {
  const response = await post("/oauth2/register", metadata);
  return { status: response.status, body: await response.json<Json>() };
}

export async function tokenRequest(form: Record<string, string>, headers: Record<string, string> = {}): Promise<{ status: number; body: Json }> {
  const response = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams({ resource: RESOURCE, ...form }),
  });
  return { status: response.status, body: await response.json<Json>() };
}

export async function mcp(token: string, method: string, params: unknown): Promise<{ status: number; body: Json }> {
  const response = await exports.default.fetch(RESOURCE, {
    method: "POST",
    // A real client always sends Host; the MCP handler refuses a localhost request without it.
    headers: { host: "localhost:8787", "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  const json = text.startsWith("{") ? text : text.split("\n").find((line) => line.startsWith("data: "))!.slice(6);
  return { status: response.status, body: JSON.parse(json) as Json };
}

interface App {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** Runs statements from scripts/ on D1, as `cf d1` does. Gives the rows of the last one. */
export async function run(statements: string[]): Promise<Json[]> {
  let rows: Json[] = [];
  for (const sql of statements) rows = (await env.DB.prepare(sql).all<Json>()).results;
  return rows;
}

/** Walks a signed-in browser through the sign-in pages. Ends where the app gets its answer: a code, or an error. */
export async function authorize(cookie: string, app: App, scope: string, orgId: string, extra: Record<string, string> = {}) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
  const url = new URL(`${BASE}/api/auth/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    scope,
    state: "test-state",
    resource: RESOURCE,
    code_challenge: base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    code_challenge_method: "S256",
    ...extra,
  }).toString();
  const started = await exports.default.fetch(url, { headers: { cookie }, redirect: "manual" });
  let next = new URL(started.headers.get("location") ?? "", BASE);
  const pages: string[] = [];

  // The same calls the company and consent pages make (src/pages.ts).
  const follow = async (response: Response) => {
    const body = await response.json<Json>();
    expect(response.status, JSON.stringify(body)).toBe(200);
    next = new URL(body.url ?? body.redirect_uri ?? body.redirectTo, BASE);
  };
  if (next.pathname === "/select-company") {
    pages.push("company");
    expect((await post("/organization/set-active", { organizationId: orgId }, cookie)).status).toBe(200);
    await follow(await post("/oauth2/continue", { postLogin: true, oauth_query: next.search.slice(1) }, cookie));
  }
  if (next.pathname === "/consent") {
    pages.push("consent");
    await follow(await post("/oauth2/consent", { accept: true, oauth_query: next.search.slice(1) }, cookie));
  }
  return { next, verifier, pages };
}

const PORTAL_URL = "http://localhost:8789";
export const basic = (id: string, secret: string) => ({ authorization: `Basic ${btoa(`${id}:${secret}`)}` });

/** The portal's row, from the same SQL as `npm run portal:create`. */
export async function addPortal(): Promise<App> {
  const { clientSecret, sql } = portalClientSql(PORTAL_URL);
  await run(sql);
  return { clientId: PORTAL_CLIENT_ID, clientSecret, redirectUri: `${PORTAL_URL}/callback` };
}

/** A person made as `npm run people:create` does, signed in with their password. */
export async function signIn(person: Person): Promise<{ userId: string; orgId: string; cookie: string }> {
  const { password, sql } = await personSql(person);
  const [made] = await run(sql);
  const signedIn = await post("/sign-in/email", { email: person.email, password });
  expect(signedIn.status).toBe(200);
  return { userId: made!.id, orgId: made!.companyId, cookie: cookiesFrom(signedIn) };
}

/** What the portal gets back for one of its two kinds of permission. */
export async function portalAsks(cookie: string, portal: App, scope: string, orgId: string) {
  const { next, verifier, pages } = await authorize(cookie, portal, scope, orgId);
  const code = next.searchParams.get("code");
  if (!code) return { status: 0, body: { error: next.searchParams.get("error") } as Json, pages };
  const answer = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: portal.redirectUri, code_verifier: verifier }, basic(portal.clientId, portal.clientSecret));
  return { ...answer, pages };
}

/** A new person signs up, registers an app, signs in, uses their company, allows access and gets a token. */
export async function connectAsPerson() {
  const signedUp = await post("/sign-up/email", { name: "Sana", email: `sana-${crypto.randomUUID()}@example.com`, password: "a-long-test-password" });
  expect(signedUp.status).toBe(200);
  const cookie = cookiesFrom(signedUp);
  const userId = (await signedUp.json<{ user: { id: string } }>()).user.id;
  const orgId = (await env.DB.prepare('SELECT "organizationId" AS id FROM "member" WHERE "userId" = ?').bind(userId).first<{ id: string }>())!.id;

  const app = await register({
    client_name: "Test chat app",
    redirect_uris: [CALLBACK],
    grant_types: ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: "client_secret_post",
  });
  expect(app.status, JSON.stringify(app.body)).toBeLessThan(300);

  const { next, verifier } = await authorize(
    cookie,
    { clientId: app.body.client_id, clientSecret: app.body.client_secret, redirectUri: CALLBACK },
    "openid profile email offline_access",
    orgId,
  );
  expect(next.href, "the app should get a code").toContain("code=");

  const { status, body } = await tokenRequest({
    grant_type: "authorization_code",
    code: next.searchParams.get("code")!,
    redirect_uri: CALLBACK,
    code_verifier: verifier,
    client_id: app.body.client_id,
    client_secret: app.body.client_secret,
  });
  expect(status, JSON.stringify(body)).toBe(200);
  return { userId, orgId, cookie, clientId: app.body.client_id as string, clientSecret: app.body.client_secret as string, answer: body, claims: claimsOf(body.access_token) };
}
