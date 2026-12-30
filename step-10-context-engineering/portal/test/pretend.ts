import { createExecutionContext, createMessageBatch, createScheduledController, getQueueResult } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { vi } from "vitest";
import { holderOfJob, type JobView, type SessionView } from "../src/host.ts";
import type { Event, Message } from "../src/inbox.ts";
import worker from "../src/index.ts";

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
  trigger: "person" | "morning" | "invoice";
  event_id: string | null;
  start_key?: string;
  checks: { round: number; problems: string[] }[];
  status: "passed" | "failed" | null;
  status_reason: string | null;
  created_at: string;
}
export interface Sent {
  body: Message;
  delaySeconds: number;
}

export function pretend() {
  const codes = new Map<string, { who: Someone; scope: string; challenge: string }>();
  const tokens = new Map<string, { who: Someone; scope: string }>();
  const ownTokens = new Set<string>();
  const refreshTokens: string[] = [];
  const takenBack: string[] = [];
  const listed = new Map<string, string>(); // person@company -> vault
  const runs: Run[] = [];
  const vaults = new Map<string, { company: string; person: string; credentials: Record<string, any>[] }>();
  const sessions = new Map<string, SessionView>();
  const jobs = new Map<string, JobView>(); // company/job, as the host keeps one desk per company
  const started: Record<string, unknown>[] = [];
  const answered: { session: string; answers: unknown }[] = [];
  const asked: { url: string; headers: Headers; body: string }[] = [];
  // Everything the portal put on the queue. The real queue isn't used here, so nothing happens until a test says so.
  const sent: Sent[] = [];
  const queue = {
    send: async (body: unknown, options?: { delaySeconds?: number }) => {
      if (state.queueDown) throw new Error("The queue is down");
      sent.push({ body: structuredClone(body) as Message, delaySeconds: options?.delaySeconds ?? 0 });
    },
    sendBatch: async (messages: Iterable<{ body: unknown }>) => {
      for (const { body } of messages) await queue.send(body);
    },
  };
  const env = { ...bindings, INBOX: queue as unknown as Env["INBOX"] } as Env;
  // What the connector was asked in the portal's own name.
  const inbox: { path: string; body: Record<string, any> }[] = [];
  const checks: { session: string; answer: Record<string, unknown> }[] = [];
  const schedules = new Map<string, { owner: Someone; reason: string | null }>(); // by company
  // `lifetime` is what the sign-in server says about its tokens. `removed`: people who left their company.
  const state = { hostDown: false, revokeDown: false, refuseVault: "", refuseStart: "", refuseAnswer: "", refuseCheck: "", removed: new Set<string>(), lifetime: 900,
    queueDown: false, inboxDown: false,
    // What a webhook is, the mornings that have come, and what was open when a run began.
    outcome: "run", mornings: [] as Event[], openBills: ["INV-1"], hold: [] as Record<string, unknown>[], held: [] as Record<string, unknown>[],
    // What the connector and the vault say about the clerk's permission.
    whyNot: null as string | null, vault: { result: "valid", message: "" },
  };
  const eventOf = (who: Someone): Event => ({ org_id: who.company, user_id: who.id, request_id: crypto.randomUUID(), event_id: crypto.randomUUID() });
  const keyOf = (who: Someone) => `${who.id}@${who.company}`;

  const newRun = (more: Pick<Run, "owner" | "batch" | "trigger"> & Partial<Run>): Run => {
    const run: Run = { id: crypto.randomUUID(), session_id: null, failure: null, event_id: null, checks: [], status: null, status_reason: null, created_at: new Date().toISOString(), ...more };
    runs.push(run);
    return run;
  };

  /** The part that answers the portal itself. It checks an envelope as the real one does: a wrong one finds nothing. */
  const inboxApi = (path: string, json: Record<string, any>): Response => {
    if (state.inboxDown) throw new TypeError("connection refused");
    inbox.push({ path, body: json });
    const nothing = Response.json({ error: "Not found." }, { status: 404 });
    const { org_id, user_id } = json.envelope ?? json.event ?? {};
    const owner = `${user_id}@${org_id}`;
    if (path === "mornings") return Response.json({ events: state.mornings });
    if (path === "queued" || path === "give-up") return Response.json({ ok: true });
    if (path === "invoice") {
      if (json.company !== "karachi-foods") return Response.json({ error: "This sender doesn't speak for that company." }, { status: 403 });
      return Response.json({ outcome: state.outcome, ...(state.outcome === "run" && { event: eventOf(AYESHA) }) });
    }
    if (path === "begin") {
      if (!listed.has(owner)) return nothing;
      const run = runs.find((one) => one.event_id === json.event.event_id && one.batch === json.run.batch) ?? newRun({ owner, batch: json.run.batch, trigger: "invoice", event_id: json.event.event_id });
      if (run.failure) return Response.json({ finished: true, why_not: null });
      return Response.json({ finished: false, run_id: run.id, vault_id: listed.get(owner), session_id: run.session_id, trigger: run.trigger, only: { invoice_number: "INV-1", supplier_id: "S-101", year: 2026 }, hold: state.hold, why_not: state.whyNot });
    }
    const run = runs.find((one) => one.id === json.run_id && one.owner === owner);
    if (!run) return nothing;
    if (path === "started") run.session_id = json.session_id;
    if (path === "stopped") run.failure = json.reason;
    if (path === "checked" && !run.status && json.check.round === run.checks.length + 1) {
      run.checks.push({ round: json.check.round, problems: json.check.problems });
      run.status = json.check.status ?? null;
      run.status_reason = json.check.reason ?? null;
    }
    if (path === "run") return Response.json({ session_id: run.session_id, status: run.status, trigger: run.trigger, event_id: run.event_id, batch: run.batch, rounds: run.checks.length, bills: state.openBills, why_not: state.whyNot });
    return Response.json({ ok: true });
  };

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
      if (form.get("grant_type") === "client_credentials") {
        if (headers.get("authorization") !== `Basic ${btoa(`stockroom-portal:${env.PORTAL_CLIENT_SECRET}`)}` || form.get("scope") !== "inbox:work" || form.get("resource") !== `${env.CONNECTOR_URL}/mcp`) return Response.json({ error: "invalid_client" }, { status: 401 });
        const access = `own-${hex()}`;
        ownTokens.add(access);
        return Response.json({ access_token: access, expires_in: 900, scope: "inbox:work" });
      }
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
    const bearer = headers.get("authorization")?.replace("Bearer ", "") ?? "";
    if (url.pathname.startsWith("/inbox-api/")) return ownTokens.has(bearer) ? inboxApi(url.pathname.replace("/inbox-api/", ""), JSON.parse(body)) : Response.json({ error: "Only the portal itself." }, { status: 403 });
    const found = tokens.get(bearer);
    if (!found) return Response.json({ error: "no token" }, { status: 401 });
    const { who, scope } = found;
    if (scope !== "runs:own") return Response.json({ error: "Only Stockroom's portal may ask this." }, { status: 403 });
    if (state.removed.has(who.id)) return Response.json({ error: "You are not a member of this company any more." }, { status: 403 });
    const mine = runs.filter((run) => run.owner === keyOf(who));
    const show = ({ owner: _, checks, start_key: __, event_id: ___, ...run }: Run) => ({ ...run, rounds: checks.length, agent_id: "agent_1", agent_version: 3, environment_id: "env_1", environment_version: 2 });
    const path = url.pathname.replace("/portal-api/", "");
    if (path === "me") return Response.json({ person: { id: who.id, name: who.name }, company: { id: who.company, name: NAMES[who.company] }, role: who.role ?? "member" });
    if (path === "vault") {
      if (method === "PUT" && !listed.has(keyOf(who))) listed.set(keyOf(who), JSON.parse(body).vault_id);
      return Response.json({ vault_id: listed.get(keyOf(who)) ?? null });
    }
    if (path === "runs" && method === "GET") return Response.json({ runs: mine.map(show) });
    if (path === "runs") {
      const { batch, start_key } = JSON.parse(body);
      const run = mine.find((one) => one.start_key === start_key) ?? newRun({ owner: keyOf(who), batch, trigger: "person", start_key });
      return Response.json({ id: run.id, vault_id: listed.get(keyOf(who)), session_id: run.session_id }, { status: 201 });
    }
    if (path === "schedule") {
      const schedule = schedules.get(who.company);
      if (method === "PUT") {
        if (schedule && !schedule.reason && schedule.owner.id !== who.id) return Response.json({ error: "A colleague's permission is in use." }, { status: 409 });
        schedules.set(who.company, { owner: who, reason: null });
        return Response.json({ ok: true });
      }
      if (method === "DELETE") {
        if (schedule?.owner.id === who.id) schedules.delete(who.company);
        return Response.json({ ok: true });
      }
      return Response.json({ time_zone: "Asia/Karachi", held: state.held, schedule: schedule ? { clerk: schedule.owner.name, is_mine: schedule.owner.id === who.id, is_on: !schedule.reason, reason: schedule.reason, local_time: "07:00", until: "2026-12-31T05:00:00Z" } : null });
    }
    if (path.startsWith("held/")) {
      const waits = state.held.find((one) => path === `held/${one.id}`);
      if (!waits) return Response.json({ error: "Not found." }, { status: 404 });
      state.held = state.held.filter((one) => one !== waits);
      return Response.json({ event: JSON.parse(body).answer === "run" ? eventOf(who) : null });
    }
    const [, id, start] = path.split("/");
    const run = mine.find((one) => one.id === id);
    if (!run) return Response.json({ error: "Not found." }, { status: 404 });
    if (!start) return Response.json(show(run));
    Object.assign(run, JSON.parse(body));
    return Response.json({ ok: true });
  };

  const host = (url: URL, method: string, headers: Headers, body: string): Response => {
    if (state.hostDown) throw new TypeError("connection refused");
    if (headers.get("authorization") !== `Bearer ${env.HOST_API_KEY}`) return Response.json({ error: "This host needs its key." }, { status: 401 });
    const [what, id, more] = url.pathname.replace("/v1/", "").split("/");
    const json = body ? JSON.parse(body) : undefined;
    const resource = (kind: string, name: string, version: number) => ({ kind, id: `${kind === "agent" ? "agent" : "env"}_1`, name, version });
    if (what === "resources") return Response.json({ resources: [resource("agent", "lsiw-step-10-ap-desk", 3), resource("environment", "lsiw-step-10-environment", 2)] });
    if (what === "vaults" && !id) {
      const made = `vlt_${hex()}`;
      vaults.set(made, { ...json.owner, credentials: [] });
      return Response.json({ id: made });
    }
    if (what === "vaults") {
      const vault = vaults.get(id!)!;
      const [, , , , , job] = url.pathname.split("/");
      if (more === "jobs" && !job) return Response.json({ jobs: [...jobs].filter(([key]) => key.startsWith(`${vault.company}/`)).map(([, { id, state, started_at }]) => ({ id, state, started_at })) });
      if (more === "jobs") {
        const found = jobs.get(`${vault.company}/${job}`);
        return found ? Response.json(found) : Response.json({ error: "There is no such job." }, { status: 404 });
      }
      if (more === "credentials" && state.refuseVault) return Response.json({ error: state.refuseVault }, { status: 503 });
      if (more === "check") return Response.json(state.vault);
      if (more === "credentials" && method === "DELETE") takenBack.push(...vault.credentials.splice(0).map(({ refresh }) => refresh.refresh_token));
      else if (more === "credentials") vault.credentials.push(json);
      return Response.json(more === "credentials" ? { ok: true } : { id, company: vault.company, person: vault.person });
    }
    if (!id) {
      if (state.refuseStart) return Response.json({ error: state.refuseStart }, { status: 429 });
      const session = `sess_${json.run_id.replaceAll("-", "")}`;
      if (sessions.has(session)) return Response.json({ id: session });
      started.push(json);
      const { company, person } = vaults.get(json.vault_ids[0])!;
      if (json.job) {
        const key = `${company}/${json.job}`;
        const job: JobView = jobs.get(key) ?? { id: json.job, state: "running", started_at: "2026-12-28T05:00:00Z", go_on_before: "2026-12-29T05:00:00Z", groups: [{ group: 1, done: false, bills: 15 }, { group: 2, done: false, bills: 3 }], next_group: 1, sessions: [], progress: { file: `progress/${json.job}.md`, text: "# Progress\n\n- INV-1: match" } };
        const holder = holderOfJob(job) + 1;
        jobs.set(key, { ...job, state: "running", sessions: [...job.sessions, { holder, session_id: session, person, group: json.batch, at: "2026-12-28T05:00:00Z" }] });
      }
      sessions.set(session, { ...(json.job && { job: { id: json.job, group: json.batch, list_accepted_in: null, paused: false } }), id: session, company, person, status: "running", stop_reason: null, batch: json.batch, batches: 1, records_read_at: null, questions: [], work: null, outer_checks: 0, bills: [], warning: null, proposals: [] });
      return Response.json({ id: session });
    }
    if (more === "check") {
      const view = sessions.get(id)!;
      if (state.refuseCheck) return Response.json({ error: state.refuseCheck }, { status: 409 });
      // A month-end job also hears of a list that is kept after the clerk has it already.
      const isLate = view.job !== undefined && json.result === "passed" && view.status === "idle";
      if (view.stop_reason?.type !== "requires_check" && !isLate) return Response.json({ error: "This session doesn't wait for a check." }, { status: 409 });
      checks.push({ session: id, answer: json });
      sessions.set(id, { ...view, outer_checks: view.outer_checks + 1, ...(json.result === "again" ? { status: "running", stop_reason: null } : { stop_reason: { type: "requires_action" } }) });
      return Response.json({ ok: true });
    }
    if (more === "confirmations") {
      if (state.refuseAnswer) return Response.json({ error: state.refuseAnswer }, { status: 409 });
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
    if (url.origin === env.HOST_URL) return host(url, request.method, request.headers, body);
    throw new Error(`The portal asked ${url.origin}, which nobody allowed`);
  });

  const fetchPortal = async (request: Request) => worker.fetch(request as Parameters<typeof worker.fetch>[0], env, createExecutionContext());
  /** The timer goes off. */
  const tick = () => worker.scheduled(createScheduledController({ cron: "*/15 * * * *" }), env);
  /** The queue brings one message. True: it is done with it. A number: it comes back after so many seconds. */
  const bring = async (body: unknown, { attempts = 1, name = "lsiw-step-10-ap-inbox" } = {}): Promise<true | number> => {
    const batch = createMessageBatch(name, [{ id: "m1", timestamp: new Date(), attempts, body }]);
    // The test tool says that a message comes back, but not when. So the delay is read from the call itself.
    const retry = vi.spyOn(batch.messages[0]!, "retry");
    await worker.queue(batch, env);
    const { explicitAcks, retryMessages } = await getQueueResult(batch, createExecutionContext());
    if (explicitAcks.length + retryMessages.length !== 1) throw new Error("A message has to be done with or come back, and not both");
    if (explicitAcks.length === 1) return true;
    const { delaySeconds } = retry.mock.calls[0]?.[0] ?? {};
    if (delaySeconds === undefined) throw new Error("A message comes back without waiting");
    return delaySeconds;
  };
  /** Takes the oldest message off the queue and brings it. */
  const next = async () => {
    const message = sent.shift();
    if (!message) throw new Error("The queue is empty");
    return bring(message.body);
  };

  /** One browser. `person` is who is signed in at the sign-in server, and can change. */
  class Browser {
    person: Someone | null;
    cookie = "";
    constructor(person: Someone | null) {
      this.person = person;
    }
    async send(path: string, form?: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
      const response = await fetchPortal(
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
      return this.go("/runs", { form_token: await this.formToken(), batch: "1", start_key: crypto.randomUUID(), ...extra });
    }
  }
  /** Long tokens that are in no vault and were not taken back: somebody who finds one could read bills with it for a day. */
  const loose = () => {
    const kept = new Set([...vaults.values()].flatMap(({ credentials }) => credentials.map(({ refresh }) => refresh.refresh_token as string)));
    return refreshTokens.filter((token) => !kept.has(token) && !takenBack.includes(token));
  };
  return { env, sent, inbox, checks, schedules, eventOf, fetchPortal, tick, bring, next, state, refreshTokens, takenBack, loose, runs, vaults, sessions, jobs, started, answered, asked, listed, tokens, codes, Browser, restore: () => spy.mockRestore() };
}
