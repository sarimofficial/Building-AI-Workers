import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEvent } from "../../agent/src/events.ts";
import { longGolden, thirdOf } from "../src/long.ts";
import { longSection, measure, policiesNow, type SavedLong } from "../src/long-report.ts";
import { writeLong, writeRelease } from "../src/report-file.ts";
import { scoreAll } from "../src/score.ts";
import type { SessionRecord } from "../src/worker.ts";

const cases = longGolden();
const judged = cases.filter(({ expect }) => expect.reason !== "duplicate");
const third = (n: number) => new Set(cases.filter(({ id }) => thirdOf(id) === n).map(({ id }) => id));
const call = (input_tokens: number, output_tokens = 0, is_error = false, cost_usd = 0) => ({ seq: 1, at: "", type: "span.model_request_end", turn: 1, attempt: 1, started_at: "", request_id: null, outcome: "stop", is_error, model_usage: { input_tokens, output_tokens, cache_read_input_tokens: 0 }, cost_usd }) satisfies SessionEvent;
const start = { seq: 1, at: "", type: "span.model_request_start", turn: 1, attempt: 1, max_reply_tokens: 1 } satisfies SessionEvent;
const check = { seq: 1, at: "", type: "host.outer_check", round: 1, result: "again" } satisfies SessionEvent;
const list = (is_error: boolean) => ({ seq: 1, at: "", type: "agent.tool_result", tool_use_id: "c", name: "submit_triage", is_error, started_at: "" }) satisfies SessionEvent;

/** A run in which every answer is right, in groups of 15 as the host makes them. `wrongAtFirst`: said as a match in the first list. */
function runOf(more: Partial<SavedLong> = {}, wrongAtFirst: string[] = []): SavedLong {
  const groupOf = (id: string) => 1 + Math.floor(Math.max(judged.findIndex((one) => one.id === id), 0) / 15);
  const answers = cases.map(({ id, expect: { decision, reason, amount } }) => {
    const given = { said: decision, reason, problems: 0 };
    const isCopy = reason === "duplicate";
    return { caseId: id, trial: 1, decision, reason, amount, message: "", heldBack: false, first: isCopy ? null : wrongAtFirst.includes(id) ? { said: "match", reason: "agrees", problems: 1 } : given, last: isCopy ? null : given, session: `s${groupOf(id)}`, costUsd: 0 };
  });
  const session = (batch: number): SessionRecord => ({ id: `s${batch}`, company: "karachi-foods", trial: 1, batch, invoices: [], stop: "end_turn", turns: 3, handedBack: batch === 4 ? 1 : 0, lists: [], accepted: true, costUsd: 0.015, seconds: 1, events: [call(batch * 1000, 150), call(batch * 1000 + 500), call(0, 0, true)] });
  return { way: "A", isForced: false, key: "k", version: "v1", startedAt: "2026-12-28T10:00:00Z", broken: [], restarted: null, neurons: 0, modelCalls: 0, replayed: 0, scores: scoreAll(cases, [1], answers), sessions: [1, 2, 3, 4].map(session), ...more };
}

describe("the measures", () => {
  it("count 19 bills in each third, and share a group's tokens by its bills", () => {
    const run = runOf();
    const [first, second, last, all] = [third(1), third(2), third(3), new Set(cases.map(({ id }) => id))].map((ids) => measure(run, ids));
    expect([first, second, last, all].map((one) => one!.bills)).toEqual([19, 19, 19, 57]);
    // The first third has all 15 bills of group 1 and 4 of group 2.
    expect(first!.inputTokens).toBeCloseTo(2500 + (4500 * 4) / 15);
    expect(first!.dollars).toBeCloseTo(0.015 + (0.015 * 4) / 15);
    expect(first!.inputTokens + second!.inputTokens + last!.inputTokens).toBeCloseTo(all!.inputTokens);
    expect(all).toMatchObject({ inputTokens: 2500 + 4500 + 6500 + 8500, outputTokens: 600, highestTokens: 4500, middleTokens: 2500, firstRight: 57, finalRight: 57, wronglyPaid: 0, handedBack: 1 });
    expect([first!.handedBack, last!.handedBack]).toEqual([0, 1]);
  });

  it("tell a mistake in the first list from the line the clerk gets", () => {
    const wrong = cases.find(({ id, expect: e }) => thirdOf(id) === 3 && e.decision === "mismatch")!.id;
    expect(measure(runOf({}, [wrong]), third(3))).toMatchObject({ firstRight: 18, ownWork: 18, finalRight: 19 });
    expect(longSection(cases, [runOf({}, [wrong])])).toContain(`${wrong} (mismatch; the worker said: match`);
  });

  it("don't take a payment that was never proposed for a mistake in the first list", () => {
    const run = runOf();
    const paid = run.scores.find(({ expected }) => expected.amount > 0)!;
    Object.assign(paid, scoreAll(cases, [1], run.scores.map(({ answered }) => (answered.caseId === paid.answered.caseId ? { ...answered, amount: 0 } : answered))).find(({ answered }) => answered.caseId === paid.answered.caseId));
    Object.assign(run.sessions[1]!, { stop: "failed", events: [...run.sessions[1]!.events, { seq: 1, at: "", type: "session.status_idle", stop_reason: { type: "failed", message: "a reply was cut off at the token limit" } } satisfies SessionEvent] });
    expect(measure(run, new Set(cases.map(({ id }) => id)))).toMatchObject({ firstRight: 57, ownWork: 57, finalVerdict: 57, finalRight: 56, wronglyPaid: 0 });
    expect(longSection(cases, [run])).toContain("- **A:** group 2 (a reply was cut off at the token limit)");
    // Another session went on with the group and ended it.
    run.sessions.splice(2, 0, { ...run.sessions[1]!, id: "next", stop: "end_turn" });
    expect(longSection(cases, [run])).toContain("Groups that did not end by themselves:\n\n- **A:** none");
  });

  it("count the lists that the host refused before the one that is scored, and no list that was handed back after it", () => {
    const run = runOf();
    const all = new Set(cases.map(({ id }) => id));
    expect(measure(run, all).refusedBefore).toBe(0);
    // Two refused at once, then one that the program looked at and gave back, then one more refused and a right one.
    run.sessions[1]!.events.push(start, list(true), start, list(true), start, check, list(true), start, list(true), start, list(false));
    // Here the program had looked before there was any list.
    run.sessions[3]!.events.push(start, check, start, list(true), start, list(false));
    expect(measure(run, all).refusedBefore).toBe(3);
    // Group 2 has bills of the first two thirds.
    expect([third(1), third(2), third(3)].map((ids) => measure(run, ids).refusedBefore)).toEqual([2, 2, 1]);
    // The group was gone on with after its list. What comes then is not before it.
    run.sessions.push({ ...run.sessions[1]!, id: "next", events: [start, list(true)] });
    expect(measure(run, all).refusedBefore).toBe(3);
    expect(longSection(cases, [run])).toMatch(/\| A \| all \| 57 of 57 \| 3 \|/);
  });

  it("count the calls without an answer that the cost has and the tokens don't", () => {
    const run = runOf();
    const all = new Set(cases.map(({ id }) => id));
    const { inputTokens } = measure(run, all);
    run.sessions[0]!.events.push(call(0, 0, true, 0.004), call(0, 0, true));
    expect(measure(run, all)).toMatchObject({ unanswered: 1, inputTokens });
    expect(longSection(cases, [run])).toContain("Calls without an answer");
  });

  it("count what a session that was replaced used, too", () => {
    const run = runOf({ restarted: 3 });
    const all = new Set(cases.map(({ id }) => id));
    const before = measure(run, all).inputTokens;
    run.sessions.push({ ...run.sessions[2]!, id: "gone", events: [call(3000)] });
    expect(measure(run, all).inputTokens - before).toBeCloseTo(3000);
  });
});

describe("the section", () => {
  it("names what is missing, warns about two versions and a restart that didn't happen, and recommends nothing", () => {
    const text = longSection(cases, [runOf(), runOf({ way: "C", version: "v2" })]);
    expect(text).toContain("Not run yet: today, B.");
    expect(longSection(cases, [runOf({ isForced: true, restarted: 3 })])).toContain("Not run yet: today, A, B, C.");
    expect(text).toContain("different versions of the worker");
    expect(text).toContain("The restart did not happen");
    expect(text).toContain("What this can't prove");
    expect(text).not.toMatch(/\b(best|should (use|choose)|we recommend)\b/i);
  });
});

describe("what makes the ways unequal", () => {
  const all = [runOf({ way: "today" }), runOf()];

  it("names the limits of each, as the policies have them and not as somebody once wrote them down", () => {
    const now = policiesNow();
    const limits = structuredClone(now);
    Object.assign(limits.session, { budget_usd: 0.077, turns: 71, active_minutes: 72, invoices: 73 });
    Object.assign(limits.month_end!, { budget_usd: 0.088, turns: 81, active_minutes: 82, invoices: 83, job_budget_usd: 0.89 });
    const text = longSection(cases, all, undefined, limits);
    expect(text).toContain('The way "today" has those of an ordinary run: $0.077, 71 turns and 72 minutes of work for a group of at most 73 bills.');
    expect(text).toContain("A, B and C have the month-end's: $0.088, 81 turns and 82 minutes of work for a group of at most 83 bills, and $0.89 for the whole job.");
    expect(longSection(cases, all)).toContain(`$${now.session.budget_usd}, ${now.session.turns} turns and ${now.session.active_minutes} minutes`);
    expect(longSection(cases, all)).toContain(`$${now.month_end!.budget_usd}, ${now.month_end!.turns} turns and ${now.month_end!.active_minutes} minutes`);
  });

  it("says for each whether it was broken off and continued, and how many replies were replayed", () => {
    const lineOf = (run: SavedLong) => longSection(cases, [run]).split("\n").find((line) => line.startsWith("- **A"))!;
    expect(lineOf(runOf())).toContain("It was not broken off after its first reply, and no reply was replayed.");
    expect(lineOf(runOf({ replayed: 12 }))).toContain("It was broken off and continued with saved replies. 12 replies were replayed.");
    expect(lineOf(runOf({ replayed: 1, broken: ["group 2: no answer"] }))).toContain("Broken off and gone on: 1 (group 2: no answer). 1 reply was replayed.");
    // A second session can ask what the first one asked, and then nothing says that the run was broken off.
    expect(lineOf(runOf({ replayed: 2, restarted: 3, isForced: true }))).toContain("or its second session asked the same again. 2 replies were replayed.");
    expect(longSection(cases, all).match(/A run that was continued has more working time/g)).toHaveLength(1);
  });
});

describe("one file with two writers", () => {
  let file = "";
  let folder = "";
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lsiw-report-"));
    file = join(folder, "eval-report.md");
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const text = () => readFileSync(file, "utf8");

  it("neither takes the other's part away, in any order", () => {
    writeLong(file, "## Long 1");
    writeRelease(file, "# Eval report\n\nrelease 1\n");
    expect(text()).toContain("## Long 1");
    writeLong(file, "## Long 2");
    writeRelease(file, "# Eval report\n\nrelease 2\n");
    writeLong(file, "## Long 3");
    expect(text()).toContain("release 2");
    expect(text()).toContain("## Long 3");
    expect(text()).not.toMatch(/release 1|Long 1|Long 2|has not written/);
  });

  it("keeps a release report that was there before, and writes nothing over a file it can't read", () => {
    writeFileSync(file, "# Eval report\r\n\r\nold\r\n");
    writeLong(file, "## Long");
    expect(text()).toContain("old");
    const half = text().replace("<!-- eval:long writes to here -->", "");
    writeFileSync(file, half);
    expect(() => writeRelease(file, "new")).toThrow("nothing was written");
    expect(text()).toBe(half);
  });
});
