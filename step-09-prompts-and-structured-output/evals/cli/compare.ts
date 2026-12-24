import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { committedInstructions, fingerprint, main, readInstructions, stop } from "../../agent/cli/files.ts";
import { PRICES } from "../../agent/src/prices.ts";
import { goldenCases } from "../src/cases.ts";
import { clarityOf, messagesOf } from "../src/clarity.ts";
import { comparisonPage, type Version } from "../src/compare.ts";
import { isStill, keyOf, RESULTS, runPass } from "../src/passes.ts";
import { NO_RESULT, rehearsal } from "../src/rehearsal.ts";
import { withNeeded } from "../src/seed.ts";
import { workerVersion } from "../src/version.ts";
import { account } from "../src/workers-ai.ts";

// Runs the golden set on two versions of the worker's instructions, and says case by case what got better or worse.
//
//   npm run eval:compare                          the committed instructions, and the ones in the file now
//   npm run eval:compare -- HEAD~1 HEAD           two commits. "now" is the file, and a path to a .md file works too
//   npm run eval:compare -- --messages            the judge also reads the messages to the clerk, of both
//   npm run eval:compare -- --only LT-15,KF-04 --runs 3   some cases, several times. It is shown and not written down
//   npm run eval:compare -- --rehearse HEAD other.md      a program takes the model's place, and does worse the second time
//
// Each version runs once, and is saved. So after a break it goes on, and a version that ran before costs nothing.
const STEP = join(import.meta.dirname, "../..");

function instructionsOf(which: string): { from: string; text: string } {
  if (which === "now") return { from: "agent/prompts/instructions.md as it is now", text: readInstructions() };
  if (which.endsWith(".md")) {
    const file = resolve(which);
    return existsSync(file) ? { from: relative(STEP, file).replaceAll("\\", "/"), text: readFileSync(file, "utf8").replaceAll("\r\n", "\n").trimEnd() } : stop(`There is no file ${which}.`);
  }
  return { from: `commit ${which}`, text: committedInstructions(which) ?? stop(`${which} has no agent/prompts/instructions.md. Commit the instructions first, or give two versions: npm run eval:compare -- <before> <after>`) };
}

main(async () => {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { only: { type: "string" }, runs: { type: "string", default: "1" }, fresh: { type: "boolean", default: false }, messages: { type: "boolean", default: false }, rehearse: { type: "boolean", default: false } } });
  if (![0, 2].includes(positionals.length)) stop("Give two versions, or none for the committed one and the file.");
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1 || runs > 5) stop("--runs takes 1 to 5.");
  const both = (positionals.length === 2 ? positionals : ["HEAD", "now"]).map(instructionsOf);
  const [old, now] = both.map(({ text }) => fingerprint(text)) as [string, string];
  if (old === now) stop(`Both are ${old}, so there is nothing to compare. Change agent/prompts/instructions.md first.`);

  const cases = values.only ? withNeeded(goldenCases(), values.only.split(",")) : goldenCases();
  const trials = Array.from({ length: runs }, (_, i) => i + 1);
  const versions: Version[] = [];
  // Both before the first run, so a change of the code between the two runs is noticed.
  const workers = both.map(({ text }) => workerVersion(text));
  if (values.rehearse) console.log(NO_RESULT);
  // One after the other: both use the same places on this computer.
  for (const [i, { from, text }] of both.entries()) {
    const { to, folder, ask } = values.rehearse ? rehearsal(goldenCases(), { worse: i === 1 }) : { to: account, folder: RESULTS, ask: undefined };
    const name = fingerprint(text);
    const version = workers[i]!;
    isStill(version, text)();
    console.log(`Instructions ${name}, ${from}`);
    const pass = await runPass({ name: `compare-${name}-${keyOf({ cases, trials }, version)}`, cases, trials, isolation: !values.only }, { instructions: text, to, fresh: values.fresh, say: (line) => console.log(line), folder, ask });
    versions.push({ name, from, pass, ...(values.messages && { clarity: await clarityOf(messagesOf(cases, pass.scores), { to, fresh: values.fresh, name: `clarity-${name}`, folder, ask }) }) });
  }
  const page = comparisonPage(cases, versions[0]!, versions[1]!, { model: PRICES.model });
  console.log(`\n${page}`);
  if (values.only || values.rehearse) return;
  const folder = join(import.meta.dirname, "../comparisons");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${old}-${now}.md`), page);
  console.log(`Written to evals/comparisons/${old}-${now}.md.`);
});
