import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { parse } from "yaml";
import { z } from "zod";
import { AgentConfig, AgentFile, EnvironmentConfig, PoliciesFile, type Kind } from "../src/resources.ts";

export const ROOT = join(import.meta.dirname, "..");
const LOCAL_CONNECTOR = "localhost:8787";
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
  key: "agent" | "environment" | "door-test";
  kind: Kind;
  files: string[];
  config: AgentConfig | EnvironmentConfig;
}

function readYaml<T>(file: string, schema: z.ZodType<T>, local: boolean): T {
  let text = readFileSync(join(ROOT, file), "utf8");
  // The copy on this computer talks to the connector on this computer. Nothing else is different.
  if (local) text = text.replaceAll(/https:\/\/lsiw-step-05-connector\.[a-z0-9-]+\.workers\.dev/g, `http://${LOCAL_CONNECTOR}`).replaceAll(/lsiw-step-05-connector\.[a-z0-9-]+\.workers\.dev/g, LOCAL_CONNECTOR);
  const read = schema.safeParse(parse(text));
  return read.success ? read.data : stop(`${file} is not right, so nothing was done:\n${z.prettifyError(read.error)}`);
}

function agentFrom(folder: string, local: boolean): AgentConfig {
  const agentFile = `${folder}agent.yaml`;
  const policiesFile = `${folder}policies.yaml`;
  const agent = readYaml(agentFile, AgentFile, local);
  const { agent: name, ...policies } = readYaml(policiesFile, PoliciesFile, local);
  if (name !== agent.name) stop(`${policiesFile} is for ${name}, and ${agentFile} is ${agent.name}.`);
  const whole = AgentConfig.safeParse({ ...agent, policies });
  return whole.success ? whole.data : stop(`${agentFile} and ${policiesFile} don't go together, so nothing was done:\n${z.prettifyError(whole.error)}`);
}

export function readFiles(local: boolean): Wanted[] {
  return [
    { key: "environment", kind: "environment", files: ["environment.yaml"], config: readYaml("environment.yaml", EnvironmentConfig, local) },
    { key: "agent", kind: "agent", files: ["agent.yaml", "policies.yaml"], config: agentFrom("", local) },
    { key: "door-test", kind: "agent", files: ["door-test/agent.yaml", "door-test/policies.yaml"], config: agentFrom("door-test/", local) },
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
