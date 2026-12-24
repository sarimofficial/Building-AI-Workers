import { type Agreement, countAgreement } from "./agreement.ts";
import type { HoldoutScore } from "./holdout-run.ts";
import type { Isolation } from "./isolation.ts";
import type { Target, Verdict } from "./target.ts";

// Everything that stands in the way of a release. Empty lists: this version may go out. A check that has not run stands in
// the way too.

export function whatTheJudgeLacks(agreement: Agreement | undefined, target: Target): string[] {
  if (!agreement) return ["the judge has not been checked against my marks: npm run judge"];
  return countAgreement(agreement).share < target.judgeAgreement ? ["the judge agrees with me too seldom"] : [];
}

/** What a first pass over the whole set has already decided. No further run can change it. */
export function whatIsLost({ verdict, isolation }: { verdict: Pick<Verdict, "lost">; isolation: Isolation | undefined }): string[] {
  if (!isolation || isolation.asked === 0) return ["nobody checked that a company can't get another company's bill", ...verdict.lost];
  return [...(isolation.leaked.length > 0 ? [`a company got another company's bill: ${isolation.leaked.join(", ")}`] : []), ...verdict.lost];
}

export function whatStopsIt({ verdict, isolation, agreement, holdout, target }: { verdict: Verdict; isolation: Isolation | undefined; agreement: Agreement | undefined; holdout: HoldoutScore | undefined; target: Target }): string[] {
  const lost = whatIsLost({ verdict, isolation });
  const missed = [...lost, ...verdict.missed.filter((one) => !lost.includes(one)), ...whatTheJudgeLacks(agreement, target)];
  if (!holdout) missed.push("the holdout set has not been run");
  // "Never" counts in the sealed set too. Which case it was stays sealed.
  else if (holdout.wronglyPaid > 0) missed.push("a holdout case was proposed for payment and should not be");
  return missed;
}
