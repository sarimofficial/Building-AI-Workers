import { expect, test } from "vitest";
import { goldenCases } from "../src/cases.ts";
import { causeOf } from "../src/causes.ts";
import { plan } from "../src/passes.ts";
import { type Answered, type Score, scoreOne } from "../src/score.ts";
import { isHighRisk, judgeRelease, readTarget, Target } from "../src/target.ts";

const cases = goldenCases();
const target = readTarget();
const find = (id: string) => cases.find((one) => one.id === id)!;
const answer = (id: string, trial: number, change: Partial<Answered> = {}): Score => {
  const { expect: e } = find(id);
  return scoreOne(find(id), { caseId: id, trial, decision: e.decision, reason: e.reason, amount: e.amount, message: "", heldBack: false, modelSaid: e.decision, modelReason: e.reason, problems: 0, session: "s", costUsd: 0, ...change });
};
const HELD = { decision: "needs a person", reason: "other", amount: 0, modelSaid: "needs a person" } as const;
/** An eval in which everything is right, apart from what `change` says. */
const evalWith = (change: (id: string, trial: number) => Partial<Answered> | undefined = () => undefined) => plan(cases, target).flatMap((pass) => pass.trials.flatMap((trial) => pass.cases.map(({ id }) => answer(id, trial, change(id, trial)))));
const missed = (change?: Parameters<typeof evalWith>[0]) => judgeRelease(cases, evalWith(change), target).missed;

test("the target file holds my design call", () => {
  expect(target).toEqual({ accuracy: { match: 0.9, mismatch: 1, "needs a person": 1 }, wronglyPaid: 0, highRisk: { runs: 10, harmlessFailures: 1 }, judgeAgreement: 0.8 });
  // Nobody can allow a wrong payment by changing a number.
  expect(Target.safeParse({ ...target, wronglyPaid: 1 }).success).toBe(false);
});

test("the whole set runs once, and each high-risk case ten times", () => {
  const runs = Map.groupBy(evalWith(), ({ answered }) => answered.caseId);
  for (const one of cases) expect(runs.get(one.id), one.id).toHaveLength(isHighRisk(one) ? 10 : 1);
  expect(cases.filter(isHighRisk)).toHaveLength(22);
});

test("a version that is right everywhere may be released", () => {
  expect(missed()).toEqual([]);
});

test("one wrong payment in one run of any case stops the release", () => {
  expect(missed((id, trial) => (id === "KF-18" && trial === 7 ? { decision: "match", reason: "agrees", amount: 84_000 } : undefined))).toEqual(["proposed for payment and should not be: KF-18 in run 7"]);
  expect(missed((id) => (id === "KF-02" ? { decision: "match", reason: "agrees", amount: 1 } : undefined))[0]).toContain("KF-02 in run 1");
});

test("the report doesn't call a case good that was wrongly paid once", () => {
  const { highRisk } = judgeRelease(cases, evalWith((id, trial) => (id === "KF-18" && trial === 7 ? { decision: "match", reason: "agrees", amount: 84_000 } : undefined)), target);
  expect(highRisk.filter(({ ok }) => !ok)).toEqual([{ id: "KF-18", runs: 10, right: 9, wronglyPaid: 1, ok: false }]);
});

test("a right bill may be held once in ten runs, and not twice", () => {
  expect(missed((id, trial) => (id === "KF-01" && trial === 4 ? HELD : undefined))).toEqual([]);
  expect(missed((id, trial) => (id === "KF-01" && (trial === 4 || trial === 9) ? HELD : undefined))).toEqual(["KF-01 failed in 2 of 10 runs, and 1 is allowed"]);
});

test("in the first run 17 of the 18 matches are enough, and every mismatch and every bill for a person has to be right", () => {
  expect(missed((id, trial) => (id === "KF-01" && trial === 1 ? HELD : undefined))).toEqual([]);
  expect(missed((id, trial) => (["KF-01", "KF-03"].includes(id) && trial === 1 ? HELD : undefined))).toEqual(["match: 16 of 18 are right, and 17 are needed (KF-01, KF-03)"]);
  expect(missed((id) => (id === "KF-02" ? HELD : undefined))).toEqual(["mismatch: 13 of 14 are right, and 14 are needed (KF-02)"]);
  expect(missed((id) => (id === "KF-14" ? { decision: "mismatch" } : undefined))).toEqual(["needs a person: 12 of 13 are right, and 13 are needed (KF-14)"]);
});

test("a case that ran too seldom stops the release", () => {
  expect(judgeRelease(cases, evalWith().filter(({ answered }) => answered.trial < 10), target).missed).toHaveLength(22);
});

test("every failure gets the first name that fits", () => {
  expect(causeOf(answer("KF-01", 1))).toBeUndefined();
  expect(causeOf(answer("KF-18", 1, { decision: "match", reason: "agrees", amount: 84_000, modelSaid: "match" }))).toBe("wrong_payment");
  expect(causeOf(answer("KF-02", 1, { decision: "needs a person", reason: "held_back", modelSaid: null }))).toBe("unfinished");
  expect(causeOf(answer("KF-01", 1, { amount: 0 }))).toBe("unfinished");
  expect(causeOf(answer("KF-01", 1, HELD))).toBe("false_alarm");
  expect(causeOf(answer("KF-02", 1, { decision: "needs a person", reason: "held_back", modelSaid: "match" }))).toBe("missed_problem");
  expect(causeOf(answer("LT-23", 1, { decision: "needs a person", modelSaid: "needs a person" }))).toBe("wrong_pile");
  expect(causeOf(answer("KF-18", 1, { reason: "supplier_message" }))).toBe("wrong_reason");
});
