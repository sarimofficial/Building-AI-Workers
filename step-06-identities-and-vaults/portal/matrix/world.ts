import { spawn, type ChildProcess, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { hostSettings, readFiles } from "../../agent/cli/files.ts";
import { query } from "../../connector/scripts/d1.mjs";
import { migrate } from "../../connector/scripts/migrate.mjs";
import { type Person, personSql } from "../../connector/scripts/people-lib.mjs";
import { portalClientSql } from "../../connector/scripts/portal-client-lib.mjs";
import { seedPayables } from "../../connector/scripts/seed-payables-lib.mjs";
import { newCompanySql } from "../../connector/scripts/worker-identity-lib.mjs";
import type { SessionView } from "../src/host.ts";

// The real connector, the real host and the real portal, started on this computer for one test run and stopped after it.
// They have a state and a database of their own, so nothing you work with changes. No model is called and nothing is
// spent: the agent gets a budget that is too small for even one call, so every session reads its bills and then stops.

const STEP = join(import.meta.dirname, "../..");
export const CONNECTOR = "http://localhost:8787";
export const PORTAL = "http://localhost:8789";
const BUDGET_USD = 0.000001;

// From the connector's own packages: the portal itself has no database.
interface Db {
  on(event: "error", listener: () => void): void;
  connect(): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
  end(): Promise<void>;
}
const pg = createRequire(join(STEP, "connector/package.json"))("pg") as { Client: new (options: { connectionString: string }) => Db };
const settings = (file: string) => parseEnv(readFileSync(join(STEP, file), "utf8"));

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

async function answers(url: string, logs: Record<string, string[]>): Promise<void> {
  for (const until = Date.now() + 60_000; ; ) {
    const ok = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) }).then(() => true, () => false);
    if (ok) return;
    if (Date.now() > until || JSON.stringify(logs).includes("error when starting dev server")) throw new Error(`${url} didn't start.`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

export async function startWorld(companies: { slug: "karachi-foods" | "lahore-traders"; name: string }[], people: Person[]) {
  for (const url of [CONNECTOR, PORTAL, "http://localhost:8790"]) {
    if (await fetch(url, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)) throw new Error(`Something already runs at ${url}. Stop npm run dev first.`);
  }
  const state = mkdtempSync(join(tmpdir(), "step-06-matrix-"));
  const workers: ChildProcess[] = [];
  const logs: Record<string, string[]> = {};
  const ownerUrl = settings("connector/.env.migrate").MIGRATION_DATABASE_URL!;
  // The connector's tests sweep databases with this name when a run was cut off.
  const database = `stockroom_test_${Date.now()}_matrix`;
  const testUrl = named(ownerUrl, database);
  // A login of its own, with exactly the rights of the connector's. That one's password belongs to the connector that is
  // online, so the matrix must work without it.
  const login = `stockroom_matrix_${Date.now()}`;
  const loginUrl = Object.assign(new URL(testUrl), { username: login, password: randomBytes(24).toString("base64url") });

  const lastWords = () => Object.entries(logs).map(([part, said]) => `--- What the ${part} said last ---\n${said.join("").slice(-1500)}`).join("\n");

  const stop = async () => {
    for (const { pid } of workers) {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", `${pid}`, "/T", "/F"]);
      else if (pid) process.kill(-pid);
    }
    await onDatabase(ownerUrl, async (db) => {
      await db.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await db.query(`DROP ROLE IF EXISTS "${login}"`);
    });
    rmSync(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  };
  const start = (part: "connector" | "agent" | "portal", env: Record<string, string> = {}) => {
    // Only what a program needs to start: no key of the shell this runs in gets to the Workers.
    const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC|CLAUDE|VITEST|NODE_ENV)/.test(name)));
    const worker = spawn(process.execPath, [join(STEP, part, "node_modules/vite/bin/vite.js"), "dev"], { cwd: join(STEP, part), env: { ...plain, ...env, LSIW_STATE_DIR: join(state, part) }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    workers.push(worker);
    const said: string[] = (logs[part] = []);
    for (const stream of [worker.stdout!, worker.stderr!]) stream.on("data", (text: Buffer) => said.push(text.toString()));
  };

  try {
    process.env.LSIW_STATE_DIR = join(state, "connector");
    const made = spawnSync(process.execPath, [join(STEP, "connector/scripts/d1.mjs"), "migrate"], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`${made.stdout}${made.stderr}`);
    const dev = settings("connector/.env.dev") as Record<string, string>;
    const SHARED = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
    start("connector", { ...dev, [SHARED]: loginUrl.href });
    start("agent");
    start("portal");

    // Two at the same time: the bills' database, and the people and their companies.
    const withIds = companies.map((company) => ({ ...company, sql: newCompanySql(company) }));
    const people_ = await Promise.all(people.map(async (person) => ({ person, ...(await personSql(person)) })));
    const [seats] = await Promise.all([
      (async () => {
        await answers(`${CONNECTOR}/`, logs);
        const { clientSecret, sql } = portalClientSql(PORTAL, settings("portal/.dev.vars").PORTAL_CLIENT_SECRET);
        if (!clientSecret) throw new Error("portal/.dev.vars has no PORTAL_CLIENT_SECRET. First: npm run portal:create in ../connector.");
        // The server writes its own address into the database when it is first asked something.
        await fetch(`${CONNECTOR}/api/auth/jwks`);
        const [counted] = query([...withIds.flatMap(({ sql: one }) => one), ...people_.flatMap(({ sql: one }) => one), ...sql], { remote: false });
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
        for (const { rolname } of rows as { rolname: string }[]) if (Number(rolname.split("_")[2]) < Date.now() - 3_600_000) await db.query(`DROP ROLE "${rolname}"`);
        await db.query(`CREATE ROLE "${login}" LOGIN PASSWORD '${loginUrl.password}' NOBYPASSRLS IN ROLE stockroom_app`);
        await db.query(`CREATE DATABASE "${database}"`);
      }).then(() => migrate(testUrl, { log: () => undefined })),
      (async () => {
        const { key, url } = hostSettings(true);
        await answers(url, logs);
        for (const { kind, config } of readFiles(true)) {
          const small = structuredClone(config) as { policies?: { session: { budget_usd: number } } };
          if (small.policies) small.policies.session.budget_usd = BUDGET_USD;
          const response = await fetch(`${url}/v1/resources/${kind}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ config: small }) });
          if (!response.ok) throw new Error(`The host refused the ${kind}: ${await response.text()}`);
        }
      })(),
      answers(`${PORTAL}/`, logs),
    ]);
    await onDatabase(testUrl, async (db) => {
      for (const slug of new Set(seats.map(({ company }) => company))) await seedPayables(db as never, seats.find(({ company }) => company === slug)!.companyId, slug);
    });

    const hostCall = async (path: string, body?: unknown) => {
      const { key, url } = hostSettings(true);
      const response = await fetch(`${url}/v1/${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}` }, ...(body !== undefined && { body: JSON.stringify(body) }) });
      return { status: response.status, body: (await response.json()) as any };
    };
    return {
      stop,
      lastWords,
      seats,
      secrets: [settings("portal/.dev.vars").PORTAL_CLIENT_SECRET!, settings("portal/.dev.vars").HOST_API_KEY!],
      host: hostCall,
      session: async (id: string) => (await hostCall(`sessions/${id}`)).body as SessionView,
      /** The connector's own tables of people, companies and tokens. */
      signIns: (sql: string) => query([sql], { remote: false }),
      /** The records, read as the owner of the database, past every policy. */
      records: <Row extends Record<string, unknown>>(sql: string) => onDatabase(testUrl, async (db) => (await db.query(sql)).rows as Row[]),
    };
  } catch (error) {
    await stop();
    console.error(lastWords());
    throw error;
  }
}
export type World = Awaited<ReturnType<typeof startWorld>>;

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
    return /name="form_token" value="([\w-]{43})"/.exec((await this.go("/")).html)![1]!;
  }
  async start(extra: Record<string, string> = {}, query = "") {
    return this.go(`/runs${query}`, { form_token: await this.formToken(), batch: "1", ...extra });
  }
  /** Presses the start button, and closes the page while the portal is still at work. */
  async startAndLeave(after: number): Promise<void> {
    let response = await this.send(`${PORTAL}/runs`, { method: "POST", body: new URLSearchParams({ form_token: await this.formToken(), batch: "1" }) });
    for (let step = 0; step < 5; step++) {
      const to = new URL(response.headers.get("location") ?? ((await response.json()) as { url: string }).url);
      if (to.origin === PORTAL) return this.send(to, { signal: AbortSignal.timeout(after) }).then(() => undefined, () => undefined);
      response = await this.send(to);
    }
    throw new Error("The sign-in server didn't send the browser back.");
  }
  /** Looks at a run until its session has ended. */
  async ended(path: string): Promise<string> {
    for (const until = Date.now() + 45_000; Date.now() < until; ) {
      const { html } = await this.go(path);
      if (html.includes("What is written down")) return html;
      if (!html.includes("http-equiv")) return html;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`The run ${path} didn't end.`);
  }
}
