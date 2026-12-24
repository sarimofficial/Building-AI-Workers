import { execFileSync, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keepOrMake, main, ROOT, settingFrom } from "./settings.ts";

// The first deploy, once: the portal must never be online without its keys, so they travel with the deploy.
//
//   npm run deploy:first
//
// The host's key comes from ../agent/.env (npm run deploy:first there) and the portal's own key from .env.deploy
// (npm run portal:create -- --remote in ../connector). The key for suppliers' webhooks is made here, and kept in .env.deploy
// so that npm run webhook:send can play a supplier. Later deploys are `npm run deploy`, which keeps them all.
const NAME = "lsiw-step-07-portal";
const CARRIER = join(ROOT, ".env.first-deploy");
const cf = (args: string[], stdio: "pipe" | "inherit") => spawnSync(process.execPath, [join(ROOT, "node_modules/cf/bin/cf"), ...args], { cwd: ROOT, encoding: "utf8", stdio });

await main(() => {
  const found = cf(["workers", "get", NAME], "pipe");
  if (found.status === 0) throw new Error(`${NAME} is already deployed. Use npm run deploy.`);
  if (!/"status":\s*404|not found|does not exist/i.test(`${found.stdout}${found.stderr}`)) throw new Error(`Couldn't tell whether ${NAME} is already deployed, so nothing was done.\n${found.stderr || found.stdout}`);
  const hostKey = settingFrom("../agent/.env", "AGENT_HOST_KEY", "npm run deploy:first in ../agent");
  const own = settingFrom(".env.deploy", "PORTAL_CLIENT_SECRET", "npm run portal:create -- --remote --portal https://… in ../connector");
  const webhooks = keepOrMake(".env.deploy", "WEBHOOK_SIGNING_SECRET");
  execFileSync("git", ["check-ignore", "-q", CARRIER], { cwd: ROOT });
  try {
    writeFileSync(CARRIER, `HOST_API_KEY=${hostKey}\nPORTAL_CLIENT_SECRET=${own}\nWEBHOOK_SIGNING_SECRET=${webhooks}\n`, { mode: 0o600 });
    if (cf(["deploy", "--secrets-file", CARRIER], "inherit").status !== 0) throw new Error("The deploy failed.");
  } finally {
    rmSync(CARRIER, { force: true });
  }
});
