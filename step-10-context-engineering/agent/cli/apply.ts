import { parseArgs } from "node:util";
import { formatPlan, makePlan } from "./apply-plan.ts";
import { hostSettings, main, MONTH_END, readFiles, readInstructions, readLock, refuseUncommitted, ROOT, stop, writeLock } from "./files.ts";
import { Host } from "./host.ts";

// Makes the live agent and environment what the files say.
//
//   npm run apply                     shows the plan and changes nothing
//   npm run apply -- --confirm <id>   carries out that plan, and only that one
//   add --local for the copy on this computer
//
// It takes only the instructions that are committed, so the history always says what the worker was told and when.
main(async () => {
  const { values } = parseArgs({ options: { local: { type: "boolean", default: false }, confirm: { type: "string" } } });
  const instructions = readInstructions();
  refuseUncommitted(instructions);
  refuseUncommitted(readInstructions(ROOT, MONTH_END), ROOT, MONTH_END);
  const settings = hostSettings(values.local);
  const host = new Host(settings);
  const lock = readLock(values.local, settings.url);
  const plan = await makePlan(readFiles(values.local, instructions), lock, await host.resources(), (one) => host.config(one.kind, one));
  if (plan.refusals.length > 0) {
    stop(`REFUSED. The live side is not what the last apply left behind:\n${plan.refusals.map((line) => `  - ${line}`).join("\n")}\nNothing was changed. Find out who did it and why, and put the change into the files if it should stay.`);
  }
  console.log(formatPlan(plan, settings.url));
  const todo = plan.changes.filter((change) => change.action !== "unchanged");
  if (todo.length === 0) return;
  if (values.confirm === undefined) return console.log(`\nTo carry it out: npm run apply -- ${values.local ? "--local " : ""}--confirm ${plan.id}`);
  if (values.confirm !== plan.id) stop(`\nREFUSED. You confirmed plan ${values.confirm}, and this is plan ${plan.id}: something has changed since you looked. Read it again.`);

  console.log("");
  for (const { key, wanted, action } of todo) {
    const before = lock.resources[key];
    // The host refuses when somebody was faster and the version is no longer the one in the lock.
    const made = await host.write(wanted.kind, { config: wanted.config, ...(before && { id: before.id, expected_version: before.version }) });
    // After each one, so a plan that stops halfway leaves a lock file that is right.
    lock.resources[key] = { kind: made.kind, name: made.name, id: made.id, version: made.version, hash: made.hash };
    writeLock(values.local, lock);
    console.log(`${action === "create" ? "Created" : "Updated"} ${made.kind} ${made.name}: ${made.id}, version ${made.version}`);
  }
});
