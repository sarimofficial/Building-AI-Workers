import type { Client } from "pg";
import type { TriageResult } from "../../shared/triage-result.ts";
import { findBill, isHeld, judge, type Mark, marksOf, openBills, type BillName, type SeenBill } from "./bills-seen";
import { NewRun, type Owner, vaultOf } from "./runs";
import type { TenantEnvelope } from "./tenancy/names";

// The reasons to start the worker, and what came of them. Every function works inside one transaction for one company
// and one clerk (src/tenant.ts), so row-level security checks each row once more.

export const REMEMBER = "30 days";
export type InboxEvent = TenantEnvelope & { eventId: string };
export type Trigger = "person" | "morning" | "invoice";
// [invoice ID, hash]. No hash: the run gives no verdict on that bill.
type Snapshot = [number, string | null][];

const eventOf = ({ orgId }: { orgId: string }, event: { id: string; userId: string; requestId: string }): InboxEvent => ({ orgId, userId: event.userId, requestId: event.requestId, eventId: event.id });
const setState = (db: Client, orgId: string, eventId: string, state: string) => db.query("UPDATE public.inbox_events SET state = $3 WHERE org_id = $1 AND event_id = $2", [orgId, eventId, state]);

/** The event for one morning. Null when it is on the queue already, however often the timer asks. */
export async function morningCame(db: Client, { orgId, userId, requestId }: TenantEnvelope, day: string): Promise<InboxEvent | null> {
  await db.query(`DELETE FROM public.inbox_events WHERE org_id = $1 AND created_at < now() - interval '${REMEMBER}'`, [orgId]);
  await db.query(`DELETE FROM public.bill_marks WHERE org_id = $1 AND seen_at < now() - interval '${REMEMBER}'`, [orgId]);
  await db.query(
    "INSERT INTO public.inbox_events (org_id, user_id, request_id, kind, local_day, state) VALUES ($1, $2, $3, 'morning', $4, 'recorded') ON CONFLICT (org_id, local_day) WHERE kind = 'morning' DO NOTHING",
    [orgId, userId, requestId, day],
  );
  const { rows } = await db.query<{ id: string; userId: string; requestId: string }>(
    `SELECT event_id AS id, user_id AS "userId", request_id AS "requestId" FROM public.inbox_events WHERE org_id = $1 AND kind = 'morning' AND local_day = $2 AND state = 'recorded'`,
    [orgId, day],
  );
  return rows[0] ? eventOf({ orgId }, rows[0]) : null;
}

/** A supplier says there is a bill. Only its name is used: what it looks like is read here. */
export async function invoiceArrived(
  db: Client,
  envelope: TenantEnvelope,
  name: { invoice_number: string; supplier_id?: string | undefined; year?: number | undefined },
): Promise<{ outcome: "unknown" | "closed" | "duplicate" | "ask" } | { outcome: "run"; event: InboxEvent }> {
  const { orgId } = envelope;
  const bill = await findBill(db, orgId, name);
  if (!bill) return { outcome: "unknown" };
  if (!bill.isOpen) return { outcome: "closed" };
  await db.query("INSERT INTO public.bill_marks (org_id, invoice_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [orgId, bill.id]);
  const mark = (await marksOf(db, orgId, bill.id)).get(bill.id);
  await db.query("UPDATE public.bill_marks SET seen_at = now() WHERE org_id = $1 AND invoice_id = $2", [orgId, bill.id]);
  // Written down before, but it never got to the queue. So this copy takes its place.
  if (mark?.event?.state === "recorded" && mark.event.hash === bill.hash && mark.event.userId === envelope.userId) return { outcome: "run", event: eventOf(envelope, mark.event) };
  const outcome = judge(bill.hash, mark);
  if (outcome === "duplicate") return { outcome };
  const event = await newInvoiceEvent(db, envelope, bill, mark, outcome === "ask" ? "held" : "recorded");
  return outcome === "ask" ? { outcome } : { outcome, event };
}

async function newInvoiceEvent(db: Client, { orgId, userId, requestId }: TenantEnvelope, bill: SeenBill, mark: Mark | undefined, state: "recorded" | "held"): Promise<InboxEvent> {
  // The question about the older change is out of date.
  if (mark?.event && isHeld(mark)) await setState(db, orgId, mark.event.id, "replaced");
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO public.inbox_events (org_id, user_id, request_id, kind, invoice_id, bill_hash, state) VALUES ($1, $2, $3, 'invoice', $4, $5, $6) RETURNING event_id AS id",
    [orgId, userId, requestId, bill.id, bill.hash, state],
  );
  const { id } = rows[0]!;
  await db.query("UPDATE public.bill_marks SET event_id = $3, seen_at = now() WHERE org_id = $1 AND invoice_id = $2", [orgId, bill.id, id]);
  return eventOf({ orgId }, { id, userId, requestId });
}

export const isQueued = (db: Client, { orgId, eventId }: InboxEvent) => db.query("UPDATE public.inbox_events SET state = 'queued' WHERE org_id = $1 AND event_id = $2 AND state = 'recorded'", [orgId, eventId]);

// ---------- A run for an event ----------

export type Begun =
  // There is nothing (more) to do for this message.
  | { finished: true }
  | { finished: false; run_id: string; vault_id: string; session_id: string | null; trigger: Trigger; batch: number; only: BillName | null; hold: BillName[] };

const nameOf = ({ invoice_number, supplier_id, year }: SeenBill): BillName => ({ invoice_number, supplier_id, year });

/** The run for one event and one group of bills: the same one, however often the message comes. Null for an event that isn't this clerk's in this company. */
export async function beginRun(db: Client, event: InboxEvent, productId: string, run: NewRun): Promise<Begun | null> {
  const { orgId, userId, requestId, eventId } = event;
  const { rows } = await db.query<{ kind: "morning" | "invoice"; state: string; invoice_id: number | null; bill_hash: string | null }>(
    "SELECT kind, state, invoice_id, bill_hash FROM public.inbox_events WHERE org_id = $1 AND event_id = $2 AND user_id = $3 AND request_id = $4 FOR UPDATE",
    [orgId, eventId, userId, requestId],
  );
  const [found] = rows;
  if (!found) return null;
  const isOnItsWay = found.state === "recorded" || found.state === "queued";
  // The first group's result can already be known when the second one starts.
  if (!isOnItsWay && !(found.kind === "morning" && run.batch > 1)) return { finished: true };

  const bills = await openBills(db, orgId);
  const marks = await marksOf(db, orgId);
  let only: SeenBill | undefined;
  const hold: SeenBill[] = [];
  if (found.kind === "invoice") {
    only = bills.find(({ id }) => id === found.invoice_id);
    if (!only) {
      await setState(db, orgId, eventId, "passed");
      return { finished: true };
    }
    if (only.hash !== found.bill_hash && marks.get(only.id)?.decidedHash) {
      // It changed again since this event. The clerk's yes, if there was one, was for the bill as it was then.
      await setState(db, orgId, eventId, "replaced");
      await newInvoiceEvent(db, { orgId, userId, requestId: crypto.randomUUID() }, only, undefined, "held");
      return { finished: true };
    }
  } else {
    for (const bill of bills) {
      const mark = marks.get(bill.id);
      const isNews = judge(bill.hash, mark) === "ask";
      // A change that no webhook told us about. The clerk is asked, as for any other change.
      if (isNews) await newInvoiceEvent(db, { orgId, userId, requestId: crypto.randomUUID() }, bill, mark, "held");
      if (isNews || isHeld(mark)) hold.push(bill);
    }
  }
  const held = new Set(hold.map(({ id }) => id));
  const snapshot: Snapshot = (only ? [only] : bills).map(({ id, hash }) => [id, held.has(id) ? null : hash]);

  const vaultId = await vaultOf(db, event);
  if (!vaultId) {
    await setState(db, orgId, eventId, "failed");
    return { finished: true };
  }
  await db.query(
    `INSERT INTO public.runs (org_id, user_id, vault_id, product_id, agent_id, agent_version, environment_id, environment_version, batch, trigger, event_id, snapshot)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (org_id, event_id, batch) WHERE event_id IS NOT NULL DO NOTHING`,
    [orgId, userId, vaultId, productId, run.agent_id, run.agent_version, run.environment_id, run.environment_version, run.batch, found.kind, eventId, JSON.stringify(snapshot)],
  );
  const made = await db.query<{ run_id: string; vault_id: string; session_id: string | null; failure: string | null }>(
    "SELECT run_id, vault_id, session_id, failure FROM public.runs WHERE org_id = $1 AND user_id = $2 AND event_id = $3 AND batch = $4",
    [orgId, userId, eventId, run.batch],
  );
  const { failure, ...row } = made.rows[0]!;
  if (failure !== null) return { finished: true };
  return { finished: false, ...row, trigger: found.kind, batch: run.batch, only: only ? nameOf(only) : null, hold: hold.map(nameOf) };
}

/** The run stops before it has a session. Why is written down, and the news counts as not seen. */
export async function stopRun(db: Client, { orgId, userId }: Owner, runId: string, reason: string): Promise<boolean> {
  const { rows } = await db.query<{ event_id: string | null }>(
    "UPDATE public.runs SET failure = $4 WHERE org_id = $1 AND user_id = $2 AND run_id = $3 AND session_id IS NULL AND failure IS NULL RETURNING event_id",
    [orgId, userId, runId, reason],
  );
  if (rows[0]?.event_id) await setState(db, orgId, rows[0].event_id, "failed");
  return rows.length === 1;
}
/** A message that could never be handled: its event counts as not seen, and so does a run that never got a session. */
export async function giveUp(db: Client, event: InboxEvent, reason: string): Promise<void> {
  await db.query("UPDATE public.runs SET failure = $4 WHERE org_id = $1 AND user_id = $2 AND event_id = $3 AND session_id IS NULL AND failure IS NULL", [event.orgId, event.userId, event.eventId, reason]);
  await db.query("UPDATE public.inbox_events SET state = 'failed' WHERE org_id = $1 AND event_id = $2 AND state IN ('recorded', 'queued')", [event.orgId, event.eventId]);
}

// ---------- What the outer loop found ----------

export interface Checked {
  // Counts from 1. The same look sent twice is written once.
  round: number;
  // Empty: nothing was wrong.
  problems: string[];
  // Given with the last look.
  status?: "passed" | "failed" | undefined;
  reason?: string | undefined;
  // The numbers of the bills this run answers for. A big company's morning takes several runs.
  covered?: string[] | undefined;
  // Another group of the same event comes after this one.
  more?: boolean | undefined;
  // What the worker handed in, when it was accepted. None when the program settled every bill without the worker.
  result?: TriageResult | undefined;
}
export interface ToCheck {
  session_id: string | null;
  status: "passed" | "failed" | null;
  trigger: Trigger;
  event_id: string | null;
  batch: number;
  rounds: number;
  // Every open bill when the run began, by its number.
  bills: string[];
}

export async function runToCheck(db: Client, { orgId, userId }: Owner, runId: string): Promise<ToCheck | null> {
  const { rows } = await db.query<ToCheck>(
    `SELECT r.session_id, r.status, r.trigger, r.event_id, r.batch, jsonb_array_length(r.checks) AS rounds,
       coalesce((SELECT json_agg(i.invoice_number ORDER BY i.invoice_id) FROM jsonb_array_elements(r.snapshot) s
         JOIN public.supplier_invoices i ON i.org_id = r.org_id AND i.invoice_id = (s->>0)::int), '[]'::json) AS bills
     FROM public.runs r WHERE r.org_id = $1 AND r.user_id = $2 AND r.run_id = $3`,
    [orgId, userId, runId],
  );
  return rows[0] ?? null;
}

export async function recordCheck(db: Client, { orgId, userId }: Owner, runId: string, { round, problems, status, reason, covered = [], more = false, result }: Checked): Promise<boolean> {
  const { rows } = await db.query<{ status: string | null; event_id: string | null; snapshot: Snapshot; rounds: number }>(
    "SELECT status, event_id, snapshot, jsonb_array_length(checks) AS rounds FROM public.runs WHERE org_id = $1 AND user_id = $2 AND run_id = $3 FOR UPDATE",
    [orgId, userId, runId],
  );
  const [run] = rows;
  if (!run) return false;
  // The message came twice: what is written stays.
  if (run.status !== null || round !== run.rounds + 1) return true;
  await db.query(
    `UPDATE public.runs SET checks = checks || $4::jsonb, status = $5, status_reason = $6, checked_at = CASE WHEN $5::text IS NULL THEN NULL ELSE now() END, result = $7::jsonb
     WHERE org_id = $1 AND user_id = $2 AND run_id = $3`,
    [orgId, userId, runId, JSON.stringify([{ round, at: new Date().toISOString(), problems }]), status ?? null, reason ?? null, result ? JSON.stringify(result) : null],
  );
  if (status === "passed") await decided(db, orgId, run.snapshot, covered);
  if (run.event_id && (status === "failed" || (status === "passed" && !more))) {
    // One group that failed is enough: then the whole event did.
    await db.query("UPDATE public.inbox_events SET state = $3 WHERE org_id = $1 AND event_id = $2 AND state <> 'failed'", [orgId, run.event_id, status]);
  }
  return true;
}

/** From now on these bills count as seen, as they were when the run began. */
async function decided(db: Client, orgId: string, snapshot: Snapshot, covered: string[]): Promise<void> {
  const seen = snapshot.filter((one): one is [number, string] => one[1] !== null);
  const rows = [orgId, seen.map(([id]) => id), seen.map(([, hash]) => hash), covered];
  await db.query(
    `INSERT INTO public.bill_marks (org_id, invoice_id, decided_hash)
     SELECT i.org_id, i.invoice_id, s.hash FROM unnest($2::int[], $3::text[]) AS s (id, hash)
     JOIN public.supplier_invoices i ON i.org_id = $1 AND i.invoice_id = s.id AND i.invoice_number = ANY ($4::text[]) ORDER BY i.invoice_id
     ON CONFLICT (org_id, invoice_id) DO UPDATE SET decided_hash = excluded.decided_hash, seen_at = now()`,
    rows,
  );
  // A clerk who ran it themselves has answered the question that was still open about it.
  await db.query(
    `UPDATE public.inbox_events e SET state = 'replaced' FROM unnest($2::int[], $3::text[]) AS s (id, hash), public.supplier_invoices i
     WHERE e.org_id = $1 AND e.invoice_id = s.id AND e.bill_hash = s.hash AND e.state IN ('held', 'declined')
       AND i.org_id = e.org_id AND i.invoice_id = e.invoice_id AND i.invoice_number = ANY ($4::text[])`,
    rows,
  );
}

// ---------- What the clerk is asked ----------

export const LIST_HELD_SQL = `
  SELECT e.event_id AS id, i.invoice_number, i.supplier_id, to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS since
  FROM public.inbox_events e JOIN public.supplier_invoices i ON i.org_id = e.org_id AND i.invoice_id = e.invoice_id
  WHERE e.org_id = $1 AND e.user_id = $2 AND e.state = 'held' ORDER BY e.created_at, e.event_id LIMIT 50`;
export interface Held {
  id: string;
  invoice_number: string;
  supplier_id: string;
  since: string;
}
export const listHeld = async (db: Client, { orgId, userId }: Owner): Promise<Held[]> => (await db.query<Held>(LIST_HELD_SQL, [orgId, userId])).rows;

/** The clerk's answer about a bill that changed. Null when nobody waits for one any more. */
export async function answerHeld(db: Client, { orgId, userId }: Owner, eventId: string, answer: "run" | "mine"): Promise<InboxEvent | null> {
  const { rows } = await db.query<{ requestId: string }>(
    `UPDATE public.inbox_events SET state = $4 WHERE org_id = $1 AND user_id = $2 AND event_id = $3 AND state = 'held' RETURNING request_id AS "requestId"`,
    [orgId, userId, eventId, answer === "run" ? "recorded" : "declined"],
  );
  return rows[0] ? { orgId, userId, eventId, requestId: rows[0].requestId } : null;
}
