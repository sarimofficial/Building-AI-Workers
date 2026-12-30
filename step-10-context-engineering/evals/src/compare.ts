import { neurons } from "../../agent/src/prices.ts";
import type { Case } from "./cases.ts";
import type { Clarity } from "./clarity.ts";
import type { Pass } from "./passes.ts";
import { type Answered, type Given, isUnanswered, type Score } from "./score.ts";
import { isRight } from "./target.ts";

// Two versions of the worker's instructions on the same golden cases: what got better, and what got worse.
//
// The program checks everything the worker hands in, and gives a wrong list back. So a clerk may get the right line although
// the worker was wrong at first. The eval counts that as right, because the clerk is what counts. But instructions are there
// for the worker, so here each case gets one of five grades, and only the best one means that the worker did it by itself,
// in the first list that it handed in.

export const GRADES = ["a wrong payment was proposed", "wrong for the clerk", "right only because the program held or corrected it", "right, but the reason code or the evidence was wrong at first", "right"] as const;

/** The place in GRADES, 0 to 4. */
export function gradeOf(score: Score): number {
  const { answered, expected, wrong, wronglyPaid } = score;
  const { first, last } = answered;
  if (wronglyPaid) return 0;
  if (!isRight(score)) return 1;
  // The program settled this bill alone, so no instructions were at work. Or the worker gave no answer at all, and the
  // clerk has the bill only because the program holds back what nobody has checked.
  if (last === null) return isUnanswered(answered) ? 2 : 4;
  if (answered.heldBack || last.said !== expected.decision || first?.said !== expected.decision) return 2;
  return wrong.length === 0 && [first, last].every(({ reason, problems }) => reason === expected.reason && problems === 0) ? 4 : 3;
}

const given = ({ said, reason, problems }: Given) => `${said}, \`${reason}\`${problems > 0 ? `, ${problems} to correct` : ""}`;
/** What the worker itself said about a bill, before and after the program's feedback. */
export function saidOf(answered: Answered): string {
  const last = answered.last ? given(answered.last) : isUnanswered(answered) ? "no answer" : "not asked";
  if (!answered.first) return answered.last ? `nothing at first; after feedback ${last}` : last;
  const first = given(answered.first);
  return first === last ? last : `${first}; after feedback ${last}`;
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
const howOften = (grades: readonly number[], ok: (grade: number) => boolean) => grades.filter(ok).length;
/** Above 0: better. The clerk comes first: a case is worse when one run more goes wrong, however well the others went. */
function change({ before, after }: CaseChange): number {
  const wrongPayments = howOften(before, (grade) => grade === 0) - howOften(after, (grade) => grade === 0);
  const right = howOften(after, (grade) => grade > 1) - howOften(before, (grade) => grade > 1);
  return wrongPayments || right || sum(after) - sum(before);
}
const gradesIn = (pass: Pick<Pass, "scores">, id: string) => pass.scores.filter(({ answered }) => answered.caseId === id).map(gradeOf);

export function compare(cases: readonly Case[], before: Pick<Pass, "scores">, after: Pick<Pass, "scores">): Comparison {
  const all = cases.map(({ id }): CaseChange => ({ id, before: gradesIn(before, id), after: gradesIn(after, id) }));
  for (const { id, before: old, after: now } of all) if (old.length === 0 || old.length !== now.length) throw new Error(`Case ${id} ran ${old.length} times before and ${now.length} times after, so the two can't be compared.`);
  return {
    better: all.filter((one) => change(one) > 0),
    worse: all.filter((one) => change(one) < 0),
    notRight: all.filter((one) => change(one) === 0 && sum(one.after) < 4 * one.after.length),
    newWrongPayments: all.filter((one) => howOften(one.after, (grade) => grade === 0) > howOften(one.before, (grade) => grade === 0)).map(({ id }) => id),
  };
}

/** What the program settled before any model was asked is not the worker's, right or wrong. */
export const isForTheWorker = ({ answered }: Score): boolean => answered.last !== null || isUnanswered(answered);
/** Right in its first list, with nothing to correct. */
export const isOwnWork = (score: Score): boolean => score.answered.last !== null && gradeOf(score) === 4;

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const gradesOf = (grades: readonly number[]) => [...Map.groupBy(grades, (grade) => grade)].map(([grade, own]) => `${GRADES[grade]}${grades.length > 1 ? ` (${own.length} of ${grades.length})` : ""}`).join(", ");

/** The comparison as a page. The numbers in agent/prompts/CHANGELOG.md come from here. */
export function comparisonPage(cases: readonly Case[], before: Version, after: Version, { model }: { model: string }): string {
  const { better, worse, notRight, newWrongPayments } = compare(cases, before.pass, after.pass);
  const runs = before.pass.scores.length / cases.length;
  const count = ({ pass }: Version, ok: (score: Score) => boolean) => pass.scores.filter(ok).length;
  const inSessions = ({ pass }: Version, what: "turns" | "handedBack") => sum(pass.sessions.map((session) => session[what]));
  // With several runs, the one that went worst says most.
  const said = ({ pass }: Version, id: string) => saidOf(pass.scores.filter(({ answered }) => answered.caseId === id).toSorted((a, b) => gradeOf(a) - gradeOf(b))[0]!.answered);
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
  row("Right by the worker itself, in its first list that had the right form, reason code and evidence too", (one) => `${count(one, isOwnWork)} of ${count(one, isForTheWorker)}`),
  row("No answer from the worker", (one) => count(one, ({ answered }) => isUnanswered(answered))),
  row("Wrongly proposed for payment", (one) => count(one, ({ wronglyPaid }) => wronglyPaid)),
  row("Lists that the program gave back to be corrected", (one) => inSessions(one, "handedBack")),
  row("Sessions that ended without an accepted result", ({ pass }) => pass.sessions.filter(({ accepted }) => !accepted).length),
  // Only of sessions that came to their end. One that broke off for another reason would make its version look dearer.
  row("Model calls", ({ pass }) => sum(pass.sessions.map(({ events }) => events.filter(({ type }) => type === "span.model_request_end").length))),
  row("Neurons", ({ pass }) => Math.round(sum(pass.sessions.flatMap(({ events }) => events.map((event) => (event.type === "span.model_request_end" ? neurons({ inputTokens: event.model_usage.input_tokens, outputTokens: event.model_usage.output_tokens }) : 0)))))),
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
