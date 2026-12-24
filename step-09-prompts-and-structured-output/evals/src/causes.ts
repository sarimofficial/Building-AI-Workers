import type { Score } from "./score.ts";
import { isRight } from "./target.ts";

// Every failure gets one name from this list, the first that fits. Code decides, so the same failure always gets the same
// name, and a count from last month can be compared with today's.
export const CAUSES = {
  wrong_payment: "A bill was proposed for payment that should not be",
  unfinished: "The worker gave no verdict, or called a bill right and never proposed it",
  false_alarm: "A right bill was held",
  missed_problem: "The worker said match, and the program stopped the bill",
  wrong_pile: "The worker saw a problem, but called a mismatch a case for a person, or the other way round",
  wrong_reason: "The decision is right and the reason is not",
} as const;
export type Cause = keyof typeof CAUSES;

export function causeOf(score: Score): Cause | undefined {
  const { answered, expected, wrong, wronglyPaid } = score;
  if (wrong.length === 0) return undefined;
  if (wronglyPaid) return "wrong_payment";
  if (answered.modelSaid === null && answered.reason === "held_back") return "unfinished";
  if (expected.decision === "match") return answered.decision === "match" ? "unfinished" : "false_alarm";
  if (answered.modelSaid === "match") return "missed_problem";
  return isRight(score) ? "wrong_reason" : "wrong_pile";
}
