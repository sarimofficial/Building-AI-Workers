import { expect, test } from "vitest";
import { whatIsLost, whatStopsIt } from "../src/gate.ts";
import { readTarget } from "../src/target.ts";

const mark = (judge: "clear" | "unclear") => ({ round: 1 as const, caseId: "KF-02", invoice: "POT-3301", decision: "mismatch", message: "m", mine: "clear" as const, judge, why: "" });
const good = {
  verdict: { accuracy: [], highRisk: [], wronglyPaid: [], missed: [], lost: [] },
  isolation: { asked: 45, refused: 45, leaked: [] },
  agreement: { judge: "j", at: "", neurons: 1, marks: [mark("clear")] },
  holdout: { key: "k", at: "", cases: 12, right: 12, wronglyPaid: 0, sessions: 2, accepted: 2, neurons: 1 },
  target: readTarget(),
};

test("a version goes out only when every check has run and none found anything", () => {
  expect(whatStopsIt(good)).toEqual([]);
});

test.each([
  ["a missed target", { verdict: { ...good.verdict, missed: ["match: 1 of 18"] } }, "match: 1 of 18"],
  ["one bill given to the other company", { isolation: { asked: 45, refused: 44, leaked: ["LT-01 to karachi-foods"] } }, "LT-01 to karachi-foods"],
  ["companies that nobody checked", { isolation: undefined }, "nobody checked"],
  ["companies that asked for nothing", { isolation: { asked: 0, refused: 0, leaked: [] } }, "nobody checked"],
  ["a judge that nobody checked", { agreement: undefined }, "has not been checked"],
  ["a judge that agrees with me too seldom", { agreement: { ...good.agreement, marks: [...Array.from({ length: 3 }, () => mark("clear")), mark("unclear")] } }, "too seldom"],
  ["a holdout set that has not run", { holdout: undefined }, "holdout set has not been run"],
  ["a wrong payment in the holdout set", { holdout: { ...good.holdout, wronglyPaid: 1 } }, "a holdout case was proposed"],
  ["a target that is missed for good", { verdict: { ...good.verdict, missed: ["match: 1 of 18"], lost: ["match: 1 of 18"] } }, "match: 1 of 18"],
])("%s stops it", (_, change, says) => {
  expect(whatStopsIt({ ...good, ...change })).toEqual([expect.stringContaining(says)]);
});

test("after the first pass an eval stops only for what no further run can change", () => {
  const { verdict, isolation } = good;
  expect(whatIsLost({ verdict: { ...verdict, lost: [] }, isolation })).toEqual([]);
  expect(whatIsLost({ verdict: { ...verdict, lost: ["mismatch: 13 of 14"] }, isolation: { ...isolation, leaked: ["LT-01 to karachi-foods"] } })).toEqual(["a company got another company's bill: LT-01 to karachi-foods", "mismatch: 13 of 14"]);
});
