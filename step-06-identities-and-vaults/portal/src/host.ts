import { z } from "zod";
import { ask, AskError, HOST } from "./ask.ts";

// The host runs the worker's sessions and keeps the vaults. The portal opens it with the product's key, which no browser,
// no person and no session ever sees. The key opens every session on the host, so whose session it is must be settled
// before anything is asked here: see src/index.ts.

// The names in ../agent/agent.yaml and environment.yaml. A run gets their newest applied version.
const AGENT = "lsiw-step-06-ap-desk";
const ENVIRONMENT = "lsiw-step-06-environment";

const Ref = z.object({ id: z.string(), version: z.number() });
export type Ref = z.infer<typeof Ref>;
const Resources = z.object({ resources: z.array(Ref.extend({ kind: z.string(), name: z.string() })) });

const Question = z.discriminatedUnion("tool", [
  z.object({
    tool: z.literal("record_verdicts"),
    tool_use_id: z.string(),
    bills: z.array(z.object({ invoice: z.string(), worker_says: z.string(), list_will_say: z.string(), held_back: z.boolean(), reason: z.string() })),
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
  bills: z.array(z.object({ invoice: z.string(), verdict: z.string(), reason: z.string(), held_back: z.boolean() })),
  warning: z.string().nullable(),
  proposals: z.array(z.object({ invoice: z.string(), outcome: z.string(), why: z.string() })),
});
export type SessionView = z.infer<typeof SessionView>;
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
  #ask = <T>(path: string, schema: z.ZodType<T>, json?: unknown) => ask(HOST, `${this.#url}/v1/${path}`, schema, { headers: { authorization: `Bearer ${this.#key}` }, json });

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
  giveCredential = async (id: string, credential: unknown) => void (await this.#ask(`vaults/${id}/credentials`, z.object({ ok: z.literal(true) }), credential));

  start = async ({ agent, environment, vaultId, batch }: { agent: Ref; environment: Ref; vaultId: string; batch: number }) =>
    (await this.#ask("sessions", z.object({ id: z.string() }), { agent, environment, vault_ids: [vaultId], trigger: "portal", batch })).id;
  session = (id: string) => this.#ask(`sessions/${id}`, SessionView);
  answer = async (id: string, answers: Answer[]) => void (await this.#ask(`sessions/${id}/confirmations`, z.object({ ok: z.literal(true) }), { answers }));
}
