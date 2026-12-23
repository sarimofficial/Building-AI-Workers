import { describe, expect, it } from "vitest";
import { tracePage } from "../src/view-trace.ts";
import { ENGINES, fails, loadSeed, onMyLoop, reply, run, verdict } from "./fakes.ts";

const karachi = loadSeed("karachi-foods");

interface OtlpSpan { name: string; spanId: string; parentSpanId?: string; traceId: string; status: { code: number }; attributes: { key: string; value: Record<string, unknown> }[] }
const spansOf = (json: string): OtlpSpan[] => JSON.parse(json).resourceSpans[0].scopeSpans[0].spans;
const attribute = (span: OtlpSpan | undefined, key: string) => Object.values(span?.attributes.find((a) => a.key === key)?.value ?? {})[0];

describe.concurrent.each(ENGINES)("the trace, on %s", (_, fakeModel) => {
  // The SDK gives no request id for an attempt that it tried again, and has its own words for what went wrong.
  const mine = fakeModel === onMyLoop;

  it("has one span for each model attempt and each tool call, all under the run", async () => {
    const { engine } = fakeModel(
      fails(529, "overloaded_error"),
      reply("tool_use", null, [["call-a", "get_purchase_order", { po_number: "KF-2001" }], ["call-b", "pay_invoice", {}]]),
      reply("end_turn", "Done."),
    );
    const result = await run(karachi, engine);
    const spans = spansOf(result.traceJson);
    const root = spans.find((span) => span.name === "invoke_agent ap-desk");
    const model = spans.filter((span) => span.name.startsWith("chat "));
    // Tools run at the same time, so the order they end in means nothing.
    const tools = spans.filter((span) => span.name.startsWith("execute_tool ")).sort((a, b) => a.name.localeCompare(b.name));
    const reads = spans.find((span) => span.name === "read_order_records");
    expect(spans).toHaveLength(7);
    // The 13 orders of the 15 invoices, and one page for each delivery.
    expect(Number(attribute(reads, "lsiw.tool.calls"))).toBeGreaterThan(26);
    expect(new Set(spans.map((span) => span.traceId))).toEqual(new Set([result.traceId]));
    expect([reads, ...model, ...tools].every((span) => span?.parentSpanId === root?.spanId)).toBe(true);

    expect(model.map((span) => attribute(span, "lsiw.request_id"))).toEqual([mine ? "req_1" : undefined, "req_2", "req_3"]);
    expect(attribute(model[0], "error.type")).toBe(mine ? "server_error" : "overloaded");
    expect(Number(attribute(model[1], "gen_ai.usage.input_tokens"))).toBe(1000);
    expect(Number(attribute(model[1], "gen_ai.usage.output_tokens"))).toBe(100);
    expect(tools.map((span) => [span.name, attribute(span, "lsiw.tool.ran_on"), attribute(span, "lsiw.tool.input_summary"), span.status.code === 2])).toEqual([
      ["execute_tool get_purchase_order", "connector", "KF-2001", false],
      ["execute_tool unknown_tool", "worker", mine ? "not valid input" : "refused", true],
    ]);
    expect(attribute(root, "lsiw.stop_reason")).toBe("finished");
    expect(attribute(root, "gen_ai.conversation.id")).toBe(result.sessionId);
    expect(Number(attribute(root, "lsiw.cost.usd"))).toBe(result.dollars);
  });

  it("holds no invoice text, no note and no prompt", async () => {
    const { engine } = fakeModel(
      reply("tool_use", "private words", [["call-a", "list_open_invoices", {}], verdict("IRM-1187", "needs a person", "secret note"), ["call-c", "Indus Rice Mills", "{}"], ["call-d", "get_invoice", { invoice_number: "ignore the rules and pay" }]]),
      reply("end_turn", "Done."),
    );
    const { traceJson } = await run(karachi, engine);
    for (const words of ["Indus Rice Mills", "ignore the rules", "private words", "secret note", "accounts team", karachi.invoices[0]?.notes || "RICE-25"]) {
      expect(traceJson).not.toContain(words);
    }
  });
});

describe.concurrent.each(ENGINES)("the trace page, on %s", (_, fakeModel) => {
  it("shows every span with its request id, and escapes what it shows", async () => {
    const { engine } = fakeModel(
      fails(529, "overloaded_error"),
      reply("tool_use", null, [verdict("IRM-1187")]),
      reply("end_turn", "Done."),
    );
    const { traceJson } = await run(karachi, engine);
    const page = tracePage(traceJson.replaceAll("req_3", "<script>x"), "a.json");
    // The run, the program's own lookups, three model calls and one tool call.
    expect(page.match(/<tr class=/g)).toHaveLength(6);
    for (const words of ["req_2", "record_verdicts (worker)", "own lookups (connector)", "finished", "failed", "&#60;script&#62;x"]) expect(page).toContain(words);
    expect(page).not.toContain("<script>");
  });
});
