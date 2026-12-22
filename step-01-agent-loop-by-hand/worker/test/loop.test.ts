import { readFileSync } from "node:fs";
import type { ChatCompletionMessage, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { describe, expect, it } from "vitest";
import { COMPANIES, loadCompany } from "../src/data.ts";
import { runLoop, type CallModel, type ModelReply } from "../src/loop.ts";
import { runTool, TOOL_DEFINITIONS } from "../src/tools.ts";
import { readVerdicts, triage } from "../src/triage.ts";

type Call = [id: string, name: string, args: string];

function reply(finishReason: string, content: string | null, calls: Call[] = []): ModelReply {
  const message: ChatCompletionMessage = { role: "assistant", content, refusal: null };
  if (calls.length > 0) {
    message.tool_calls = calls.map(([id, name, args]) => ({ id, type: "function", function: { name, arguments: args } }));
  }
  return { requestId: `req-${finishReason}`, message, finishReason, inputTokens: 1, outputTokens: 1 };
}

// A pretend model: it gives these replies in order and records what it was sent. No API is called.
function fakeModel(...replies: ModelReply[]) {
  const sent: ChatCompletionMessageParam[][] = [];
  const callModel: CallModel = async (messages) => {
    sent.push(messages);
    const next = replies[sent.length - 1];
    if (!next) throw new Error("The loop called the model more often than the test expected.");
    return next;
  };
  return { callModel, sent };
}

const karachi = loadCompany("karachi-foods");
const run = (callModel: CallModel, maxTurns = 10) =>
  runLoop({
    callModel,
    tools: TOOL_DEFINITIONS,
    runTool: (name, args) => runTool(karachi, name, args),
    system: "system",
    task: "task",
    maxTurns,
  });
const toolMessages = (messages: ChatCompletionMessageParam[]) => messages.filter((m) => m.role === "tool");

describe("the loop", () => {
  it("sends back exactly one result per tool call, matched by id", async () => {
    const { callModel, sent } = fakeModel(
      reply("tool_calls", null, [
        ["call-a", "get_purchase_order", '{"purchase_order_number":"KF-2001"}'],
        ["call-b", "get_purchase_order", '{"purchase_order_number":"KF-2002"}'],
        ["call-c", "get_goods_receipt", '{"purchase_order_number":"KF-2001"}'],
      ]),
      reply("stop", "done"),
    );
    await run(callModel);
    const results = toolMessages(sent[1] ?? []);
    expect(results.map((m) => m.tool_call_id)).toEqual(["call-a", "call-b", "call-c"]);
    // Each id carries its own answer, not a neighbour's.
    expect(results[0]?.content).toContain("RICE-25");
    expect(results[1]?.content).toContain("OIL-5");
    expect(results[2]?.content).toContain("GR-501");
  });

  it("keeps the model's reply unchanged and sends the whole conversation each turn", async () => {
    const first = reply("tool_calls", "Let me look.", [["call-a", "list_open_invoices", "{}"]]);
    const { callModel, sent } = fakeModel(first, reply("stop", "done"));
    await run(callModel);
    expect(sent[0]?.map((m) => m.role)).toEqual(["system", "user"]);
    expect(sent[1]?.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(sent[1]?.[2]).toBe(first.message);
  });

  it.each([
    ["an order that doesn't exist", "get_purchase_order", '{"purchase_order_number":"KF-9999"}'],
    ["another company's order", "get_purchase_order", '{"purchase_order_number":"LT-7001"}'],
    ["arguments that are not JSON", "get_purchase_order", "{oops"],
    ["an argument the tool doesn't have", "list_open_invoices", '{"company":"lahore-traders"}'],
    ["a tool that doesn't exist", "pay_invoice", "{}"],
  ])("answers %s with is_error, and goes on", async (_, name, args) => {
    const { callModel, sent } = fakeModel(reply("tool_calls", null, [["call-a", name, args]]), reply("stop", "done"));
    const result = await run(callModel);
    const [message] = toolMessages(sent[1] ?? []);
    expect(JSON.parse(String(message?.content))).toMatchObject({ is_error: true, error: expect.any(String) });
    expect(message?.tool_call_id).toBe("call-a");
    expect(result.finished).toBe(true);
  });

  it("stops when the model finishes", async () => {
    const { callModel, sent } = fakeModel(reply("stop", "all done"));
    expect(await run(callModel)).toMatchObject({ finished: true, answer: "all done" });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ["length", "cut off"],
    ["content_filter", "refused"],
    ["something_new", "unexpected stop"],
    ["tool_calls", "unexpected stop"],
  ])("stops without an answer on %s", async (finishReason, words) => {
    const { callModel, sent } = fakeModel(reply(finishReason, "KF half an answer"));
    const result = await run(callModel);
    expect(result).toMatchObject({ finished: false, answer: "" });
    expect(result.stopReason).toContain(words);
    expect(sent).toHaveLength(1);
  });

  it("stops at the turn limit when the model never finishes", async () => {
    const again = () => reply("tool_calls", null, [["call-a", "list_open_invoices", "{}"]]);
    const { callModel, sent } = fakeModel(again(), again(), again(), again());
    expect(await run(callModel, 3)).toMatchObject({ finished: false, stopReason: "stopped after 3 turns" });
    expect(sent).toHaveLength(3);
  });
});

describe("the triage", () => {
  it.each(COMPANIES)("for %s never opens another company's files", async (company) => {
    const opened: string[] = [];
    const { callModel } = fakeModel(
      reply("tool_calls", null, [
        ["call-a", "list_open_invoices", "{}"],
        ["call-b", "get_goods_receipt", '{"purchase_order_number":"KF-2001"}'],
        ["call-c", "get_goods_receipt", '{"purchase_order_number":"LT-7001"}'],
      ]),
      reply("stop", ""),
    );
    const read = (path: string) => {
      opened.push(path.replaceAll("\\", "/"));
      return readFileSync(path, "utf8");
    };
    const { loop } = await triage(company, callModel, { read });
    expect(opened).toHaveLength(4);
    expect(opened.every((path) => path.includes(`/data/${company}/`))).toBe(true);
    // The other company's order is an error, and none of its data is in the conversation.
    expect(loop.turns[0]?.toolCalls.filter((c) => c.isError)).toHaveLength(1);
    const [otherSupplier, otherReceipt] = company === "karachi-foods" ? ["Ravi Flour Mills", "GR-901"] : ["Indus Rice Mills", "GR-501"];
    expect(JSON.stringify(loop.messages)).not.toContain(otherSupplier);
    expect(JSON.stringify(loop.messages)).not.toContain(otherReceipt);
  });

  it("gives no verdicts when the loop did not finish", async () => {
    const { callModel } = fakeModel(reply("length", "IRM-1187 | match | fine"));
    expect((await triage("karachi-foods", callModel)).lines).toEqual([]);
  });
});

describe("reading the verdicts", () => {
  it("reads one line per invoice", () => {
    expect(readVerdicts("A-1 | match | agrees\n| A-2 | Mismatch | billed 5, ordered at 4 |", ["A-1", "A-2"])).toEqual([
      { invoiceNumber: "A-1", verdict: "match", reason: "agrees" },
      { invoiceNumber: "A-2", verdict: "mismatch", reason: "billed 5, ordered at 4" },
    ]);
  });

  it.each([
    ["missing", "B-1 | match | agrees"],
    ["not one of the three verdicts", "A-1 | probably fine | looks right"],
    ["given twice", "A-1 | match | agrees\nA-1 | mismatch | price"],
  ])("sends an invoice to a person when its verdict is %s", (_, answer) => {
    expect(readVerdicts(answer, ["A-1"])[0]?.verdict).toBe("needs a person");
  });
});
