import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { INSTRUCTIONS, MONTH_END } from "../../agent/cli/files.ts";

const STEP = join(import.meta.dirname, "../..");
// Everything that can change what a clerk gets to see. The parts of one eval must have run on the same version.
const TOLD = `agent/${INSTRUCTIONS}`;
const WORKER = ["agent/agent.yaml", "agent/environment.yaml", "agent/policies.yaml", TOLD, `agent/${MONTH_END}`, "agent/src", "connector/src", "portal/src", "shared/triage-result.ts"];

/** `instructions`: as if the worker's instructions were these. */
export function workerVersion(instructions?: string): string {
  const hash = createHash("sha256");
  const add = (path: string, text = readFileSync(path, "utf8")): void => {
    // The same on Windows and in CI, where Git writes the line ends differently.
    hash.update(`${relative(STEP, path).replaceAll("\\", "/")}\n${text.replaceAll("\r\n", "\n").trimEnd()}\n`);
  };
  for (const part of WORKER) {
    if (part === TOLD) add(join(STEP, part), instructions);
    else if (/\.\w+$/.test(part)) add(join(STEP, part));
    else for (const file of readdirSync(join(STEP, part), { recursive: true, encoding: "utf8" }).filter((name) => /\.(ts|tsx|css|html)$/.test(name)).toSorted()) add(join(STEP, part, file));
  }
  return hash.digest("hex").slice(0, 12);
}
