// The learner's design call in NOTES.md: what a triage must hold before a person sees it, and what happens when it doesn't.
import { describe, expect, it } from "vitest";
import { checkVerdict, handOver } from "../src/acceptance.ts";
import type { Engine } from "../src/engine.ts";
import { formatJob, triageCompany } from "../src/triage.ts";
import type { Said, TriageLine, Verdict } from "../src/verdicts.ts";
import { connectorFor, ENGINES, loadSeed, newLedger, nobodyThere, reply, run, verdict } from "./fakes.ts";

const karachi = loadSeed("karachi-foods");
const bill = karachi.invoices[0]!;
const said = (value: Verdict, note?: string): Said => ({ verdict: value, note, conflict: false });
const agrees = "80 RICE-25 at 7,200, total 576,000: bill, order and delivery agree";
const wrongPrice = { why: "A is billed at 11 and was ordered at 10", isMismatch: true };
const noReceipt = { why: "there is no goods receipt yet", isMismatch: false };

describe("checking one verdict", () => {
  it.each([
    ["a match that agrees", said("match"), undefined, agrees],
    ["a mismatch the program finds too", said("mismatch"), wrongPrice, wrongPrice.why],
    ["a bill with no receipt, sent to a person", said("needs a person"), noReceipt, noReceipt.why],
    ["a mismatch the worker wasn't sure of", said("needs a person"), wrongPrice, wrongPrice.why],
    ["something only the worker saw", said("needs a person", "looks like a credit note"), undefined, "in the worker's words: looks like a credit note"],
  ])("lets %s through, with a reason the program can stand behind", (_, what, finding, reason) => {
    expect(checkVerdict(bill, what, finding, "")).toEqual({ invoiceNumber: "IRM-1187", verdict: what.verdict, reason, reached: true, heldBack: false });
  });

  it.each([
    ["a match with a wrong price", said("match"), wrongPrice, `the worker said match, but ${wrongPrice.why}`],
    ["a mismatch on a good bill", said("mismatch"), undefined, `the worker said mismatch, but ${agrees}`],
    ["a mismatch on goods that may still be on the way", said("mismatch"), noReceipt, `the worker said mismatch, but ${noReceipt.why}`],
    ["a needs a person with no reason", said("needs a person"), undefined, "the worker said needs a person, and gave no reason"],
    ["an empty note", said("needs a person", ""), undefined, "the worker said needs a person, and gave no reason"],
  ])("holds back %s", (_, what, finding, reason) => {
    expect(checkVerdict(bill, what, finding, "")).toEqual({ invoiceNumber: "IRM-1187", verdict: "needs a person", reason, reached: true, heldBack: true });
  });

  it.each(["billed 999", "۹۹۹ short", "two thirds: ⅔"])("doesn't show the worker's own figures: %s", (note) => {
    const line = checkVerdict(bill, said("needs a person", note), undefined, "");
    expect(line).toMatchObject({ verdict: "needs a person", heldBack: true });
    expect(line.reason).not.toContain(note);
  });

  it("holds back a bill with no verdict, or with two", () => {
    expect(checkVerdict(bill, undefined, undefined, "the run's time was used up")).toMatchObject({ reason: "not checked: the run's time was used up", reached: false, heldBack: true });
    expect(checkVerdict(bill, { ...said("mismatch"), conflict: true }, wrongPrice, "")).toEqual({ invoiceNumber: "IRM-1187", verdict: "needs a person", reason: `the worker gave two different verdicts. The program finds: ${wrongPrice.why}`, reached: false, heldBack: true });
  });
});

describe("the last check, over the whole list", () => {
  const open = ["A", "B", "C", "D"].map((invoiceNumber) => ({ invoiceNumber }));
  const line = (invoiceNumber: string, heldBack = false): [string, TriageLine] => [invoiceNumber, { invoiceNumber, verdict: heldBack ? "needs a person" : "match", reason: "ok", reached: true, heldBack }];
  const check = (...lines: [string, TriageLine][]) => handOver(open, (one) => one.invoiceNumber, lines);
  const short = (lines: TriageLine[]) => lines.map((one) => `${one.invoiceNumber} ${one.heldBack ? one.reason : one.verdict}`);

  it("refuses a triage that skips an open bill, and says so: that bill goes to a person", () => {
    expect(short(check(line("A"), line("B"), line("D")).lines)).toEqual(["C not checked: the triage skipped it", "A match", "B match", "D match"]);
  });

  it("refuses a triage that lists a bill twice, and says so: neither of the two verdicts is used", () => {
    expect(short(check(line("A"), line("B"), line("C"), line("B"), line("D")).lines)).toEqual(["B not checked: the triage listed it 2 times", "A match", "C match", "D match"]);
  });

  it("leaves out a line for a bill that isn't open", () => {
    expect(short(check(...["A", "B", "C", "D", "E"].map((number) => line(number))).lines)).toEqual(["A match", "B match", "C match", "D match"]);
  });

  it("puts what was held back at the top, for the person who starts in the morning", () => {
    expect(short(check(line("A"), line("B"), line("C", true), line("D")).lines)).toEqual(["C ok", "A match", "B match", "D match"]);
  });

  it("warns when more than half were held back, and still hands over the others", () => {
    expect(check(line("A", true), line("B", true), line("C"), line("D")).warning).toBeUndefined();
    const { warning, lines } = check(line("A", true), line("B", true), line("C", true), line("D"));
    expect(warning).toContain("3 of 4 bills were held back");
    expect(short(lines).at(-1)).toBe("D match");
    expect(handOver([], () => "", [])).toEqual({ lines: [] });
  });
});

describe.concurrent.each(ENGINES)("the acceptance check in a job, on %s", (_, fakeModel) => {
  const job = (engine: Engine) => triageCompany({ company: karachi.company, connector: connectorFor(karachi), trigger: "a test", engine, ledger: newLedger(), ...nobodyThere() });
  // My rule's own answers for Karachi Foods.
  const right: Record<string, Verdict> = { "POT-3301": "mismatch", "IRM-1203": "mismatch", "CP-0779": "mismatch", "MSD-5533": "mismatch", "POT-3340": "needs a person", "WAPSI-41": "needs a person" };
  const answers = (change: Record<string, Verdict | undefined> = {}) =>
    karachi.invoices.filter((one) => one.invoiceNumber !== "MSD-5547").flatMap(({ invoiceNumber }) => {
      const value = invoiceNumber in change ? change[invoiceNumber] : (right[invoiceNumber] ?? "match");
      return value ? [verdict(invoiceNumber, value)] : [];
    });

  it("passes a right triage, every bill once, with nobody's figures but the program's", async () => {
    const { engine } = fakeModel(reply("tool_use", null, answers()), reply("end_turn", "Done."));
    const result = await job(engine);
    expect(result.warning).toBeUndefined();
    expect(result.lines.map((one) => one.invoiceNumber)).toEqual(karachi.invoices.map((one) => one.invoiceNumber));
    expect(result.lines.some((one) => one.heldBack)).toBe(false);
    expect(result.lines.find((one) => one.invoiceNumber === "IRM-1203")?.reason).toContain("120 of RICE-25 are billed and 104 were received");
    expect(formatJob(result)).toContain("Acceptance check: 15 open bills, each listed once. 15 passed, 0 held back.");
  });

  it("holds back only the bills with a problem: one skipped, one wrong mismatch, one wrong match", async () => {
    const { engine } = fakeModel(reply("tool_use", null, answers({ "CP-0764": undefined, "SSH-219": "mismatch", "POT-3301": "match" })), reply("end_turn", "Done."));
    const result = await job(engine);
    expect(result.lines).toHaveLength(15);
    expect(result.lines.filter((one) => one.heldBack).map((one) => one.invoiceNumber)).toEqual(["POT-3301", "CP-0764", "SSH-219"]);
    expect(result.lines.filter((one) => !one.heldBack)).toHaveLength(12);
    expect(result.warning).toBeUndefined();
    const text = formatJob(result);
    expect(text.indexOf("SSH-219")).toBeLessThan(text.indexOf("PASSED THE CHECK"));
    expect(text.indexOf("PASSED THE CHECK")).toBeLessThan(text.indexOf("IRM-1187"));
  });

  it("hands over what passed with a warning when most were held back", async () => {
    const { engine } = fakeModel(reply("tool_use", null, [verdict("IRM-1187"), verdict("SSH-219")]), reply("end_turn", "Done."));
    const result = await job(engine);
    // The third is the duplicate, which the program settled by itself.
    expect(result.lines.filter((one) => !one.heldBack).map((one) => one.invoiceNumber)).toEqual(["IRM-1187", "SSH-219", "MSD-5547"]);
    expect(formatJob(result)).toMatch(/WARNING: 12 of 15 bills were held back[\s\S]*HELD BACK[\s\S]*PASSED THE CHECK/);
  });

  it("counts a verdict that was sent twice once, and says how many were held back in the trace", async () => {
    const { engine } = fakeModel(reply("tool_use", null, [verdict("IRM-1187")]), reply("tool_use", null, [["again", ...verdict("IRM-1187").slice(1)] as ReturnType<typeof verdict>]), reply("end_turn", "Done."));
    const result = await run(karachi, engine);
    expect(result.lines.filter((one) => one.invoiceNumber === "IRM-1187")).toMatchObject([{ verdict: "match", heldBack: false }]);
    expect(result.traceJson).toContain('"lsiw.held_back","value":{"intValue":14}');
  });
});
