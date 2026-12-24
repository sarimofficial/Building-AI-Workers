import { expect, test } from "vitest";
import { fingerprint, readInstructions } from "../../agent/cli/files.ts";
import { goldenCases } from "../src/cases.ts";
import { compare, comparisonPage, gradeOf, GRADES } from "../src/compare.ts";
import type { Pass } from "../src/passes.ts";
import { type Answered, scoreOne } from "../src/score.ts";
import { workerVersion } from "../src/version.ts";

const all = goldenCases();
const find = (id: string) => all.find((one) => one.id === id)!;
const answer = (id: string, change: Partial<Answered> = {}, trial = 1) => {
  const { expect: e } = find(id);
  return scoreOne(find(id), { caseId: id, trial, decision: e.decision, reason: e.reason, amount: e.amount, message: "", heldBack: false, modelSaid: e.decision, modelReason: e.reason, problems: 0, session: "s", costUsd: 0, ...change });
};
const matchId = all.find(({ expect: e }) => e.decision === "match")!.id;
const mismatchId = all.find(({ expect: e }) => e.decision === "mismatch")!.id;
const personId = all.find(({ expect: e }) => e.reason === "no_receipt")!.id;
const twiceId = all.find(({ expect: e }) => e.reason === "duplicate")!.id;

test("grades what the worker did, not only what the clerk gets", () => {
  const grade = (id: string, change?: Partial<Answered>) => GRADES[gradeOf(answer(id, change))];
  expect(grade(matchId)).toBe("right");
  // The program settles a second copy alone. No instructions were at work, so no version gets blame or praise for it.
  expect(grade(twiceId, { modelSaid: null, modelReason: null })).toBe("right");
  expect(grade(mismatchId, { modelReason: "total_wrong" === find(mismatchId).expect.reason ? "price_differs" : "total_wrong" })).toContain("reason code or the evidence");
  expect(grade(matchId, { problems: 2 })).toContain("reason code or the evidence");
  expect(grade(mismatchId, { modelSaid: "match", modelReason: "agrees", heldBack: true })).toContain("the program corrected");
  expect(grade(matchId, { decision: "needs a person", amount: 0, modelSaid: "needs a person" })).toBe("wrong for the clerk");
  expect(grade(mismatchId, { decision: "match", amount: 500, modelSaid: "match" })).toBe("a wrong payment was proposed");
});

test("says which cases got better and which got worse", () => {
  const cases = [find(matchId), find(mismatchId), find(personId)];
  const before = { scores: [answer(matchId), answer(mismatchId, { modelSaid: "match", heldBack: true }), answer(personId, { problems: 1 })] };
  const after = { scores: [answer(matchId, { problems: 1 }), answer(mismatchId), answer(personId, { problems: 3 })] };
  const { better, worse, notRight, newWrongPayments } = compare(cases, before, after);
  expect([better, worse, notRight].map((list) => list.map(({ id }) => id))).toEqual([[mismatchId], [matchId], [personId]]);
  expect(newWrongPayments).toEqual([]);
  // Over several runs the whole counts: right twice of three is better than once.
  const runs = (...grades: boolean[]) => ({ scores: grades.map((ok, i) => answer(matchId, ok ? {} : { problems: 1 }, i + 1)) });
  expect(compare([find(matchId)], runs(true, false, false), runs(false, true, true)).better).toHaveLength(1);
  expect(() => compare([find(matchId)], runs(true, true), runs(true))).toThrow("can't be compared");
});

test("a new wrong payment stands at the top of the page, whatever else got better", () => {
  const pass = (scores: Pass["scores"]): Pass => ({ key: "k", startedAt: "2026-12-26T05:00:00.000Z", seconds: 1, scores, sessions: [], broken: [], neurons: 10, modelCalls: 2 });
  const cases = [find(matchId), find(mismatchId)];
  const page = comparisonPage(
    cases,
    { name: "a".repeat(12), from: "commit HEAD", pass: pass([answer(matchId, { problems: 1 }), answer(mismatchId)]) },
    { name: "b".repeat(12), from: "the file", pass: pass([answer(matchId), answer(mismatchId, { decision: "match", amount: 500, modelSaid: "match", modelReason: "agrees" })]) },
    { model: "a model" },
  );
  expect(page).toContain(`**1 better, 1 worse, 0 the same.** **The new version proposed a wrong payment in ${mismatchId}, so it can't be kept.**`);
  expect(page).toContain("| Wrongly proposed for payment | 0 | 1 |");
  expect(page).toContain("can be chance");
});

test("other instructions are another version of the worker, and the same ones are not", () => {
  const now = readInstructions();
  expect(workerVersion(now)).toBe(workerVersion());
  expect(workerVersion(`${now.replaceAll("\n", "\r\n")}\r\n`)).toBe(workerVersion());
  expect(workerVersion(`${now} Be quick.`)).not.toBe(workerVersion());
  expect(fingerprint(`${now} Be quick.`)).not.toBe(fingerprint(now));
});
