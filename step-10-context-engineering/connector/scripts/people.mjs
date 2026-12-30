// Makes the four people who try the portal, with new passwords. The two companies must be there first
// (npm run company:create). Only someone who can write to this server's D1 database can do it.
//
//   npm run people:create                  on this computer
//   npm run people:create -- --remote      on the deployed server
//
// The passwords never appear on screen: they go into .env.people, or .env.people.deploy, which Git ignores.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { query } from "./d1.mjs";
import { PEOPLE, personSql } from "./people-lib.mjs";

const remote = process.argv.includes("--remote");
const NAME = remote ? ".env.people.deploy" : ".env.people";
const FILE = fileURLToPath(new URL(`../${NAME}`, import.meta.url));

try {
  // Never write a password into a file Git could commit.
  execFileSync("git", ["check-ignore", "-q", FILE]);
  const lines = ["# The portal's test people, written by npm run people:create. Never commit this file or paste it into a chat."];
  for (const person of PEOPLE) {
    const { password, sql } = await personSql(person);
    const [made] = query(sql, { remote });
    if (!made) throw new Error(`There is no company ${person.company} on this server, so ${person.name} was not made. Run npm run company:create first.`);
    lines.push(`${person.key}_EMAIL=${person.email}`, `${person.key}_PASSWORD=${password}`);
    writeFileSync(FILE, `${lines.join("\n")}\n`, { mode: 0o600 });
    console.log(`${person.name} (${person.email}) is ${made.role} of ${made.company}.`);
  }
  console.log(`Their passwords are in connector/${NAME} (not shown).`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
