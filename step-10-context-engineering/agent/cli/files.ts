import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { parse } from "yaml";
import { z } from "zod";
import { AgentConfig, AgentFile, EnvironmentConfig, PoliciesFile, type Kind } from "../src/resources.ts";

export const ROOT = join(import.meta.dirname, "..");
const LOCAL_CONNECTOR = `localhost:${process.env.LSIW_CONNECTOR_PORT ?? 8787}`;
export const LOCAL_HOST = "http://localhost:8790";

// A mistake of the person at the keyboard, or a refusal: shown as one line, without a stack.
export class Stop extends Error {}
export const stop = (message: string): never => {
  throw new Stop(message);
};
export function main(work: () => Promise<void>): void {
  work().catch((error: unknown) => {
    console.error(error instanceof Stop ? error.message : error);
    process.exitCode = 1;
  });
}

// What the reviewed files say should be live.
export interface Wanted {
  // Its place in the lock file.
  key: "agent" | "environment";
  kind: Kind;
  files: string[];
  config: AgentConfig | EnvironmentConfig;
}

function readYaml<T>(file: string, schema: z.ZodType<T>, local: boolean): T {
  let text = readFileSync(join(ROOT, file), "utf8");
  // The copy on this computer talks to the connector on this computer. Nothing else is different.
  if (local) text = text.replaceAll(/https:\/\/lsiw-step-10-connector\.[a-z0-9-]+\.workers\.dev/g, `http://${LOCAL_CONNECTOR}`).replaceAll(/lsiw-step-10-connector\.[a-z0-9-]+\.workers\.dev/g, LOCAL_CONNECTOR);
  const read = schema.safeParse(parse(text));
  return read.success ? read.data : stop(`${file} is not right, so nothing was done:\n${z.prettifyError(read.error)}`);
}

// ---------- The worker's instructions, versioned like code ----------

export const INSTRUCTIONS = "prompts/instructions.md";
// A month-end job gets these too.
export const MONTH_END = "prompts/month-end.md";
// Git may give the file Windows line ends. That is not another version.
const plain = (text: string) => text.replaceAll("\r\n", "\n").trimEnd();
export const readInstructions = (folder = ROOT, file = INSTRUCTIONS) => plain(readFileSync(join(folder, file), "utf8"));
/** The short name of a version. prompts/CHANGELOG.md has one for each. */
export const fingerprint = (instructions: string) => createHash("sha256").update(plain(instructions)).digest("hex").slice(0, 12);
/** The instructions as they are in a commit, or undefined when that commit doesn't have them. */
export function committedInstructions(commit = "HEAD", folder = ROOT, file = INSTRUCTIONS): string | undefined {
  if (!/^[\w][\w./~^-]*$/.test(commit)) return stop(`${commit} is not the name of a commit.`);
  try {
    return plain(execFileSync("git", ["show", `${commit}:./${file}`], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return undefined;
  }
}
/** What goes live is what somebody can read in the history, and nothing else. */
export function refuseUncommitted(instructions: string, folder = ROOT, file = INSTRUCTIONS): void {
  const committed = committedInstructions("HEAD", folder, file);
  if (committed === undefined) stop(`REFUSED. ${file} has never been committed, so nobody could look up what the worker was told. Nothing was changed.`);
  if (committed !== plain(instructions)) stop(`REFUSED. The instructions are not the committed ones: these are ${fingerprint(instructions)}, and the last commit has ${fingerprint(committed!)}. Try them with npm run eval:compare in evals/, commit them, and apply again. Nothing was changed.`);
}

// In the file the instructions are only named. What goes to the host is the text itself.
const AgentYaml = AgentFile.omit({ system: true, month_end_system: true }).extend({ instructions: z.literal(INSTRUCTIONS), month_end_instructions: z.literal(MONTH_END) });

function agentFrom(folder: string, local: boolean, system: string): AgentConfig {
  const agentFile = `${folder}agent.yaml`;
  const policiesFile = `${folder}policies.yaml`;
  const { instructions: _, month_end_instructions: __, ...agent } = readYaml(agentFile, AgentYaml, local);
  const { agent: name, ...policies } = readYaml(policiesFile, PoliciesFile, local);
  if (name !== agent.name) stop(`${policiesFile} is for ${name}, and ${agentFile} is ${agent.name}.`);
  const whole = AgentConfig.safeParse({ ...agent, system, month_end_system: readInstructions(ROOT, MONTH_END), policies });
  return whole.success ? whole.data : stop(`${agentFile} and ${policiesFile} don't go together, so nothing was done:\n${z.prettifyError(whole.error)}`);
}

/** `instructions`: another version of them, for a comparison on this computer. */
export function readFiles(local: boolean, instructions = readInstructions()): Wanted[] {
  return [
    { key: "environment", kind: "environment", files: ["environment.yaml"], config: readYaml("environment.yaml", EnvironmentConfig, local) },
    { key: "agent", kind: "agent", files: ["agent.yaml", "policies.yaml", INSTRUCTIONS, MONTH_END], config: agentFrom("", local, instructions) },
  ];
}

// What the last apply left behind: ids, versions and a fingerprint of each. No key ever.
const Locked = z.strictObject({ kind: z.enum(["agent", "environment"]), name: z.string(), id: z.string(), version: z.number().int(), hash: z.string() });
export type Locked = z.infer<typeof Locked>;
const Lock = z.strictObject({ about: z.string(), host: z.string(), resources: z.record(z.string(), Locked) });
export type Lock = z.infer<typeof Lock>;

export const lockFile = (local: boolean) => join(ROOT, local ? "agent-lock.local.json" : "agent-lock.json");
export function readLock(local: boolean, host: string): Lock {
  const file = lockFile(local);
  if (!existsSync(file)) return { about: "Written by npm run apply. What is live at the hosted worker: ids, versions and fingerprints, no keys. Don't edit it by hand.", host, resources: {} };
  const lock = Lock.parse(JSON.parse(readFileSync(file, "utf8")));
  if (lock.host !== host) stop(`The lock file is for ${lock.host}, and this would go to ${host}. Nothing was done.`);
  return lock;
}
export const writeLock = (local: boolean, lock: Lock) => writeFileSync(lockFile(local), `${JSON.stringify(lock, null, 2)}\n`);

export function hostSettings(local: boolean): { url: string; key: string } {
  const file = join(ROOT, ".env");
  const settings = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  const url = local ? LOCAL_HOST : settings.AGENT_HOST_URL;
  const key = local ? settings.AGENT_HOST_LOCAL_KEY : settings.AGENT_HOST_KEY;
  if (!url || !key) return stop(local ? "agent/.env has no AGENT_HOST_LOCAL_KEY." : "agent/.env has no AGENT_HOST_URL and AGENT_HOST_KEY. npm run deploy:first writes them. For the copy on this computer add --local.");
  // The key opens the host, so it goes to nobody over an open line.
  if (new URL(url).protocol !== "https:" && !local) stop("AGENT_HOST_URL must start with https://.");
  return { url: new URL(url).origin, key };
}
