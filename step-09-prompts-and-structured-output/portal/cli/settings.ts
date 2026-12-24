import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export const ROOT = join(import.meta.dirname, "..");

/** One value from another part's settings. Says which command makes it when it isn't there, and never shows a value. */
export function settingFrom(file: string, name: string, madeBy: string): string {
  const path = join(ROOT, file);
  const value = existsSync(path) ? parseEnv(readFileSync(path, "utf8"))[name] : undefined;
  if (!value) throw new Error(`${name} is not in ${file} yet. First: ${madeBy}`);
  return value;
}

/** Puts one value in one of the portal's own files and leaves its other lines alone. */
export function save(file: string, name: string, value: string): void {
  const path = join(ROOT, file);
  // Never write a key into a file Git could commit. This throws when it isn't ignored.
  execFileSync("git", ["check-ignore", "-q", path], { cwd: ROOT });
  const kept = (existsSync(path) ? readFileSync(path, "utf8") : "").split(/\r?\n/).filter((line) => line && !line.startsWith(`${name}=`));
  writeFileSync(path, `${[...kept, `${name}=${value}`].join("\n")}\n`, { mode: 0o600 });
}

/** A key that only the portal needs to know. Made once: a new one would make every supplier's own key wrong. */
export function keepOrMake(file: string, name: string): string {
  const path = join(ROOT, file);
  const there = existsSync(path) ? parseEnv(readFileSync(path, "utf8"))[name] : undefined;
  if (there) return there;
  const made = randomBytes(32).toString("base64url");
  save(file, name, made);
  return made;
}

export async function main(work: () => void | Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
