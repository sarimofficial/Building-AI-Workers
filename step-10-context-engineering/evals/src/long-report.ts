import { readFiles } from "../../agent/cli/files.ts";
import type { SessionEvent } from "../../agent/src/events.ts";
import { neurons, PRICES } from "../../agent/src/prices.ts";
import type { AgentConfig } from "../../agent/src/resources.ts";
import type { Case } from "./cases.ts";
import { isForTheWorker, saidOf } from "./compare.ts";
import { THIRDS, thirdOf } from "./long.ts";
import type { Score } from "./score.ts";
import { isRight } from "./target.ts";
import type { LongRun, LongWay, SessionRecord } from "./worker.ts";

// What the long runs say, per way and per third of the month. Only numbers: which way it will be is the learner's decision.

/** The names of the ways on the command line and in the report. */
export const WAY_OF = { today: "today", A: "everything", B: "editing", C: "progress_file" } as const satisfies Record<string, LongWay>;
export type WayName = keyof typeof WAY_OF;
const ABOUT: Record<WayName, string> = {
  today: "A new session for each group, as ordinary runs do it. No long conversation",
  A: "One conversation, and everything stays in it",
  B: "One conversation, and old results of the read tools are taken out",
  C: "As B, with the progress file and a forced restart",
};

export interface SavedLong extends Omit<LongRun, "answers"> {
  way: WayName;
  // Whether a restart was asked for, on top of what the way does itself.
  isForced: boolean;
  key: string;
  version: string;
  startedAt: string;
  scores: Score[];
}

const sum = (list: readonly number[]) => list.reduce((total, one) => total + one, 0);
type Call = Extract<SessionEvent, { type: "span.model_request_end" }>;
const callsIn = ({ events }: SessionRecord) => events.filter((event): event is Call => event.type === "span.model_request_end" && !event.is_error);

/** Lists of one group that the host took nothing from, for their form or for a bill of another group, before it took the first one. Nobody can score those. */
function refusedBefore(group: readonly SessionRecord[]): number {
  let refused = 0;
  let isClosed = false;
  for (const event of group.flatMap(({ events }) => events)) {
    // After these the result belongs to a list that the host had taken.
    if (event.type === "host.outer_check" || event.type === "user.tool_confirmation") isClosed = true;
    else if (event.type === "span.model_request_start") isClosed = false;
    else if (event.type === "agent.tool_result" && event.name === "submit_triage") {
      if (!event.is_error || isClosed) return refused;
      refused++;
    }
  }
  return refused;
}

export interface Measures {
  // Bills that a model judged. The program settles copies alone, and those are counted apart.
  bills: number;
  firstRight: number;
  refusedBefore: number;
  // The same, and also the reason code and the evidence, with nothing to correct.
  ownWork: number;
  // The verdict alone. A right verdict without its payment proposed is not right in the end.
  finalVerdict: number;
  finalRight: number;
  wronglyPaid: number;
  middleTokens: number;
  highestTokens: number;
  inputTokens: number;
  outputTokens: number;
  dollars: number;
  neurons: number;
  clearings: number;
  handedBack: number;
  // Calls that ended without an answer and are in the cost, at the most they can have cost. No token of theirs is known.
  unanswered: number;
}

/** `ids`: the bills that are counted. A group has bills of two thirds sometimes, and then what it used is shared by its bills. */
export function measure({ scores, sessions }: Pick<SavedLong, "scores" | "sessions">, ids: ReadonlySet<string>): Measures {
  const judged = scores.filter(isForTheWorker);
  const own = judged.filter(({ answered }) => ids.has(answered.caseId));
  // The session that ended a group has its answers, and the others of the group are there with the same number.
  const groupOf = new Map(sessions.map((session) => [session.id, session.batch]));
  const inGroup = (list: readonly Score[]) => Map.groupBy(list, ({ answered }) => groupOf.get(answered.session)!);
  const [all, mine] = [inGroup(judged), inGroup(own)];
  const shared = (of: (session: SessionRecord) => number) => sum(sessions.map((session) => (of(session) * (mine.get(session.batch)?.length ?? 0)) / Math.max(all.get(session.batch)?.length ?? 0, 1)));
  const touched = sessions.filter(({ batch }) => mine.has(batch));
  const perCall = touched.flatMap((session) => callsIn(session).map(({ model_usage: usage }) => usage.input_tokens)).toSorted((a, b) => a - b);
  const inputTokens = shared((session) => sum(callsIn(session).map(({ model_usage: usage }) => usage.input_tokens)));
  const outputTokens = shared((session) => sum(callsIn(session).map(({ model_usage: usage }) => usage.output_tokens)));
  return {
    bills: own.length,
    firstRight: own.filter(({ answered, expected }) => answered.first?.said === expected.decision).length,
    refusedBefore: sum([...Map.groupBy(touched, ({ batch }) => batch).values()].map(refusedBefore)),
    // Only the first list counts here: what happens later, such as a session that stops before it proposes, is in the final figures.
    ownWork: own.filter(({ answered: { first }, expected }) => first?.said === expected.decision && first.reason === expected.reason && first.problems === 0).length,
    finalVerdict: own.filter(({ answered, expected }) => answered.decision === expected.decision).length,
    finalRight: own.filter(isRight).length,
    wronglyPaid: own.filter(({ wronglyPaid }) => wronglyPaid).length,
    middleTokens: perCall[Math.floor((perCall.length - 1) / 2)] ?? 0,
    highestTokens: perCall.at(-1) ?? 0,
    inputTokens,
    outputTokens,
    dollars: shared(({ costUsd }) => costUsd),
    neurons: neurons({ inputTokens, outputTokens }),
    clearings: sum(touched.map(({ events }) => events.filter(({ type }) => type === "host.context_edited").length)),
    handedBack: sum(touched.map(({ handedBack }) => handedBack)),
    unanswered: sum(touched.map(({ events }) => events.filter((event) => event.type === "span.model_request_end" && event.is_error && event.cost_usd > 0).length)),
  };
}

/** The session that ended each group. One that was replaced in a restart did not. */
const lastOfGroups = ({ sessions }: SavedLong): SessionRecord[] => [...Map.groupBy(sessions, ({ batch }) => batch).values()].map((group) => group.at(-1)!);

/** Why a session ended, in the host's words. */
function stopOf({ events, stop }: SessionRecord): string {
  const last = events.findLast((event) => event.type === "session.status_idle");
  return last && "message" in last.stop_reason ? last.stop_reason.message : stop;
}

const whole = (value: number) => Math.round(value).toLocaleString("en-US");
const nameOf = ({ way, isForced }: SavedLong) => (isForced ? `${way}, with a forced restart` : way);

export type Policies = AgentConfig["policies"];
/** The worker's limits as they are in policies.yaml. */
export const policiesNow = (): Policies => (readFiles(true).find(({ key }) => key === "agent")!.config as AgentConfig).policies;
const limitsIn = ({ budget_usd, turns, active_minutes, invoices }: Pick<Policies["session"], "budget_usd" | "turns" | "active_minutes" | "invoices">) => `$${budget_usd}, ${turns} turns and ${active_minutes} minutes of work for a group of at most ${invoices} bills`;
/** Whether a run was done in one go, and how much of it came out of the file with the saved replies. */
function goneOn({ broken, replayed, restarted }: SavedLong): string {
  const brokeOff = broken.length > 0 ? `Broken off and gone on: ${broken.length} (${broken.join("; ")}).` : "";
  // A server that ends before the first reply leaves no trace in the run, and costs it nothing.
  if (replayed === 0) return brokeOff ? `${brokeOff} No reply was replayed.` : "It was not broken off after its first reply, and no reply was replayed.";
  // A second session that asks the same as the first one gets the first one's reply too.
  const how = brokeOff || (restarted === null ? "It was broken off and continued with saved replies." : "It was broken off and continued with saved replies, or its second session asked the same again.");
  return `${how} ${replayed} ${replayed === 1 ? "reply was" : "replies were"} replayed.`;
}

/** The section of eval-report.md. `runs`: the newest one of each way that has run. */
export function longSection(cases: readonly Case[], runs: readonly SavedLong[], note?: string, { session, month_end: job }: Policies = policiesNow()): string {
  const thirds = Array.from({ length: THIRDS }, (_, i) => ({ name: `${i + 1}`, ids: new Set(cases.filter(({ id }) => thirdOf(id) === i + 1).map(({ id }) => id)) }));
  const parts = [...thirds, { name: "all", ids: new Set(cases.map(({ id }) => id)) }];
  const copies = new Set(cases.filter(({ expect }) => expect.reason === "duplicate").map(({ id }) => id));
  const table = (head: string, row: (one: Measures) => string) =>
    `| Way | Third | ${head} |\n| --- | --- |${head.split("|").map(() => " ---: |").join("")}\n${runs.flatMap((run) => parts.map(({ name, ids }) => `| ${nameOf(run)} | ${name} | ${row(measure(run, ids))} |`)).join("\n")}`;
  const versions = new Set(runs.map(({ version }) => version));
  const missing = (Object.keys(WAY_OF) as WayName[]).filter((way) => !runs.some((run) => run.way === way && !run.isForced));
  const wrong = (run: SavedLong) => run.scores.filter((one) => isForTheWorker(one) && one.answered.first?.said !== one.expected.decision);

  return `## The month-end, in ${Object.keys(WAY_OF).length} ways

${note ? `**${note}**\n\n` : ""}Written by \`npm run eval:long\` in \`evals/\`. It says what each way did. It recommends none.

${runs
  .map((run) => {
    const restart = run.restarted !== null ? ` A second session took group ${run.restarted} over after the first one had read its bills.` : run.way === "C" || run.isForced ? " **The restart did not happen, so this run does not show what one does.**" : "";
    return `- **${nameOf(run)}:** ${ABOUT[run.way]}.${restart} Run on ${run.startedAt.slice(0, 16).replace("T", " ")} UTC, worker \`${run.version}\`. ${goneOn(run)}`;
  })
  .join("\n")}
${missing.length > 0 ? `\nNot run yet: ${missing.join(", ")}.\n` : ""}${versions.size > 1 ? "\n**These ways ran on different versions of the worker, so a difference between them can come from that.**\n" : ""}
The limits are not the same. The way "today" has those of an ordinary run: ${limitsIn(session)}. A, B and C have the month-end's: ${job ? `${limitsIn(job)}, and $${job.job_budget_usd} for the whole job` : "none are set now"}. A run that was continued has more working time than one that was not, because a saved reply comes at once and takes nearly nothing off the clock.

The same ${cases.length} bills each time, from \`evals/long/\`. The program settles the ${copies.size} copies alone, so ${cases.length - copies.size} bills are the model's, and only they are in the tables.

### Right or wrong

The first list is the main figure: the first one of a group that had the right form and only the group's bills. The program had not yet said anything about a verdict in it. A list that the host refused before that can't be scored, so those are counted beside it: a way with more of them looks better here than it is. The final figures are what the clerk gets, after the program has checked and corrected. Right in the end also needs the right payment to be proposed.

${table("Verdict right in the first list | Lists refused before it | With reason and evidence too | Right verdict in the end | Right in the end | Wrong payments proposed", (one) => `${one.firstRight} of ${one.bills} | ${one.refusedBefore} | ${one.ownWork} of ${one.bills} | ${one.finalVerdict} of ${one.bills} | ${one.finalRight} of ${one.bills} | ${one.wronglyPaid}`)}

Not right in the first list:

${runs.map((run) => `- **${nameOf(run)}:** ${wrong(run).map((one) => `${one.answered.caseId} (${one.expected.decision}; the worker said: ${saidOf(one.answered)})`).join("; ") || "none"}`).join("\n")}

Groups that did not end by themselves:

${runs.map((run) => `- **${nameOf(run)}:** ${lastOfGroups(run).filter(({ stop }) => stop !== "end_turn").map((session) => `group ${session.batch} (${stopOf(session)})`).join("; ") || "none"}`).join("\n")}

The copies, which no model sees: ${runs.map((run) => `${nameOf(run)} ${run.scores.filter((one) => copies.has(one.answered.caseId) && isRight(one)).length} of ${copies.size}`).join(", ")} right.

### Tokens and cost

${table("Input per call, middle | Input per call, highest | Input tokens | Output tokens | Cost | Neurons | Calls without an answer | Requests with old results taken out | Lists handed back", (one) => `${whole(one.middleTokens)} | ${whole(one.highestTokens)} | ${whole(one.inputTokens)} | ${whole(one.outputTokens)} | $${one.dollars.toFixed(4)} | ${whole(one.neurons)} | ${one.unanswered} | ${one.clearings} | ${one.handedBack}`)}

A group has 15 bills, so some groups have bills of two thirds. Then its tokens and its cost are shared by its bills, and its calls, removals, refused and returned lists count in both thirds. A call without an answer, for example after its time was up, is in the cost at the most it can have cost, and the tokens and neurons leave it out. So where there is one, a way can have used more neurons than the table says. The costs are list prices of \`${PRICES.model}\`; on the free plan nothing is charged.

### What this can't prove

- Each third has ${Math.round((cases.length - copies.size) / THIRDS)} bills of the model's, and each way ran once. A model doesn't answer the same way every time, so a difference of one to four bills proves nothing.
- C changes two things at once, the progress file and the restart. What each of them does alone is not measured.
- ${cases.length} bills don't fill the model's window. What happens when it is full is not shown here, and neither is a month of 600 bills.
- Nothing is summarised by a model here, so this says nothing about compaction. Claude Managed Agents does that by itself.
- Bills and answers are made by a program, with one known mistake each. Real ones can be wrong in other ways.`;
}
