import { z } from "zod";
import { ask, AskError, HOST } from "./ask.ts";
import type { BillName } from "./inbox.ts";

// The host runs the worker's sessions and keeps the vaults. The portal opens it with the product's key, which no browser,
// no person and no session ever sees. The key opens every session on the host, so whose session it is must be settled
// before anything is asked here: see src/index.ts.

// The names in ../agent/agent.yaml and environment.yaml. A run gets their newest applied version.
const AGENT = "lsiw-step-10-ap-desk";
const ENVIRONMENT = "lsiw-step-10-environment";

const Ref = z.object({ id: z.string(), version: z.number() });
export type Ref = z.infer<typeof Ref>;
const Resources = z.object({ resources: z.array(Ref.extend({ kind: z.string(), name: z.string() })) });

// What a person reads about one bill: the reason, the codes of all that is wrong, what to find out, and what to beware of.
const Reading = { invoice: z.string(), reason: z.string(), code: z.string(), also: z.array(z.string()), question: z.string().nullable(), warning: z.string().nullable() };
export type Reading = z.infer<z.ZodObject<typeof Reading>>;
const Listed = z.object({ ...Reading, worker_says: z.string(), list_will_say: z.string(), held_back: z.boolean() });

const Question = z.discriminatedUnion("tool", [
  z.object({
    tool: z.literal("submit_triage"),
    tool_use_id: z.string(),
    bills: z.array(Listed),
  }),
  z.object({ tool: z.literal("propose_ready_to_pay"), tool_use_id: z.string(), invoice: z.string(), invoice_date: z.string(), supplier: z.string(), order: z.string(), total: z.number(), reason: z.string() }),
]);
export type Question = z.infer<typeof Question>;

export const SessionView = z.object({
  id: z.string(),
  company: z.string(),
  person: z.string(),
  status: z.enum(["running", "idle", "terminated"]),
  stop_reason: z.object({ type: z.string(), message: z.string().optional(), answer_before: z.string().optional() }).nullable(),
  batch: z.number(),
  batches: z.number(),
  records_read_at: z.string().nullable(),
  questions: z.array(Question),
  // For the outer loop (src/outer-loop.ts). Null until the worker has read every open bill.
  work: z
    .object({
      open: z.array(z.object({ invoice: z.string(), batch: z.number() })),
      settled: z.array(z.object(Reading)),
      // `problems`: what the host found wrong with the lines the worker cites, against the company's own records.
      listed: z.array(Listed.extend({ problems: z.array(z.string()) })),
      // Taken as it comes. The outer loop itself parses it with the schema of ../../shared, and says what is wrong.
      result: z.unknown(),
    })
    .nullable(),
  outer_checks: z.number(),
  bills: z.array(z.object({ ...Reading, verdict: z.string(), held_back: z.boolean() })),
  warning: z.string().nullable(),
  proposals: z.array(z.object({ invoice: z.string(), outcome: z.string(), why: z.string() })),
  // Only for a group of a month-end job. `list_accepted_in`: the session whose list the outer loop accepted, for this group.
  job: z.object({ id: z.string(), group: z.number(), list_accepted_in: z.string().nullable(), paused: z.boolean() }).optional(),
});
export type SessionView = z.infer<typeof SessionView>;

/** A month-end job's name. The portal makes it from the month, so nobody has to think of one, and colleagues find the same one. */
export const JobId = z.string().regex(/^month-end-\d{4}-(0[1-9]|1[0-2])$/);
const JobLine = z.object({ id: z.string(), state: z.enum(["running", "paused", "done", "expired"]), started_at: z.string() });
export type JobLine = z.infer<typeof JobLine>;
const JobView = JobLine.extend({
  go_on_before: z.string().nullable(),
  groups: z.array(z.object({ group: z.number(), done: z.boolean(), bills: z.number() })),
  next_group: z.number().nullable(),
  // Everybody who worked on it, the first one first.
  sessions: z.array(z.object({ holder: z.number(), session_id: z.string(), person: z.string(), group: z.number(), at: z.string() })),
  progress: z.object({ file: z.string(), text: z.string() }),
});
export type JobView = z.infer<typeof JobView>;
/** How often somebody took the job. A form carries it, so that nobody takes a job over that has moved since they looked. */
export const holderOfJob = (job: JobView | null) => job?.sessions.at(-1)?.holder ?? 0;

export interface Answer {
  tool_use_id: string;
  result: "allow" | "deny";
}

export class Host {
  readonly #url: string;
  readonly #key: string;
  constructor({ HOST_URL, HOST_API_KEY }: { HOST_URL: string; HOST_API_KEY: string }) {
    this.#url = HOST_URL;
    this.#key = HOST_API_KEY;
  }
  #ask = <T>(path: string, schema: z.ZodType<T>, json?: unknown, method?: "DELETE") => ask(HOST, `${this.#url}/v1/${path}`, schema, { headers: { authorization: `Bearer ${this.#key}` }, json, ...(method && { method }) });

  async newest(): Promise<{ agent: Ref; environment: Ref }> {
    const { resources } = await this.#ask("resources", Resources);
    const find = (kind: string, name: string) => resources.find((one) => one.kind === kind && one.name === name);
    const agent = find("agent", AGENT);
    const environment = find("environment", ENVIRONMENT);
    if (!agent || !environment) throw new AskError(HOST, 503, "The worker hasn't been set up on this host yet");
    return { agent: { id: agent.id, version: agent.version }, environment: { id: environment.id, version: environment.version } };
  }

  createVault = async (owner: { company: string; person: string }) => (await this.#ask("vaults", z.object({ id: z.string() }), { owner })).id;
  vaultOwner = (id: string) => this.#ask(`vaults/${id}`, z.object({ company: z.string(), person: z.string() }));
  /** `standing`: for runs that nobody starts. It stays in the vault between them, for 7 days at most. */
  giveCredential = async (id: string, credential: object, standing: boolean) => void (await this.#ask(`vaults/${id}/credentials`, z.object({ ok: z.literal(true) }), { ...credential, standing }));
  /** Takes it out again and has it refused from now on. A session that works with it stops. */
  takeCredential = async (id: string) => void (await this.#ask(`vaults/${id}/credentials`, z.object({ ok: z.literal(true) }), undefined, "DELETE"));
  /** Whether the permission in it is still good. The vault really renews it, so the sign-in server has the last word. */
  checkVault = (id: string) => this.#ask(`vaults/${id}/check`, z.object({ result: z.enum(["valid", "invalid", "unknown"]), message: z.string() }), {});

  /** The run's ID makes the session's, so the same run never gets two sessions. The portal looks at the list before a person does. */
  start = async ({ agent, environment, vaultId, batch, runId, trigger, job, only, hold = [] }: { agent: Ref; environment: Ref; vaultId: string; batch: number; runId: string; trigger: string; job?: { id: string; holder: number } | undefined; only?: BillName | null; hold?: BillName[] }) =>
    (await this.#ask("sessions", z.object({ id: z.string() }), { agent, environment, vault_ids: [vaultId], trigger, batch, run_id: runId, outer_loop: true, ...(job && { job: job.id, job_holder: job.holder }), ...(only && { only: [only] }), ...(hold.length > 0 && { hold }) })).id;
  // The company's month-end jobs, by the vault of somebody who works there. So the portal never names a company here.
  jobs = async (vaultId: string) => (await this.#ask(`vaults/${vaultId}/jobs`, z.object({ jobs: z.array(JobLine) }))).jobs;
  job = (vaultId: string, id: string): Promise<JobView | null> =>
    this.#ask(`vaults/${vaultId}/jobs/${id}`, JobView).catch((error: unknown) => {
      if (error instanceof AskError && error.status === 404) return null;
      throw error;
    });
  check = async (id: string, answer: { result: "passed" | "failed" } | { result: "again"; feedback: string }) => void (await this.#ask(`sessions/${id}/check`, z.object({ ok: z.literal(true) }), answer));
  session = (id: string) => this.#ask(`sessions/${id}`, SessionView);
  answer = async (id: string, answers: Answer[]) => void (await this.#ask(`sessions/${id}/confirmations`, z.object({ ok: z.literal(true) }), { answers }));
}
