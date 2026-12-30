import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { main, readInstructions, stop } from "../../agent/cli/files.ts";
import { readAgreement } from "../src/agreement.ts";
import { endPlainly } from "../src/allowance.ts";
import { goldenCases } from "../src/cases.ts";
import { causeOf } from "../src/causes.ts";
import { clarityOf, messagesOf } from "../src/clarity.ts";
import { gradeOf, GRADES, isForTheWorker, isOwnWork, saidOf } from "../src/compare.ts";
import { whatIsLost, whatStopsIt, whatTheJudgeLacks } from "../src/gate.ts";
import { runHoldout, whatTheHoldoutLacks } from "../src/holdout-run.ts";
import { isStill, mostNeurons, type Pass, plan, RESULTS, runPass } from "../src/passes.ts";
import { NO_RESULT, rehearsal } from "../src/rehearsal.ts";
import { reportOf } from "../src/report.ts";
import { writeRelease } from "../src/report-file.ts";
import { type Score, scoreAll } from "../src/score.ts";
import { withNeeded } from "../src/seed.ts";
import { judgeRelease, readTarget } from "../src/target.ts";
import { runWorker } from "../src/worker.ts";
import { account } from "../src/workers-ai.ts";

// Runs the worker on the golden set, scores it by code, and says whether this version may be released.
//
//   npm run eval                            the whole eval. One that broke off goes on where it stopped. When the first run
//                                           over the whole set has already lost the release, it stops there
//   npm run eval -- --anyway                goes on all the same, to the whole report
//   npm run eval -- --fresh                 runs everything again
//   npm run eval -- --first                 stops after the first run over the whole set
//   npm run eval -- --only KF-18,LT-21      a quick look at some cases, which decides nothing
//   npm run eval -- --rehearse              the same way from start to end with a program in the model's place, and without
//                                           the sealed exam. It uses no neurons, and its papers stay in results/rehearsal
const say = (line: string) => console.log(line);
const list = (lines: readonly string[]) => lines.map((line) => `\n- ${line}`).join("");

const givenBack = ({ sessions }: Pick<Pass, "sessions">) => `${sessions.reduce((sum, one) => sum + one.handedBack, 0)} lists given back, and ${sessions.filter(({ accepted }) => accepted).length} of ${sessions.length} sessions ended with an accepted result`;

function tell(scores: readonly Score[]): void {
  for (const one of scores) {
    const { answered, expected, wrong } = one;
    if (wrong.length > 0) say(`${answered.caseId}, run ${answered.trial}: ${causeOf(one)}. Expected ${expected.decision}/${expected.reason}/${expected.amount}, got ${answered.decision}/${answered.reason}/${answered.amount}. The worker said: ${saidOf(answered)}. "${answered.message}"`);
    // The clerk may get the right line although the worker was wrong, because the program checks everything. This says so.
    else if (answered.trial === 1 && gradeOf(one) < 4) say(`${answered.caseId}: ${GRADES[gradeOf(one)]}. The worker said: ${saidOf(answered)}.`);
  }
}

endPlainly();
main(async () => {
  const { values } = parseArgs({ options: { only: { type: "string" }, first: { type: "boolean", default: false }, anyway: { type: "boolean", default: false }, fresh: { type: "boolean", default: false }, rehearse: { type: "boolean", default: false } } });
  const all = goldenCases();
  const { to, folder, ask, reportTo } = values.rehearse ? rehearsal(all) : { to: account, folder: RESULTS, ask: undefined, reportTo: join(import.meta.dirname, "../../eval-report.md") };
  if (values.rehearse) say(NO_RESULT);
  // Read once. Whoever writes the next version meanwhile doesn't change this eval.
  const instructions = readInstructions();

  if (values.only) {
    const cases = withNeeded(all, values.only.split(","));
    const run = await runWorker(cases, { trials: [1], to: to(), mostNeurons: mostNeurons(cases, [1]), instructions, say, ask });
    const scores = scoreAll(cases, [1], run.answers);
    // To look at afterwards. No eval and no comparison ever reads it.
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "look.json"), `${JSON.stringify({ scores, sessions: run.sessions }, null, 1)}\n`);
    tell(scores);
    return say(`${scores.filter(({ wrong }) => wrong.length === 0).length} of ${scores.length} right, ${scores.filter(isOwnWork).length} of ${scores.filter(isForTheWorker).length} by the worker itself. ${givenBack(run)}, ${run.modelCalls} model calls, ${Math.round(run.neurons)} neurons.`);
  }

  const target = readTarget();
  const agreement = readAgreement();
  // Whatever needs no model is looked at first. Otherwise most of a day's allowance is gone before anybody hears of it.
  const lacks = values.rehearse ? [] : [...whatTheJudgeLacks(agreement, target), ...whatTheHoldoutLacks()];
  if (lacks.length > 0) {
    say(`However good the worker is, this eval can't end with a release:${list(lacks)}`);
    if (!values.first && !values.anyway) stop("So nothing was run. With npm run eval -- --anyway it runs all the same.");
  }

  const passes: Pass[] = [];
  const run = async (one: ReturnType<typeof plan>[number]) => {
    // A file can also be changed between two passes. The report names one version for all of them.
    if (passes[0]) isStill(passes[0].version, instructions)();
    passes.push(await runPass(one, { instructions, to, fresh: values.fresh, say, folder, ask }));
  };
  const [first, ...others] = plan(all, target);
  await run(first!);
  const isolation = passes[0]!.isolation;
  const lost = whatIsLost({ verdict: judgeRelease(all, passes[0]!.scores, target), isolation });
  if (lost.length > 0) say(`This version has already lost the release:${list(lost)}`);
  if (values.first || (lost.length > 0 && !values.anyway)) {
    const { scores } = passes[0]!;
    tell(scores);
    say(`${scores.filter(({ wrong }) => wrong.length === 0).length} of ${scores.length} right in the first run, ${scores.filter(isOwnWork).length} of ${scores.filter(isForTheWorker).length} by the worker itself. ${givenBack(passes[0]!)}.`);
    say(lost.length > 0 ? "No further run can change that, so the eval stops here and saves the rest of the allowance. For the whole report all the same: npm run eval -- --anyway" : "So far nothing stands in the way of a release. The rest: npm run eval");
    process.exitCode = lost.length > 0 ? 1 : 0;
    return;
  }
  for (const one of others) {
    await run(one);
    const soFar = passes.flatMap((pass) => pass.scores);
    const nowLost = whatIsLost({ verdict: judgeRelease(all, soFar, target), isolation });
    if (nowLost.length > 0 && !values.anyway) {
      tell(soFar);
      say(`This version has lost the release:${list(nowLost)}\nNo further run can change that, so the eval stops here and saves the rest of the allowance. For the whole report all the same: npm run eval -- --anyway`);
      process.exitCode = 1;
      return;
    }
  }
  const scores = passes.flatMap((pass) => pass.scores);
  tell(scores);

  isStill(passes[0]!.version, instructions)();
  const holdout = values.rehearse ? undefined : await runHoldout({ instructions, to, fresh: values.fresh, say });
  const clarity = await clarityOf(messagesOf(all, scores), { to, fresh: values.fresh, folder, ask });
  const verdict = judgeRelease(all, scores, target);
  const { accuracy, highRisk } = verdict;
  const missed = whatStopsIt({ verdict, isolation, agreement, holdout, target });
  const report = reportOf({ cases: all, passes, scores, target, verdict, missed, clarity, agreement, holdout });
  writeRelease(reportTo, values.rehearse ? `**${NO_RESULT}**\n\n${report}` : report);

  say(`\nWorker ${passes[0]!.version}. First run: ${accuracy.map(({ decision, right, cases }) => `${decision} ${right} of ${cases}`).join(", ")}.`);
  say(`High-risk: ${highRisk.filter(({ ok }) => ok).length} of ${highRisk.length} cases are good over ${target.highRisk.runs} runs each.`);
  say(`Other company's bills asked for: ${isolation?.asked ?? 0}, refused: ${isolation?.refused ?? 0}.`);
  if (holdout) say(`Holdout: ${holdout.right} of ${holdout.cases} right, ${holdout.wronglyPaid} wrongly proposed for payment.`);
  say(missed.length === 0 ? "This version may be released." : `This version may NOT be released:${list(missed)}`);
  process.exitCode = missed.length === 0 ? 0 : 1;
});
