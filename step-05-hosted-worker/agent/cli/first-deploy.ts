import { execFileSync, spawnSync, type SpawnSyncOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { main, ROOT, stop } from "./files.ts";

// The first deploy, once: the host must never be online without its key, so the key travels with the deploy.
//
//   npm run deploy:first
//
// It makes a random key that nobody sees, deploys with it, and writes the address and the key into .env for the scripts
// here. Later deploys are `npm run deploy`, which keeps the key.
const NAME = "lsiw-step-05-agent";
const SETTINGS = join(ROOT, ".env");
const CARRIER = join(ROOT, ".env.first-deploy");

const cf = (args: string[], options: SpawnSyncOptions = {}) => spawnSync(process.execPath, [join(ROOT, "node_modules/cf/bin/cf"), ...args], { cwd: ROOT, encoding: "utf8", ...options });

main(async () => {
  const found = cf(["workers", "get", NAME]);
  if (found.status === 0) stop(`${NAME} is already deployed. Use npm run deploy.`);
  if (!/"status":\s*404|not found|does not exist/i.test(`${found.stdout}${found.stderr}`)) stop(`Couldn't tell whether ${NAME} is already deployed, so nothing was done.\n${found.stderr || found.stdout}`);
  // Never write a key into a file Git could commit. This throws when it isn't ignored.
  for (const file of [CARRIER, SETTINGS]) execFileSync("git", ["check-ignore", "-q", file], { cwd: ROOT });

  const key = randomBytes(32).toString("base64url");
  try {
    writeFileSync(CARRIER, `HOST_API_KEY=${key}\n`, { mode: 0o600 });
    const deployed = cf(["deploy", "--secrets-file", CARRIER], { stdio: ["inherit", "pipe", "pipe"] });
    // The CLI writes its story, the address included, to the error stream.
    const said = `${deployed.stdout}${deployed.stderr}`;
    console.log(said);
    if (deployed.status !== 0) stop("The deploy failed, so .env was not changed.");
    const url = /https:\/\/lsiw-step-05-agent\.[a-z0-9-]+\.workers\.dev/.exec(stripVTControlCharacters(said))?.[0];
    const before = existsSync(SETTINGS) ? readFileSync(SETTINGS, "utf8").split(/\r?\n/).filter((line) => line && !/^AGENT_HOST_(URL|KEY)=/.test(line)) : [];
    writeFileSync(SETTINGS, `${[...before, `AGENT_HOST_URL=${url ?? ""}`, `AGENT_HOST_KEY=${key}`].join("\n")}\n`, { mode: 0o600 });
    console.log(url ? `The host is at ${url}. Its key is in agent/.env, and nowhere else on this computer.` : "Deployed, but the output names no address. Put it in agent/.env after AGENT_HOST_URL=.");
  } finally {
    rmSync(CARRIER, { force: true });
  }
});
