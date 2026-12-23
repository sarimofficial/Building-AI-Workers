// The first deploy, once: the Worker can't start without BETTER_AUTH_SECRET, so the secret has to travel with it.
//
//   npm run deploy:first
//
// It makes a random secret that nobody sees, deploys with it, and deletes the file that carried it. Later
// deploys are `npm run deploy`, which keeps the secret. A new secret would make the saved signing keys
// unreadable, so this stops when the Worker is already there.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cf } from "./d1.mjs";

const NAME = "lsiw-step-05-connector";
const FILE = fileURLToPath(new URL("../.env.first-deploy", import.meta.url));

const found = cf(["workers", "get", NAME]);
if (found.status === 0) {
  console.error(`${NAME} is already deployed. Use npm run deploy.`);
  process.exit(1);
}
if (!/"status":\s*404|not found|does not exist/i.test(`${found.stdout}${found.stderr}`)) {
  console.error(`Couldn't tell whether ${NAME} is already deployed, so nothing was done.\n${found.stderr || found.stdout}`);
  process.exit(1);
}
// Never write a secret into a file Git could commit.
execFileSync("git", ["check-ignore", "-q", FILE]);
try {
  writeFileSync(FILE, `BETTER_AUTH_SECRET=${randomBytes(48).toString("base64url")}\n`, { mode: 0o600 });
  process.exitCode = cf(["deploy", "--secrets-file", FILE], { stdio: "inherit" }).status ?? 1;
} finally {
  rmSync(FILE, { force: true });
}
