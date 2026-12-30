import { DurableObject } from "cloudflare:workers";
import type { ReasonCode, TriageEntry } from "../../shared/triage-result.ts";
import { toPerson } from "./bills.ts";
import type { Measured } from "./context.ts";
import type { STARTS } from "./events.ts";
import { type Progress, progressFile, progressText } from "./progress.ts";
import type { Invoice } from "./records.ts";
import type { Way } from "./resources.ts";
import type { TriageLine } from "./verdicts.ts";

export interface SavedProposal {
  invoice: string;
  supplier: string;
  invoiceDate: string;
  total: number;
  reason: string;
  sessionId: string;
  at: string;
}

// ---------- A month-end job ----------

// Where one bill of a job is. It only ever moves to a higher number.
const RANK = { open: 0, handed_in: 1, yes: 2, asked: 3, no: 4, proposed: 4, refused: 4, person: 4 } as const;
export type BillState = keyof typeof RANK;
export type Yes = "allow" | "deny";
export type Start = (typeof STARTS)[number];

export interface Claim {
  job: string;
  // Undefined: the first group that isn't finished.
  group: number | undefined;
  sessionId: string;
  person: string;
  // The holder that the person saw before they pressed the button. 0: the job hadn't begun. Undefined: nobody looked.
  seen: number | undefined;
  // Counts only for a new job: a job keeps the way it began with.
  way: Way;
  // For this session, for the whole job, and for all of the company's sessions today.
  usd: number;
  jobUsd: number;
  dailyUsd: number;
  waitMs: number;
  keepMs: number;
}
export type Claimed = { ok: true; holder: number; group: number; way: Way; start: Start; budgetUsd: number; acceptedIn: string | null } | { ok: false; status: 409 | 429; message: string };

export interface NewBill {
  key: string;
  invoiceNumber: string;
  supplierId: string;
  invoiceDate: string;
  // From 1, counted after the groups that are there already. 0: no model needs to see it, and `line` says why.
  group: number;
  line: TriageLine | null;
  // A fingerprint of the whole bill, to notice later that it was changed.
  seen: string;
  // To find copies of it, without the supplier's note. It goes 7 days after the job.
  frozen: { invoice: Invoice; repeat: string | undefined } | null;
}
export interface PileRow extends NewBill {
  state: BillState;
  // What the worker handed in, and the records at that moment.
  entry: TriageEntry | null;
  // Whose session that was.
  by: string | null;
  print: string | null;
  // The person's answer about the payment. It can be here before the proposal is written.
  pay: Yes | null;
}
export interface TakenRow {
  key: string;
  job: string;
  invoice: string;
  state: BillState;
  line: TriageLine | null;
  seen: string;
}
export interface HandedIn {
  key: string;
  entry: TriageEntry;
  line: TriageLine;
  print: string;
  seen: string;
}
export interface GroupEnd {
  // What the session says about each of the group's bills.
  lines: [key: string, line: TriageLine][];
  // JSON of the group's messages, without the system message.
  messages: string;
  // It began without the groups before it, so a conversation can't be read back further than here.
  fresh: boolean;
  measured: Measured | null;
  spentUsd: number;
}
export interface JobView {
  id: string;
  // running: a session has it, and works or waits for a person. paused: nobody has it, also between two groups, and somebody
  // can go on until `go_on_before`.
  state: "running" | "paused" | "done" | "expired";
  way: Way;
  started_at: string;
  ended_at: string | null;
  go_on_before: string | null;
  groups: { group: number; done: boolean; bills: number }[];
  next_group: number | null;
  spent_usd: number;
  // Everybody who worked on it, the first one first.
  sessions: { holder: number; session_id: string; person: string; group: number; start: Start; at: string; spent_usd: number }[];
  bills: { invoice: string; supplier_id: string; group: number; state: BillState; verdict: string | null; code: ReasonCode | null; session_id: string | null; said_by: string | null; pay_by: string | null }[];
  questions: { invoice: string; reason: ReasonCode }[];
}

interface JobRow extends Record<string, SqlStorageValue> {
  id: string;
  state: JobView["state"];
  way: Way;
  holder: number;
  go_on_before: number;
  wait_ms: number;
  keep_ms: number;
  started_at: number;
  ended_at: number | null;
}
interface WorkerRow extends Record<string, SqlStorageValue> {
  holder: number;
  session_id: string;
  person: string;
  grp: number;
  start: Start;
  at: number;
  budget: number;
  spent: number;
}
type BillRow = Record<"bill" | "job" | "invoice" | "supplier_id" | "invoice_date" | "seen", string> & Record<"frozen" | "entry" | "line" | "print" | "pay" | "pay_by" | "said_by" | "session_id", string | null> & { grp: number; place: number; state: BillState };
type MessageRow = { grp: number; person: string; fresh: number; body: string; tokens: number | null; chars: number | null };

const refuse = (status: 409 | 429, message: string): Claimed => ({ ok: false, status, message });
const parsed = <T>(text: string | null): T | null => (text === null ? null : (JSON.parse(text) as T));

// One company's own cupboard: the proposals a person approved, what its sessions spent today, and its month-end jobs. Each company has an
// object of its own, picked by the company in the verified token, so no query could ever reach another company's rows.
// Nothing in this step reads a proposal to pay it.
export class CompanyDesk extends DurableObject {
  outside: { now: () => number } = { now: () => Date.now() };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS proposals (bill TEXT PRIMARY KEY, invoice TEXT, supplier TEXT, invoice_date TEXT, total REAL, reason TEXT, session_id TEXT, at TEXT);
      CREATE TABLE IF NOT EXISTS spend (session_id TEXT PRIMARY KEY, day TEXT, dollars REAL);
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, state TEXT, way TEXT, holder INTEGER, go_on_before INTEGER, wait_ms INTEGER, keep_ms INTEGER, started_at INTEGER, ended_at INTEGER);
      CREATE TABLE IF NOT EXISTS job_sessions (job TEXT, holder INTEGER, session_id TEXT, person TEXT, grp INTEGER, start TEXT, at INTEGER, budget REAL, spent REAL, PRIMARY KEY (job, holder));
      CREATE TABLE IF NOT EXISTS job_groups (job TEXT, grp INTEGER, done INTEGER, accepted_in TEXT, PRIMARY KEY (job, grp));
      CREATE TABLE IF NOT EXISTS decisions (bill TEXT PRIMARY KEY, job TEXT, grp INTEGER, place INTEGER, invoice TEXT, supplier_id TEXT, invoice_date TEXT, seen TEXT, frozen TEXT,
        state TEXT, entry TEXT, line TEXT, print TEXT, session_id TEXT, said_by TEXT, pay TEXT, pay_by TEXT);
      CREATE TABLE IF NOT EXISTS questions (bill TEXT, reason TEXT, job TEXT, session_id TEXT, PRIMARY KEY (bill, reason));
      CREATE TABLE IF NOT EXISTS messages (job TEXT, grp INTEGER, person TEXT, fresh INTEGER, body TEXT, tokens INTEGER, chars INTEGER, at INTEGER, PRIMARY KEY (job, grp));
    `);
  }

  // Sets a session's whole budget aside before it starts, so that sessions side by side can't pass the daily limit together.
  // Returns what the session may spend, or 0 when the day's money is used up.
  reserve(sessionId: string, day: string, dollars: number, dailyLimit: number): number {
    const used = this.ctx.storage.sql.exec<{ used: number }>("SELECT COALESCE(SUM(dollars), 0) AS used FROM spend WHERE day = ?", day).one().used;
    const allowed = Math.max(0, Math.min(dollars, dailyLimit - used));
    if (allowed > 0) this.ctx.storage.sql.exec("INSERT INTO spend VALUES (?, ?, ?)", sessionId, day, allowed);
    return allowed;
  }

  // Gives back what the session didn't spend.
  settle(sessionId: string, dollars: number): void {
    this.ctx.storage.sql.exec("UPDATE spend SET dollars = ? WHERE session_id = ?", dollars, sessionId);
    this.ctx.storage.sql.exec("UPDATE job_sessions SET spent = ? WHERE session_id = ?", dollars, sessionId);
  }

  proposedIn(bill: string): string | null {
    return this.ctx.storage.sql.exec<{ session_id: string }>("SELECT session_id FROM proposals WHERE bill = ?", bill).toArray()[0]?.session_id ?? null;
  }

  // One row for a bill, ever. The same session may write it again: a step that was cut off is done again.
  // A bill that a month-end job has is proposed by that job or not at all: a person can have said no to it there.
  propose(bill: string, row: SavedProposal): boolean {
    return this.jobOf(bill) === null && this.#propose(bill, row);
  }
  #propose(bill: string, row: SavedProposal): boolean {
    this.ctx.storage.sql.exec("INSERT INTO proposals VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (bill) DO NOTHING", bill, row.invoice, row.supplier, row.invoiceDate, row.total, row.reason, row.sessionId, row.at);
    return this.proposedIn(bill) === row.sessionId;
  }

  proposals(): SavedProposal[] {
    return this.ctx.storage.sql
      .exec<{ invoice: string; supplier: string; invoiceDate: string; total: number; reason: string; sessionId: string; at: string }>(
        "SELECT invoice, supplier, invoice_date AS invoiceDate, total, reason, session_id AS sessionId, at FROM proposals ORDER BY at",
      )
      .toArray();
  }

  // ---------- Month-end jobs, for the sessions ----------

  /** The month-end job that has this bill. A bill is in one job, ever, whatever the next job is called. */
  jobOf(bill: string): string | null {
    return this.#rows<{ job: string }>("SELECT job FROM decisions WHERE bill = ?", bill)[0]?.job ?? null;
  }

  // The newest session has the job. Whatever an older one still tries to write is refused from now on.
  async claim(claim: Claim): Promise<Claimed> {
    const claimed = this.ctx.storage.transactionSync(() => this.#claim(claim));
    await this.#setAlarm();
    return claimed;
  }

  #claim({ job: id, group, sessionId, person, seen, way, usd, jobUsd, dailyUsd, waitMs, keepMs }: Claim): Claimed {
    const now = this.outside.now();
    this.#expire(now);
    const job = this.#job(id);
    const workers = this.#workers(id);
    const last = workers.at(-1);
    const acceptedIn = (of: number) => this.#rows<{ accepted_in: string | null }>("SELECT accepted_in FROM job_groups WHERE job = ? AND grp = ?", id, of)[0]?.accepted_in ?? null;
    // The same session asks again when it was cut off before it could write down the answer.
    if (job && last?.session_id === sessionId) return { ok: true, holder: last.holder, group: last.grp, way: job.way, start: last.start, budgetUsd: last.budget, acceptedIn: acceptedIn(last.grp) };
    if (job?.state === "done") return refuse(409, "This month-end job is finished.");
    if (job?.state === "expired") return refuse(409, "This month-end job stopped and nobody went on with it in time, so the bills that were left went to a person.");
    if (seen !== undefined && seen !== (job?.holder ?? 0)) return refuse(409, "Somebody else has gone on with this month-end job since you looked at it.");
    const next = this.#rows<{ next: number | null }>("SELECT MIN(grp) AS next FROM job_groups WHERE job = ? AND done = 0", id)[0]?.next ?? 1;
    if (group !== undefined && group !== next) return refuse(409, group < next ? `Group ${group} of this job is finished.` : `Group ${next} of this job has to be finished first.`);

    if (last) this.ctx.storage.sql.exec("UPDATE spend SET dollars = MIN(dollars, ?) WHERE session_id = ?", last.spent, last.session_id);
    const left = jobUsd - workers.reduce((sum, one) => sum + one.spent, 0);
    if (left <= 0) return refuse(429, "This month-end job's money is used up.");
    const budgetUsd = this.reserve(sessionId, new Date(now).toISOString().slice(0, 10), Math.min(usd, left), dailyUsd);
    if (budgetUsd <= 0) return refuse(429, "This company's money for today is used up. Try again tomorrow (UTC).");

    const holder = (job?.holder ?? 0) + 1;
    const isAgain = workers.some((one) => one.grp === next);
    const start: Start = !job ? "new" : (job.way === "progress_file" && isAgain) || this.#firstOf(id, next, person) === null ? "progress" : "conversation";
    if (job) this.ctx.storage.sql.exec("UPDATE jobs SET state = 'running', holder = ?, go_on_before = ?, wait_ms = ?, keep_ms = ? WHERE id = ?", holder, now + waitMs, waitMs, keepMs, id);
    else this.ctx.storage.sql.exec("INSERT INTO jobs VALUES (?, 'running', ?, ?, ?, ?, ?, ?, NULL)", id, way, holder, now + waitMs, waitMs, keepMs, now);
    this.ctx.storage.sql.exec("INSERT INTO job_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)", id, holder, sessionId, person, next, start, now, budgetUsd);
    return { ok: true, holder, group: next, way: job?.way ?? way, start, budgetUsd, acceptedIn: acceptedIn(next) };
  }

  /** All bills of the job, in their order. What the worker handed in comes only for `group`. */
  pile(job: string, group: number): PileRow[] {
    const personOf = new Map(this.#workers(job).map(({ session_id, person }) => [session_id, person]));
    return this.#rows<BillRow>("SELECT * FROM decisions WHERE job = ? ORDER BY place", job).map((row) => ({
      key: row.bill,
      invoiceNumber: row.invoice,
      supplierId: row.supplier_id,
      invoiceDate: row.invoice_date,
      group: row.grp,
      line: parsed<TriageLine>(row.line),
      seen: row.seen,
      frozen: parsed<NonNullable<NewBill["frozen"]>>(row.frozen),
      state: row.state,
      entry: row.grp === group ? parsed<TriageEntry>(row.entry) : null,
      by: (row.session_id !== null && personOf.get(row.session_id)) || null,
      print: row.print,
      pay: row.pay as Yes | null,
    }));
  }
  /** Which of these bills a job has, another one than `except`. */
  taken(keys: string[], except: string | null): TakenRow[] {
    const asked = new Set(keys);
    return this.#rows<BillRow>("SELECT * FROM decisions WHERE job IS NOT ?", except).flatMap((row) => (asked.has(row.bill) ? [{ key: row.bill, job: row.job, invoice: row.invoice, state: row.state, line: parsed<TriageLine>(row.line), seen: row.seen }] : []));
  }

  // Everything below here writes, and gives null when another session has the job by now.

  /** Writes the bills down for good, with their groups. One that is in a job already stays there. */
  freeze(job: string, holder: number, bills: NewBill[]): true | null {
    return this.#asHolder(job, holder, () => {
      const [{ last, place }] = this.#rows<{ last: number; place: number }>("SELECT COALESCE(MAX(grp), 0) AS last, COALESCE(MAX(place), 0) AS place FROM decisions WHERE job = ?", job) as [{ last: number; place: number }];
      for (const [i, one] of bills.entries()) {
        this.ctx.storage.sql.exec("INSERT INTO decisions (bill, job, grp, place, invoice, supplier_id, invoice_date, seen, frozen, state, line) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (bill) DO NOTHING", one.key, job, one.group === 0 ? 0 : last + one.group, place + 1 + i, one.invoiceNumber, one.supplierId, one.invoiceDate, one.seen, one.frozen && JSON.stringify(one.frozen), one.group === 0 ? "person" : "open", one.line && JSON.stringify(one.line));
      }
      this.ctx.storage.sql.exec("INSERT INTO job_groups SELECT DISTINCT job, grp, 0, NULL FROM decisions WHERE job = ? AND grp > ?", job, last);
      return true;
    });
  }

  /** The worker's list, before anybody checks it: a session that stops now doesn't have to make it again. */
  handIn(job: string, holder: number, list: HandedIn[]): { decided: string[] } | null {
    return this.#asHolder(job, holder, ({ session_id }) => {
      const decided = list.filter(({ key }) => RANK[this.#stateOf(job, key)] > RANK.handed_in).map(({ entry }) => entry.invoice_number);
      // A list that a later session only puts back stays the list of the one that made it: whose sentences are in it depends on that.
      if (decided.length === 0) for (const { key, entry, line, print, seen } of list) this.ctx.storage.sql.exec("UPDATE decisions SET state = 'handed_in', session_id = CASE WHEN entry = ?1 THEN session_id ELSE ?2 END, entry = ?1, line = ?3, print = ?4, seen = ?5 WHERE bill = ?6", JSON.stringify(entry), session_id, JSON.stringify(line), print, seen, key);
      return { decided };
    });
  }
  /** Whoever started the session has checked the group's list and keeps it. Returns the session whose list counts: the first. */
  accepted(job: string, holder: number): string | null {
    return this.#asHolder(job, holder, ({ session_id, grp }) => this.#rows<{ accepted_in: string }>("UPDATE job_groups SET accepted_in = COALESCE(accepted_in, ?) WHERE job = ? AND grp = ? RETURNING accepted_in", session_id, job, grp)[0]!.accepted_in);
  }
  /** The person's answer to a list. Returns the one that counts: the first. */
  answerList(job: string, holder: number, keys: string[], answer: Yes): Yes | null {
    return this.#asHolder(job, holder, ({ person }) => {
      const before = keys.map((key) => this.#stateOf(job, key)).find((state) => RANK[state] > RANK.handed_in);
      const counts: Yes = before === undefined ? answer : before === "no" ? "deny" : "allow";
      for (const key of keys) if (this.#move(job, key, counts === "allow" ? "yes" : "no")) this.ctx.storage.sql.exec("UPDATE decisions SET said_by = ? WHERE bill = ?", person, key);
      return counts;
    });
  }
  /** A person is asked about the payment. False: the bill is not at that point, or already past it. */
  askPayment(job: string, holder: number, key: string): boolean | null {
    return this.#asHolder(job, holder, () => this.#stateOf(job, key) === "asked" || (this.#stateOf(job, key) === "yes" && this.#move(job, key, "asked")));
  }
  /** The person's answer about a payment, kept before anything is proposed. Returns the one that counts: the first. */
  answerPayment(job: string, holder: number, key: string, answer: Yes): Yes | null {
    return this.#asHolder(job, holder, ({ person }) => {
      this.ctx.storage.sql.exec("UPDATE decisions SET pay = ?, pay_by = ? WHERE bill = ? AND job = ? AND pay IS NULL AND state = 'asked'", answer, person, key, job);
      const counts = this.#rows<{ pay: Yes | null }>("SELECT pay FROM decisions WHERE bill = ? AND job = ?", key, job)[0]?.pay ?? "deny";
      if (counts === "deny") this.#move(job, key, "refused");
      return counts;
    });
  }
  /** Writes the proposal and the bill's last state together. False: somebody else had already proposed it. */
  proposeFromJob(job: string, holder: number, key: string, row: SavedProposal): boolean | null {
    return this.#asHolder(job, holder, () => {
      const [bill] = this.#rows<{ state: BillState; pay: Yes | null }>("SELECT state, pay FROM decisions WHERE bill = ? AND job = ?", key, job);
      if (bill?.state !== "proposed" && !(bill?.state === "asked" && bill.pay === "allow")) return false;
      const isOurs = this.#propose(key, row);
      this.#move(job, key, isOurs ? "proposed" : "refused");
      return isOurs;
    });
  }
  /** The bill goes to a person, for example because its records have changed. */
  toPerson(job: string, holder: number, key: string, line: TriageLine): true | null {
    return this.#asHolder(job, holder, () => (this.#leave(job, key, line), true));
  }
  note(job: string, holder: number, questions: { key: string; reason: ReasonCode }[]): true | null {
    return this.#asHolder(job, holder, ({ session_id }) => {
      for (const { key, reason } of questions) this.ctx.storage.sql.exec("INSERT INTO questions VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING", key, reason, job, session_id);
      return true;
    });
  }

  /** Before each model call: does the session still have the job? `spentUsd`: with the most that this call can cost. */
  stillHas(job: string, holder: number, spentUsd: number): true | null {
    return this.#asHolder(job, holder, () => (this.ctx.storage.sql.exec("UPDATE job_sessions SET spent = ? WHERE job = ? AND holder = ?", spentUsd, job, holder), true));
  }
  /** The session waits for a person. The time to go on with the job begins only after that. */
  waits(job: string, holder: number, until: number): true | null {
    return this.#asHolder(job, holder, () => (this.ctx.storage.sql.exec("UPDATE jobs SET go_on_before = ? + wait_ms WHERE id = ?", until, job), true));
  }
  /** The groups before this session's own, back to where their conversation began. Only for the person who had it. */
  conversation(job: string, holder: number): { messages: string[]; measured: Measured | null } | null {
    const worker = this.#workers(job).find((one) => one.holder === holder);
    if (worker?.start !== "conversation") return worker ? { messages: [], measured: null } : null;
    const from = this.#firstOf(job, worker.grp, worker.person);
    const rows = from === null ? [] : this.#rows<MessageRow>("SELECT * FROM messages WHERE job = ? AND grp >= ? AND grp < ? ORDER BY grp", job, from, worker.grp);
    const last = rows.at(-1);
    return { messages: rows.map(({ body }) => body), measured: last && last.tokens !== null && last.chars !== null ? { tokens: last.tokens, chars: last.chars } : null };
  }

  /** The group is finished. What nobody decided in it goes to a person. */
  async finish(job: string, holder: number, { lines, messages, fresh, measured, spentUsd }: GroupEnd): Promise<true | null> {
    if (this.#hasLeft(job, holder)) return true;
    const done = this.#asHolder(job, holder, ({ grp, person }, now) => {
      const { sql } = this.ctx.storage;
      const lineOf = new Map(lines);
      this.#leaveRest(job, grp, (row) => lineOf.get(row.bill) ?? toPerson(row.invoice, "the group ended without a decision"));
      sql.exec("UPDATE job_groups SET done = 1 WHERE job = ? AND grp = ?", job, grp);
      sql.exec("UPDATE job_sessions SET spent = ? WHERE job = ? AND holder = ?", spentUsd, job, holder);
      sql.exec("INSERT OR REPLACE INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)", job, grp, person, fresh ? 1 : 0, messages, measured?.tokens ?? null, measured?.chars ?? null, now);
      const isLast = this.#rows("SELECT 1 FROM job_groups WHERE job = ? AND done = 0", job).length === 0;
      sql.exec("UPDATE jobs SET state = ?, ended_at = ? WHERE id = ?", isLast ? "done" : "paused", isLast ? now : null, job);
      return true as const;
    });
    await this.#setAlarm();
    return done;
  }
  /** The session stopped and the group is not finished. Somebody can go on with it, for as long as the job waits. */
  async pause(job: string, holder: number, spentUsd: number): Promise<true | null> {
    if (this.#hasLeft(job, holder)) return true;
    const done = this.#asHolder(job, holder, () => {
      this.ctx.storage.sql.exec("UPDATE job_sessions SET spent = ? WHERE job = ? AND holder = ?", spentUsd, job, holder);
      this.ctx.storage.sql.exec("UPDATE jobs SET state = 'paused' WHERE id = ?", job);
      return true as const;
    });
    await this.#setAlarm();
    return done;
  }

  // ---------- Month-end jobs, for people ----------

  jobs(): Pick<JobView, "id" | "state" | "started_at">[] {
    return this.#rows<JobRow>("SELECT * FROM jobs ORDER BY started_at DESC").map(({ id, state, started_at }) => ({ id, state, started_at: iso(started_at) }));
  }
  jobView(id: string): JobView | null {
    const job = this.#job(id);
    if (!job) return null;
    const rows = this.#rows<BillRow>("SELECT * FROM decisions WHERE job = ? ORDER BY place", id);
    const groups = this.#groups(id).map(({ group, done }) => ({ group, done, bills: rows.filter((row) => row.grp === group).length }));
    const isOver = job.ended_at !== null;
    const workers = this.#workers(id);
    return {
      id,
      state: job.state,
      way: job.way,
      started_at: iso(job.started_at),
      ended_at: isOver ? iso(job.ended_at!) : null,
      go_on_before: isOver ? null : iso(job.go_on_before),
      groups,
      next_group: isOver ? null : (groups.find((one) => !one.done)?.group ?? 1),
      spent_usd: workers.reduce((sum, one) => sum + one.spent, 0),
      sessions: workers.map(({ holder, session_id, person, grp, start, at, spent }) => ({ holder, session_id, person, group: grp, start, at: iso(at), spent_usd: spent })),
      bills: rows.map((row) => {
        const line = parsed<TriageLine>(row.line);
        return { invoice: row.invoice, supplier_id: row.supplier_id, group: row.grp, state: row.state, verdict: line?.verdict ?? null, code: line?.code ?? null, session_id: row.session_id, said_by: row.said_by, pay_by: row.pay_by };
      }),
      questions: this.#rows<{ invoice: string; reason: ReasonCode }>("SELECT invoice, reason FROM questions JOIN decisions USING (bill) WHERE questions.job = ? ORDER BY place", id),
    };
  }
  /** `company`: what the caller's session or vault says. Another company's desk doesn't have the job at all. */
  progress(id: string, company: string): { file: string; text: string } | null {
    if (!this.#job(id)) return null;
    const progress: Progress = {
      job: id,
      company,
      groups: this.#groups(id),
      rows: this.#rows<BillRow>("SELECT * FROM decisions WHERE job = ? ORDER BY place", id).map((row) => {
        const line = parsed<TriageLine>(row.line);
        return { invoice: row.invoice, place: row.place, group: row.grp, state: row.state, verdict: line?.verdict ?? null, code: line?.code ?? null };
      }),
      questions: this.#rows<{ place: number; code: ReasonCode }>("SELECT place, reason AS code FROM questions JOIN decisions USING (bill) WHERE questions.job = ? ORDER BY place", id),
    };
    return { file: progressFile(id), text: progressText(progress) };
  }

  // ---------- The clock ----------

  override async alarm(): Promise<void> {
    const now = this.outside.now();
    this.ctx.storage.transactionSync(() => this.#expire(now));
    this.ctx.storage.sql.exec("DELETE FROM messages WHERE at + (SELECT keep_ms FROM jobs WHERE id = job) <= ?", now);
    this.ctx.storage.sql.exec("UPDATE decisions SET frozen = NULL, entry = NULL WHERE job IN (SELECT id FROM jobs WHERE ended_at + keep_ms <= ?)", now);
    await this.#setAlarm();
  }

  // Nobody went on in time, so everything that isn't decided goes to a person, and no session can come back to it.
  #expire(now: number): void {
    for (const { id, holder, wait_ms } of this.#rows<JobRow>("SELECT * FROM jobs WHERE ended_at IS NULL AND go_on_before <= ?", now)) {
      for (const { group } of this.#groups(id).filter((one) => !one.done)) this.#leaveRest(id, group, (row) => toPerson(row.invoice, `the month-end job stopped, and nobody went on with it within ${Math.round(wait_ms / 3_600_000)} hours`));
      this.ctx.storage.sql.exec("UPDATE job_groups SET done = 1 WHERE job = ?", id);
      this.ctx.storage.sql.exec("UPDATE jobs SET state = 'expired', holder = ?, ended_at = ? WHERE id = ?", holder + 1, now, id);
    }
  }
  async #setAlarm(): Promise<void> {
    const [{ next }] = this.#rows<{ next: number | null }>(`SELECT MIN(at) AS next FROM (
      SELECT go_on_before AS at FROM jobs WHERE ended_at IS NULL
      UNION ALL SELECT messages.at + keep_ms FROM messages JOIN jobs ON jobs.id = job
      UNION ALL SELECT ended_at + keep_ms FROM jobs WHERE ended_at IS NOT NULL AND EXISTS (SELECT 1 FROM decisions WHERE job = jobs.id AND frozen IS NOT NULL))`) as [{ next: number | null }];
    if (next !== null) await this.ctx.storage.setAlarm(Math.max(next, this.outside.now()));
  }

  // ---------- Small parts ----------

  #rows<T extends Record<string, SqlStorageValue>>(query: string, ...values: SqlStorageValue[]): T[] {
    return this.ctx.storage.sql.exec<T>(query, ...values).toArray();
  }
  #job(id: string): JobRow | undefined {
    return this.#rows<JobRow>("SELECT * FROM jobs WHERE id = ?", id)[0];
  }
  #workers(job: string): WorkerRow[] {
    return this.#rows<WorkerRow>("SELECT * FROM job_sessions WHERE job = ? ORDER BY holder", job);
  }
  #groups(job: string): { group: number; done: boolean }[] {
    return this.#rows<{ grp: number; done: number }>("SELECT grp, done FROM job_groups WHERE job = ? ORDER BY grp", job).map(({ grp, done }) => ({ group: grp, done: done === 1 }));
  }
  #stateOf(job: string, key: string): BillState {
    const [row] = this.#rows<{ state: BillState }>("SELECT state FROM decisions WHERE bill = ? AND job = ?", key, job);
    if (!row) throw new Error("This bill is not in this job.");
    return row.state;
  }
  #move(job: string, key: string, to: BillState): boolean {
    if (RANK[this.#stateOf(job, key)] >= RANK[to]) return false;
    this.ctx.storage.sql.exec("UPDATE decisions SET state = ? WHERE bill = ?", to, key);
    return true;
  }
  #leave(job: string, key: string, line: TriageLine): void {
    if (this.#move(job, key, "person")) this.ctx.storage.sql.exec("UPDATE decisions SET line = ? WHERE bill = ?", JSON.stringify(line), key);
  }
  // Nothing in a group that ends may be forgotten. A verdict with a person's yes stays as it is, but a match that nobody
  // proposed in the end still needs somebody.
  #leaveRest(job: string, group: number, lineFor: (row: BillRow) => TriageLine): void {
    for (const row of this.#rows<BillRow>("SELECT * FROM decisions WHERE job = ? AND grp = ?", job, group)) {
      if (row.state === "open" || row.state === "handed_in") this.#leave(job, row.bill, lineFor(row));
      else if (row.state === "asked" || (row.state === "yes" && parsed<TriageLine>(row.line)?.verdict === "match")) this.#move(job, row.bill, "person");
    }
  }

  // The first group of the conversation that this person can go on with before `group`. Null: there is a gap, or it is somebody else's.
  #firstOf(job: string, group: number, person: string): number | null {
    if (group === 1) return this.#workers(job).every((one) => one.person === person) ? 1 : null;
    const rows = new Map(this.#rows<MessageRow>("SELECT grp, person, fresh FROM messages WHERE job = ?", job).map((row) => [row.grp, row]));
    for (let at = group - 1; ; at--) {
      const row = rows.get(at);
      if (!row || row.person !== person) return null;
      if (row.fresh === 1 || at === 1) return at;
    }
  }

  // This session has told its end already, and nobody has the job after it. It tells it again when it was cut off just then.
  #hasLeft(id: string, holder: number): boolean {
    const job = this.#job(id);
    return job?.holder === holder && job.state !== "running";
  }

  // Does the work only for the session that has the job now, and all of it or nothing. Each time, the job has its whole time again.
  #asHolder<T>(id: string, holder: number, work: (worker: WorkerRow, now: number) => T): T | null {
    const job = this.#job(id);
    if (job?.state !== "running" || job.holder !== holder) return null;
    const now = this.outside.now();
    return this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("UPDATE jobs SET go_on_before = ? WHERE id = ?", now + job.wait_ms, id);
      return work(this.#workers(id).find((one) => one.holder === holder)!, now);
    });
  }
}

const iso = (at: number) => new Date(at).toISOString();
