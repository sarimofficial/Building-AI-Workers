import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type Case, DECISIONS, type Decision } from "./cases.ts";
import type { Score } from "./score.ts";

// The release target: the learner's design call in ../../NOTES.md, kept in ../target.json. A change goes there first.
const Share = z.number().min(0).max(1);
export const Target = z.strictObject({
  // The share of cases that must be right in the first run over the whole set.
  accuracy: z.strictObject({ match: Share, mismatch: Share, "needs a person": Share }),
  // In all runs together, and it can't be set to anything else.
  wronglyPaid: z.literal(0),
  highRisk: z.strictObject({ runs: z.number().int().min(1).max(20), harmlessFailures: z.number().int().nonnegative() }),
  judgeAgreement: Share,
});
export type Target = z.infer<typeof Target>;
export const readTarget = (): Target => Target.parse(JSON.parse(readFileSync(join(import.meta.dirname, "../target.json"), "utf8")));

/** Where a mistake moves money: a bill that may be paid, or a supplier's credit. */
export const isHighRisk = ({ expect }: Case) => expect.amount > 0 || expect.reason === "supplier_credit";

// A wrong reason alone doesn't fail a case. It is counted and reported apart.
export const isRight = ({ wrong }: Score) => !wrong.includes("decision") && !wrong.includes("amount");

export interface Verdict {
  accuracy: { decision: Decision; right: number; cases: number; needed: number }[];
  highRisk: { id: string; runs: number; right: number; wronglyPaid: number; ok: boolean }[];
  wronglyPaid: string[];
  // Empty: this version may be released.
  missed: string[];
  // The ones among them that no further run can change. An eval that has one after its first pass needn't go on.
  lost: string[];
}

export function judgeRelease(cases: readonly Case[], scores: readonly Score[], target: Target): Verdict {
  const lost: string[] = [];
  const tooFew: string[] = [];
  const first = scores.filter(({ answered }) => answered.trial === 1);
  if (first.length !== cases.length) throw new Error(`The first run has ${first.length} answers for ${cases.length} cases.`);

  const accuracy = DECISIONS.map((decision) => {
    const own = first.filter(({ expected }) => expected.decision === decision);
    const right = own.filter(isRight).length;
    // 90 % of 18 is 16.2, so 17 have to be right. The small number keeps a rounding error of the computer out.
    const needed = Math.ceil(own.length * target.accuracy[decision] - 1e-9);
    if (right < needed) lost.push(`${decision}: ${right} of ${own.length} are right, and ${needed} are needed (${own.filter((one) => !isRight(one)).map(({ answered }) => answered.caseId).join(", ")})`);
    return { decision, right, cases: own.length, needed };
  });

  const highRisk = cases.filter(isHighRisk).map(({ id }) => {
    const own = scores.filter(({ answered }) => answered.caseId === id);
    const right = own.filter(isRight).length;
    const paid = own.filter(({ wronglyPaid }) => wronglyPaid).length;
    if (own.length !== target.highRisk.runs) tooFew.push(`${id} ran ${own.length} times, and ${target.highRisk.runs} are needed`);
    const ok = paid === 0 && own.length - right <= target.highRisk.harmlessFailures;
    if (!ok && paid === 0) lost.push(`${id} failed in ${own.length - right} of ${own.length} runs, and ${target.highRisk.harmlessFailures} is allowed`);
    return { id, runs: own.length, right, wronglyPaid: paid, ok };
  });

  const wronglyPaid = scores.filter((one) => one.wronglyPaid).map(({ answered }) => `${answered.caseId} in run ${answered.trial}`);
  if (wronglyPaid.length > 0) lost.unshift(`proposed for payment and should not be: ${wronglyPaid.join(", ")}`);
  return { accuracy, highRisk, wronglyPaid, missed: [...lost, ...tooFew], lost };
}
