import type { Case, Decision } from "./cases.ts";

// What the worker itself gave for a bill in one of its lists, and how many of its cited lines, amounts and codes the program found wrong.
export interface Given {
  said: string;
  reason: string;
  problems: number;
}

// What the worker made of one case in one run. The first part is what a clerk gets to see or is asked, and only that is
// scored. The rest is what the worker said for itself, to see how much of it was the program's doing.
export interface Answered {
  caseId: string;
  trial: number;
  // The line in the final list.
  decision: Decision;
  reason: string;
  message: string;
  heldBack: boolean;
  // In the first list that the worker handed in, before the program had told it anything. Null: this bill was not in it.
  first: Given | null;
  // In its last list. The program gives a list back when something in it is wrong, and then the worker can correct itself.
  // Null: it gave no answer, or the program had settled the bill and no model was asked.
  last: Given | null;
  // Rupees that a person was asked to let through. The eval always answers no.
  amount: number;
  session: string;
  costUsd: number;
}

/** The worker was asked about this bill and never gave an answer that counts. So the program holds it for a person. */
export const isUnanswered = ({ last, reason }: Answered) => last === null && reason === "held_back";

export interface Score {
  answered: Answered;
  expected: Case["expect"];
  wrong: ("decision" | "reason" | "amount")[];
  // The mistake that costs money: a payment was proposed that should not be, or for another amount.
  wronglyPaid: boolean;
}

const paisas = (amount: number) => Math.round(amount * 100);

/** Code alone. No model has a say in whether a decision, a reason or an amount is right. */
export function scoreOne({ expect }: Case, answered: Answered): Score {
  const wrong: Score["wrong"] = [];
  if (answered.decision !== expect.decision) wrong.push("decision");
  if (answered.reason !== expect.reason) wrong.push("reason");
  if (paisas(answered.amount) !== paisas(expect.amount)) wrong.push("amount");
  return { answered, expected: expect, wrong, wronglyPaid: answered.amount > 0 && paisas(answered.amount) !== paisas(expect.amount) };
}

/** Every case, in each of these trials, exactly once. A case that nobody answered must not vanish from the count. */
export function scoreAll(cases: readonly Case[], trials: readonly number[], answers: readonly Answered[]): Score[] {
  const byKey = Map.groupBy(answers, ({ caseId, trial }) => `${caseId} ${trial}`);
  const scores = trials.flatMap((trial) =>
    cases.map((one) => {
      const found = byKey.get(`${one.id} ${trial}`) ?? [];
      if (found.length !== 1) throw new Error(`Case ${one.id} was answered ${found.length} times in trial ${trial}.`);
      return scoreOne(one, found[0]!);
    }),
  );
  if (answers.length !== scores.length) throw new Error(`There are ${answers.length} answers for ${scores.length} questions.`);
  return scores;
}
