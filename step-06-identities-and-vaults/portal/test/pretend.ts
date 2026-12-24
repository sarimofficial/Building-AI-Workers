import { env, exports } from "cloudflare:workers";
import { vi } from "vitest";
import type { SessionView } from "../src/host.ts";

// A pretend connector (sign-in server and lists) and a pretend host, both reached with fetch as the real ones are, and a
// browser that keeps its cookies and follows the portal's redirects. The real sign-in pages are in ../../connector.

export const PORTAL = "http://localhost:8789";
export interface Someone {
  id: string;
  name: string;
  company: string;
  role?: "admin" | "member";
}
export const AYESHA: Someone = { id: "u-ayesha", name: "Ayesha Khan", company: "org-karachi" };
export const BILAL: Someone = { id: "u-bilal", name: "Bilal Ahmed", company: "org-karachi", role: "admin" };
export const SANA: Someone = { id: "u-sana", name: "Sana Malik", company: "org-lahore" };
const NAMES: Record<string, string> = { "org-karachi": "Karachi Foods", "org-lahore": "Lahore Traders" };

const text = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).toBase64({ alphabet: "base64url", omitPadding: true });
const hex = () => crypto.randomUUID().replaceAll("-", "");

interface Run {
  owner: string;
  id: string;
  session_id: string | null;
  failure: string | null;
  batch: number;
  created_at: string;
}

export function pretend() {
  const codes = new Map<string, { who: Someone; scope: string; challenge: string }>();
  const tokens = new Map<string, { who: Someone; scope: string }>();
  const refreshTokens: string[] = [];
  const takenBack: string[] = [];
  const listed = new Map<string, string>(); // person@company -> vault
  const runs: Run[] = [];
  const vaults = new Map<string, { company: string; person: string; credentials: Record<string, any>[] }>();
  const sessions = new Map<string, SessionView>();
  const started: Record<string, unknown>[] = [];
  const answered: { session: string; answers: unknown }[] = [];
  const asked: { url: string; headers: Headers; body: string }[] = [];
  // `lifetime` is what the sign-in server says about its tokens. `removed`: people who left their company.
  const state = { hostDown: false, revokeDown: false, refuseVault: "", refuseStart: "", removed: new Set<string>(), lifetime: 900 };
  const keyOf = (who: Someone) => `${who.id}@${who.company}`;

  const connector = async (url: URL, method: string, headers: Headers, body: string): Promise<Response> => {
    if (url.pathname === "/api/auth/oauth2/revoke") {
      if (state.revokeDown) throw new TypeError("connection refused");
      const form = new URLSearchParams(body);
      if (headers.get("authorization") !== `Basic ${btoa(`stockroom-portal:${env.PORTAL_CLIENT_SECRET}`)}` || form.get("token_type_hint") !== "refresh_token") return Response.json({ error: "invalid_client" }, { status: 401 });
      takenBack.push(form.get("token")!);
      return new Response(null);
    }
    if (url.pathname === "/api/auth/oauth2/token") {
      const form = new URLSearchParams(body);
      const code = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const challenge = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("code_verifier") ?? ""))).toBase64({ alphabet: "base64url", omitPadding: true });
      if (headers.get("authorization") !== `Basic ${btoa(`stockroom-portal:${env.PORTAL_CLIENT_SECRET}`)}`) return Response.json({ error: "invalid_client" }, { status: 401 });
      if (!code || code.challenge !== challenge || state.removed.has(code.who.id)) return Response.json({ error: "invalid_grant" }, { status: 400 });
      const access = `${text({ alg: "none" })}.${text({ sub: code.who.id, org_id: code.who.company, scope: code.scope })}.${hex()}`;
      tokens.set(access, code);
      const long = code.scope.includes("offline_access") ? `refresh-${hex()}` : undefined;
      if (long) refreshTokens.push(long);
      return Response.json({ access_token: access, expires_in: state.lifetime, scope: code.scope, ...(long && { refresh_token: long }) });
    }
    const found = tokens.get(headers.get("authorization")?.replace("Bearer ", "") ?? "");
    if (!found) return Response.json({ error: "no token" }, { status: 401 });
    const { who, scope } = found;
    if (scope !== "runs:own") return Response.json({ error: "Only Stockroom's portal may ask this." }, { status: 403 });
    if (state.removed.has(who.id)) return Response.json({ error: "You are not a member of this company any more." }, { status: 403 });
    const mine = runs.filter((run) => run.owner === keyOf(who));
    const show = ({ owner: _, ...run }: Run) => ({ ...run, agent_id: "agent_1", agent_version: 3, environment_id: "env_1", environment_version: 2 });
    const path = url.pathname.replace("/portal-api/", "");
    if (path === "me") return Response.json({ person: { id: who.id, name: who.name }, company: { id: who.company, name: NAMES[who.company] }, role: who.role ?? "member" });
    if (path === "vault") {
      if (method === "PUT" && !listed.has(keyOf(who))) listed.set(keyOf(who), JSON.parse(body).vault_id);
      return Response.json({ vault_id: listed.get(keyOf(who)) ?? null });
    }
    if (path === "runs" && method === "GET") return Response.json({ runs: mine.map(show) });
    if (path === "runs") {
      const run: Run = { owner: keyOf(who), id: crypto.randomUUID(), session_id: null, failure: null, batch: JSON.parse(body).batch, created_at: new Date().toISOString() };
      runs.push(run);
      return Response.json({ id: run.id, vault_id: listed.get(keyOf(who)) }, { status: 201 });
    }
    const [, id, start] = path.split("/");
    const run = mine.find((one) => one.id === id);
    if (!run) return Response.json({ error: "Not found." }, { status: 404 });
    if (!start) return Response.json(show(run));
    Object.assign(run, JSON.parse(body));
    return Response.json({ ok: true });
  };

  const host = (url: URL, headers: Headers, body: string): Response => {
    if (state.hostDown) throw new TypeError("connection refused");
    if (headers.get("authorization") !== `Bearer ${env.HOST_API_KEY}`) return Response.json({ error: "This host needs its key." }, { status: 401 });
    const [what, id, more] = url.pathname.replace("/v1/", "").split("/");
    const json = body ? JSON.parse(body) : undefined;
    const resource = (kind: string, name: string, version: number) => ({ kind, id: `${kind === "agent" ? "agent" : "env"}_1`, name, version });
    if (what === "resources") return Response.json({ resources: [resource("agent", "lsiw-step-06-ap-desk", 3), resource("environment", "lsiw-step-06-environment", 2)] });
    if (what === "vaults" && !id) {
      const made = `vlt_${hex()}`;
      vaults.set(made, { ...json.owner, credentials: [] });
      return Response.json({ id: made });
    }
    if (what === "vaults") {
      const vault = vaults.get(id!)!;
      if (more === "credentials" && state.refuseVault) return Response.json({ error: state.refuseVault }, { status: 503 });
      if (more === "credentials") vault.credentials.push(json);
      return Response.json(more === "credentials" ? { ok: true } : { id, company: vault.company, person: vault.person });
    }
    if (!id) {
      if (state.refuseStart) return Response.json({ error: state.refuseStart }, { status: 429 });
      started.push(json);
      const session = `sess_${hex()}`;
      const { company, person } = vaults.get(json.vault_ids[0])!;
      sessions.set(session, { id: session, company, person, status: "running", stop_reason: null, batch: json.batch, batches: 1, records_read_at: null, questions: [], bills: [], warning: null, proposals: [] });
      return Response.json({ id: session });
    }
    if (more === "confirmations") {
      answered.push({ session: id, answers: json.answers });
      return Response.json({ ok: true });
    }
    return Response.json(sessions.get(id)!);
  };

  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init as RequestInit);
    const url = new URL(request.url);
    const body = await request.text();
    asked.push({ url: request.url, headers: request.headers, body });
    if (url.origin === env.CONNECTOR_URL) return connector(url, request.method, request.headers, body);
    if (url.origin === env.HOST_URL) return host(url, request.headers, body);
    throw new Error(`The portal asked ${url.origin}, which nobody allowed`);
  });

  /** One browser. `person` is who is signed in at the sign-in server, and can change. */
  class Browser {
    person: Someone | null;
    cookie = "";
    constructor(person: Someone | null) {
      this.person = person;
    }
    async send(path: string, form?: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
      const response = await exports.default.fetch(
        new Request(new URL(path, PORTAL), {
          redirect: "manual",
          headers: { ...(this.cookie && { cookie: this.cookie }), ...(form && { origin: PORTAL }), ...headers },
          ...(form && { method: "POST", body: new URLSearchParams(form) }),
        }),
      );
      for (const line of response.headers.getSetCookie()) this.cookie = /Max-Age=0/.test(line) ? "" : line.split(";")[0]!;
      return response;
    }
    /** What the sign-in server does with this browser: it sends it back with a code, or with an error. */
    back(to: string): string {
      const url = new URL(to);
      const query = new URLSearchParams({ state: url.searchParams.get("state")!, iss: `${env.CONNECTOR_URL}/api/auth` });
      if (this.person) {
        const code = `code-${hex()}`;
        codes.set(code, { who: this.person, scope: url.searchParams.get("scope")!, challenge: url.searchParams.get("code_challenge")! });
        query.set("code", code);
      } else query.set("error", url.searchParams.get("prompt") === "none" ? "login_required" : "access_denied");
      return `${url.searchParams.get("redirect_uri")}?${query}`;
    }
    /** Like send, but goes on until there is a page. */
    async go(path: string, form?: Record<string, string>): Promise<{ status: number; path: string; html: string; headers: Headers; trips: string[] }> {
      const trips: string[] = [];
      let at = path;
      let response = await this.send(path, form);
      for (let step = 0; response.status === 303 && step < 12; step++) {
        const to = new URL(response.headers.get("location")!, PORTAL);
        if (to.origin === env.CONNECTOR_URL) {
          if (to.pathname !== "/api/auth/oauth2/authorize") return { status: 303, path: to.href, html: "", headers: response.headers, trips };
          trips.push(`${to.searchParams.get("scope")}${to.searchParams.has("prompt") ? ", quiet" : ""}`);
          at = this.back(to.href);
        } else at = to.pathname + to.search;
        response = await this.send(at);
      }
      return { status: response.status, path: new URL(at, PORTAL).pathname, html: await response.text(), headers: response.headers, trips };
    }
    async signIn(): Promise<this> {
      const page = await this.go("/sign-in");
      if (page.path !== "/" || !page.html.includes("Your runs")) throw new Error(`Not signed in: ${page.html}`);
      return this;
    }
    async formToken(): Promise<string> {
      return /name="form_token" value="([\w-]{43})"/.exec((await this.go("/")).html)![1]!;
    }
    /** Presses the start button. Gives the run's page. */
    async start(extra: Record<string, string> = {}) {
      return this.go("/runs", { form_token: await this.formToken(), batch: "1", ...extra });
    }
  }
  /** Long tokens that are in no vault and were not taken back: somebody who finds one could read bills with it for a day. */
  const loose = () => {
    const kept = new Set([...vaults.values()].flatMap(({ credentials }) => credentials.map(({ refresh }) => refresh.refresh_token as string)));
    return refreshTokens.filter((token) => !kept.has(token) && !takenBack.includes(token));
  };
  return { state, refreshTokens, takenBack, loose, runs, vaults, sessions, started, answered, asked, listed, tokens, codes, Browser, restore: () => spy.mockRestore() };
}
