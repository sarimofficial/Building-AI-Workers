// What a browser and an MCP client do to connect, for tests that go through the real endpoints.
import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";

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

const cookiesFrom = (response: Response) =>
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

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
  const authorize = new URL(`${BASE}/api/auth/oauth2/authorize`);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: app.body.client_id,
    redirect_uri: CALLBACK,
    scope: "openid profile email offline_access",
    state: "test-state",
    resource: RESOURCE,
    code_challenge: base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    code_challenge_method: "S256",
  }).toString();
  const started = await exports.default.fetch(authorize, { headers: { cookie }, redirect: "manual" });
  let next = new URL(started.headers.get("location") ?? "", BASE);

  // The same calls the company and consent pages make (src/pages.ts).
  const follow = async (response: Response) => {
    const body = await response.json<Json>();
    expect(response.status, JSON.stringify(body)).toBe(200);
    next = new URL(body.url ?? body.redirect_uri ?? body.redirectTo, BASE);
  };
  if (next.pathname === "/select-company") {
    expect((await post("/organization/set-active", { organizationId: orgId }, cookie)).status).toBe(200);
    await follow(await post("/oauth2/continue", { postLogin: true, oauth_query: next.search.slice(1) }, cookie));
  }
  if (next.pathname === "/consent") await follow(await post("/oauth2/consent", { accept: true, oauth_query: next.search.slice(1) }, cookie));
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
