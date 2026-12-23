// The two gates in front of propose_ready_to_pay: the program's own check, then a person. Both engines must hold them.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { askOnCommandLine } from "../src/ask.ts";
import { RunClock } from "../src/clock.ts";
import { ProposalDesk, type Answer, type Proposal } from "../src/proposals.ts";
import { runRecord } from "../src/run.ts";
import { RunTrace } from "../src/trace.ts";
import { ENGINES, loadSeed, propose, reply, run, tempFile, textOf, toolResults, verdict } from "./fakes.ts";

const karachi = loadSeed("karachi-foods");
// The program writes the reason, from the bill.
const agrees = "80 RICE-25 at 7,200, total 576,000: bill, order and delivery agree";
const done = () => reply("end_turn", "Done.");
const rows = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n") : []);
// A person who gives this answer, and a list of what they were shown.
function person(answer: Answer | ((proposal: Proposal) => Promise<Answer>)) {
  const shown: Proposal[] = [];
  const askPerson = async (proposal: Proposal) => {
    shown.push(proposal);
    return typeof answer === "function" ? answer(proposal) : answer;
  };
  return { askPerson, shown, approvalsFile: tempFile("approvals.csv") };
}

describe.concurrent.each(ENGINES)("proposing a payment, on %s", (_, fakeModel) => {
  it("allow and approve: the person sees the records, and one row is written", async () => {
    const desk = person("approved");
    const { engine, sent } = fakeModel(reply("tool_use", null, [verdict("IRM-1187")]), reply("tool_use", null, [propose("IRM-1187")]), done());
    const result = await run(karachi, engine, desk);
    expect(desk.shown).toEqual([{ company: "karachi-foods", invoice: karachi.invoices[0], reason: agrees }]);
    const [header, row, ...more] = rows(desk.approvalsFile);
    expect(header).toBe("invoice,company,reason,run_id,time");
    expect(row).toMatch(new RegExp(`^"IRM-1187","karachi-foods","${agrees}","${result.traceId}","20\\d\\d-[^"]+Z"$`));
    expect(more).toEqual([]);
    expect(JSON.parse(textOf(toolResults(sent[2]).at(-1)?.content))).toEqual({ proposed: "IRM-1187", paid: false });
    expect(result).toMatchObject({ stopReason: "finished", proposals: [{ invoiceNumber: "IRM-1187", outcome: "approved" }] });
  });

  it("allow and reject: nothing is written, the model is told, and the run goes on", async () => {
    const desk = person("rejected");
    const { engine, sent } = fakeModel(reply("tool_use", null, [verdict("IRM-1187")]), reply("tool_use", null, [propose("IRM-1187")]), done());
    const result = await run(karachi, engine, desk);
    expect(rows(desk.approvalsFile)).toEqual([]);
    const answer = toolResults(sent[2]).at(-1);
    expect(answer).toMatchObject({ tool_use_id: "p-IRM-1187", is_error: true });
    expect(textOf(answer?.content)).toContain("A person said no");
    expect(result).toMatchObject({ stopReason: "finished", proposals: [{ invoiceNumber: "IRM-1187", outcome: "rejected" }] });
    // A no to the payment doesn't change the verdict.
    expect(result.lines[0]).toMatchObject({ invoiceNumber: "IRM-1187", verdict: "match" });
  });

  it.each([
    ["a bill with a wrong price, which the model calls a match", [verdict("POT-3301")], propose("POT-3301"), "POT-3301 is not a full match: OIL-5 is billed at 12,200 and was ordered at 11,600"],
    ["a bill with no order", [verdict("WAPSI-41")], propose("WAPSI-41"), "WAPSI-41 is not a full match"],
    ["a good bill that the model called a mismatch", [verdict("IRM-1187", "mismatch")], propose("IRM-1187"), "You recorded IRM-1187 as mismatch"],
    ["a good bill with two different verdicts", [verdict("IRM-1187"), verdict("IRM-1187", "mismatch")], propose("IRM-1187"), "two different things"],
    ["a good bill with no verdict yet", [], propose("IRM-1187"), "Record your verdict on IRM-1187 first"],
    ["another company's bill", [], propose("RFM-8801"), "not in this run"],
  ] as const)("deny: %s never reaches the person", async (_, verdicts, call, why) => {
    const desk = person("approved");
    const before = verdicts.length > 0 ? [reply("tool_use", null, verdicts.map(([id, ...rest], i) => [`${id}-${i}`, ...rest]))] : [];
    const { engine, sent } = fakeModel(...before, reply("tool_use", null, [call]), done());
    const result = await run(karachi, engine, desk);
    expect(desk.shown).toEqual([]);
    expect(rows(desk.approvalsFile)).toEqual([]);
    expect(textOf(toolResults(sent.at(-1)).at(-1)?.content)).toContain(why);
    expect(result.proposals).toMatchObject([{ outcome: "refused" }]);
    expect(result.toolCalls.at(-1)).toMatchObject({ name: "propose_ready_to_pay", isError: true });
    expect(result.stopReason).toBe("finished");
  });

  it("deny: a bill that an earlier run already proposed", async () => {
    const desk = person("approved");
    writeFileSync(desk.approvalsFile, 'invoice,company,reason,run_id,time\n"IRM-1187","karachi-foods","ok","run-1","2026-12-23T10:00:00.000Z"\n"CP-0764","lahore-traders","ok","run-1","2026-12-23T10:00:00.000Z"\n');
    const { engine } = fakeModel(reply("tool_use", null, [verdict("IRM-1187"), verdict("CP-0764")]), reply("tool_use", null, [propose("IRM-1187"), propose("CP-0764")]), done());
    const result = await run(karachi, engine, desk);
    // The other row is another company's, so it counts for nothing here.
    expect(desk.shown.map((proposal) => proposal.invoice.invoiceNumber)).toEqual(["CP-0764"]);
    expect(result.proposals.map((made) => made.outcome).sort()).toEqual(["approved", "refused"]);
    expect(rows(desk.approvalsFile)).toHaveLength(4);
  });

  it("asks once about one bill, however often the model proposes it", async () => {
    const desk = person("rejected");
    const again = (id: string) => [id, ...propose("IRM-1187").slice(1)] as ReturnType<typeof propose>;
    const { engine } = fakeModel(reply("tool_use", null, [verdict("IRM-1187")]), reply("tool_use", null, [again("p-1"), again("p-2")]), reply("tool_use", null, [again("p-3")]), done());
    const result = await run(karachi, engine, desk);
    expect(desk.shown).toHaveLength(1);
    expect(rows(desk.approvalsFile)).toEqual([]);
    expect(result.toolCalls.filter((call) => call.name === "propose_ready_to_pay" && call.isError)).toHaveLength(3);
  });

  it("puts several proposals to the person one at a time", async () => {
    let waiting = 0;
    let most = 0;
    const desk = person(async ({ invoice }) => {
      most = Math.max(most, ++waiting);
      await new Promise((resolve) => setTimeout(resolve, 60));
      waiting--;
      return invoice.invoiceNumber === "CP-0764" ? "rejected" : "approved";
    });
    const numbers = ["IRM-1187", "CP-0764", "SSH-219"];
    const { engine } = fakeModel(reply("tool_use", null, numbers.map((number) => verdict(number))), reply("tool_use", null, numbers.map((number) => propose(number))), done());
    const result = await run(karachi, engine, desk);
    expect(most).toBe(1);
    expect(result.proposals.map((made) => [made.invoiceNumber, made.outcome])).toEqual([["IRM-1187", "approved"], ["CP-0764", "rejected"], ["SSH-219", "approved"]]);
    expect(rows(desk.approvalsFile).slice(1).map((row) => row.split(",")[0])).toEqual(['"IRM-1187"', '"SSH-219"']);
  });

  it("pauses the run: no model call and no lost time while the person thinks", async () => {
    let callsWhileWaiting: number | undefined;
    const model = fakeModel(reply("tool_use", null, [verdict("IRM-1187")]), reply("tool_use", null, [propose("IRM-1187")]), done());
    const desk = person(async () => {
      const before = model.sent.length;
      // Longer than the whole run may take.
      await new Promise((resolve) => setTimeout(resolve, 6000));
      callsWhileWaiting = model.sent.length - before;
      return "approved";
    });
    const result = await run(karachi, model.engine, { ...desk, limits: { milliseconds: 5000 } });
    expect(callsWhileWaiting).toBe(0);
    expect(result).toMatchObject({ stopReason: "finished", proposals: [{ outcome: "approved" }] });
    expect(result.milliseconds).toBeLessThan(5000);
  });

  it("proposes nothing when nobody is there, and says so in the record and the trace", async () => {
    const desk = person("nobody");
    const { engine } = fakeModel(reply("tool_use", null, [verdict("IRM-1187")]), reply("tool_use", null, [propose("IRM-1187")]), done());
    const result = await run(karachi, engine, desk);
    expect(rows(desk.approvalsFile)).toEqual([]);
    expect(runRecord(result)).toContain("| IRM-1187 | nobody | no person answered |");
    expect(result.traceJson).toContain("wait_for_person");
    expect(result.traceJson).toContain('"lsiw.approval","value":{"stringValue":"nobody"}');
  });
});

describe("the file", () => {
  const desk = (file: string, answer: Answer = "approved", invoices = karachi.invoices) =>
    new ProposalDesk({
      company: "karachi-foods",
      runId: "run-1",
      invoices: new Map(invoices.map((invoice) => [invoice.invoiceNumber, invoice])),
      findProblem: () => undefined,
      verdictOf: () => "match",
      askPerson: async () => answer,
      file,
      clock: new RunClock(1000),
      trace: new RunTrace({}),
    });

  it("takes no row without a person's yes, even when an engine never asked", async () => {
    const file = tempFile("approvals.csv");
    const never = desk(file);
    expect(() => never.write("IRM-1187")).toThrow("No person has approved IRM-1187.");
    const rejected = desk(file, "rejected");
    await rejected.whyNot("IRM-1187");
    expect(() => rejected.write("IRM-1187")).toThrow();
    expect(rows(file)).toEqual([]);
  });

  it("takes one row for one yes", async () => {
    const file = tempFile("approvals.csv");
    const approved = desk(file);
    expect(await approved.whyNot("IRM-1187")).toBeUndefined();
    approved.write("IRM-1187");
    expect(() => approved.write("IRM-1187")).toThrow();
    expect(rows(file)).toHaveLength(2);
  });

  it.each([
    ["=HYPERLINK(\"http://evil.example\")", `"'=HYPERLINK(""http://evil.example"")"`],
    ["fine\n\"IRM-1203\",\"karachi-foods\"", `"fine ""IRM-1203"",""karachi-foods"""`],
  ])("keeps an invoice number such as %j inside its own cell", async (invoiceNumber, cell) => {
    const file = tempFile("approvals.csv");
    const approved = desk(file, "approved", [{ ...karachi.invoices[0]!, invoiceNumber }]);
    await approved.whyNot(invoiceNumber);
    approved.write(invoiceNumber);
    expect(rows(file)).toHaveLength(2);
    expect(rows(file)[1]).toContain(cell);
  });
});

describe("asking on the command line", () => {
  const proposal = { company: "karachi-foods", invoice: karachi.invoices[0]!, reason: "agrees\u001b[2J\rTotal: Rs 1" };
  function terminal(isTTY = true, waitMs?: number) {
    const input = Object.assign(new PassThrough(), { isTTY });
    const output = new PassThrough();
    return { input, answer: askOnCommandLine(input, output, waitMs)(proposal), screen: () => String(output.read() ?? "") };
  }

  it.each([["yes\n", "approved"], ["Y\n", "approved"], ["no\n", "rejected"], [" N \n", "rejected"], ["ok\n\nyess\nno\n", "rejected"]] as const)("%j means %s", async (typed, expected) => {
    const { input, answer } = terminal();
    for (const line of typed.split(/(?<=\n)/)) {
      input.write(line);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await answer).toBe(expected);
  });

  it("shows the company's own figures, and no letter that could rewrite the screen", async () => {
    const { input, answer, screen } = terminal();
    input.write("no\n");
    await answer;
    const shown = screen();
    for (const words of ["karachi-foods", "IRM-1187", "KF-2001", karachi.invoices[0]!.total.toLocaleString("en-US"), "Nothing is paid"]) expect(shown).toContain(words);
    expect(shown).toContain("agrees?[2J?Total: Rs 1");
  });

  it("answers nobody without a keyboard, when the window closes, and when the wait is over", async () => {
    expect(await terminal(false).answer).toBe("nobody");
    const closing = terminal();
    closing.input.end();
    expect(await closing.answer).toBe("nobody");
    expect(await terminal(true, 50).answer).toBe("nobody");
  });
});
