import { expect, test } from "vitest";
import { fingerprint, readInstructions } from "../../agent/cli/files.ts";
import { goldenCases } from "../src/cases.ts";
import { compare, comparisonPage, gradeOf, GRADES, saidOf } from "../src/compare.ts";
import type { Pass } from "../src/passes.ts";
import { scoreOne } from "../src/score.ts";
import { workerVersion } from "../src/version.ts";
import { answerTo, given } from "./answers.ts";

const all = goldenCases();
const find = (id: string) => all.find((one) => one.id === id)!;
type Change = Parameters<typeof answerTo>[1];
const answer = (id: string, change: Change = {}, trial = 1) => scoreOne(find(id), answerTo(find(id), { trial, ...change }));
// The worker gave no answer, so the program holds the bill for a person.
const SILENT: Change = { first: null, last: null, decision: "needs a person", reason: "held_back", amount: 0, heldBack: true };
const matchId = all.find(({ expect: e }) => e.decision === "match")!.id;
const mismatchId = all.find(({ expect: e }) => e.decision === "mismatch")!.id;
const personId = all.find(({ expect: e }) => e.reason === "no_receipt")!.id;
const twiceId = all.find(({ expect: e }) => e.reason === "duplicate")!.id;

test("grades what the worker did, not only what the clerk gets", () => {
  const grade = (id: string, change?: Change) => GRADES[gradeOf(answer(id, change))];
  expect(grade(matchId)).toBe("right");
  // The program settles a second copy alone. No instructions were at work, so no version gets blame or praise for it.
  expect(grade(twiceId, { first: null, last: null })).toBe("right");
  expect(grade(mismatchId, { worker: { reason: "total_wrong" === find(mismatchId).expect.reason ? "price_differs" : "total_wrong" } })).toContain("reason code or the evidence");
  expect(grade(matchId, { worker: { problems: 2 } })).toContain("reason code or the evidence");
  expect(grade(mismatchId, { worker: { said: "match", reason: "agrees" }, heldBack: true })).toContain("the program held or corrected");
  expect(grade(matchId, { decision: "needs a person", amount: 0, worker: { said: "needs a person" } })).toBe("wrong for the clerk");
  expect(grade(mismatchId, { decision: "match", amount: 500, worker: { said: "match" } })).toBe("a wrong payment was proposed");
});

test("gives no praise for a bill without an answer, or for what is right only after the program's feedback", () => {
  const grade = (id: string, change?: Change) => GRADES[gradeOf(answer(id, change))];
  // A person gets the bill, as my answer says. But only because the program holds back what nobody has checked.
  expect(grade(personId, SILENT)).toContain("the program held or corrected");
  expect(grade(matchId, SILENT)).toBe("wrong for the clerk");
  const wrong = { said: "match", reason: "agrees", problems: 1 };
  expect(grade(personId, { first: wrong })).toContain("the program held or corrected");
  expect(grade(personId, { first: null })).toContain("the program held or corrected");
  expect(grade(personId, { first: given(find(personId), { problems: 1 }) })).toContain("reason code or the evidence");
  expect(saidOf(answerTo(find(personId), { first: wrong }))).toBe("match, `agrees`, 1 to correct; after feedback needs a person, `no_receipt`");
  expect(saidOf(answerTo(find(personId), { first: null }))).toBe("nothing at first; after feedback needs a person, `no_receipt`");
  expect(saidOf(answerTo(find(personId)))).toBe("needs a person, `no_receipt`");
  expect(saidOf(answerTo(find(personId), SILENT))).toBe("no answer");
  expect(saidOf(answerTo(find(twiceId), { first: null, last: null }))).toBe("not asked");
});

test("says which cases got better and which got worse", () => {
  const cases = [find(matchId), find(mismatchId), find(personId)];
  const before = { scores: [answer(matchId), answer(mismatchId, { worker: { said: "match" }, heldBack: true }), answer(personId, { worker: { problems: 1 } })] };
  const after = { scores: [answer(matchId, { worker: { problems: 1 } }), answer(mismatchId), answer(personId, { worker: { problems: 3 } })] };
  const { better, worse, notRight, newWrongPayments } = compare(cases, before, after);
  expect([better, worse, notRight].map((list) => list.map(({ id }) => id))).toEqual([[mismatchId], [matchId], [personId]]);
  expect(newWrongPayments).toEqual([]);
  // Over several runs the whole counts: right twice of three is better than once.
  const runs = (...grades: boolean[]) => ({ scores: grades.map((ok, i) => answer(matchId, ok ? {} : { worker: { problems: 1 } }, i + 1)) });
  expect(compare([find(matchId)], runs(true, false, false), runs(false, true, true)).better).toHaveLength(1);
  expect(() => compare([find(matchId)], runs(true, true), runs(true))).toThrow("can't be compared");
});

test("one run more that goes wrong for the clerk makes a case worse, however well the others went", () => {
  const GRADE: Record<number, Change> = { 0: { decision: "match", amount: 500 }, 1: { decision: "needs a person" }, 3: { worker: { problems: 1 } }, 4: {} };
  const runs = (...grades: number[]) => ({ scores: grades.map((grade, i) => answer(mismatchId, GRADE[grade], i + 1)) });
  const verdict = (before: number[], after: number[]) => {
    const { better, worse, newWrongPayments } = compare([find(mismatchId)], runs(...before), runs(...after));
    return [better.length, worse.length, newWrongPayments.length];
  };
  // Added up it would be 15 before and 17 after.
  expect(verdict([3, 3, 3, 3, 3], [1, 4, 4, 4, 4])).toEqual([0, 1, 0]);
  expect(verdict([3, 3, 3], [1, 4, 4])).toEqual([0, 1, 0]);
  expect(verdict([1, 3, 3], [3, 3, 3])).toEqual([1, 0, 0]);
  expect(verdict([3, 3, 3], [3, 3, 4])).toEqual([1, 0, 0]);
  // A second wrong payment is a new one too.
  expect(verdict([0, 1, 1], [0, 0, 4])).toEqual([0, 1, 1]);
});

test("a new wrong payment stands at the top of the page, whatever else got better", () => {
  const call = { type: "span.model_request_end", model_usage: { input_tokens: 1_000_000, output_tokens: 0 } };
  const sessions = [{ turns: 1, handedBack: 0, accepted: true, events: [call, { type: "agent.message" }] }] as unknown as Pass["sessions"];
  const pass = (scores: Pass["scores"]): Pass => ({ key: "k", version: "v", instructions: "i", startedAt: "2026-12-26T05:00:00.000Z", seconds: 1, scores, sessions, broken: ["one that broke off"], neurons: 99_999, modelCalls: 2 });
  const cases = [find(matchId), find(mismatchId)];
  const page = comparisonPage(
    cases,
    { name: "a".repeat(12), from: "commit HEAD", pass: pass([answer(matchId, { first: null }), answer(mismatchId)]) },
    { name: "b".repeat(12), from: "the file", pass: pass([answer(matchId), answer(mismatchId, { decision: "match", amount: 500, worker: { said: "match", reason: "agrees" } })]) },
    { model: "a model" },
  );
  expect(page).toContain(`**1 better, 1 worse, 0 the same.** **The new version proposed a wrong payment in ${mismatchId}, so it can't be kept.**`);
  expect(page).toContain("| Wrongly proposed for payment | 0 | 1 |");
  // What a session used that broke off says nothing about the instructions.
  expect(page).toContain("| Model calls | 1 | 1 |");
  expect(page).toContain("| Neurons | 5500 | 5500 |");
  expect(page).toContain("| nothing at first; after feedback match, `agrees` | match, `agrees` |");
  expect(page).toContain("can be chance");
});

test("other instructions are another version of the worker, and the same ones are not", () => {
  const now = readInstructions();
  expect(workerVersion(now)).toBe(workerVersion());
  expect(workerVersion(`${now.replaceAll("\n", "\r\n")}\r\n`)).toBe(workerVersion());
  expect(workerVersion(`${now} Be quick.`)).not.toBe(workerVersion());
  expect(fingerprint(`${now} Be quick.`)).not.toBe(fingerprint(now));
});
