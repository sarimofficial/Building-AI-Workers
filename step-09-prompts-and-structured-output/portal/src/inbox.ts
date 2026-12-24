import { z } from "zod";
import type { TriageResult } from "../../shared/triage-result.ts";
import { ask, CONNECTOR, SIGN_IN } from "./ask.ts";
import { ownKey, resourceOf, type Settings, tokenEndpoint } from "./connector.ts";
import type { Ref } from "./host.ts";

// What the portal asks the connector in its own name, when nobody is there. Its token names no person and no company and
// opens no bill. Which company something is about, the connector knows from its own rows (../connector/src/inbox-api.ts).

const WORK = "inbox:work";

const envelope = { orgId: z.string().min(1).max(128), userId: z.string().min(1).max(128), requestId: z.uuid() };
export type Envelope = z.infer<z.ZodObject<typeof envelope>>;
/**
 * Everything on the queue. A message is only a claim: the connector checks it again before anything happens. It says whose
 * it is and which row it is about, and never an amount, a line of a bill or a token.
 */
export const Message = z.discriminatedUnion("kind", [
  // Start the worker for this event. A company with many bills needs several groups, each a run of its own.
  z.strictObject({ kind: z.literal("event"), ...envelope, eventId: z.uuid(), batch: z.number().int().min(1).max(100) }),
  // Look how this run is getting on: the outer loop (src/outer-loop.ts).
  z.strictObject({ kind: z.literal("look"), ...envelope, runId: z.uuid(), look: z.number().int().min(1).max(1000) }),
]);
export type Message = z.infer<typeof Message>;
export type EventMessage = Extract<Message, { kind: "event" }>;
export type LookMessage = Extract<Message, { kind: "look" }>;

export const Event = z.object({ org_id: z.string(), user_id: z.string(), request_id: z.string(), event_id: z.string(), day: z.string().optional() });
export type Event = z.infer<typeof Event>;
export const messageFor = ({ org_id, user_id, request_id, event_id }: Event, batch = 1): EventMessage => ({ kind: "event", orgId: org_id, userId: user_id, requestId: request_id, eventId: event_id, batch });

const BillName = z.object({ invoice_number: z.string(), supplier_id: z.string(), year: z.number() });
export type BillName = z.infer<typeof BillName>;
const Begun = z.discriminatedUnion("finished", [
  z.object({ finished: z.literal(true) }),
  z.object({
    finished: z.literal(false),
    run_id: z.string(),
    vault_id: z.string(),
    session_id: z.string().nullable(),
    trigger: z.enum(["person", "morning", "invoice"]),
    only: BillName.nullable(),
    hold: z.array(BillName),
    // Why this run may not start, although there is a reason to: the clerk left, or turned it off.
    why_not: z.string().nullable(),
  }),
]);
export type Begun = z.infer<typeof Begun>;
const ToCheck = z.object({
  session_id: z.string().nullable(),
  status: z.enum(["passed", "failed"]).nullable(),
  event_id: z.string().nullable(),
  batch: z.number(),
  rounds: z.number(),
  bills: z.array(z.string()),
  why_not: z.string().nullable(),
});
export type ToCheck = z.infer<typeof ToCheck>;
export interface Check {
  round: number;
  problems: string[];
  status?: "passed" | "failed";
  reason?: string;
  covered?: string[];
  more?: boolean;
  // The worker's own result, once it is accepted. The connector keeps it with the run.
  result?: TriageResult;
}
export interface InvoiceNews {
  sender: string;
  company: string;
  invoice_number: string;
  supplier_id?: string | undefined;
  year?: number | undefined;
}
const Outcome = z.object({ outcome: z.enum(["off", "unknown", "closed", "duplicate", "ask", "run"]), event: Event.optional() });
const Ok = z.object({ ok: z.literal(true) });

const envelopeJson = ({ orgId, userId, requestId }: Envelope) => ({ org_id: orgId, user_id: userId, request_id: requestId });
const eventJson = (message: EventMessage) => ({ ...envelopeJson(message), event_id: message.eventId });

export class Inbox {
  readonly #settings: Settings;
  #token: Promise<string> | undefined;
  constructor(settings: Settings) {
    this.#settings = settings;
  }

  // One for each time the portal wakes up. It is kept nowhere, and it ends after 15 minutes.
  #permission(): Promise<string> {
    return (this.#token ??= ask(SIGN_IN, tokenEndpoint(this.#settings), z.object({ access_token: z.string().min(20) }), {
      headers: { authorization: ownKey(this.#settings) },
      form: { grant_type: "client_credentials", scope: WORK, resource: resourceOf(this.#settings) },
    }).then(({ access_token }) => access_token));
  }
  async #ask<T>(path: string, schema: z.ZodType<T>, json: unknown): Promise<T> {
    return ask(CONNECTOR, `${this.#settings.CONNECTOR_URL}/inbox-api/${path}`, schema, { headers: { authorization: `Bearer ${await this.#permission()}` }, json });
  }

  /** The companies whose own morning has come. Asking again gives the same events, until they are on the queue. */
  mornings = async () => (await this.#ask("mornings", z.object({ events: z.array(Event) }), {})).events;
  /** A supplier says there is a bill. The connector looks at the real one, and says whether it is news. */
  invoice = (news: InvoiceNews) => this.#ask("invoice", Outcome, news);
  queued = async (events: Event[]) => void (await this.#ask("queued", Ok, { events }));
  begin = (message: EventMessage, { agent, environment }: { agent: Ref; environment: Ref }) =>
    this.#ask("begin", Begun, { event: eventJson(message), run: { agent_id: agent.id, agent_version: agent.version, environment_id: environment.id, environment_version: environment.version, batch: message.batch } });
  started = async (of: Envelope, run_id: string, session_id: string) => void (await this.#ask("started", Ok, { envelope: envelopeJson(of), run_id, session_id }));
  stopped = async (of: Envelope, run_id: string, reason: string, sign_in_again: boolean) => void (await this.#ask("stopped", Ok, { envelope: envelopeJson(of), run_id, reason: reason.slice(0, 500), sign_in_again }));
  giveUp = async (message: EventMessage, reason: string) => void (await this.#ask("give-up", Ok, { event: eventJson(message), reason }));
  run = (of: Envelope, run_id: string) => this.#ask("run", ToCheck, { envelope: envelopeJson(of), run_id });
  checked = async (of: Envelope, run_id: string, check: Check) => void (await this.#ask("checked", Ok, { envelope: envelopeJson(of), run_id, check }));
}
