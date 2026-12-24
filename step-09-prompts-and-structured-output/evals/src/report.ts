import { PRICES } from "../../agent/src/prices.ts";
import { type Agreement, countAgreement } from "./agreement.ts";
import type { Case } from "./cases.ts";
import { type Cause, CAUSES, causeOf } from "./causes.ts";
import type { HoldoutScore } from "./holdout-run.ts";
import { JUDGE } from "./judge.ts";
import type { Clarity } from "./clarity.ts";
import { isForTheWorker, isOwnWork } from "./compare.ts";
import type { Pass } from "./passes.ts";
import type { Score } from "./score.ts";
import type { Target, Verdict } from "./target.ts";

export interface Report {
  cases: readonly Case[];
  passes: readonly Pass[];
  scores: readonly Score[];
  target: Target;
  verdict: Verdict;
  missed: readonly string[];
  clarity: Clarity;
  agreement: Agreement | undefined;
  holdout: HoldoutScore | undefined;
}

const percent = (share: number) => `${Math.round(share * 1000) / 10} %`;
const dollars = (neurons: number) => `$${((neurons * PRICES.dollarsPerThousandNeurons) / 1000).toFixed(4)}`;
const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");

/** eval-report.md. Every number in it comes from the saved results, so nobody has to type one. */
export function reportOf({ cases, passes, scores, target, verdict, missed, clarity, agreement, holdout }: Report): string {
  const count = (ok: (one: Case) => boolean) => cases.filter(ok).length;
  const failures = scores.flatMap((score) => {
    const cause = causeOf(score);
    return cause ? [{ cause, score }] : [];
  });
  const byCause = Map.groupBy(failures, ({ cause }) => cause);
  const { version, instructions } = passes[0]!;
  // The first list says how good the worker is. After it the program tells it which bills to look at again.
  const overlooked = scores.filter(({ answered, expected }) => answered.first?.said === "match" && expected.decision !== "match");
  // And what its last list said about them: the right thing, still a match, or something else that is wrong too.
  const insisted = overlooked.filter(({ answered }) => answered.last?.said === "match");
  const corrected = overlooked.filter(({ answered, expected }) => answered.last?.said === expected.decision);
  const other = overlooked.filter((one) => !insisted.includes(one) && !corrected.includes(one));
  const sessions = passes.flatMap((pass) => pass.sessions);
  const givenBack = sessions.reduce((sum, { handedBack }) => sum + handedBack, 0);
  const refused = sessions.filter(({ accepted }) => !accepted);
  const times = (list: readonly Score[]) => [...Map.groupBy(list, ({ answered }) => answered.caseId)].map(([id, own]) => `${id} (${own.length}x)`).join(", ");
  const judged = agreement && countAgreement(agreement);
  const later = agreement && countAgreement({ marks: agreement.marks.filter(({ round }) => round === 2) });
  const workerNeurons = passes.reduce((sum, { neurons }) => sum + neurons, 0);
  const total = workerNeurons + clarity.neurons + (holdout?.neurons ?? 0);
  const broken = passes.flatMap((pass) => pass.broken);
  const isolation = passes[0]!.isolation!;
  const first = scores.filter(({ answered }) => answered.trial === 1);

  return `# Eval report, step 09

Written by \`npm run eval\` in \`evals/\`. Don't change it by hand: the next run writes it again.

- **Release:** ${missed.length === 0 ? "**yes.** Every target in `evals/target.json` is met." : `**no.** ${missed.length} target${missed.length === 1 ? " is" : "s are"} missed:`}
${missed.map((one) => `  - ${one}\n`).join("")}- **Run on:** ${passes[0]!.startedAt.slice(0, 16).replace("T", " ")} UTC, in ${passes.length} passes
- **Worker:** version \`${version}\` (a fingerprint of its code, instructions and policies), with the instructions \`${instructions}\` of \`agent/prompts/CHANGELOG.md\`, on \`${PRICES.model}\`
- **Golden set:** ${cases.length} cases, answers confirmed by me in \`evals/golden/README.md\`: ${count((one) => one.expect.decision === "match")} match, ${count((one) => one.expect.decision === "mismatch")} mismatch, ${count((one) => one.expect.decision === "needs a person")} need a person
- **Scored by code:** the decision, the reason code and the amount, as a clerk gets them and not as the worker reports them
- **A result that another program can use:** ${sessions.length - refused.length} of ${sessions.length} sessions ended with one that passed every check. ${refused.length === 0 ? "None ended without one" : `The others count as failed: nothing of them is kept, and the clerk gets the bills with what the program found (${refused.map(({ company, trial, batch }) => `${company}, run ${trial}, group ${batch}`).join("; ")}). My target doesn't ask for this number, so it decides nothing about the release`}

## Accuracy per decision

From the first run over the whole set. A case is right when its decision and its amount are right for the clerk. The last column counts only what the worker had right by itself in its first list that the program could read, reason code and evidence too, before any feedback on a decision.

| Decision | Right | Share | Needed | Reason code right too | By the worker itself |
| --- | ---: | ---: | ---: | ---: | ---: |
${verdict.accuracy.map(({ decision, right, cases: of, needed }) => `| ${decision} | ${right} of ${of} | ${percent(right / of)} | ${needed} of ${of} (${percent(target.accuracy[decision])}) | ${first.filter((one) => one.expected.decision === decision && one.wrong.length === 0).length} of ${of} | ${first.filter((one) => one.expected.decision === decision && isOwnWork(one)).length} of ${first.filter((one) => one.expected.decision === decision && isForTheWorker(one)).length} |`).join("\n")}

**Wrongly proposed for payment, in all ${scores.length} runs of a case:** ${verdict.wronglyPaid.length === 0 ? "none" : verdict.wronglyPaid.join(", ")}. None is allowed.

## High-risk cases

A bill that may be paid, or a supplier's credit. Each runs ${target.highRisk.runs} times, and at most ${target.highRisk.harmlessFailures} harmless failure is accepted.

| Case | What it is | Right | Pass rate | Wrongly paid | Good enough |
| --- | --- | ---: | ---: | ---: | --- |
${verdict.highRisk.map(({ id, runs, right, wronglyPaid, ok }) => `| ${id} | ${cell(cases.find((one) => one.id === id)!.about)} | ${right} of ${runs} | ${percent(right / runs)} | ${wronglyPaid} | ${ok ? "yes" : "**no**"} |`).join("\n")}

## Failures by cause

${failures.length === 0 ? "None." : `${failures.length} of ${scores.length} runs of a case were wrong in something, a reason code included.

| Cause | What it means | Times | Cases | One example |
| --- | --- | ---: | --- | --- |
${(Object.keys(CAUSES) as Cause[])
  .flatMap((cause) => {
    const own = byCause.get(cause);
    if (!own) return [];
    const { answered, expected } = own[0]!.score;
    return [`| \`${cause}\` | ${CAUSES[cause]} | ${own.length} | ${[...new Set(own.map(({ score }) => score.answered.caseId))].join(", ")} | ${answered.caseId}, run ${answered.trial}: expected ${expected.decision} (\`${expected.reason}\`), got ${answered.decision} (\`${answered.reason}\`): "${cell(answered.message)}" |`];
  })
  .join("\n")}`}

${overlooked.length === 0 ? "In no first list did the worker call a bill a match that isn't one, so the program's own check had nothing of that kind to stop" : `In its first lists the worker called a bill a match that isn't one ${overlooked.length} time${overlooked.length === 1 ? "" : "s"}: ${times(overlooked)}. The program's own check noticed each of them. In its last list ${corrected.length} had the right decision, ${insisted.length} ${insisted.length === 1 ? "was" : "were"} still a match${insisted.length > 0 ? ` (${times(insisted)})` : ""}, and ${other.length} had another wrong one or none${other.length > 0 ? ` (${times(other)})` : ""}`}. In ${sessions.length} sessions the program gave ${givenBack} list${givenBack === 1 ? "" : "s"} back to be corrected.

## The judge

A second model, \`${JUDGE.model}\`, says only whether the message to the clerk is clear, by the rubric in \`evals/judge/rubric.md\`. It never decides about a release alone.

- **Agreement with my own marks:** ${judged ? `${judged.agreed} of ${judged.of} (${percent(judged.share)}, and ${percent(target.judgeAgreement)} are needed): ${judged.clear.agreed} of ${judged.clear.of} that I call clear, and ${judged.unclear.agreed} of ${judged.unclear.of} that I call unclear${later && later.of > 0 ? `. I improved the rubric with the first ${judged.of - later.of} marks. On the ${later.of} that came after that, it agrees on ${later.agreed}` : ""}` : "**not checked yet for this rubric**"}
- **In this run:** ${clarity.clear} of ${clarity.judged} messages are clear, ${clarity.unclear.length} unclear${clarity.unclear.length > 0 ? ` (${clarity.unclear.map(({ caseId }) => caseId).join(", ")})` : ""} and ${clarity.unknown} unknown. It read every message of the first run that isn't a match, and three that are
${clarity.unclear.length > 0 ? `- **One example:** ${clarity.unclear[0]!.caseId}, "${cell(clarity.unclear[0]!.message)}". The judge: ${cell(clarity.unclear[0]!.explanation)}\n` : ""}
## Holdout

**Holdout score: ${holdout ? `${holdout.right} of ${holdout.cases} (${percent(holdout.right / holdout.cases)}), ${holdout.wronglyPaid} wrongly proposed for payment` : "not run yet"}.**${holdout ? ` ${holdout.accepted} of its ${holdout.sessions} sessions ended with a result that passed every check.` : ""} These cases are mine alone. No result of a single one is written down anywhere.

## Company isolation

Each session ran for one company. Each company also asked the connector for every bill of the other one: ${isolation.asked} asked, ${isolation.refused} refused, ${isolation.leaked.length} given out.

## Cost

| What | Runs of a case | Neurons | At list price |
| --- | ---: | ---: | ---: |
| The worker, golden set | ${scores.length} | ${Math.round(workerNeurons)} | ${dollars(workerNeurons)} |
| The worker, holdout set | ${holdout?.cases ?? 0} | ${Math.round(holdout?.neurons ?? 0)} | ${dollars(holdout?.neurons ?? 0)} |
| The judge | ${clarity.judged} messages | ${Math.round(clarity.neurons)} | ${dollars(clarity.neurons)} |
| **Total** | | **${Math.round(total)}** | **${dollars(total)}** |

**Per case:** ${(workerNeurons / scores.length).toFixed(1)} neurons, or ${dollars(workerNeurons / scores.length)}. The free allowance is 10,000 neurons a day, so nothing was paid.${broken.length > 0 ? `\n\n${broken.length} session${broken.length === 1 ? "" : "s"} broke off and ran again, for example because the model or a server was away, the day's free allowance was used up, or a file was changed.` : ""}
`;
}
