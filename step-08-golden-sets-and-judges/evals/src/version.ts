import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const STEP = join(import.meta.dirname, "../..");
// Everything that can change what a clerk gets to see. The parts of one eval must have run on the same version.
const WORKER = ["agent/agent.yaml", "agent/environment.yaml", "agent/policies.yaml", "agent/src", "connector/src", "portal/src"];

export function workerVersion(): string {
  const hash = createHash("sha256");
  const add = (path: string): void => {
    // The same on Windows and in CI, where Git writes the line ends differently.
    hash.update(`${relative(STEP, path).replaceAll("\\", "/")}\n${readFileSync(path, "utf8").replaceAll("\r\n", "\n")}\n`);
  };
  for (const part of WORKER) {
    if (part.endsWith(".yaml")) add(join(STEP, part));
    else for (const file of readdirSync(join(STEP, part), { recursive: true, encoding: "utf8" }).filter((name) => /\.(ts|tsx|css|html)$/.test(name)).toSorted()) add(join(STEP, part, file));
  }
  return hash.digest("hex").slice(0, 12);
}
