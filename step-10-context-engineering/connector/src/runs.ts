import type { Client } from "pg";
import { z } from "zod";
import { openBills } from "./bills-seen";

// Whose vault is whose, and which session belongs to whom: the two lists that decide what a person may open. No token is in
// them. Since step 09 a run also keeps the worker's accepted result, which inbox.ts writes. Every query names the company
// and the person itself, and row-level security (db/migrations/0010) checks both once more.

export interface Owner {
  orgId: string;
  userId: string;
}

export const NewRun = z.strictObject({
  agent_id: z.string().regex(/^[\w-]{1,60}$/),
  agent_version: z.number().int().positive(),
  environment_id: z.string().regex(/^[\w-]{1,60}$/),
  environment_version: z.number().int().positive(),
  batch: z.number().int().min(1).max(100),
});
export type NewRun = z.infer<typeof NewRun>;
// A run that a person starts. The key comes with the page that has the button, so pressing it twice starts one run.
export const PersonsRun = NewRun.extend({ start_key: z.uuid() });
export type PersonsRun = z.infer<typeof PersonsRun>;

export interface Run extends NewRun {
  id: string;
  session_id: string | null;
  // Why it never started, when it didn't.
  failure: string | null;
  // person, or with nobody there: morning or invoice.
  trigger: "person" | "morning" | "invoice";
  // What the outer loop found: null while it still looks.
  status: "passed" | "failed" | null;
  status_reason: string | null;
  // How often it looked at the worker's list.
  rounds: number;
  created_at: string;
}

export const VAULT_SQL = "SELECT vault_id FROM public.vaults WHERE org_id = $1 AND user_id = $2";
const COLUMNS = `run_id AS id, session_id, failure, agent_id, agent_version, environment_id, environment_version, batch,
  trigger, status, status_reason, jsonb_array_length(checks) AS rounds,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at`;
export const LIST_RUNS_SQL = `SELECT ${COLUMNS} FROM public.runs WHERE org_id = $1 AND user_id = $2 ORDER BY runs.created_at DESC, run_id LIMIT 20`;
export const READ_RUN_SQL = `SELECT ${COLUMNS} FROM public.runs WHERE org_id = $1 AND user_id = $2 AND run_id = $3`;

export async function vaultOf(db: Client, { orgId, userId }: Owner): Promise<string | null> {
  return (await db.query<{ vault_id: string }>(VAULT_SQL, [orgId, userId])).rows[0]?.vault_id ?? null;
}

/** One vault per person and company, for good. When two requests come at once, both get the one that was first. Null for a vault that is already someone else's. */
export async function keepVault(db: Client, owner: Owner, vaultId: string): Promise<string | null> {
  await db.query("INSERT INTO public.vaults (org_id, user_id, vault_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [owner.orgId, owner.userId, vaultId]);
  return vaultOf(db, owner);
}

/** Written before the session starts, so no session is ever without a row that says whose it is. The vault is the one in the list, never one from a request. */
export async function createRun(db: Client, { orgId, userId }: Owner, productId: string, run: PersonsRun): Promise<{ id: string; vault_id: string; session_id: string | null } | null> {
  const snapshot = (await openBills(db, orgId)).map(({ id, hash }) => [id, hash]);
  await db.query(
    `INSERT INTO public.runs (org_id, user_id, vault_id, product_id, agent_id, agent_version, environment_id, environment_version, batch, start_key, snapshot)
     SELECT v.org_id, v.user_id, v.vault_id, $3, $4, $5, $6, $7, $8, $9, $10 FROM public.vaults v WHERE v.org_id = $1 AND v.user_id = $2
     ON CONFLICT (org_id, user_id, start_key) WHERE start_key IS NOT NULL DO NOTHING`,
    [orgId, userId, productId, run.agent_id, run.agent_version, run.environment_id, run.environment_version, run.batch, run.start_key, JSON.stringify(snapshot)],
  );
  const { rows } = await db.query<{ id: string; vault_id: string; session_id: string | null }>(
    "SELECT run_id AS id, vault_id, session_id FROM public.runs WHERE org_id = $1 AND user_id = $2 AND start_key = $3",
    [orgId, userId, run.start_key],
  );
  return rows[0] ?? null;
}

/** Says how the start went: a session, or why there is none. Once, and never changed after that. */
export async function finishStart(db: Client, { orgId, userId }: Owner, runId: string, outcome: { session_id: string } | { failure: string }): Promise<boolean> {
  const [session, failure] = "session_id" in outcome ? [outcome.session_id, null] : [null, outcome.failure];
  const { rowCount } = await db.query(
    "UPDATE public.runs SET session_id = $4, failure = $5 WHERE org_id = $1 AND user_id = $2 AND run_id = $3 AND session_id IS NULL AND failure IS NULL",
    [orgId, userId, runId, session, failure],
  );
  return rowCount === 1;
}

export const listRuns = async (db: Client, { orgId, userId }: Owner): Promise<Run[]> => (await db.query<Run>(LIST_RUNS_SQL, [orgId, userId])).rows;
export const readRun = async (db: Client, { orgId, userId }: Owner, runId: string): Promise<Run | null> => (await db.query<Run>(READ_RUN_SQL, [orgId, userId, runId])).rows[0] ?? null;
