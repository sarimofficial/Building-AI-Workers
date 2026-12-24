import { isUnanswered, type Score } from "./score.ts";
import { isRight } from "./target.ts";

// Every failure gets one name from this list, the first that fits. Code decides, so the same failure always gets the same
// name, and a count from last month can be compared with today's.
export const CAUSES = {
  wrong_payment: "A bill was proposed for payment that should not be",
  unfinished: "The worker gave no verdict, or called a bill right and never proposed it",
  wrong_evidence: "The worker's decision was right, but not what it cited or wrote with it, so a person has to look at the bill",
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
  if (isUnanswered(answered)) return "unfinished";
  if (answered.heldBack && answered.last?.said === expected.decision) return "wrong_evidence";
  if (expected.decision === "match") return answered.decision === "match" ? "unfinished" : "false_alarm";
  if (answered.last?.said === "match") return "missed_problem";
  // The clerk can have the right decision because the program held the bill. What the worker said counts here.
  return (answered.last ? answered.last.said === expected.decision : isRight(score)) ? "wrong_reason" : "wrong_pile";
}
