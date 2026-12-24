import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fingerprint, readInstructions } from "../../agent/cli/files.ts";
import { readAgreement } from "../src/agreement.ts";
import { endPlainly } from "../src/allowance.ts";
import { goldenCases } from "../src/cases.ts";
import { causeOf } from "../src/causes.ts";
import { clarityOf, messagesOf } from "../src/clarity.ts";
import { gradeOf, GRADES } from "../src/compare.ts";
import { whatStopsIt } from "../src/gate.ts";
import { runHoldout } from "../src/holdout-run.ts";
import { plan, RESULTS, runPass, type Pass } from "../src/passes.ts";
import { reportOf } from "../src/report.ts";
import { type Score, scoreAll } from "../src/score.ts";
import { withNeeded } from "../src/seed.ts";
import { judgeRelease, readTarget } from "../src/target.ts";
import { workerVersion } from "../src/version.ts";
import { runWorker } from "../src/worker.ts";
import { account } from "../src/workers-ai.ts";

// Runs the worker on the golden set, scores it by code, and says whether this version may be released.
//
//   npm run eval                            the whole eval. One that broke off goes on where it stopped
//   npm run eval -- --fresh                 runs everything again
//   npm run eval -- --first                 stops after the first run over the whole set
//   npm run eval -- --only KF-18,LT-21      a quick look at some cases, which decides nothing
const { values } = parseArgs({ options: { only: { type: "string" }, first: { type: "boolean", default: false }, fresh: { type: "boolean", default: false } } });
const say = (line: string) => console.log(line);
endPlainly();
const all = goldenCases();

function tell(scores: readonly Score[]): void {
  for (const one of scores) {
    const { answered, expected, wrong } = one;
    if (wrong.length > 0) say(`${answered.caseId}, run ${answered.trial}: ${causeOf(one)}. Expected ${expected.decision}/${expected.reason}/${expected.amount}, got ${answered.decision}/${answered.reason}/${answered.amount}, and the model said ${answered.modelSaid}/${answered.modelReason}. "${answered.message}"`);
  }
}

if (values.only) {
  const cases = withNeeded(all, values.only.split(","));
  const run = await runWorker(cases, { trials: [1], to: account(), mostNeurons: 1500, say });
  const scores = scoreAll(cases, [1], run.answers);
  // To look at afterwards. No eval and no comparison ever reads it.
  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(join(RESULTS, "look.json"), `${JSON.stringify({ scores, sessions: run.sessions }, null, 1)}\n`);
  tell(scores);
  // The clerk may get the right line although the worker was wrong, because the program checks everything. This says so.
  for (const one of scores) if (one.wrong.length === 0 && gradeOf(one) < 4) say(`${one.answered.caseId}: ${GRADES[gradeOf(one)]}. The model said ${one.answered.modelSaid}/${one.answered.modelReason}, with ${one.answered.problems} to correct.`);
  say(`${scores.filter(({ wrong }) => wrong.length === 0).length} of ${scores.length} right, ${scores.filter((one) => gradeOf(one) === 4).length} by the worker itself. ${run.sessions.reduce((sum, one) => sum + one.handedBack, 0)} lists given back, ${run.modelCalls} model calls, ${Math.round(run.neurons)} neurons.`);
  process.exit();
}

const target = readTarget();
const version = workerVersion();
const passes: Pass[] = [];
for (const one of plan(all, target).slice(0, values.first ? 1 : undefined)) passes.push(await runPass(one, { version, to: account, fresh: values.fresh, say }));
const scores = passes.flatMap((pass) => pass.scores);
tell(scores);
if (values.first) {
  say(`${scores.filter(({ wrong }) => wrong.length === 0).length} of ${scores.length} right in the first run, which decides nothing yet.`);
  process.exit();
}

const holdout = await runHoldout({ version, to: account, fresh: values.fresh, say });
const clarity = await clarityOf(messagesOf(all, scores), { to: account, fresh: values.fresh });
const agreement = readAgreement();

const verdict = judgeRelease(all, scores, target);
const { accuracy, highRisk } = verdict;
const isolation = passes[0]!.isolation;
const missed = whatStopsIt({ verdict, isolation, agreement, holdout, target });
writeFileSync(join(import.meta.dirname, "../../eval-report.md"), reportOf({ version, instructions: fingerprint(readInstructions()), cases: all, passes, scores, target, verdict, missed, clarity, agreement, holdout }));

say(`\nWorker ${version}. First run: ${accuracy.map(({ decision, right, cases }) => `${decision} ${right} of ${cases}`).join(", ")}.`);
say(`High-risk: ${highRisk.filter(({ ok }) => ok).length} of ${highRisk.length} cases are good over ${target.highRisk.runs} runs each.`);
say(`Other company's bills asked for: ${isolation?.asked ?? 0}, refused: ${isolation?.refused ?? 0}.`);
if (holdout) say(`Holdout: ${holdout.right} of ${holdout.cases} right, ${holdout.wronglyPaid} wrongly proposed for payment.`);
say(missed.length === 0 ? "This version may be released." : `This version may NOT be released:\n- ${missed.join("\n- ")}`);
process.exitCode = missed.length === 0 ? 0 : 1;
