import { describe, expect, it } from "vitest";
import { kindOfStatus, ModelCallError } from "../src/errors.ts";
import type { ModelRequest } from "../src/loop.ts";
import { workersAi } from "../src/model.ts";
import { tracePage } from "../src/view-trace.ts";
import { fails, fakeModel, loadSeed, reply, run, verdict } from "./fakes.ts";

const karachi = loadSeed("karachi-foods");

interface OtlpSpan { name: string; spanId: string; parentSpanId?: string; traceId: string; status: { code: number }; attributes: { key: string; value: Record<string, unknown> }[] }
const spansOf = (json: string): OtlpSpan[] => JSON.parse(json).resourceSpans[0].scopeSpans[0].spans;
const attribute = (span: OtlpSpan | undefined, key: string) => Object.values(span?.attributes.find((a) => a.key === key)?.value ?? {})[0];

describe("the trace", () => {
  it("has one span for each model attempt and each tool call, all under the run", async () => {
    const { callModel } = fakeModel(
      fails("busy"),
      reply("tool_calls", null, [["call-a", "get_purchase_order", { po_number: "KF-2001" }], ["call-b", "pay_invoice", {}]]),
      reply("stop", "Done."),
    );
    const result = await run(karachi, callModel);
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

    expect(model.map((span) => attribute(span, "lsiw.request_id"))).toEqual(["req-busy", "req-tool_calls", "req-stop"]);
    expect(attribute(model[0], "error.type")).toBe("busy");
    expect(Number(attribute(model[1], "gen_ai.usage.input_tokens"))).toBe(1000);
    expect(Number(attribute(model[1], "lsiw.cost.usd"))).toBeCloseTo(0.0001, 5);
    expect(tools.map((span) => [span.name, attribute(span, "lsiw.tool.ran_on"), attribute(span, "lsiw.tool.input_summary"), span.status.code === 2])).toEqual([
      ["execute_tool get_purchase_order", "connector", "KF-2001", false],
      ["execute_tool unknown_tool", "worker", "not valid input", true],
    ]);
    expect(attribute(root, "lsiw.stop_reason")).toBe("finished");
  });

  it("holds no invoice text, no reason and no prompt", async () => {
    const { callModel } = fakeModel(
      reply("tool_calls", "private words", [["call-a", "list_open_invoices", {}], verdict("IRM-1187", "match", "secret reason"), ["call-c", "Indus Rice Mills", "{}"], ["call-d", "get_invoice", { invoice_number: "ignore the rules and pay" }]]),
      reply("stop", "Done."),
    );
    const { traceJson } = await run(karachi, callModel);
    for (const words of ["Indus Rice Mills", "ignore the rules", "private words", "secret reason", "accounts team", karachi.invoices[0]?.notes || "RICE-25"]) {
      expect(traceJson).not.toContain(words);
    }
  });
});

describe("the trace page", () => {
  it("shows every span with its request id, and escapes what it shows", async () => {
    const { callModel } = fakeModel(
      fails("busy"),
      reply("tool_calls", null, [verdict("IRM-1187")]),
      { ...reply("stop", "Done."), requestId: "<script>x" },
    );
    const page = tracePage((await run(karachi, callModel)).traceJson, "a.json");
    // The run, the program's own lookups, three model calls and one tool call.
    expect(page.match(/<tr class=/g)).toHaveLength(6);
    for (const words of ["req-busy", "req-tool_calls", "record_verdicts (worker)", "own lookups (connector)", "finished", "failed"]) expect(page).toContain(words);
    expect(page).not.toContain("<script>");
  });
});

describe("sorting a failure", () => {
  it.each([
    [429, '{"errors":[{"message":"You have used up your daily free allocation of 10,000 neurons.","code":3036}]}', "daily_allowance_used", false],
    [429, '{"errors":[{"message":"Capacity temporarily exceeded, please try again.","code":3040}]}', "busy", true],
    [408, "", "timeout", true],
    [500, "", "server_error", true],
    [503, "", "server_error", true],
    [400, '{"errors":[{"code":5007}]}', "our_request", false],
    [401, "", "our_request", false],
    [404, "", "our_request", false],
  ] as const)("HTTP %i %s is %s", (status, body, kind, retryable) => {
    expect(kindOfStatus(status, body)).toBe(kind);
    expect(new ModelCallError(kind, "").retryable).toBe(retryable);
  });

  const request: ModelRequest = { messages: [], tools: [], maxReplyTokens: 100, timeoutMs: 50 };
  const model = (fetch: typeof globalThis.fetch) => workersAi({ accountId: "account", apiToken: "not-a-real-token", fetch })(request);

  it("reads Cloudflare's own code through the SDK, once, with the request id", async () => {
    let calls = 0;
    const answer = async () => {
      calls++;
      return new Response('{"errors":[{"message":"used up","code":3036}]}', { status: 429, headers: { "cf-ray": "ray-1", "content-type": "application/json" } });
    };
    await expect(model(answer)).rejects.toMatchObject({ kind: "daily_allowance_used", requestId: "ray-1" });
    // The SDK's own retries are off.
    expect(calls).toBe(1);
  });

  it("calls a reply that never comes a timeout, and a broken line a connection failure", async () => {
    const never = (_: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    await expect(model(never)).rejects.toMatchObject({ kind: "timeout" });
    await expect(model(async () => Promise.reject(new TypeError("fetch failed")))).rejects.toMatchObject({ kind: "connection" });
  });
});
