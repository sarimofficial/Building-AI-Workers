import { spawn, type ChildProcess, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { hostSettings, readFiles } from "../../agent/cli/files.ts";
import type { AgentConfig } from "../../agent/src/resources.ts";
import { query } from "../../connector/scripts/d1.mjs";
import { newSenderSql } from "../../connector/scripts/inbox-admin-lib.mjs";
import { migrate } from "../../connector/scripts/migrate.mjs";
import { type Person, personSql } from "../../connector/scripts/people-lib.mjs";
import { portalClientSql } from "../../connector/scripts/portal-client-lib.mjs";
import { seedPayables, writePayables, type PayableRecords } from "../../connector/scripts/seed-payables-lib.mjs";
import { newCompanySql } from "../../connector/scripts/worker-identity-lib.mjs";
import type { SessionView } from "../src/host.ts";
import { monthEndOf } from "../src/pages.ts";
import { sign } from "../src/signature.ts";

// The real connector, the real host and the real portal, started on this computer for one test run and stopped after it.
// They have a state and a database of their own, so nothing you work with changes. In the matrix no model is called and
// nothing is spent: the agent gets a budget that is too small for even one call, so every session reads its bills and then
// stops. The evals of step 08 (../../evals) start the same world with the real budget and with bills of their own.

const STEP = join(import.meta.dirname, "../..");
export const CONNECTOR = `http://localhost:${process.env.LSIW_CONNECTOR_PORT ?? 8787}`;
export const PORTAL = "http://localhost:8789";
/** The only month-end job that the portal lets anybody begin now. The companies here keep the time zone that every company starts with. */
export const thisMonthsJob = () => monthEndOf("Asia/Karachi");
const BUDGET_USD = 0.000001;
// Nobody listens here. A world without a relay of its own can't use the free allowance, not even by mistake, and its host
// starts without a sign-in at Cloudflare.
const NO_MODEL = "http://127.0.0.1:9/";
const STATE = "step-10-matrix-";
// What a run that was cut off left behind is older than this. One that has just started isn't.
const isLeft = (startedMs: number) => startedMs < Date.now() - 3_600_000;

// These only end a wait that would never end. On a busy computer one server needed almost a minute to start.
const SERVER_STARTS_MS = 180_000;
const SESSION_ENDS_MS = 150_000;

// From the connector's own packages: the portal itself has no database.
interface Db {
  on(event: "error", listener: () => void): void;
  connect(): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
  end(): Promise<void>;
}
const pg = createRequire(join(STEP, "connector/package.json"))("pg") as { Client: new (options: { connectionString: string }) => Db };
const settings = (file: string) => parseEnv(readFileSync(join(STEP, file), "utf8"));

type Policies = AgentConfig["policies"];
type Part = "connector" | "agent" | "portal";
export interface Seat {
  name: string;
  company: string;
  companyId: string;
  personId: string;
  email: string;
  password: string;
}

async function onDatabase<T>(url: string, work: (db: Db) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: url });
  db.on("error", () => undefined);
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}
const named = (url: string, database: string) => Object.assign(new URL(url), { pathname: `/${database}` }).toString();

/** An ID that the database gives when the row is really written. */
interface Later {
  id?: unknown;
}
/** The same rows as one by one, in far fewer requests. The database is 200 ms away, and the 600 bills of a month-end have thousands of rows. */
function inBulk(db: Db): Pick<Db, "query"> {
  const waiting = new Map<string, { values: unknown[]; later: Later }[]>();
  const laters = new Set<unknown>();
  const flush = async () => {
    // In the order in which each table came first, so a bill is there before its lines.
    for (const [sql, all] of waiting) {
      const [, head, form, returning = ""] = /^([^]*?VALUES\s*)(\([^)]*\))\s*(RETURNING \w+)?\s*$/.exec(sql)!;
      for (let from = 0; from < all.length; from += 1000) {
        const some = all.slice(from, from + 1000);
        const values = some.map((row) => row.values.map((value) => (laters.has(value) ? (value as Later).id : value)));
        const { rows } = await db.query(`${head}${values.map((row, i) => form!.replaceAll(/\$(\d+)/g, (_, n: string) => `$${i * row.length + Number(n)}`)).join(", ")} ${returning}`, values.flat());
        // They come back in the order of the values.
        if (returning) for (const [i, row] of rows.entries()) [some[i]!.later.id] = Object.values(row as object);
      }
    }
    waiting.clear();
  };
  return {
    query: async (sql, values = []) => {
      if (!/^\s*INSERT/.test(sql)) {
        await flush();
        return db.query(sql, values);
      }
      const later: Later = {};
      laters.add(later);
      waiting.set(sql, waiting.get(sql) ?? []);
      waiting.get(sql)!.push({ values, later });
      const column = /RETURNING (\w+)/.exec(sql)?.[1];
      return { rows: column ? [{ [column]: later }] : [] };
    },
  };
}

/** A server of this test run ended by itself. Node can crash, and that says nothing about the code that is tested. */
export class ServerFell extends Error {
  constructor(which: readonly string[]) {
    super(`A server ended by itself: ${which.join("; ")}`);
  }
}

async function answers(url: string, logs: Record<string, string[]>, fell: readonly string[]): Promise<void> {
  for (const until = Date.now() + SERVER_STARTS_MS; ; ) {
    if (fell.length > 0) throw new ServerFell(fell);
    const ok = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) }).then(() => true, () => false);
    if (ok) return;
    if (Date.now() > until || JSON.stringify(logs).includes("error when starting dev server")) throw new Error(`${url} didn't start.`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

export interface WorldOptions {
  /** "policies": what one session may spend in ../../agent/policies.yaml. */
  budget?: "nothing" | "policies";
  /** A company's records. Without it: the ones from step 1. */
  records?: (company: string) => PayableRecords;
  agentEnv?: Record<string, string>;
  /** Other limits than the ones in ../../agent/policies.yaml, for a test or an eval that is about them. */
  policies?: (policies: Policies) => void;
  /** Another version of the worker's instructions than the one in the file, to compare the two. */
  instructions?: string;
}

export async function startWorld(companies: { slug: "karachi-foods" | "lahore-traders"; name: string }[], people: Person[], { budget = "nothing", records, agentEnv, policies, instructions }: WorldOptions = {}) {
  for (const url of [CONNECTOR, PORTAL, "http://localhost:8790"]) {
    if (await fetch(url, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)) throw new Error(`Something already runs at ${url}. Stop npm run dev first.`);
  }
  // Bills, notes and verdicts lie in such a folder, in an eval also those of the sealed set.
  for (const name of readdirSync(tmpdir()).filter((one) => one.startsWith(STATE))) {
    const old = join(tmpdir(), name);
    if (isLeft(statSync(old).mtimeMs)) rmSync(old, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
  }
  const state = mkdtempSync(join(tmpdir(), STATE));
  const workers: ChildProcess[] = [];
  const running: Partial<Record<Part, ChildProcess>> = {};
  // Killed by the test itself. That is no fall.
  const killed = new Set<ChildProcess>();
  const logs: Record<string, string[]> = {};
  // Another server for the run's own database, as in the connector's tests: for example one on this computer.
  const ownerUrl = process.env.MIGRATION_DATABASE_URL ?? settings("connector/.env.migrate").MIGRATION_DATABASE_URL!;
  const database = `stockroom_test_${Date.now()}_matrix`;
  const testUrl = named(ownerUrl, database);
  // A login of its own, with exactly the rights of the connector's. That one's password belongs to the connector that is
  // online, so the matrix must work without it.
  const login = `stockroom_matrix_${Date.now()}`;
  const loginUrl = Object.assign(new URL(testUrl), { username: login, password: randomBytes(24).toString("base64url") });

  const lastWords = () => Object.entries(logs).map(([part, said]) => `--- What the ${part} said last ---\n${said.join("").slice(-1500)}`).join("\n");

  const kill = async (worker: ChildProcess) => {
    if (worker.exitCode !== null || worker.signalCode !== null) return;
    const gone = once(worker, "exit");
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", `${worker.pid}`, "/T", "/F"]);
    else
      try {
        process.kill(-worker.pid!, "SIGKILL");
      } catch {
        // It had ended by itself.
      }
    await gone;
  };

  let stopping = false;
  const fell: string[] = [];
  const stop = async () => {
    stopping = true;
    // The next world needs the same three addresses, so wait until they are free.
    await Promise.all(workers.map(kill));
    process.off("SIGINT", stopped);
    try {
      await onDatabase(ownerUrl, async (db) => {
        await db.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
        await db.query(`DROP ROLE IF EXISTS "${login}"`);
      });
    } finally {
      rmSync(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  };
  // Ctrl+C ends the servers too, and leaves nothing behind either.
  const stopped = () => void stop().finally(() => process.exit(130));
  process.once("SIGINT", stopped);
  const start = (part: Part, env: Record<string, string> = {}) => {
    // Only what a program needs to start: no key of the shell this runs in gets to the Workers.
    const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC|CLAUDE|VITEST|NODE_ENV|WORKERS_AI|CLOUDFLARE_API)/.test(name)));
    const worker = spawn(process.execPath, [join(STEP, part, "node_modules/vite/bin/vite.js"), "dev"], { cwd: join(STEP, part), env: { ...plain, ...env, LSIW_STATE_DIR: join(state, part) }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    workers.push(worker);
    running[part] = worker;
    const said: string[] = (logs[part] = []);
    for (const stream of [worker.stdout!, worker.stderr!]) stream.on("data", (text: Buffer) => said.push(text.toString()));
    worker.on("exit", (code, signal) => {
      if (!stopping && !killed.has(worker)) fell.push(`the ${part} at ${new Date().toISOString()}, with ${signal ?? code}`);
    });
  };

  try {
    process.env.LSIW_STATE_DIR = join(state, "connector");
    const made = spawnSync(process.execPath, [join(STEP, "connector/scripts/d1.mjs"), "migrate"], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`${made.stdout}${made.stderr}`);
    const dev = settings("connector/.env.dev") as Record<string, string>;
    const SHARED = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
    start("connector", { ...dev, [SHARED]: loginUrl.href });
    const startAgent = () => start("agent", { LSIW_AI_RELAY: NO_MODEL, ...agentEnv });
    startAgent();
    start("portal");

    // Two at the same time: the bills' database, and the people and their companies.
    const withIds = companies.map((company) => ({ ...company, sql: newCompanySql(company), sender: newSenderSql(company.slug, "Indus Packaging") }));
    const people_ = await Promise.all(people.map(async (person) => ({ person, ...(await personSql(person)) })));
    const [seats] = await Promise.all([
      (async () => {
        await answers(`${CONNECTOR}/`, logs, fell);
        const { clientSecret, sql } = portalClientSql(PORTAL, settings("portal/.dev.vars").PORTAL_CLIENT_SECRET);
        if (!clientSecret) throw new Error("portal/.dev.vars has no PORTAL_CLIENT_SECRET. First: npm run portal:create in ../connector.");
        // The server writes its own address into the database when it is first asked something.
        await fetch(`${CONNECTOR}/api/auth/jwks`);
        const [counted] = query([...withIds.flatMap(({ sql: one }) => one), ...people_.flatMap(({ sql: one }) => one), ...withIds.flatMap(({ sender }) => sender.sql), ...sql], { remote: false });
        if (!counted?.servers) throw new Error("The connector has no address yet.");
        const rows = query(['SELECT u."id" AS person, u."email" AS email, o."id" AS company, o."slug" AS slug FROM "member" m JOIN "user" u ON u."id" = m."userId" JOIN "organization" o ON o."id" = m."organizationId"'], { remote: false });
        // Somebody in two companies got a new password with the second one.
        const passwords = new Map(people_.map(({ person, password }) => [person.email, password]));
        return people.map((person): Seat => {
          const row = rows.find((one) => one.email === person.email && one.slug === person.company)!;
          return { name: person.name, company: person.company, companyId: row.company, personId: row.person, email: person.email, password: passwords.get(person.email)! };
        });
      })(),
      onDatabase(ownerUrl, async (db) => {
        // What a run that was cut off left behind.
        const { rows } = await db.query("SELECT rolname FROM pg_roles WHERE rolname ~ '^stockroom_matrix_[0-9]+$'");
        const { rows: databases } = await db.query("SELECT datname FROM pg_database WHERE datname ~ '^stockroom_test_[0-9]+_matrix$'");
        for (const { datname } of databases as { datname: string }[]) if (isLeft(Number(datname.split("_")[2]))) await db.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
        for (const { rolname } of rows as { rolname: string }[]) if (isLeft(Number(rolname.split("_")[2]))) await db.query(`DROP ROLE "${rolname}"`);
        await db.query(`CREATE ROLE "${login}" LOGIN PASSWORD '${loginUrl.password}' NOBYPASSRLS IN ROLE stockroom_app`);
        await db.query(`CREATE DATABASE "${database}"`);
      }).then(() => migrate(testUrl, { log: () => undefined })),
      (async () => {
        const { key, url } = hostSettings(true);
        await answers(url, logs, fell);
        for (const { kind, config } of readFiles(true, instructions)) {
          const small = structuredClone(config) as { policies?: Policies };
          if (small.policies && budget === "nothing") for (const one of [small.policies.session, small.policies.month_end]) if (one) one.budget_usd = BUDGET_USD;
          if (small.policies) policies?.(small.policies);
          const response = await fetch(`${url}/v1/resources/${kind}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ config: small }) });
          if (!response.ok) throw new Error(`The host refused the ${kind}: ${await response.text()}`);
        }
      })(),
      answers(`${PORTAL}/`, logs, fell),
    ]);
    await onDatabase(testUrl, async (db) => {
      for (const slug of new Set(seats.map(({ company }) => company))) {
        const { companyId } = seats.find(({ company }) => company === slug)!;
        await (records ? writePayables(inBulk(db) as never, companyId, records(slug)) : seedPayables(db as never, companyId, slug));
      }
    });

    const hostCall = async (path: string, body?: unknown) => {
      const { key, url } = hostSettings(true);
      const response = await fetch(`${url}/v1/${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}` }, ...(body !== undefined && { body: JSON.stringify(body) }) });
      return { status: response.status, body: (await response.json()) as any };
    };
    return {
      stop,
      lastWords,
      /** Which of the three servers ended by itself. After that no row says anything about the code. */
      fell: () => fell,
      seats,
      /** The host is gone at once, in the middle of whatever it does, and comes back with what it had written down. */
      killAgent: async () => {
        const worker = running.agent!;
        killed.add(worker);
        await kill(worker);
        return async () => {
          startAgent();
          await answers(hostSettings(true).url, logs, fell);
        };
      },
      secrets: ["PORTAL_CLIENT_SECRET", "HOST_API_KEY", "WEBHOOK_SIGNING_SECRET"].map((name) => settings("portal/.dev.vars")[name]!),
      /** What a supplier's system does. `from`: the company this sender may speak for. */
      webhook: async (from: string, news: { company: string; invoice_number: string }, { id = `msg_${randomUUID()}`, secret = settings("portal/.dev.vars").WEBHOOK_SIGNING_SECRET! } = {}) => {
        const body = JSON.stringify(news);
        const headers = await sign(secret, { sender: withIds.find(({ slug }) => slug === from)!.sender.id, id, timestamp: Math.floor(Date.now() / 1000), body });
        const response = await fetch(`${PORTAL}/webhooks/invoice`, { method: "POST", headers, body });
        return { status: response.status, body: await response.text() };
      },
      /** The timer goes off, as Cloudflare does it every 15 minutes. */
      tick: async () => {
        const response = await fetch(`${PORTAL}/cdn-cgi/local/scheduled?cron=*/15+*+*+*+*`);
        if (!response.ok) throw new Error(`The timer didn't go off: ${response.status} ${await response.text()}`);
      },
      host: hostCall,
      session: async (id: string) => (await hostCall(`sessions/${id}`)).body as SessionView,
      /** The connector's own tables of people, companies and tokens. */
      signIns: async (sql: string) => {
        const rows = query([sql], { remote: false });
        // The query stops this whole program for some seconds, and meanwhile the servers close their idle connections. Without
        // this moment to notice it, the next request would go into a closed one ("read ECONNRESET").
        await new Promise((resolve) => setTimeout(resolve, 100));
        return rows;
      },
      /** The records, read as the owner of the database, past every policy. */
      records: <Row extends Record<string, unknown>>(sql: string) => onDatabase(testUrl, async (db) => (await db.query(sql)).rows as Row[]),
    };
  } catch (error) {
    // A request to a server that is gone fails a moment before its end is noticed.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const gone = [...fell];
    await stop();
    console.error(lastWords());
    throw gone.length > 0 ? new ServerFell(gone) : error;
  }
}
export type World = Awaited<ReturnType<typeof startWorld>>;

const tokenIn = (html: string) => /name="form_token" value="([\w-]{43})"/.exec(html)?.[1];

/** A browser with cookies for each server. It does what a person does on the sign-in pages, and keeps every page it saw. */
export class Browser {
  readonly seat: Seat;
  readonly seen: string[] = [];
  readonly #cookies = new Map<string, Map<string, string>>();
  constructor(seat: Seat) {
    this.seat = seat;
  }

  async send(url: string | URL, init: RequestInit = {}): Promise<Response> {
    const { origin } = new URL(url);
    const jar = this.#cookies.get(origin) ?? new Map<string, string>();
    this.#cookies.set(origin, jar);
    const response = await fetch(url, { ...init, redirect: "manual", headers: { ...(init.method === "POST" && { origin }), ...(init.headers as Record<string, string>), cookie: [...jar].map((pair) => pair.join("=")).join("; ") } });
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (/max-age=0/i.test(line)) jar.delete(name!);
      else jar.set(name!, value!);
    }
    return response;
  }
  #post = async (path: string, body: unknown) => {
    const response = await this.send(`${CONNECTOR}/api/auth${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await response.json()) as Record<string, string>;
    if (!response.ok) throw new Error(`${path}: ${JSON.stringify(data)}`);
    return data;
  };

  /** Opens a page of the portal, or sends one of its forms, and follows it to where it ends. */
  async go(path: string, form?: Record<string, string>): Promise<{ status: number; url: URL; html: string; companyAsked: boolean }> {
    let url = new URL(path, PORTAL);
    let response = await this.send(url, form && { method: "POST", body: new URLSearchParams(form) });
    let companyAsked = false;
    for (let step = 0; step < 15; step++) {
      let to = response.headers.get("location");
      // Node's fetch can't say that it opens a page, so the sign-in server gives the next address as data and not as a redirect.
      if (!to && url.origin === CONNECTOR && response.headers.get("content-type")?.includes("json")) to = ((await response.clone().json()) as { url?: string }).url ?? null;
      if (url.origin === CONNECTOR && url.pathname === "/select-company") {
        companyAsked = true;
        await this.#post("/organization/set-active", { organizationId: this.seat.companyId });
        const next = await this.#post("/oauth2/continue", { postLogin: true, oauth_query: url.search.slice(1) });
        url = new URL((next.url ?? next.redirect_uri ?? next.redirectTo)!, CONNECTOR);
      } else if (to) url = new URL(to, url);
      else break;
      response = await this.send(url);
    }
    const html = await response.text();
    if (url.origin === PORTAL) this.seen.push(html, url.href, JSON.stringify([...response.headers]));
    return { status: response.status, url, html, companyAsked };
  }

  async signIn(): Promise<this> {
    await this.#post("/sign-in/email", { email: this.seat.email, password: this.seat.password });
    const page = await this.go("/sign-in");
    if (page.url.href !== `${PORTAL}/` || !page.html.includes("Your runs")) throw new Error(`${this.seat.name} is not signed in: ${page.status} ${page.url.pathname}`);
    return this;
  }
  async formToken(): Promise<string> {
    return tokenIn((await this.go("/")).html)!;
  }
  async start(extra: Record<string, string> = {}, query = "") {
    return this.go(`/runs${query}`, { form_token: await this.formToken(), start_key: randomUUID(), batch: "1", ...extra });
  }
  /** Starts a month-end job, or goes on with it, as somebody does who has just looked at its page. */
  async startJob(job: string, extra: Record<string, string> = {}) {
    const { html } = await this.go(`/jobs/${job}`);
    const holder = /name="holder" value="(\d+)"/.exec(html)?.[1] ?? "0";
    return this.go("/jobs", { form_token: tokenIn(html) ?? (await this.formToken()), start_key: randomUUID(), job, holder, ...extra });
  }
  /** Presses the start button, and closes the page while the portal is still at work. */
  async startAndLeave(after: number): Promise<void> {
    let response = await this.send(`${PORTAL}/runs`, { method: "POST", body: new URLSearchParams({ form_token: await this.formToken(), start_key: randomUUID(), batch: "1" }) });
    for (let step = 0; step < 5; step++) {
      const to = new URL(response.headers.get("location") ?? ((await response.json()) as { url: string }).url);
      if (to.origin === PORTAL) return this.send(to, { signal: AbortSignal.timeout(after) }).then(() => undefined, () => undefined);
      response = await this.send(to);
    }
    throw new Error("The sign-in server didn't send the browser back.");
  }
  /** Looks at a run until its session has ended. */
  async ended(path: string): Promise<string> {
    for (const until = Date.now() + SESSION_ENDS_MS; Date.now() < until; ) {
      const { html } = await this.go(path);
      if (html.includes("What is written down")) return html;
      if (!html.includes("http-equiv")) return html;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`The run ${path} didn't end.`);
  }
}
