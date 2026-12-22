import { describe, expect, it } from "vitest";
import { loadCompany } from "../src/data.ts";
import { runRecord } from "../src/run.ts";
import { fails, fakeClock, fakeModel, reply, run, toolMessages, verdict } from "./fakes.ts";

const karachi = loadCompany("karachi-foods");
const listInvoices = () => reply("tool_calls", null, [["call-a", "list_open_invoices", {}]]);

describe("the loop", () => {
  it("sends back exactly one result per tool call, matched by id", async () => {
    const { callModel, sent } = fakeModel(
      reply("tool_calls", null, [
        ["call-a", "get_purchase_order", { purchase_order_number: "KF-2001" }],
        ["call-b", "get_purchase_order", { purchase_order_number: "KF-2002" }],
        ["call-c", "get_goods_receipt", { purchase_order_number: "KF-2001" }],
      ]),
      reply("stop", "Done."),
    );
    await run(karachi, callModel);
    const results = toolMessages(sent[1]?.messages);
    expect(results.map((m) => m.tool_call_id)).toEqual(["call-a", "call-b", "call-c"]);
    // Each id carries its own answer, not a neighbour's.
    expect(results[0]?.content).toContain("RICE-25");
    expect(results[1]?.content).toContain("OIL-5");
    expect(results[2]?.content).toContain("GR-501");
  });

  it("keeps the model's reply unchanged and sends the whole conversation each turn", async () => {
    const first = reply("tool_calls", "Let me look.", [["call-a", "list_open_invoices", {}]]);
    const { callModel, sent } = fakeModel(first, reply("stop", "Done."));
    await run(karachi, callModel);
    expect(sent[0]?.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(sent[1]?.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(sent[1]?.messages[2]).toBe(first.message);
  });

  it.each([
    ["an order that doesn't exist", "get_purchase_order", { purchase_order_number: "KF-9999" }],
    ["another company's order", "get_purchase_order", { purchase_order_number: "LT-7001" }],
    ["arguments that are not JSON", "get_purchase_order", "{oops"],
    ["an argument the tool doesn't have", "list_open_invoices", { company: "lahore-traders" }],
    ["a tool that doesn't exist", "pay_invoice", {}],
    ["a verdict that isn't one of the three", "record_verdicts", { verdicts: [{ invoice_number: "IRM-1187", verdict: "pay it", reason: "" }] }],
    ["a verdict on another company's invoice", "record_verdicts", { verdicts: [{ invoice_number: "RFM-8801", verdict: "match", reason: "" }] }],
  ])("answers %s with is_error, and goes on", async (_, name, args) => {
    const { callModel, sent } = fakeModel(reply("tool_calls", null, [["call-a", name, args]]), reply("stop", "Done."));
    const result = await run(karachi, callModel);
    const [message] = toolMessages(sent[1]?.messages);
    expect(JSON.parse(String(message?.content))).toMatchObject({ is_error: true, error: expect.any(String) });
    expect(message?.tool_call_id).toBe("call-a");
    expect(result.stopReason).toBe("finished");
  });
});

describe("the six stop reasons", () => {
  it("finished: the model is done", async () => {
    const { callModel, sent } = fakeModel(reply("tool_calls", null, [verdict("IRM-1187")]), reply("stop", "Done."));
    const result = await run(karachi, callModel);
    expect(result).toMatchObject({ stopReason: "finished", answer: "Done." });
    expect(result.attempts.map((a) => a.requestId)).toEqual(["req-tool_calls", "req-stop"]);
    expect(sent).toHaveLength(2);
  });

  it("turn_limit: ten turns, and no eleventh call", async () => {
    const { callModel, sent } = fakeModel(...Array.from({ length: 11 }, listInvoices));
    // Cheap turns, so that only the turn limit can stop it.
    const result = await run(karachi, callModel, { limits: { dollars: 1 } });
    expect(result.stopReason).toBe("turn_limit");
    expect(sent).toHaveLength(10);
  });

  it("cost_cap: no call once the money left can't buy a useful reply", async () => {
    // 12,000 output tokens cost $0.0048, which leaves too little of $0.005 for another call.
    const { callModel, sent } = fakeModel(reply("tool_calls", null, [verdict("IRM-1187")], { input: 1000, output: 12_000 }));
    const result = await run(karachi, callModel);
    expect(result.stopReason).toBe("cost_cap");
    expect(sent).toHaveLength(1);
  });

  it("cost_cap: a run that uses every token it may still costs no more than its limit", async () => {
    const { callModel, sent } = fakeModel(
      reply("tool_calls", null, [verdict("IRM-1187")], { input: 1000, output: 6000 }),
      () => reply("length", "half a", [], { input: 1000, output: sent[1]?.maxReplyTokens ?? 0 }),
    );
    const result = await run(karachi, callModel);
    expect(sent.map((request) => request.maxReplyTokens < 8000)).toEqual([false, true]);
    expect(result.dollars).toBeGreaterThan(0.0045);
    expect(result.dollars).toBeLessThanOrEqual(0.005);
    expect(result.stopReason).toBe("cost_cap");
  });

  it("time_limit: no call after five minutes", async () => {
    const clock = fakeClock();
    const slow = () => {
      clock.pass(100_000);
      return listInvoices();
    };
    const { callModel, sent } = fakeModel(slow, slow, slow, slow);
    const result = await run(karachi, callModel, { clock });
    expect(result.stopReason).toBe("time_limit");
    expect(sent).toHaveLength(3);
    // Each request's own deadline shrinks to the time that is left.
    expect(sent.map((request) => request.timeoutMs)).toEqual([120_000, 120_000, 100_000]);
  });

  it("model_declined: the answer is kept, and the call is not repeated", async () => {
    const { callModel, sent } = fakeModel(reply("content_filter", "I can't help with that."));
    expect(await run(karachi, callModel)).toMatchObject({ stopReason: "model_declined", answer: "I can't help with that." });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ["length", "cut off"],
    ["something_new", "unexpected stop"],
    ["tool_calls", "unexpected stop"],
  ])("failed: the model stops with %s and no tool calls", async (finishReason, words) => {
    const { callModel, sent } = fakeModel(reply(finishReason, "half an answer"));
    const result = await run(karachi, callModel);
    expect(result).toMatchObject({ stopReason: "failed", answer: "" });
    expect(result.detail).toContain(words);
    expect(sent).toHaveLength(1);
  });
});

describe("retries", () => {
  it.each(["busy", "server_error", "timeout", "connection"] as const)("%s: succeeds on the third attempt, after waiting 1 and 2 seconds", async (kind) => {
    const clock = fakeClock();
    const { callModel, sent } = fakeModel(fails(kind), fails(kind), reply("stop", "Done."));
    const result = await run(karachi, callModel, { clock });
    expect(result.stopReason).toBe("finished");
    expect(sent).toHaveLength(3);
    expect(clock.waits).toEqual([1000, 2000]);
    expect(result.attempts.map((a) => [a.turn, a.attempt, a.requestId])).toEqual([
      [1, 1, `req-${kind}`],
      [1, 2, `req-${kind}`],
      [1, 3, "req-stop"],
    ]);
  });

  it("gives up after the third attempt", async () => {
    const { callModel, sent } = fakeModel(fails("busy"), fails("busy"), fails("busy"));
    const result = await run(karachi, callModel);
    expect(result.stopReason).toBe("failed");
    expect(result.detail).toContain("tried 3 times");
    expect(sent).toHaveLength(3);
  });

  it.each(["our_request", "daily_allowance_used"] as const)("%s: never tried again", async (kind) => {
    const clock = fakeClock();
    const { callModel, sent } = fakeModel(fails(kind));
    expect((await run(karachi, callModel, { clock })).stopReason).toBe("failed");
    expect(sent).toHaveLength(1);
    expect(clock.waits).toEqual([]);
  });

  it("checks the limits before a retry too", async () => {
    const clock = fakeClock();
    const { callModel, sent } = fakeModel(fails("timeout"), reply("stop", "Done."));
    const slow: typeof callModel = (request) => {
      clock.pass(299_500);
      return callModel(request);
    };
    expect((await run(karachi, slow, { clock })).stopReason).toBe("time_limit");
    expect(sent).toHaveLength(1);
  });
});

describe("what a run hands back", () => {
  it("keeps the verdicts it reached and sends every other invoice to a person", async () => {
    const { callModel } = fakeModel(
      reply("tool_calls", null, [verdict("IRM-1187"), verdict("POT-3301", "mismatch", "billed 12200, ordered at 11600")], { input: 1000, output: 12_000 }),
    );
    const { lines, stopReason } = await run(karachi, callModel);
    expect(stopReason).toBe("cost_cap");
    expect(lines).toHaveLength(15);
    expect(lines.filter((line) => line.reached).map((line) => [line.invoiceNumber, line.verdict])).toEqual([
      ["IRM-1187", "match"],
      ["POT-3301", "mismatch"],
    ]);
    const rest = lines.filter((line) => !line.reached);
    expect(rest.every((line) => line.verdict === "needs a person" && line.reason === "not checked: the run's money was used up")).toBe(true);
  });

  it("sends an invoice to a person when the worker gives it two different verdicts", async () => {
    const { callModel } = fakeModel(reply("tool_calls", null, [verdict("IRM-1187"), verdict("IRM-1187", "mismatch")]), reply("stop", "Done."));
    expect((await run(karachi, callModel)).lines[0]).toMatchObject({ invoiceNumber: "IRM-1187", verdict: "needs a person", reached: false });
  });

  it("writes a record with the stop reason, the cost and every request id", async () => {
    const { callModel } = fakeModel(fails("busy"), reply("tool_calls", null, [verdict("IRM-1187")]), reply("stop", "Done."));
    const record = runRecord(await run(karachi, callModel));
    for (const words of ["`finished`", "karachi-foods", "$0.00020", "req-busy", "req-tool_calls", "req-stop", "| `record_verdicts` | 1 | 0 |", "1 of 15"]) {
      expect(record).toContain(words);
    }
  });
});
