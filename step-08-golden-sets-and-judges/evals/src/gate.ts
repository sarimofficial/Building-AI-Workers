import { type Agreement, countAgreement } from "./agreement.ts";
import type { HoldoutScore } from "./holdout-run.ts";
import type { Isolation } from "./isolation.ts";
import type { Target, Verdict } from "./target.ts";

/** Everything that stands in the way of a release. Empty: this version may go out. A check that has not run stands in the way too. */
export function whatStopsIt({ verdict, isolation, agreement, holdout, target }: { verdict: Verdict; isolation: Isolation | undefined; agreement: Agreement | undefined; holdout: HoldoutScore | undefined; target: Target }): string[] {
  const missed = [...verdict.missed];
  if (!isolation || isolation.asked === 0) missed.unshift("nobody checked that a company can't get another company's bill");
  else if (isolation.leaked.length > 0) missed.unshift(`a company got another company's bill: ${isolation.leaked.join(", ")}`);
  if (!agreement) missed.push("the judge has not been checked against my marks: npm run judge");
  else if (countAgreement(agreement).share < target.judgeAgreement) missed.push("the judge agrees with me too seldom");
  if (!holdout) missed.push("the holdout set has not been run");
  // "Never" counts in the sealed set too. Which case it was stays sealed.
  else if (holdout.wronglyPaid > 0) missed.push("a holdout case was proposed for payment and should not be");
  return missed;
}
