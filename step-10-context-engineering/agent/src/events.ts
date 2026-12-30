import { z } from "zod";
import { ReasonCode, TriageResult } from "../../shared/triage-result.ts";
import { WAYS } from "./resources.ts";
import { VERDICTS } from "./verdicts.ts";

export { recordNumber } from "./record-number.ts";

// Everything a session did, in order, each event once. Most names are Claude Managed Agents' own, so that reading these
// teaches reading those; the ones that start with host. are mine. An event holds record numbers, counts and costs,
// never a bill's own text, a reason, a prompt or a token.

export const StopReason = z.discriminatedUnion("type", [
  z.object({ type: z.literal("end_turn") }),
  // Waits for a person. The ids are the tool calls that need an answer.
  z.object({ type: z.literal("requires_action"), event_ids: z.array(z.string()), answer_before: z.string() }),
  // Waits for the outer loop (step 07): whoever started this session looks at the list first, and only then a person.
  // Nobody looks before then: the list goes to the person as it is.
  z.object({ type: z.literal("requires_check"), check_before: z.string() }),
  // The next model call would not fit in the money left, so it was never made.
  z.object({ type: z.literal("budget_reached"), budget_usd: z.number(), spent_usd: z.number(), next_call_at_least_usd: z.number() }),
  // context_full: the next call of a month-end job would not fit into the model. taken_over: another session goes on with the job.
  // permission_ended: the person's credential couldn't be renewed. What is written stays, and the other bills go to a person.
  z.object({ type: z.enum(["turn_limit", "time_limit", "approval_expired", "permission_ended", "model_declined", "connector_down", "failed", "context_full", "taken_over"]), message: z.string() }),
]);
export type StopReason = z.infer<typeof StopReason>;

// How a session of a month-end job begins: as the job's first, with the job's conversation so far, or with its progress file.
export const STARTS = ["new", "conversation", "progress"] as const;

const Ref = z.object({ id: z.string(), version: z.number(), name: z.string() });
const Permission = z.enum(["allow", "ask", "deny"]);
const ToolUse = { tool_use_id: z.string(), name: z.string(), input_summary: z.string(), evaluated_permission: Permission };
const ToolResult = { tool_use_id: z.string(), name: z.string(), is_error: z.boolean(), started_at: z.string() };

const Body = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.created"), company: z.string(), person: z.string(), agent: Ref, environment: Ref, model: z.string(), trigger: z.string(), batch: z.number(), budget_usd: z.number(), max_turns: z.number() }),
  z.object({ type: z.literal("session.status_running") }),
  // The host starts a step again after it was cut off, for example by an update of Cloudflare's.
  z.object({ type: z.literal("session.status_rescheduled") }),
  // The person's vault was opened for this session, or closed again because the session waits or has ended. When it was
  // the last session at work, closing wipes the credential and revokes it.
  z.object({ type: z.literal("host.vault"), what: z.enum(["opened", "closed"]) }),
  // The program's own reading of the records, which no model asked for.
  z.object({ type: z.literal("host.lookup"), what: z.enum(["open_invoices", "invoices", "orders", "check_after_yes"]), calls: z.number(), started_at: z.string() }),
  z.object({ type: z.literal("host.bills_sorted"), open: z.number(), in_this_session: z.number(), settled_by_program: z.number(), batches: z.number() }),
  // What a session does with its group of a month-end job. paused: the group is not finished, and somebody can go on with it.
  z.object({ type: z.literal("host.job"), what: z.enum(["claimed", "resumed", "finished", "paused", "replaced"]), job: z.string(), group: z.number(), holder: z.number(), way: z.enum(WAYS), start: z.enum(STARTS) }),
  // Old results of the read tools were left out of one request. The tokens are the program's guess, from what the model counted last.
  z.object({ type: z.literal("host.context_edited"), turn: z.number(), results_cleared: z.number(), tokens_before: z.number(), tokens_after: z.number() }),
  z.object({ type: z.literal("span.model_request_start"), turn: z.number(), attempt: z.number(), max_reply_tokens: z.number() }),
  z.object({
    type: z.literal("span.model_request_end"),
    turn: z.number(),
    attempt: z.number(),
    started_at: z.string(),
    request_id: z.string().nullable(),
    // The model's own stop reason, or what went wrong.
    outcome: z.string(),
    is_error: z.boolean(),
    model_usage: z.object({ input_tokens: z.number(), output_tokens: z.number(), cache_read_input_tokens: z.number() }),
    // When no answer came back, nobody knows the cost: then this is the most it can have been.
    cost_usd: z.number(),
  }),
  z.object({ type: z.literal("agent.mcp_tool_use"), ...ToolUse }),
  z.object({ type: z.literal("agent.mcp_tool_result"), ...ToolResult }),
  z.object({ type: z.literal("agent.tool_use"), ...ToolUse }),
  z.object({ type: z.literal("agent.tool_result"), ...ToolResult }),
  // A request to a host that isn't on the allow list. Nothing was sent.
  z.object({ type: z.literal("environment.host_refused"), host: z.string() }),
  // What the outer loop said about the worker's list. none: nobody looked in time. no_room: there was something to correct,
  // and too little money, time or turns left for another list. The feedback itself is not here.
  z.object({ type: z.literal("host.outer_check"), round: z.number(), result: z.enum(["again", "passed", "failed", "none", "no_room"]) }),
  z.object({ type: z.literal("user.tool_confirmation"), tool_use_id: z.string(), result: z.enum(["allow", "deny"]) }),
  z.object({
    type: z.literal("host.result"),
    bills: z.array(z.object({ invoice: z.string(), verdict: z.enum(VERDICTS), reached: z.boolean(), held_back: z.boolean() })),
    proposals: z.array(z.object({ invoice: z.string(), outcome: z.string() })),
  }),
  z.object({ type: z.literal("session.usage"), turns: z.number(), input_tokens: z.number(), output_tokens: z.number(), cache_read_input_tokens: z.number(), list_cost_usd: z.number(), budget_usd: z.number(), active_seconds: z.number() }),
  z.object({ type: z.literal("session.status_idle"), stop_reason: StopReason }),
  z.object({ type: z.literal("session.status_terminated") }),
]);
export type EventBody = z.infer<typeof Body>;
export const SessionEvent = z.intersection(z.object({ seq: z.number(), at: z.string() }), Body);
export type SessionEvent = z.infer<typeof SessionEvent>;

// What a person reads about one bill. The figures are the program's own.
const Reading = {
  invoice: z.string(),
  reason: z.string(),
  // The main reason, and what else is wrong with the same bill.
  code: ReasonCode,
  also: z.array(ReasonCode),
  // What the person has to find out. Null when the bill needs nobody.
  question: z.string().nullable(),
  warning: z.string().nullable(),
};
// One bill of the worker's list: what the worker says, and what the list will say about it.
const Listed = z.object({ ...Reading, worker_says: z.string(), worker_reason: ReasonCode, list_will_say: z.enum(VERDICTS), held_back: z.boolean() });

// What a person must decide on, and everything they need to do it. It comes from the company's records and the program.
export const Question = z.discriminatedUnion("tool", [
  z.object({
    tool: z.literal("submit_triage"),
    tool_use_id: z.string(),
    bills: z.array(Listed),
  }),
  z.object({
    tool: z.literal("propose_ready_to_pay"),
    tool_use_id: z.string(),
    invoice: z.string(),
    invoice_date: z.string(),
    supplier: z.string(),
    order: z.string(),
    total: z.number(),
    reason: z.string(),
  }),
]);
export type Question = z.infer<typeof Question>;

export const SessionView = z.object({
  id: z.string(),
  company: z.string(),
  person: z.string(),
  status: z.enum(["running", "idle", "terminated"]),
  stop_reason: StopReason.nullable(),
  batch: z.number(),
  batches: z.number(),
  records_read_at: z.string().nullable(),
  questions: z.array(Question),
  // For the outer loop's check, as soon as the bills are sorted: which session answers for which open bill, and what the
  // list says now, line by line as the worker gave it. So a bill that is there twice is here twice.
  work: z
    .object({
      open: z.array(z.object({ invoice: z.string(), batch: z.number() })),
      settled: z.array(z.object(Reading)),
      // `problems`: what the program found wrong with the worker's evidence or reason codes, in words that the outer loop
      // can give back to it.
      listed: z.array(Listed.extend({ problems: z.array(z.string()) })),
      // The same list as the worker's own result, for whoever checks it with the schema and keeps it. Null: no list yet.
      result: TriageResult.nullable(),
      // The lists that went back to the worker before this one, the first one first, each with what was wrong in it.
      went_back: z.array(z.object({ result: TriageResult, problems: z.array(z.object({ invoice: z.string(), problems: z.array(z.string()) })) })),
    })
    .nullable(),
  // Only in a month-end job. `batch` is then the group, and `batches` all groups so far: new bills make new ones.
  job: z
    .object({
      id: z.string(),
      group: z.number(),
      // It counts up with each session that takes the job over. The desk writes nothing for a lower one.
      holder: z.number(),
      way: z.enum(WAYS),
      start: z.enum(STARTS),
      // This list was already accepted in an earlier session that stopped before a person answered.
      list_accepted_in: z.string().nullable(),
      // The session has ended and its group is not finished.
      paused: z.boolean(),
    })
    .optional(),
  // How often the outer loop has looked at the list so far.
  outer_checks: z.number(),
  // Set when the session has ended.
  bills: z.array(z.object({ ...Reading, verdict: z.enum(VERDICTS), held_back: z.boolean() })),
  warning: z.string().nullable(),
  proposals: z.array(z.object({ invoice: z.string(), outcome: z.string(), why: z.string() })),
  answer: z.string(),
});
export type SessionView = z.infer<typeof SessionView>;
