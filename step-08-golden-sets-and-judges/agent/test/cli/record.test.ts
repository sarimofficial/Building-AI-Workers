import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { eventLines, runRecord } from "../../cli/run-record.ts";
import { traceOf } from "../../cli/trace.ts";
import { tracePage } from "../../cli/view-trace.ts";
import type { EventBody, SessionEvent } from "../../src/events.ts";

const at = (second: number) => new Date(Date.UTC(2026, 11, 23, 10, 0, second)).toISOString();
const list = (...bodies: [second: number, body: EventBody][]): SessionEvent[] => bodies.map(([second, body], i) => ({ seq: i + 1, at: at(second), ...body }) as SessionEvent);
const ref = (name: string) => ({ id: `${name}_1`, version: 3, name });
const usage = { input_tokens: 2000, output_tokens: 100, cache_read_input_tokens: 500 };
const model = (turn: number, from: number, outcome: string, is_error = false): EventBody => ({ type: "span.model_request_end", turn, attempt: 1, started_at: at(from), request_id: is_error ? null : `req-${turn}`, outcome, is_error, model_usage: usage, cost_usd: 0.0002 });

const events = list(
  [0, { type: "session.created", company: "org-a", person: "bilal", agent: ref("desk"), environment: ref("env"), model: "a-model", trigger: "a test", batch: 1, budget_usd: 0.0005, max_turns: 10 }],
  [0, { type: "host.vault", what: "opened" }],
  [0, { type: "session.status_running" }],
  [2, { type: "host.lookup", what: "invoices", calls: 15, started_at: at(1) }],
  [2, { type: "host.bills_sorted", open: 3, in_this_session: 2, settled_by_program: 1, batches: 1 }],
  [4, model(1, 2, "tool_calls")],
  [4, { type: "agent.mcp_tool_use", tool_use_id: "c1", name: "get_invoice", input_summary: "IRM-1187", evaluated_permission: "allow" }],
  [5, { type: "agent.mcp_tool_result", tool_use_id: "c1", name: "get_invoice", is_error: false, started_at: at(4) }],
  [5, { type: "session.status_idle", stop_reason: { type: "requires_check", check_before: at(59) } }],
  [6, { type: "host.outer_check", round: 1, result: "passed" }],
  [6, { type: "agent.tool_use", tool_use_id: "c2", name: "propose_ready_to_pay", input_summary: "IRM-1187", evaluated_permission: "ask" }],
  [6, { type: "session.status_idle", stop_reason: { type: "requires_action", event_ids: ["c2"], answer_before: at(59) } }],
  [6, { type: "host.vault", what: "closed" }],
  [36, { type: "user.tool_confirmation", tool_use_id: "c2", result: "allow" }],
  [36, { type: "agent.tool_result", tool_use_id: "c2", name: "propose_ready_to_pay", is_error: false, started_at: at(36) }],
  [36, { type: "environment.host_refused", host: "example.com" }],
  [37, { type: "host.result", bills: [{ invoice: "IRM-1187", verdict: "match", reached: true, held_back: false }], proposals: [{ invoice: "IRM-1187", outcome: "approved" }] }],
  [37, { type: "session.usage", turns: 1, input_tokens: 2000, output_tokens: 100, cache_read_input_tokens: 500, list_cost_usd: 0.0002, budget_usd: 0.0005, active_seconds: 7 }],
  [37, { type: "session.status_idle", stop_reason: { type: "budget_reached", budget_usd: 0.0005, spent_usd: 0.0002, next_call_at_least_usd: 0.0004 } }],
  [37, { type: "session.status_terminated" }],
);

describe("a session's record", () => {
  it("says on one page what it was, what it cost and why it stopped", async () => {
    const { traceId } = await traceOf("sess_1", events);
    const text = runRecord("sess_1", events, traceId);
    for (const part of ["`sess_1`", "`bilal` in `org-a`", "opened 1 times and closed 1 times", "`desk_1`, version 3", "`env_1`, version 3", "`budget_reached`: $0.00020 of $0.00050 was spent, and the next model call needed at least $0.00040", "after 1 of at most 10 turns", "37.0 seconds later, 7 of them working", "**The outer loop's check:** look 1: passed", "**Waited for a person:** 1 times, and got 1 answers", "1 approved", "`example.com`", "| 1 | 1 | `req-1` | tool_calls | 2000 | 500 | 100 | $0.00020 |", "| `get_invoice` | connector | allow | 1 | 0 |", "| `propose_ready_to_pay` | host | ask | 1 | 0 |", "| IRM-1187 | match |  | approved |", traceId]) {
      expect(text).toContain(part);
    }
    expect(eventLines(events).split("\n")).toHaveLength(events.length);
  });

  it("becomes one trace: a span for each model call, tool, lookup, refused host, check and wait, under the session", async () => {
    const { traceId, json } = await traceOf("sess_1", events);
    const spans = JSON.parse(json).resourceSpans.flatMap((r: { scopeSpans: { spans: object[] }[] }) => r.scopeSpans.flatMap((s) => s.spans)) as { name: string; traceId: string; spanId: string; parentSpanId?: string; startTimeUnixNano: string; endTimeUnixNano: string }[];
    expect(spans.map((span) => span.name).sort()).toEqual(["chat a-model", "execute_tool get_invoice", "execute_tool propose_ready_to_pay", "host_refused", "invoke_agent desk", "outer_loop_check", "read_order_records", "wait_for_person"]);
    const run = spans.find((span) => span.name === "invoke_agent desk")!;
    expect(spans.every((span) => span.traceId === traceId && (span === run || span.parentSpanId === run.spanId))).toBe(true);
    const wait = spans.find((span) => span.name === "wait_for_person")!;
    expect((Number(BigInt(wait.endTimeUnixNano) - BigInt(wait.startTimeUnixNano)) / 1e9)).toBe(30);
    const page = tracePage(json, "trace.json");
    for (const part of ["the outer loop&#39;s check, look 1", "budget_reached", "stopped by the allow list", "example.com", "IRM-1187: allow"]) expect(page).toContain(part);
  });
});

it("no committed file of the host holds a key", () => {
  for (const file of [".env.example", ".dev.vars.example"]) {
    const text = readFileSync(join(import.meta.dirname, "..", "..", file), "utf8");
    for (const line of text.split(/\r?\n/).filter((one) => one && !one.startsWith("#"))) expect(line).toMatch(/^[A-Z_]+=(https:\/\/[^ ]*|a-long-random-key)?$/);
  }
});
