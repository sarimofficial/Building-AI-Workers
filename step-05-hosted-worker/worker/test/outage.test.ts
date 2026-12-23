// ARCHITECTURE.md, rule 4: when the connector is down the run stops. Verdicts already reached stay,
// every other invoice goes to a person, and no old copy of the records is used.
import { describe, expect, it } from "vitest";
import type { Engine } from "../src/engine.ts";
import { ConnectorError, Connector, type ConnectorFailure, type ConnectorTool } from "../src/connector.ts";
import { RETRY } from "../src/limits.ts";
import { triageCompany } from "../src/triage.ts";
import { ENGINES, fakeClock, fakeServer, loadSeed, newLedger, nobodyThere, reply, run, verdict, type Seed } from "./fakes.ts";

const karachi = loadSeed("karachi-foods");
const broken = (kind: ConnectorFailure = "unreachable") => new ConnectorError(kind, `pretend ${kind}`);
type Before = (name: ConnectorTool, args: Record<string, unknown>, callNumber: number) => void;

function job(engine: Engine, before: Before, seed: Seed = karachi) {
  const clock = fakeClock();
  const { server, asked } = fakeServer(seed, before);
  const connector = new Connector(server, { retry: RETRY, sleep: clock.sleep });
  return { clock, asked, result: triageCompany({ company: seed.company, connector, trigger: "a test", engine, ledger: newLedger(), ...nobodyThere() }) };
}
// Many invoices, each for its own order, so that they fill several batches.
const many = (count: number): Seed => ({
  ...karachi,
  invoices: Array.from({ length: count }, (_, i) => ({ invoiceNumber: `I-${i}`, poNumber: `PO-${i}`, supplierId: "S-1", invoiceDate: "2026-12-01", lines: [], total: i, notes: "" })),
});

describe.concurrent.each(ENGINES)("when the connector is down, on %s", (_, fakeModel) => {
  it("before anything was read: says so, checks nothing, and never calls the model", async () => {
    const { engine, sent } = fakeModel();
    const { result, clock } = job(engine, () => {
      throw broken();
    });
    expect(await result).toEqual({ runs: [], lines: [], listCutShort: "pretend unreachable (tried 3 times)" });
    expect(clock.waits).toEqual([1000, 2000]);
    expect(sent).toHaveLength(0);
  });

  it("after the first page of the list: the invoices it named go to a person, and the answer says there can be more", async () => {
    const { engine, sent } = fakeModel();
    const { result } = job(engine, (_, args) => {
      if (args.cursor) throw broken();
    }, many(70));
    const { lines, listCutShort } = await result;
    expect(lines).toHaveLength(50);
    expect(lines.every((line) => line.verdict === "needs a person" && !line.reached)).toBe(true);
    expect(listCutShort).toBeDefined();
    expect(sent).toHaveLength(0);
  });

  it("with one bill unread: no bill is called a match, because it could be a duplicate of that one", async () => {
    const { engine, sent } = fakeModel();
    const { result } = job(engine, (_, args) => {
      if (args.invoice_number === "MSD-5510") throw broken();
    });
    expect((await result).lines.map((line) => line.verdict)).toEqual(Array(15).fill("needs a person"));
    expect(sent).toHaveLength(0);
  });

  it("in the middle of a run: the verdicts so far stay, and are still checked", async () => {
    let down = false;
    const { engine, sent } = fakeModel(
      () => {
        // From here on the connector is gone.
        down = true;
        return reply("tool_use", null, [verdict("IRM-1187"), verdict("POT-3301", "match")]);
      },
      reply("tool_use", null, [["call-a", "get_invoice", { invoice_number: "CP-0764" }], verdict("SSH-219")]),
    );
    const { result } = job(engine, () => {
      if (down) throw broken();
    });
    const { runs, lines } = await result;
    expect(runs[0]).toMatchObject({ stopReason: "connector_down", detail: "pretend unreachable (tried 3 times)" });
    expect(sent).toHaveLength(2);
    const of = (number: string) => lines.find((line) => line.invoiceNumber === number);
    expect(of("IRM-1187")).toMatchObject({ verdict: "match", reached: true });
    // The program read this order before the model started, so it still catches the wrong price.
    expect(of("POT-3301")).toMatchObject({ verdict: "needs a person", reason: expect.stringContaining("the worker said match, but") });
    // In the same reply as the call that failed.
    expect(of("SSH-219")).toMatchObject({ verdict: "match", reached: true });
    expect(of("CP-0764")).toMatchObject({ verdict: "needs a person", reason: "not checked: pretend unreachable (tried 3 times)", reached: false });
    expect(lines).toHaveLength(15);
  });

  it("in one batch: the next batches make no call at all, and still get a line for every invoice", async () => {
    const seed = many(40);
    const { engine, sent } = fakeModel();
    const { result, asked } = job(engine, (name) => {
      if (name === "get_purchase_order") throw broken();
    }, seed);
    const { runs, lines } = await result;
    expect(runs.map((one) => one.stopReason)).toEqual(["connector_down"]);
    expect(runs[0]?.traceJson).toContain("connector_unreachable");
    expect(lines).toHaveLength(40);
    expect(lines.every((line) => line.reason === "not checked: pretend unreachable (tried 3 times)")).toBe(true);
    expect(sent).toHaveLength(0);
    // Five calls at a time, three tries each, and then nobody waits for it any more.
    expect(asked.filter((call) => call.name === "get_purchase_order").length).toBeLessThanOrEqual(15);
  });

  it("for a moment: the call is tried again and the run goes on", async () => {
    const { engine } = fakeModel(reply("tool_use", null, [["call-a", "get_invoice", { invoice_number: "IRM-1187" }], verdict("IRM-1187")]), reply("end_turn", "Done."));
    const { result, clock } = job(engine, (_, __, callNumber) => {
      if (callNumber === 1 || callNumber === 2) throw broken();
    });
    const { runs, lines } = await result;
    expect(clock.waits).toEqual([1000, 2000]);
    expect(runs[0]?.stopReason).toBe("finished");
    expect(lines.find((line) => line.invoiceNumber === "IRM-1187")?.verdict).toBe("match");
  });

  it.each(["refused", "bad_answer"] as const)("%s: never tried again", async (kind) => {
    const { engine } = fakeModel();
    const { result, clock, asked } = job(engine, () => {
      throw broken(kind);
    });
    expect((await result).listCutShort).toBe(`pretend ${kind}`);
    expect(clock.waits).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  it("stops at the run's own time limit, not at the connector's", async () => {
    const clock = fakeClock();
    let started = false;
    const { server } = fakeServer(karachi, () => {
      if (!started) return;
      clock.pass(299_500);
      throw broken();
    });
    const { engine } = fakeModel(() => {
      started = true;
      return reply("tool_use", null, [["call-a", "get_invoice", { invoice_number: "IRM-1187" }]]);
    });
    expect(await run(karachi, engine, { clock, server })).toMatchObject({ stopReason: "time_limit", detail: "the run's time was used up" });
  });
});
