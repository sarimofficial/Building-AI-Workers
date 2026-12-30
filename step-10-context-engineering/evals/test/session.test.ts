import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSession } from "../src/worker.ts";

// The way from a question to its answer, with a pretend host and portal. The real ones are in the matrix.

const RUN = "00000000-0000-4000-8000-000000000001";
const QUESTION = { tool: "propose_ready_to_pay", tool_use_id: "call_1", invoice: "A-1", invoice_date: "2026-12-01", supplier: "S-1", order: "PO-1", total: 100, reason: "all agree" };
type View = Awaited<ReturnType<typeof runSession>>["view"];

/** `replies`: what the portal says each time, and whether the answer reached the session all the same. */
function setup(replies: { status: number; arrives: boolean }[]) {
  let isOpen = true;
  const sent: Record<string, string>[] = [];
  const view = () => VIEW(isOpen);
  const world = { fell: () => [], host: async (path: string) => ({ status: 200, body: path.includes("/events") ? { events: [] } : view() }) };
  const page = (status: number) => ({ status, url: new URL(`http://localhost:8789/runs/${RUN}`), html: "<main><h1>That didn't work</h1><p>The hosted worker doesn't answer.</p></main>", companyAsked: false });
  const browser = {
    seat: { name: "Asma Clerk", company: "karachi-foods" },
    start: async () => page(200),
    formToken: async () => "token",
    go: async (_path: string, form?: Record<string, string>) => {
      sent.push(form!);
      const reply = replies[Math.min(sent.length, replies.length) - 1]!;
      if (reply.arrives) isOpen = false;
      return page(reply.status);
    },
  };
  const done = runSession(world as unknown as Parameters<typeof runSession>[0], browser as unknown as Parameters<typeof runSession>[1], 1);
  return { done, sent };
}
const VIEW = (isOpen: boolean) => ({ id: "sess_1", company: "org-a", person: "asma", batch: 1, batches: 1, records_read_at: null, work: null, outer_checks: 1, bills: [], warning: null, proposals: [], answer: "", status: isOpen ? "idle" : "terminated", stop_reason: isOpen ? { type: "requires_action", event_ids: ["call_1"], answer_before: "2026-12-29T00:00:00.000Z" } : { type: "end_turn" }, questions: isOpen ? [QUESTION] : [] }) as unknown as View;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("answering a session", () => {
  it("answers again when the portal says that it didn't work", async () => {
    const { done, sent } = setup([{ status: 502, arrives: false }, { status: 200, arrives: true }]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await done).view.status).toBe("terminated");
    expect(sent).toEqual([{ form_token: "token", "answer:call_1": "deny" }, { form_token: "token", "answer:call_1": "deny" }]);
  });
  it("doesn't answer twice when the answer arrived after all", async () => {
    const { done, sent } = setup([{ status: 502, arrives: true }]);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(sent).toHaveLength(1);
  });
  it("gives up when the portal never takes it, and says why", async () => {
    const { done, sent } = setup([{ status: 502, arrives: false }]);
    const failed = expect(done).rejects.toThrow("The answers didn't arrive 4 times: 502 That didn't work The hosted worker doesn't answer.");
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    expect(sent).toHaveLength(4);
  });
});
