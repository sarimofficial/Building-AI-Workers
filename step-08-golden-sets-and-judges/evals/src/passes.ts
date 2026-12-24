import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Case } from "./cases.ts";
import { type Score, scoreAll } from "./score.ts";
import { fingerprint } from "./sign-off.ts";
import { isHighRisk, type Target } from "./target.ts";
import { runWorker, type WorkerRun } from "./worker.ts";
import type { Account } from "./workers-ai.ts";

// One eval takes several passes: first the whole set once, then the high-risk cases again until each has run as often as
// the design call says. Each pass is saved when it is done. An eval uses more than half of a day's free allowance, so one
// that breaks off goes on where it stopped, but only on the same version of the worker and the same cases.
export const RESULTS = join(import.meta.dirname, "../results");
const RUNS_IN_A_PASS = 3;

export interface Pass extends Omit<WorkerRun, "answers"> {
  key: string;
  startedAt: string;
  seconds: number;
  scores: Score[];
}
export interface Plan {
  name: string;
  cases: Case[];
  trials: number[];
}

export function plan(cases: readonly Case[], { highRisk }: Target): Plan[] {
  const risky = cases.filter(isHighRisk);
  const more = Array.from({ length: highRisk.runs - 1 }, (_, i) => i + 2);
  const groups = Array.from({ length: Math.ceil(more.length / RUNS_IN_A_PASS) }, (_, i) => more.slice(i * RUNS_IN_A_PASS, (i + 1) * RUNS_IN_A_PASS));
  return [{ name: "all-1", cases: [...cases], trials: [1] }, ...(risky.length > 0 ? groups.map((trials) => ({ name: `high-risk-${trials.join("-")}`, cases: risky, trials })) : [])];
}

export const keyOf = ({ cases, trials }: Pick<Plan, "cases" | "trials">, version: string) => createHash("sha256").update(JSON.stringify([version, trials, cases.map(fingerprint)])).digest("hex").slice(0, 12);

export async function runPass(one: Plan, { version, to, fresh, say }: { version: string; to: () => Account; fresh: boolean; say: (line: string) => void }): Promise<Pass> {
  const file = join(RESULTS, `${one.name}.json`);
  const key = keyOf(one, version);
  if (!fresh && existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Pass;
    if (saved.key === key) return say(`${one.name}: already done at ${saved.startedAt}, on the same worker and cases.`), saved;
  }
  const started = Date.now();
  // Three times what a case usually costs. More than that means that something runs in circles.
  const mostNeurons = one.cases.length * one.trials.length * 75;
  const { answers, ...run } = await runWorker(one.cases, { trials: one.trials, to: to(), mostNeurons, isolation: one.name === "all-1", say });
  const pass: Pass = { key, startedAt: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000), scores: scoreAll(one.cases, one.trials, answers), ...run };
  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(file, `${JSON.stringify(pass, null, 1)}\n`);
  say(`${one.name}: done in ${pass.seconds} seconds, ${run.modelCalls} model calls, ${Math.round(run.neurons)} neurons.`);
  return pass;
}
