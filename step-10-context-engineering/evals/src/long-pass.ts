import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PRICES } from "../../agent/src/prices.ts";
import type { Case } from "./cases.ts";
import { policiesNow, type SavedLong, WAY_OF, type WayName } from "./long-report.ts";
import { isStill, keyOf, mostNeurons } from "./passes.ts";
import { savedReplies } from "./replies.ts";
import { scoreAll } from "./score.ts";
import { workerVersion } from "./version.ts";
import { runLong } from "./worker.ts";
import type { Account, askModel } from "./workers-ai.ts";

// One way over the long golden set, kept in a file of its own. A way that is done is not done again, and one that broke off
// pays only for what the model hasn't answered yet.

/** The approved plan: in the third group, after it has read its bills. */
const RESTART_IN = 3;
const fileOf = (folder: string, way: WayName, isForced: boolean) => join(folder, `long-${way}${isForced ? "-restart" : ""}.json`);

/** Every way that has run, in the order of the report. */
export const savedLong = (folder: string): SavedLong[] =>
  (Object.keys(WAY_OF) as WayName[]).flatMap((way) => [false, true].map((isForced) => fileOf(folder, way, isForced)).flatMap((file) => (existsSync(file) ? [JSON.parse(readFileSync(file, "utf8")) as SavedLong] : [])));

/** What the policies let the whole way spend. */
function most(cases: readonly Case[], way: WayName): number {
  if (way === "today") return mostNeurons(cases, [1]);
  const { month_end: job } = policiesNow();
  return Math.ceil((job!.job_budget_usd * 1000) / PRICES.dollarsPerThousandNeurons);
}

export interface LongPass {
  way: WayName;
  /** A restart like C's in a way that has none, to compare the same thing. */
  restart: boolean;
  fresh: boolean;
  instructions: string;
  to: () => Account;
  folder: string;
  say: (line: string) => void;
  ask?: typeof askModel | undefined;
  run?: typeof runLong;
}
export async function runLongPass(cases: Case[], { way, restart, fresh, instructions, to, folder, say, ask, run = runLong }: LongPass): Promise<SavedLong> {
  const version = workerVersion(instructions);
  const isForced = restart && way !== "C";
  const key = createHash("sha256").update(JSON.stringify([keyOf({ cases, trials: [1] }, version), way, isForced])).digest("hex").slice(0, 12);
  const file = fileOf(folder, way, isForced);
  const saved = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as SavedLong) : undefined;
  if (saved?.key === key && !fresh) return say(`${way}: already done at ${saved.startedAt}, on the same worker and bills.`), saved;

  // An older result must not count as this run's when this one breaks off: then the next start would do nothing.
  if (fresh && saved) renameSync(file, `${file}.before`);
  const startedAt = new Date().toISOString();
  const { answers, ...rest } = await run(cases, { way: WAY_OF[way], restartIn: way === "C" || isForced ? RESTART_IN : undefined, replies: savedReplies(join(folder, `long-replies-${way}-${key}.jsonl`), { fresh }), mostNeurons: most(cases, way), to: to(), instructions, say, ask, check: isStill(version, instructions) });
  const pass: SavedLong = { way, isForced, key, version, startedAt, scores: scoreAll(cases, [1], answers), ...rest };
  mkdirSync(folder, { recursive: true });
  // Under another name first, so a program that is stopped in the middle leaves no half file behind.
  writeFileSync(`${file}.new`, `${JSON.stringify(pass, null, 1)}\n`);
  renameSync(`${file}.new`, file);
  return pass;
}
