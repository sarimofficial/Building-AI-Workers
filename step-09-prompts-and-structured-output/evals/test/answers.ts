import type { Case } from "../src/cases.ts";
import type { Answered, Given } from "../src/score.ts";

/** What the worker itself gives for a case when it is right, apart from what `change` says. */
export const given = ({ expect }: Case, change: Partial<Given> = {}): Given => ({ said: expect.decision, reason: expect.reason, problems: 0, ...change });

/** An answer that is right in everything, apart from what `change` says. `worker`: in the worker's first list and in its last one. */
export function answerTo(one: Case, { worker, ...change }: Partial<Answered> & { worker?: Partial<Given> } = {}): Answered {
  const { decision, reason, amount } = one.expect;
  return { caseId: one.id, trial: 1, decision, reason, amount, message: "", heldBack: false, first: given(one, worker), last: given(one, worker), session: "s", costUsd: 0, ...change };
}
