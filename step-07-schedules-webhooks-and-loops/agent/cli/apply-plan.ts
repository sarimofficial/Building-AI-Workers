import { hashOf, type AgentConfig, type EnvironmentConfig, type Resource } from "../src/resources.ts";
import type { Lock, Wanted } from "./files.ts";

export interface Change {
  key: Wanted["key"];
  action: "create" | "update" | "unchanged";
  wanted: Wanted;
  hash: string;
  // One line for each value that would be different.
  lines: string[];
}
export interface Plan {
  // Reasons to do nothing at all.
  refusals: string[];
  changes: Change[];
  // Names exactly this plan. A yes to it is no yes to any other.
  id: string;
}

const label = (one: { kind: string; name: string }) => `${one.kind} ${one.name}`;

// Compares three things: what the files want, what the lock file says the last apply left, and what is live now.
export async function makePlan(wanted: Wanted[], lock: Lock, live: Resource[], liveConfig: (resource: Resource) => Promise<unknown>): Promise<Plan> {
  const refusals: string[] = [];
  // First the live side against the lock. Any difference was made outside the files, and nobody reviewed it.
  const known = Object.values(lock.resources);
  for (const one of known) {
    const now = live.find((resource) => resource.id === one.id && resource.kind === one.kind);
    if (!now) refusals.push(`${label(one)} (${one.id}) is in the lock file and is not live any more.`);
    else if (now.version !== one.version || now.hash !== one.hash || now.name !== one.name) refusals.push(`${label(one)} is live at version ${now.version}, changed ${now.at}, and the lock file has version ${one.version}. Somebody changed it outside the files.`);
  }
  for (const now of live) if (!known.some((one) => one.id === now.id)) refusals.push(`${label(now)} (${now.id}) is live and is not in the lock file. Somebody made it outside the files.`);
  for (const key of Object.keys(lock.resources)) if (!wanted.some((one) => one.key === key)) refusals.push(`${key} is in the lock file and has no file any more. This script deletes nothing.`);

  const changes: Change[] = [];
  for (const one of wanted) {
    const hash = await hashOf(one.config);
    const before = lock.resources[one.key];
    const now = before && live.find((resource) => resource.id === before.id);
    if (!before) changes.push({ key: one.key, action: "create", wanted: one, hash, lines: values(one.config).map(([path, value]) => `+ ${path}: ${short(value)}`) });
    else if (before.hash === hash) changes.push({ key: one.key, action: "unchanged", wanted: one, hash, lines: [] });
    else changes.push({ key: one.key, action: "update", wanted: one, hash, lines: now ? differences(await liveConfig(now), one.config) : [] });
  }
  const id = (await hashOf([lock.host, changes.map(({ key, action, hash }) => [key, action, hash, lock.resources[key]?.version ?? 0])])).slice(0, 8);
  return { refusals, changes, id };
}

type Leaf = [path: string, value: unknown];
function values(config: AgentConfig | EnvironmentConfig | unknown, path = ""): Leaf[] {
  if (typeof config !== "object" || config === null) return [[path, config]];
  return Object.entries(config).flatMap(([key, value]) => {
    // A tool is better known by its name than by its place in the list.
    const name = Array.isArray(config) && typeof value === "object" && value !== null && "name" in value ? String(value.name) : key;
    return values(value, path ? `${path}.${name}` : name);
  });
}

export function differences(before: unknown, after: unknown): string[] {
  const old = new Map(values(before));
  const next = new Map(values(after));
  return [
    ...[...old].filter(([path]) => !next.has(path)).map(([path, value]) => `- ${path}: ${short(value)}`),
    ...[...next].flatMap(([path, value]) => (!old.has(path) ? [`+ ${path}: ${short(value)}`] : old.get(path) !== value ? (typeof value === "string" && value.includes("\n") ? textDifferences(path, String(old.get(path)), value) : [`~ ${path}: ${short(old.get(path))} -> ${short(value)}`]) : [])),
  ];
}
// The instructions are one long text, so it is compared line by line.
function textDifferences(path: string, before: string, after: string): string[] {
  const old = before.split("\n");
  const next = after.split("\n");
  return [...old.filter((line) => !next.includes(line)).map((line) => `- ${path} | ${line}`), ...next.filter((line) => !old.includes(line)).map((line) => `+ ${path} | ${line}`)];
}
const short = (value: unknown) => {
  const text = String(value);
  return text.includes("\n") ? `${text.split("\n").length} lines of text` : text;
};

export function formatPlan({ changes, id }: Plan, host: string): string {
  const signs = { create: "+ create", update: "~ update", unchanged: "= no change" } as const;
  const parts = changes.map((change) => [`${signs[change.action]}  ${label({ kind: change.wanted.kind, name: change.wanted.config.name })}  (${change.wanted.files.join(", ")})`, ...change.lines.map((line) => `      ${line}`)].join("\n"));
  const count = changes.filter((change) => change.action !== "unchanged").length;
  return `Plan ${id} for ${host}\n\n${parts.join("\n\n")}\n\n${count === 0 ? "Nothing to change: the files, the lock file and the live side say the same." : `${count} of ${changes.length} would change. Nothing has been changed yet.`}`;
}
