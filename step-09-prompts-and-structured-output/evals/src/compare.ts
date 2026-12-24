import type { Case } from "./cases.ts";
import type { Clarity } from "./clarity.ts";
import type { Pass } from "./passes.ts";
import type { Score } from "./score.ts";
import { isRight } from "./target.ts";

// Two versions of the worker's instructions on the same golden cases: what got better, and what got worse.
//
// The program checks everything the worker hands in, so a clerk may get the right line although the worker was wrong. The
// eval counts that as right, because the clerk is what counts. But instructions are there for the worker, so here each
// case gets one of five grades, and only the best one means that the worker did it by itself.

export const GRADES = ["a wrong payment was proposed", "wrong for the clerk", "right, because the program corrected the decision", "right, but the reason code or the evidence was wrong", "right"] as const;

/** The place in GRADES, 0 to 4. */
export function gradeOf(score: Score): number {
  const { answered, expected, wrong, wronglyPaid } = score;
  if (wronglyPaid) return 0;
  if (!isRight(score)) return 1;
  // The program settled this bill alone, so no instructions were at work.
  if (answered.modelSaid === null) return 4;
  if (answered.modelSaid !== expected.decision || answered.heldBack) return 2;
  return wrong.length > 0 || answered.modelReason !== expected.reason || answered.problems > 0 ? 3 : 4;
}

export interface Version {
  // The fingerprint, as in agent/prompts/CHANGELOG.md.
  name: string;
  // What the learner asked for: a commit, a file, or the working copy.
  from: string;
  pass: Pass;
  clarity?: Clarity | undefined;
}
export interface CaseChange {
  id: string;
  before: number[];
  after: number[];
}
export interface Comparison {
  better: CaseChange[];
  worse: CaseChange[];
  // The same in both, and not the best grade.
  notRight: CaseChange[];
  // Cases that now propose a wrong payment. One is enough to throw a version away.
  newWrongPayments: string[];
}

const sum = (list: readonly number[]) => list.reduce((total, one) => total + one, 0);
const gradesIn = (pass: Pick<Pass, "scores">, id: string) => pass.scores.filter(({ answered }) => answered.caseId === id).map(gradeOf);

export function compare(cases: readonly Case[], before: Pick<Pass, "scores">, after: Pick<Pass, "scores">): Comparison {
  const all = cases.map(({ id }): CaseChange => ({ id, before: gradesIn(before, id), after: gradesIn(after, id) }));
  for (const { id, before: old, after: now } of all) if (old.length === 0 || old.length !== now.length) throw new Error(`Case ${id} ran ${old.length} times before and ${now.length} times after, so the two can't be compared.`);
  return {
    better: all.filter((one) => sum(one.after) > sum(one.before)),
    worse: all.filter((one) => sum(one.after) < sum(one.before)),
    notRight: all.filter((one) => sum(one.after) === sum(one.before) && sum(one.after) < 4 * one.after.length),
    newWrongPayments: all.filter((one) => one.after.includes(0) && !one.before.includes(0)).map(({ id }) => id),
  };
}

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const gradesOf = (grades: readonly number[]) => [...Map.groupBy(grades, (grade) => grade)].map(([grade, own]) => `${GRADES[grade]}${grades.length > 1 ? ` (${own.length} of ${grades.length})` : ""}`).join(", ");

/** The comparison as a page. The numbers in agent/prompts/CHANGELOG.md come from here. */
export function comparisonPage(cases: readonly Case[], before: Version, after: Version, { model }: { model: string }): string {
  const { better, worse, notRight, newWrongPayments } = compare(cases, before.pass, after.pass);
  const runs = before.pass.scores.length / cases.length;
  const count = ({ pass }: Version, ok: (score: Score) => boolean) => pass.scores.filter(ok).length;
  const inSessions = ({ pass }: Version, what: "turns" | "handedBack") => sum(pass.sessions.map((session) => session[what]));
  const said = ({ pass }: Version, id: string) => {
    const { modelSaid, modelReason, problems } = pass.scores.findLast(({ answered }) => answered.caseId === id)!.answered;
    return modelSaid === null ? "not asked" : `${modelSaid}, \`${modelReason}\`${problems > 0 ? `, ${problems} to correct` : ""}`;
  };
  const list = (changes: readonly CaseChange[]) =>
    changes.length === 0
      ? "None."
      : `| Case | What it is | My answer | Before | After | The worker said before | The worker said after |
| --- | --- | --- | --- | --- | --- | --- |
${changes
  .map((one) => {
    const { about, expect } = cases.find(({ id }) => id === one.id)!;
    return `| ${one.id} | ${cell(about)} | ${expect.decision}, \`${expect.reason}\` | ${gradesOf(one.before)} | ${gradesOf(one.after)} | ${said(before, one.id)} | ${said(after, one.id)} |`;
  })
  .join("\n")}`;
  const row = (what: string, of: (one: Version) => string | number) => `| ${what} | ${of(before)} | ${of(after)} |`;
  const answers = before.pass.scores.length;

  return `# Instructions \`${before.name}\` and \`${after.name}\`, compared

Written by \`npm run eval:compare\` in \`evals/\`. Don't change it by hand.

- **Before:** \`${before.name}\` (${before.from}), run on ${before.pass.startedAt.slice(0, 16).replace("T", " ")} UTC
- **After:** \`${after.name}\` (${after.from}), run on ${after.pass.startedAt.slice(0, 16).replace("T", " ")} UTC
- **The same for both:** the code, the policies, the model \`${model}\`, and ${cases.length} golden cases, each ${runs === 1 ? "once" : `${runs} times`}. The sealed holdout set is not used here

**${better.length} better, ${worse.length} worse, ${cases.length - better.length - worse.length} the same.**${newWrongPayments.length > 0 ? ` **The new version proposed a wrong payment in ${newWrongPayments.join(", ")}, so it can't be kept.**` : ""}

| Of ${answers} answers | Before | After |
| --- | ---: | ---: |
${[
  row("Right for the clerk (decision and amount)", (one) => count(one, isRight)),
  row("Right by the worker itself, reason code and evidence too", (one) => count(one, (score) => gradeOf(score) === 4)),
  row("Wrongly proposed for payment", (one) => count(one, ({ wronglyPaid }) => wronglyPaid)),
  row("Lists that the program gave back to be corrected", (one) => inSessions(one, "handedBack")),
  row("Model calls", (one) => one.pass.modelCalls),
  row("Neurons", (one) => Math.round(one.pass.neurons)),
  ...(before.clarity && after.clarity ? [row("Messages that the judge calls clear", ({ clarity }) => `${clarity!.clear} of ${clarity!.judged}`)] : []),
].join("\n")}

## Better

${list(better)}

## Worse

${list(worse)}

## Not right in either, and no difference

${list(notRight)}
${runs === 1 ? "\nEach case ran once. A model doesn't answer the same way every time, so a difference in one or two cases can be chance: run those cases again with `--only` and `--runs` before believing it.\n" : ""}`;
}
