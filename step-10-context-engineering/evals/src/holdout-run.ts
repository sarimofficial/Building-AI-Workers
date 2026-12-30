import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EvalStopped } from "./allowance.ts";
import { ENOUGH, holdoutCases } from "./holdout.ts";
import { isStill, keyOf, mostNeurons, RESULTS } from "./passes.ts";
import { scoreAll } from "./score.ts";
import { isRight } from "./target.ts";
import { workerVersion } from "./version.ts";
import { runWorker } from "./worker.ts";
import type { Account } from "./workers-ai.ts";

// The sealed exam: one run, and one score for all cases together. Which case was wrong is not printed, saved or thrown.
export interface HoldoutScore {
  key: string;
  at: string;
  cases: number;
  right: number;
  wronglyPaid: number;
  sessions: number;
  // Of them, how many ended with a result that passed every check.
  accepted: number;
  neurons: number;
}

/** What the sealed set lacks before anything runs. Empty: nothing. */
export function whatTheHoldoutLacks(): string[] {
  const { length } = holdoutCases();
  return length < ENOUGH ? [`the holdout set has ${length} cases, and ${ENOUGH} are needed. The learner writes them in step 08, with npm run holdout`] : [];
}

export async function runHoldout({ instructions, to, fresh, say }: { instructions: string; to: () => Account; fresh: boolean; say: (line: string) => void }): Promise<HoldoutScore | undefined> {
  if (whatTheHoldoutLacks().length > 0) return undefined;
  const cases = holdoutCases();
  const version = workerVersion(instructions);
  const file = join(RESULTS, "holdout.json");
  const key = keyOf({ cases, trials: [1] }, version);
  if (!fresh && existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as HoldoutScore;
    if (saved.key === key) return say("holdout: already done, on the same worker and cases."), saved;
  }
  try {
    const run = await runWorker(cases, { trials: [1], to: to(), mostNeurons: mostNeurons(cases, [1]), instructions, check: isStill(version, instructions), quiet: true, say: () => undefined });
    const scores = scoreAll(cases, [1], run.answers);
    const score: HoldoutScore = { key, at: new Date().toISOString(), cases: cases.length, right: scores.filter(isRight).length, wronglyPaid: scores.filter((one) => one.wronglyPaid).length, sessions: run.sessions.length, accepted: run.sessions.filter(({ accepted }) => accepted).length, neurons: run.neurons };
    mkdirSync(RESULTS, { recursive: true });
    writeFileSync(file, `${JSON.stringify(score, null, 1)}\n`);
    say(`holdout: done, ${Math.round(score.neurons)} neurons.`);
    return score;
  } catch (error) {
    say("holdout: it broke off. Nothing of it is kept, so it starts from the beginning next time.");
    // These say the same for every case. Any other error could name one.
    if (error instanceof EvalStopped) throw error;
    throw new Error("The holdout run broke off. Run npm run eval again: what was done before it is saved.");
  }
}
