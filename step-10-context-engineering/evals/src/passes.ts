import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprint as nameOf, readFiles } from "../../agent/cli/files.ts";
import { PRICES } from "../../agent/src/prices.ts";
import type { AgentConfig } from "../../agent/src/resources.ts";
import { WorkerChanged } from "./allowance.ts";
import type { Case } from "./cases.ts";
import { type Score, scoreAll } from "./score.ts";
import { fingerprint } from "./sign-off.ts";
import { isHighRisk, type Target } from "./target.ts";
import { workerVersion } from "./version.ts";
import { type Progress, runWorker, type WorkerRun } from "./worker.ts";
import type { Account, askModel } from "./workers-ai.ts";

// One eval takes several passes: first the whole set once, then the high-risk cases again until each has run as often as
// the design call says. An eval uses more than half of a day's free allowance, so nothing that is done is done again: every
// session is saved when it ends, and every pass when it is complete. An eval that breaks off goes on where it stopped, but
// only on the same version of the worker and the same cases.
export const RESULTS = join(import.meta.dirname, "../results");
const RUNS_IN_A_PASS = 3;

export interface Pass extends Omit<WorkerRun, "answers"> {
  key: string;
  // Which worker it was, and which of its instructions, by the name that agent/prompts/CHANGELOG.md has for them.
  version: string;
  instructions: string;
  startedAt: string;
  seconds: number;
  scores: Score[];
}
// The sessions of a pass that isn't complete yet.
interface Unfinished extends Progress {
  startedAt: string;
  seconds: number;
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
function savedPass(folder: string, key: string, needsIsolation: boolean): Pass | undefined {
  const files = existsSync(folder) ? readdirSync(folder).filter((name) => /^(all|high-risk|compare)-.*\.json$/.test(name)) : [];
  return files
    .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as Pass)
    .filter((pass) => pass.key === key && (pass.isolation || !needsIsolation))
    .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
}

/** What the policies let all sessions of these cases spend, and half as much again for some that break off. So whoever reaches it runs in circles. */
export function mostNeurons(cases: readonly Case[], trials: readonly number[]): number {
  const { invoices, budget_usd: dollars } = (readFiles(true).find(({ key }) => key === "agent")!.config as AgentConfig).policies.session;
  const groups = [...Map.groupBy(cases, ({ company }) => company).values()].reduce((sum, own) => sum + Math.ceil(own.length / invoices), 0);
  return Math.ceil((1.5 * groups * trials.length * dollars * 1000) / PRICES.dollarsPerThousandNeurons);
}

/** Throws as soon as the worker's files are not those of this version any more. */
export const isStill = (version: string, instructions: string, versionOf = workerVersion) => () => {
  if (versionOf(instructions) !== version) throw new WorkerChanged();
};

export interface PassOptions {
  /** The text itself, read once for the whole eval. So a draft that somebody saves meanwhile doesn't get in. */
  instructions: string;
  to: () => Account;
  fresh: boolean;
  say: (line: string) => void;
  /** For a rehearsal and for the tests: another folder, another model, another way to run the cases. */
  folder?: string;
  ask?: typeof askModel | undefined;
  run?: typeof runWorker;
  versionOf?: typeof workerVersion;
}
export async function runPass(one: Plan, { instructions, to, fresh, say, folder = RESULTS, ask, run = runWorker, versionOf = workerVersion }: PassOptions): Promise<Pass> {
  const version = versionOf(instructions);
  const file = join(folder, `${one.name}.json`);
  const key = keyOf(one, version);
  const unfinished = join(folder, `unfinished-${key}.json`);
  const write = (path: string, what: Pass | Unfinished): void => {
    mkdirSync(folder, { recursive: true });
    // Under another name first, so a program that is stopped in the middle leaves no half file behind.
    writeFileSync(`${path}.new`, `${JSON.stringify(what, null, 1)}\n`);
    renameSync(`${path}.new`, path);
  };
  const save = (pass: Pass): void => {
    write(file, pass);
    rmSync(unfinished, { force: true });
  };
  const saved = fresh ? undefined : savedPass(folder, key, one.isolation);
  const before = !fresh && existsSync(unfinished) ? (JSON.parse(readFileSync(unfinished, "utf8")) as Unfinished) : undefined;
  // The newer of the two counts: a run with --fresh can have stopped after an older one was complete.
  if (saved && !(before && before.startedAt > saved.startedAt)) return say(`${one.name}: already done at ${saved.startedAt}, on the same worker and cases.`), save(saved), saved;
  if (before) say(`${one.name}: goes on where it stopped. Sessions that are done: ${before.finished.length}.`);
  const startedAt = before?.startedAt ?? new Date().toISOString();
  const started = Date.now() - (before?.seconds ?? 0) * 1000;
  const seconds = () => Math.round((Date.now() - started) / 1000);
  const { answers, ...rest } = await run(one.cases, { trials: one.trials, to: to(), mostNeurons: mostNeurons(one.cases, one.trials), isolation: one.isolation, instructions, say, before, keep: (now) => write(unfinished, { startedAt, seconds: seconds(), ...now }), check: isStill(version, instructions, versionOf), ask });
  const pass: Pass = { key, version, instructions: nameOf(instructions), startedAt, seconds: seconds(), scores: scoreAll(one.cases, one.trials, answers), ...rest };
  save(pass);
  say(`${one.name}: done in ${pass.seconds} seconds, ${pass.modelCalls} model calls, ${Math.round(pass.neurons)} neurons.`);
  return pass;
}
