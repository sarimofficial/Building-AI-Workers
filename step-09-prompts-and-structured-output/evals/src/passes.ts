import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
  // Each company also asks for every bill of the other one.
  isolation: boolean;
}

export function plan(cases: readonly Case[], { highRisk }: Target): Plan[] {
  const risky = cases.filter(isHighRisk);
  const more = Array.from({ length: highRisk.runs - 1 }, (_, i) => i + 2);
  const groups = Array.from({ length: Math.ceil(more.length / RUNS_IN_A_PASS) }, (_, i) => more.slice(i * RUNS_IN_A_PASS, (i + 1) * RUNS_IN_A_PASS));
  return [{ name: "all-1", cases: [...cases], trials: [1], isolation: true }, ...(risky.length > 0 ? groups.map((trials) => ({ name: `high-risk-${trials.join("-")}`, cases: risky, trials, isolation: false })) : [])];
}

export const keyOf = ({ cases, trials }: Pick<Plan, "cases" | "trials">, version: string) => createHash("sha256").update(JSON.stringify([version, trials, cases.map(fingerprint)])).digest("hex").slice(0, 12);

/** The newest saved pass with this key, whoever ran it: a comparison and an eval of the same version share their first run. */
function savedPass(key: string, needsIsolation: boolean): Pass | undefined {
  const files = existsSync(RESULTS) ? readdirSync(RESULTS).filter((name) => /^(all|high-risk|compare)-.*\.json$/.test(name)) : [];
  return files
    .map((name) => JSON.parse(readFileSync(join(RESULTS, name), "utf8")) as Pass)
    .filter((pass) => pass.key === key && (pass.isolation || !needsIsolation))
    .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
}

/** `instructions`: another version of them than the one in the file. `version` must be the one that goes with it. */
export async function runPass(one: Plan, { version, instructions, to, fresh, say }: { version: string; instructions?: string; to: () => Account; fresh: boolean; say: (line: string) => void }): Promise<Pass> {
  const file = join(RESULTS, `${one.name}.json`);
  const key = keyOf(one, version);
  const save = (pass: Pass): void => {
    mkdirSync(RESULTS, { recursive: true });
    writeFileSync(file, `${JSON.stringify(pass, null, 1)}\n`);
  };
  const saved = fresh ? undefined : savedPass(key, one.isolation);
  if (saved) return say(`${one.name}: already done at ${saved.startedAt}, on the same worker and cases.`), save(saved), saved;
  const started = Date.now();
  // Three times what a case usually costs. More than that means that something runs in circles.
  const mostNeurons = one.cases.length * one.trials.length * 75;
  const { answers, ...run } = await runWorker(one.cases, { trials: one.trials, to: to(), mostNeurons, isolation: one.isolation, instructions, say });
  const pass: Pass = { key, startedAt: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000), scores: scoreAll(one.cases, one.trials, answers), ...run };
  save(pass);
  say(`${one.name}: done in ${pass.seconds} seconds, ${run.modelCalls} model calls, ${Math.round(run.neurons)} neurons.`);
  return pass;
}
