import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sdkEnvironment } from "../src/agent.ts";
import { CONNECTOR_TOOLS } from "../src/connector.ts";
import { RETRY } from "../src/limits.ts";
import { runRecord } from "../src/run.ts";
import { onSdk } from "../src/tools.ts";
import { fails, onTheSdk, fakeServer, loadSeed, reply, run, textOf, toolResults, verdict, type Call } from "./fakes.ts";

const karachi = loadSeed("karachi-foods");
const lookUp = () => reply("tool_use", null, [["call-a", "list_open_invoices", {}]]);
const done = () => reply("end_turn", "Done.");
afterEach(() => vi.unstubAllEnvs());

describe.concurrent("what the SDK is given", () => {
  it("offers the model this worker's six tools and none of its own", async () => {
    const { engine, sent } = onTheSdk(done());
    await run(karachi, engine);
    expect(sent[0]?.tools?.map((tool) => tool.name).sort()).toEqual([...CONNECTOR_TOOLS, "record_verdicts", "propose_ready_to_pay"].map(onSdk).sort());
  });

  it.each(["Bash", "Read", "Write", "WebFetch", "Agent", "mcp__other__pay"])("refuses %s when the model asks for it all the same", async (name) => {
    const { engine, sent } = onTheSdk(reply("tool_use", null, [["call-a", `=${name}`, { command: "echo hello" }]]), done());
    const result = await run(karachi, engine);
    expect(toolResults(sent[1])).toMatchObject([{ tool_use_id: "call-a", is_error: true }]);
    // The model wrote the name, so the record doesn't repeat it.
    expect(result.toolCalls).toEqual([{ name: "unknown_tool", inputSummary: "refused", isError: true, ranOn: "worker" }]);
    expect(result.stopReason).toBe("finished");
  });

  it("sends the program's own prompt, the reply limit and the named model", async () => {
    const { engine, sent } = onTheSdk(done());
    await run(karachi, engine);
    expect(sent[0]).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 8000 });
    expect(textOf(sent[0]?.system)).toContain("You check supplier invoices");
  });

  it("gives the SDK's process none of my other keys", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "a-key-that-costs-money");
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://somewhere.example");
    vi.stubEnv("WORKERS_AI_API_TOKEN", "another-secret");
    const environment = sdkEnvironment({ CLAUDE_CODE_OAUTH_TOKEN: "the-plan" }, "folder", RETRY);
    expect(environment).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: "the-plan", CLAUDE_CONFIG_DIR: "folder", CLAUDE_CODE_MAX_RETRIES: "2" });
    expect(Object.keys(environment).filter((name) => /key|token|url|secret/i.test(name) && !name.startsWith("CLAUDE_CODE_"))).toEqual([]);
    expect(JSON.stringify(environment)).not.toMatch(/costs-money|somewhere|another-secret/);
  });

  it("leaves no conversation on the disk", async () => {
    const folder = () => join(tmpdir(), /ap-desk-\w{6}/.exec(JSON.stringify(sent[0]))?.[0] ?? "the prompt names no folder");
    let duringTheRun = false;
    const { engine, sent } = onTheSdk(() => {
      duringTheRun = existsSync(folder());
      return done();
    });
    expect((await run(karachi, engine)).sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect([duringTheRun, existsSync(folder())]).toEqual([true, false]);
  });
});

describe.concurrent("the tools on the SDK", () => {
  it("sends back exactly one result per tool call, matched by id", async () => {
    const { engine, sent } = onTheSdk(
      reply("tool_use", null, [
        ["call-a", "get_purchase_order", { po_number: "KF-2001" }],
        ["call-b", "get_purchase_order", { po_number: "KF-2002" }],
        ["call-c", "get_goods_receipt", { po_number: "KF-2001" }],
      ]),
      done(),
    );
    await run(karachi, engine);
    const results = new Map(toolResults(sent[1]).map((result) => [result.tool_use_id, textOf(result.content)]));
    expect(results.size).toBe(3);
    // Each id carries its own answer, not a neighbour's.
    expect(results.get("call-a")).toContain("RICE-25");
    expect(results.get("call-b")).toContain("OIL-5");
    expect(results.get("call-c")).toContain("GR-501");
  });

  it("looks up at most five records at the same time", async () => {
    const { server } = fakeServer(karachi);
    let now = 0;
    let most = 0;
    const slow = { ...server, call: async (...args: Parameters<typeof server.call>) => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 40));
      now--;
      return server.call(...args);
    } };
    const calls = karachi.invoices.slice(0, 12).map((invoice, i): Call => [`call-${i}`, "get_invoice", { invoice_number: invoice.invoiceNumber }]);
    const { engine } = onTheSdk(reply("tool_use", null, calls), done());
    const result = await run(karachi, engine, { server: slow });
    expect(result.toolCalls).toHaveLength(12);
    expect(most).toBe(5);
  });

  it.each([
    ["an order that doesn't exist", "get_purchase_order", { po_number: "KF-9999" }],
    ["another company's order", "get_purchase_order", { po_number: "LT-7001" }],
    ["arguments that are not JSON", "get_purchase_order", "{oops"],
    ["an argument the tool doesn't have", "list_open_invoices", { company: "lahore-traders" }],
    ["a tool that doesn't exist", "pay_invoice", {}],
    ["a verdict that isn't one of the three", "record_verdicts", { verdicts: [{ invoice_number: "IRM-1187", verdict: "pay it" }] }],
    ["a verdict on another company's invoice", "record_verdicts", { verdicts: [{ invoice_number: "RFM-8801", verdict: "match" }] }],
  ])("answers %s with an error, and goes on", async (_, name, args) => {
    const { engine, sent } = onTheSdk(reply("tool_use", null, [["call-a", name, args]]), done());
    const result = await run(karachi, engine);
    expect(toolResults(sent[1])).toMatchObject([{ tool_use_id: "call-a", is_error: true }]);
    expect(result.toolCalls).toMatchObject([{ isError: true }]);
    expect(result.stopReason).toBe("finished");
  });
});

describe.concurrent("why a run on the SDK stops", () => {
  it("finished: the model is done", async () => {
    const { engine, sent } = onTheSdk(reply("tool_use", null, [verdict("IRM-1187")]), done());
    const result = await run(karachi, engine);
    expect(result).toMatchObject({ stopReason: "finished", answer: "Done." });
    expect(result.attempts.map((a) => [a.turn, a.requestId, a.outcome])).toEqual([[1, "req_1", "tool_use"], [2, "req_2", "end_turn"]]);
    expect(sent).toHaveLength(2);
  });

  it("turn_limit: ten replies, and no eleventh call", async () => {
    const { engine, sent } = onTheSdk(...Array.from({ length: 11 }, lookUp));
    // Cheap turns, so that only the turn limit can stop it.
    const result = await run(karachi, engine, { limits: { dollars: 1 } });
    expect(result.stopReason).toBe("turn_limit");
    expect(sent).toHaveLength(10);
    expect(result.attempts).toHaveLength(10);
  });

  it("cost_cap: no call after the reply that goes over the limit, and its verdicts are kept", async () => {
    // 12,000 output tokens cost $0.006, and the limit is $0.005.
    const { engine, sent } = onTheSdk(reply("tool_use", null, [verdict("IRM-1187")], { input: 1000, output: 12_000 }), done());
    const result = await run(karachi, engine);
    expect(result.stopReason).toBe("cost_cap");
    expect(result.dollars).toBeCloseTo(0.0061, 4);
    expect(sent).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ invoiceNumber: "IRM-1187", verdict: "match", reached: true });
  });

  it("time_limit: stops in the middle of a slow reply, and still knows the cost", async () => {
    const { engine, sent } = onTheSdk(reply("tool_use", null, [verdict("IRM-1187")]), { ...done(), afterMs: 30_000 });
    const startedAt = Date.now();
    const result = await run(karachi, engine, { limits: { milliseconds: 3000 } });
    expect(result).toMatchObject({ stopReason: "time_limit", detail: "the run's time was used up" });
    expect(Date.now() - startedAt).toBeLessThan(9000);
    expect(sent).toHaveLength(2);
    expect(result.dollars).toBeCloseTo(0.00015, 5);
    expect(result.lines[0]).toMatchObject({ invoiceNumber: "IRM-1187", reached: true });
  });

  it("model_declined: the SDK asks once more by itself, and then the run ends", async () => {
    const { engine, sent } = onTheSdk(...Array.from({ length: 4 }, () => reply("refusal", "I can't help with that.")));
    const result = await run(karachi, engine);
    expect(result).toMatchObject({ stopReason: "model_declined", answer: "" });
    expect(sent).toHaveLength(2);
    expect(result.attempts.map((a) => a.outcome)).toEqual(["refusal", "refusal"]);
  });

  it("failed: a reply cut off at the token limit, after the SDK let the model go on three times", async () => {
    const { engine, sent } = onTheSdk(...Array.from({ length: 6 }, () => reply("max_tokens", "half an")));
    const result = await run(karachi, engine);
    expect(result).toMatchObject({ stopReason: "failed", answer: "", detail: expect.stringContaining("8000") });
    expect(sent).toHaveLength(4);
    expect(result.attempts).toHaveLength(4);
  });

  it("failed: a stop reason this worker doesn't know", async () => {
    const { engine } = onTheSdk(reply("something_new", "half an answer"));
    expect(await run(karachi, engine)).toMatchObject({ stopReason: "failed", answer: "", detail: "unexpected stop: something_new" });
  });

  it("throws a fault of this program's own, instead of showing it to the model and going on", async () => {
    const { server } = fakeServer(karachi);
    let modelStarted = false;
    const faulty = { ...server, call: async (...args: Parameters<typeof server.call>) => {
      if (modelStarted) return undefined as never;
      return server.call(...args);
    } };
    const { engine, sent } = onTheSdk(() => {
      modelStarted = true;
      return lookUp();
    }, done());
    await expect(run(karachi, engine, { server: faulty })).rejects.toThrow(TypeError);
    expect(sent).toHaveLength(1);
  });
});

describe.concurrent("retries of a failed model call", () => {
  it("succeeds on the third attempt", async () => {
    const { engine, sent } = onTheSdk(fails(529, "overloaded_error"), fails(500), done());
    const result = await run(karachi, engine);
    expect(result.stopReason).toBe("finished");
    expect(sent).toHaveLength(3);
    expect(result.attempts.map((a) => [a.turn, a.attempt, a.outcome, a.failed])).toEqual([[1, 1, "overloaded", true], [1, 2, "server_error", true], [1, 3, "end_turn", false]]);
  });

  it("gives up after the third attempt", async () => {
    const { engine, sent } = onTheSdk(...Array.from({ length: 5 }, () => fails(529, "overloaded_error")));
    const result = await run(karachi, engine);
    expect(result.stopReason).toBe("failed");
    expect(result.detail).toContain("529");
    expect(result.attempts.map((a) => a.failed)).toEqual([true, true, true]);
    expect(result.dollars).toBe(0);
    expect(sent).toHaveLength(3);
  });

  it("says so when the sign-in is refused", async () => {
    const { engine, sent } = onTheSdk(...Array.from({ length: 5 }, () => fails(401, "authentication_error")));
    const result = await run(karachi, engine);
    expect(result).toMatchObject({ stopReason: "failed", detail: expect.stringContaining("Failed to authenticate"), dollars: 0 });
    expect(result.attempts.at(-1)).toMatchObject({ outcome: "authentication_failed", failed: true });
    expect(sent.length).toBeLessThanOrEqual(3);
  });
});

describe.concurrent("what a run hands back", () => {
  it("keeps the verdicts it reached and sends every other invoice to a person", async () => {
    const { engine } = onTheSdk(reply("tool_use", null, [["v", "record_verdicts", { verdicts: [{ invoice_number: "IRM-1187", verdict: "match" }, { invoice_number: "POT-3301", verdict: "mismatch" }] }]], { input: 1000, output: 12_000 }));
    const { lines, stopReason } = await run(karachi, engine);
    expect(stopReason).toBe("cost_cap");
    expect(lines).toHaveLength(15);
    expect(lines.filter((line) => line.reached).map((line) => [line.invoiceNumber, line.verdict])).toEqual([["IRM-1187", "match"], ["POT-3301", "mismatch"]]);
    const rest = lines.filter((line) => !line.reached);
    expect(rest.every((line) => line.verdict === "needs a person" && line.reason === "not checked: the run's money was used up")).toBe(true);
  });

  it("sends an invoice to a person when the worker gives it two different verdicts", async () => {
    const { engine } = onTheSdk(reply("tool_use", null, [verdict("IRM-1187"), ["again", "record_verdicts", { verdicts: [{ invoice_number: "IRM-1187", verdict: "mismatch" }] }]]), done());
    expect((await run(karachi, engine)).lines[0]).toMatchObject({ invoiceNumber: "IRM-1187", verdict: "needs a person", reached: false });
  });

  it("writes a record with the stop reason, the session, the cost and every request id", async () => {
    const { engine } = onTheSdk(reply("tool_use", null, [verdict("IRM-1187")]), done());
    const result = await run(karachi, engine);
    const record = runRecord(result);
    for (const words of ["`finished`", "after 2 of at most 10 turns", "karachi-foods", "$0.00030", "req_1", "req_2", result.sessionId!, "| `record_verdicts` | worker | 1 | 0 |", "1 of 15"]) expect(record).toContain(words);
  });
});
