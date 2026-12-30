import type { SessionEvent } from "../../agent/src/events.ts";
import { SessionView } from "../../agent/src/events.ts";
import type { Way } from "../../agent/src/resources.ts";
import { verdictOf } from "../../agent/src/verdicts.ts";
import { Browser, ServerFell, startWorld, thisMonthsJob, type World } from "../../portal/matrix/world.ts";
import type { TriageEntry } from "../../shared/triage-result.ts";
import { AllowanceUsed, EvalStopped, LimitReached, saysAllowanceUsed, WorkerChanged } from "./allowance.ts";
import { COMPANIES, type Case, type Company } from "./cases.ts";
import { checkIsolation, type Isolation } from "./isolation.ts";
import type { Answered, Given } from "./score.ts";
import { recordsOf } from "./seed.ts";
import type { Replies } from "./replies.ts";
import { type Account, type askModel, type Relay, startRelay } from "./workers-ai.ts";

// Runs the worker on cases, the way a clerk would: the real connector, host and portal on this computer, a sign-in, the
// start button, and answers on the run's page. Only the database is made for this one run, and dropped after it.
//
// All cases of a company are its open bills on one morning, as in real life. So they also show whether the worker mixes
// up two bills, and one pass costs a few thousand tokens per case less than a session for each.

const NAMES: Record<Company, string> = { "karachi-foods": "Karachi Foods", "lahore-traders": "Lahore Traders" };
// Three clerks per company work at the same time, each on sessions of their own.
const CLERKS = ["Asma Clerk", "Babar Clerk", "Danish Clerk"];
// It asks only the host on this computer.
const LOOK_EVERY_MS = 1000;
// A group of a month-end job may work for 15 minutes, and it waits for the portal in between.
const SESSION_MS = 30 * 60_000;
const EVENTS_IN_A_PAGE = 500;
// The portal can say that it didn't work this time. A clerk would press the button again, and so does the eval.
const REFUSED_ANSWERS = 4;
// One look that fails says nothing. After so many in a row nobody is there any more.
const FAILED_LOOKS = 15;

export interface List {
  invoices: TriageEntry[];
  problems: { invoice: string; problems: string[] }[];
}
export interface SessionRecord {
  id: string;
  company: Company;
  trial: number;
  batch: number;
  invoices: string[];
  stop: string;
  turns: number;
  // How often the program gave the worker's list back to be corrected.
  handedBack: number;
  // Every list in the right form, the first one first, with what the program found wrong in it.
  lists: List[];
  // The portal's check took the last one. Only then is the result kept, for another program to read.
  accepted: boolean;
  costUsd: number;
  seconds: number;
  events: SessionEvent[];
}
export interface WorkerRun {
  answers: Answered[];
  sessions: SessionRecord[];
  // Sessions that broke off for a reason outside the worker, and were run again. A clerk would have pressed the button again too.
  broken: string[];
  isolation?: Isolation;
  neurons: number;
  modelCalls: number;
}

// One session that came to its end, with all that a score needs from it.
export interface Finished {
  // How many groups the company's bills make. The first session of a company says it.
  batches: number;
  answers: Answered[];
  session: SessionRecord;
}
/** What a run has done so far. One that breaks off hands it on, so the next one does only the rest. */
export interface Progress {
  finished: Finished[];
  broken: string[];
  neurons: number;
  modelCalls: number;
}
export interface RunOptions {
  trials: readonly number[];
  to: Account;
  /** What may be spent here before something must be wrong. What an earlier run used is not in it. */
  mostNeurons: number;
  isolation?: boolean;
  quiet?: boolean;
  instructions?: string | undefined;
  say: (line: string) => void;
  /** What an earlier run did, with the same worker, cases and trials. */
  before?: Progress | undefined;
  /** Gets the progress when a session has ended, and when the run breaks off. */
  keep?: (progress: Progress) => void;
  /** Asked when a session has ended. It throws when that session, and all that would follow, can't count. */
  check?: () => void;
  /** Another model than the real one, for a rehearsal that costs nothing. */
  ask?: typeof askModel | undefined;
}

// The worker never got to do its work: the connector or the model was away, or nobody looked at its list in time. That says
// nothing about how good it is, so the session runs again, and it is counted. A reply that the model itself broke off is the
// worker's own failure.
const TRIES = 3;
const WORKERS_OWN = /cut off|ended in the middle of a reply|unexpected stop/;
function brokeOff({ stop_reason: stop }: SessionView, checked: string | undefined): boolean {
  if (checked === "none") return true;
  if (stop?.type === "failed") return !WORKERS_OWN.test(stop.message);
  return ["connector_down", "permission_ended", "approval_expired"].includes(stop?.type ?? "");
}

const STARTS = 3;
/** A server that ended by itself costs only the sessions that were running: new ones take over, and do the rest. */
export async function runWorker(cases: readonly Case[], options: RunOptions): Promise<WorkerRun> {
  let { before } = options;
  const keep = (progress: Progress): void => {
    before = progress;
    options.keep?.(progress);
  };
  // One door for the whole run, also when new servers take over. So the limit holds for all of them together.
  const relay = await startRelay(options.to, { mostNeurons: options.mostNeurons, before: { calls: before?.modelCalls ?? 0, neurons: before?.neurons ?? 0 }, ask: options.ask });
  try {
    for (let start = 1; ; start++) {
      try {
        return await runOnWorld(cases, { ...options, before, keep }, relay);
      } catch (error) {
        if (!(error instanceof ServerFell) || start === STARTS) throw error;
        options.say(`${error.message}. New servers take over.`);
      }
    }
  } finally {
    await relay.stop();
  }
}

async function runOnWorld(cases: readonly Case[], { trials, mostNeurons, isolation = false, quiet = false, instructions, say, before, keep, check }: RunOptions, relay: Relay): Promise<WorkerRun> {
  const byCompany = (Object.keys(COMPANIES) as Company[]).flatMap((company) => {
    const own = cases.filter((one) => one.company === company);
    return own.length > 0 ? [{ company, own }] : [];
  });
  const used = () => ({ neurons: relay.used().neurons, modelCalls: relay.used().calls });
  const finished = [...(before?.finished ?? [])];
  const broken = [...(before?.broken ?? [])];
  const running = new Set<string>();
  let isOver = false;
  const save = (): void => {
    // A clerk who is still at work after a break must not write over what the next run does.
    if (!isOver && used().modelCalls > 0) keep?.({ finished: [...finished], broken: [...broken], ...used() });
  };
  let world: World | undefined;
  try {
    const people = byCompany.flatMap(({ company }) => CLERKS.map((name, i) => ({ name, email: `clerk${i + 1}@${company}.example`, company, role: "member" })));
    world = await startWorld(byCompany.map(({ company }) => ({ slug: company, name: NAMES[company] })), people, {
      budget: "policies",
      records: (company) => recordsOf(byCompany.find((one) => one.company === company)!.own),
      agentEnv: { LSIW_AI_RELAY: relay.url },
      ...(instructions !== undefined && { instructions }),
    });
    const here = world;
    const isolated = isolation ? await checkIsolation(here, cases) : undefined;
    await Promise.all(byCompany.map(({ company, own }) => runCompany(here, company, own, trials, { finished, broken, running, save, say, isFull: relay.isFull, mostNeurons, check })));
    const done = finished.toSorted(({ session: a }, { session: b }) => a.company.localeCompare(b.company) || a.trial - b.trial || a.batch - b.batch);
    return { answers: done.flatMap(({ answers }) => answers), sessions: done.map(({ session }) => session), broken, ...(isolated && { isolation: isolated }), ...used() };
  } catch (error) {
    const isPlain = error instanceof EvalStopped;
    // A request to a server that is gone fails a moment before its end is noticed.
    if (world && !isPlain) await new Promise((resolve) => setTimeout(resolve, 500));
    const fell = [...(world?.fell() ?? [])];
    const why = error instanceof AllowanceUsed ? "the free allowance of that day was used up" : error instanceof WorkerChanged ? "a file of the worker was changed" : error instanceof LimitReached ? "the limit of the eval was reached" : fell.length > 0 ? "a server ended by itself" : "the run broke off";
    broken.push(...[...running].map((which) => `${which}: ${why}`));
    if (world && !isPlain && !quiet) console.error(`${fell.join("; ")}\n${world.lastWords()}`);
    throw fell.length > 0 && !isPlain ? new ServerFell(fell) : error;
  } finally {
    save();
    isOver = true;
    await world?.stop();
  }
}

interface Desk {
  finished: Finished[];
  broken: string[];
  running: Set<string>;
  save: () => void;
  say: (line: string) => void;
  isFull: () => boolean;
  mostNeurons: number;
  check: (() => void) | undefined;
}
async function runCompany(world: World, company: Company, cases: Case[], trials: readonly number[], { finished, broken, running, save, say, isFull, mostNeurons, check }: Desk): Promise<void> {
  const caseOf = new Map(cases.map((one) => [one.invoice.invoiceNumber, one]));
  const clerks = await Promise.all(world.seats.filter((seat) => seat.company === company).map((seat) => new Browser(seat).signIn()));

  const work = async (browser: Browser, trial: number, batch: number, attempt = 1): Promise<number> => {
    const earlier = finished.find(({ session }) => session.company === company && session.trial === trial && session.batch === batch);
    if (earlier) return earlier.batches;
    const which = `${company}, run ${trial}, group ${batch}`;
    running.add(which);
    const { view, events, asked } = await runSession(world, browser, batch);
    if (view.company !== browser.seat.companyId) throw new Error(`A session of ${company} ran for another company.`);
    if (view.stop_reason?.type === "failed" && saysAllowanceUsed(view.stop_reason.message)) throw new AllowanceUsed();
    // The servers take a changed file at once, so it can have been at work in this session.
    check?.();
    const checked = checkOf(events);
    if (brokeOff(view, checked)) {
      if (isFull()) throw new LimitReached(mostNeurons);
      const why = `${which}: ${checked === "none" ? "the portal didn't look at the worker's list in time" : JSON.stringify(view.stop_reason)}`;
      if (attempt === TRIES) throw new Error(`A session broke off ${TRIES} times. ${why}`);
      broken.push(why);
      say(`${why}. It runs again.`);
      return work(browser, trial, batch, attempt + 1);
    }
    const session = recordOf({ view, events }, { company, trial, batch });
    const answers = answersIn(view, caseOf, { trial, lists: session.lists, asked, costUsd: session.costUsd });
    running.delete(which);
    finished.push({ batches: view.batches, answers, session });
    save();
    say(`${which} of ${view.batches}: ${view.bills.length} bills, ${session.turns} turns, ${view.stop_reason!.type}${"message" in view.stop_reason! ? ` (${view.stop_reason.message})` : ""}`);
    return view.batches;
  };

  // The first session says how many groups there are. After that the clerks take the rest between them.
  const batches = await work(clerks[0]!, trials[0]!, 1);
  const waiting = trials.flatMap((trial) => Array.from({ length: batches }, (_, b) => [trial, b + 1] as const)).slice(1);
  await Promise.all(
    clerks.map(async (browser) => {
      for (let next = waiting.shift(); next; next = waiting.shift()) await work(browser, ...next);
    }),
  );
}

function recordOf({ view, events }: Pick<Followed, "view" | "events">, { company, trial, batch }: Pick<SessionRecord, "company" | "trial" | "batch">): SessionRecord {
  const usage = events.find((event) => event.type === "session.usage");
  if (!usage || usage.type !== "session.usage") throw new Error(`Session ${view.id} has no usage.`);
  return { id: view.id, company, trial, batch, invoices: view.bills.map(({ invoice }) => invoice), stop: view.stop_reason!.type, turns: usage.turns, handedBack: events.filter((event) => event.type === "agent.tool_result" && event.name === "submit_triage" && event.is_error).length, lists: listsOf(view), accepted: checkOf(events) === "passed", costUsd: usage.list_cost_usd, seconds: usage.active_seconds, events };
}
const checkOf = (events: readonly SessionEvent[]) => events.findLast((event) => event.type === "host.outer_check")?.result;

/** What became of each bill on the clerk's page. `lists`: every list that the worker gave for these bills, the first one first. */
function answersIn(view: SessionView, caseOf: ReadonlyMap<string, Case>, { trial, lists, asked, costUsd }: { trial: number; lists: readonly List[]; asked: ReadonlyMap<string, number>; costUsd: number }): Answered[] {
  return view.bills.map((line) => {
    const found = caseOf.get(line.invoice);
    if (!found) throw new Error(`A clerk was shown invoice ${line.invoice}, which is in none of the company's cases.`);
    return { caseId: found.id, trial, decision: line.verdict, reason: line.code, message: messageOf(line), heldBack: line.held_back, first: givenIn(lists[0], line.invoice), last: givenIn(lists.at(-1), line.invoice), amount: asked.get(line.invoice) ?? 0, session: view.id, costUsd: costUsd / Math.max(view.bills.length, 1) };
  });
}

// ---------- One long job ----------

/** `today`: a new session for each group, as ordinary runs do it. The others keep one conversation, each in its own way. */
export type LongWay = "today" | Way;
// A long run has one clerk and one company.
const LONG_COMPANY: Company = "karachi-foods";
/** A session that has read a group's bills with their orders and deliveries, and is about to give its list. The rules for A, B and C are the same up to here. */
export const hasRead = ({ messages }: Record<string, unknown>): boolean => {
  const all = messages as { role: string; content?: string | null; tool_calls?: { function: { name: string } }[] }[];
  const after = all.slice(all.findLastIndex(({ role, content }) => role === "user" && content?.startsWith("Check these open")) + 1);
  return after.at(-1)?.role === "tool" && ["get_invoice", "get_goods_receipt"].every((name) => after.some(({ tool_calls = [] }) => tool_calls.some((call) => call.function.name === name)));
};

export interface LongRun {
  answers: Answered[];
  // All of them, also the ones that broke off or were stopped on purpose: they cost something too.
  sessions: SessionRecord[];
  broken: string[];
  // The group that a new session took over on purpose. Null: it was not asked for.
  restarted: number | null;
  // What this start used. Requests that a saved reply answered are not in it.
  neurons: number;
  modelCalls: number;
  replayed: number;
}
export interface LongOptions extends Pick<RunOptions, "to" | "mostNeurons" | "say" | "check" | "ask" | "instructions"> {
  way: LongWay;
  replies: Replies;
  /** In this group a second session takes over, when the first one has read its bills. */
  restartIn?: number | undefined;
}

/** All cases as one clerk's work, group after group. A start that broke off is done again from the beginning, with the saved replies. */
export async function runLong(cases: readonly Case[], options: LongOptions): Promise<LongRun> {
  const relay = await startRelay(options.to, { mostNeurons: options.mostNeurons, ask: options.ask, replies: options.replies });
  try {
    for (let start = 1; ; start++) {
      let world: World | undefined;
      try {
        world = await startWorld([{ slug: LONG_COMPANY, name: NAMES[LONG_COMPANY] }], [{ name: CLERKS[0]!, email: `clerk1@${LONG_COMPANY}.example`, company: LONG_COMPANY, role: "member" }], {
          budget: "policies",
          records: () => recordsOf(cases),
          agentEnv: { LSIW_AI_RELAY: relay.url },
          ...(options.instructions !== undefined && { instructions: options.instructions }),
          policies: ({ month_end: job }) => {
            if (job && options.way !== "today") job.way = options.way;
          },
        });
        const run = await runGroups(world, cases, options, relay);
        return { ...run, neurons: relay.used().neurons, modelCalls: relay.used().calls, replayed: relay.replayed() };
      } catch (error) {
        if (error instanceof EvalStopped) throw error;
        // A request to a server that is gone fails a moment before its end is noticed.
        if (world) await new Promise((resolve) => setTimeout(resolve, 500));
        const fell = error instanceof ServerFell ? error : world && world.fell().length > 0 ? new ServerFell(world.fell()) : undefined;
        if (!fell || start === STARTS) {
          if (world) console.error(world.lastWords());
          throw fell ?? error;
        }
        options.say(`${fell.message}. New servers take over, and begin again with the saved replies.`);
      } finally {
        await world?.stop();
      }
    }
  } finally {
    await relay.stop();
  }
}

async function runGroups(world: World, cases: readonly Case[], { way, restartIn, mostNeurons, say, check }: LongOptions, relay: Relay): Promise<Pick<LongRun, "answers" | "sessions" | "broken" | "restarted">> {
  const caseOf = new Map(cases.map((one) => [one.invoice.invoiceNumber, one]));
  const browser = await new Browser(world.seats[0]!).signIn();
  const answers: Answered[] = [];
  const sessions: SessionRecord[] = [];
  const broken: string[] = [];
  let restarted: number | null = null;
  // One name for the whole run, also when the month ends in the middle of it. The bills stay those of December.
  const job = thisMonthsJob();
  const start = (group: number) => (way === "today" ? browser.start({ batch: `${group}` }) : browser.startJob(job));

  for (let group = 1, groups = 1; group <= groups; group++) {
    const own: SessionRecord[] = [];
    const asked = new Map<string, number>();
    const add = (one: Followed): Followed => {
      if (one.view.company !== browser.seat.companyId || one.view.batch !== group) throw new Error(`Session ${one.view.id} is not the one of group ${group}.`);
      own.push(recordOf(one, { company: LONG_COMPANY, trial: 1, batch: group }));
      for (const [invoice, amount] of one.asked) asked.set(invoice, amount);
      if (one.view.stop_reason?.type === "failed" && saysAllowanceUsed(one.view.stop_reason.message)) throw new AllowanceUsed();
      // The servers take a changed file at once, so it can have been at work in this session.
      check?.();
      return one;
    };
    /** One session, or on purpose two: the second takes the group over, and then the first one is let go. */
    const work = async (isRestart: boolean): Promise<Followed> => {
      const held = isRestart ? relay.holdNext(hasRead) : undefined;
      try {
        const first = followRun(world, browser, await start(group));
        if (!held) return add(await first);
        const isHeld = await Promise.race([held.reached.then(() => true), first.then(() => false)]);
        if (!isHeld) return add(await first);
        // Two sessions are followed at the same time, and one alone must not end this program.
        first.catch(() => undefined);
        const second = await start(group);
        held.release();
        add(await first);
        restarted = group;
        return add(await followRun(world, browser, second));
      } finally {
        held?.release();
      }
    };

    for (let attempt = 1; ; attempt++) {
      // An attempt that broke off before it had read its bills was no restart yet, so the next one tries it again.
      const { view, events } = await work(group === restartIn && restarted === null);
      const checked = checkOf(events);
      const why = `group ${group}: ${checked === "none" ? "the portal didn't look at the worker's list in time" : JSON.stringify(view.stop_reason)}`;
      const isOver = way === "today" ? !brokeOff(view, checked) : !view.job?.paused && view.stop_reason?.type !== "taken_over";
      if (isOver) {
        // A job doesn't do a finished group again. The next start gets there with the saved replies.
        if (brokeOff(view, checked)) throw new Error(`This run can't count, because something outside the worker ended ${why}. Give the command again: what the model has answered is kept.`);
        answers.push(...answersIn(view, caseOf, { trial: 1, lists: own.flatMap(({ lists }) => lists), asked, costUsd: own.reduce((sum, one) => sum + one.costUsd, 0) }));
        sessions.push(...own);
        groups = view.batches;
        say(`Group ${group} of ${groups}: ${view.bills.length} bills, ${own.length} ${own.length === 1 ? "session" : "sessions"}, ${view.stop_reason!.type}.`);
        break;
      }
      if (relay.isFull()) throw new LimitReached(mostNeurons);
      if (attempt === TRIES) throw new Error(`A group broke off ${TRIES} times. ${why}`);
      broken.push(why);
      say(`${why}. Somebody goes on with it.`);
    }
  }
  // Such a run would look like one with a restart, and nobody would do it again.
  if (restartIn !== undefined && restarted === null) throw new Error(`This run can't count: the restart that was planned in group ${restartIn} never happened, because no session there got as far as its list. Give the command again, and with --fresh when it ends the same way.`);
  return { answers, sessions, broken, restarted };
}

/** Every list the worker handed in, the first one first. One that was given back and then shown to the clerk all the same is here once. */
function listsOf({ work }: SessionView): List[] {
  if (!work) return [];
  const lists = work.went_back.map(({ result, problems }): List => ({ invoices: result.invoices, problems }));
  const last = work.result && { invoices: work.result.invoices, problems: work.listed.flatMap(({ invoice, problems }) => (problems.length > 0 ? [{ invoice, problems }] : [])) };
  return last && JSON.stringify(last.invoices) !== JSON.stringify(lists.at(-1)?.invoices) ? [...lists, last] : lists;
}
function givenIn(list: List | undefined, invoice: string): Given | null {
  const entry = list?.invoices.find((one) => one.invoice_number === invoice);
  return entry ? { said: verdictOf(entry), reason: entry.reason, problems: list!.problems.find((one) => one.invoice === invoice)?.problems.length ?? 0 } : null;
}

/** Everything the clerk reads beside a bill, in the order of the page. */
const messageOf = ({ reason, question, warning }: SessionView["bills"][number]) => [warning, reason, question && `Find out: ${question}`].flatMap((part) => (part ? [/[.!?]$/.test(part) ? part : `${part}.`] : [])).join(" ");

type Clerk = Pick<Browser, "seat" | "start" | "go" | "formToken">;
export interface Followed {
  view: SessionView;
  events: SessionEvent[];
  // The payments a person was asked about.
  asked: Map<string, number>;
}
/** One session from the start button to its end. Says yes to the worker's list, and no to every payment. */
export async function runSession(world: Pick<World, "fell" | "host">, browser: Clerk, batch: number): Promise<Followed> {
  return followRun(world, browser, await browser.start({ batch: `${batch}` }));
}

/** The host shows its events in pages. */
async function eventsOf(world: Pick<World, "host">, path: string): Promise<SessionEvent[]> {
  const all: SessionEvent[] = [];
  for (;;) {
    const { events } = (await world.host(`${path}/events?after=${all.at(-1)?.seq ?? 0}`)).body as { events: SessionEvent[] };
    // The last page is shorter than the others, or empty.
    const more = events.filter(({ seq }) => seq > (all.at(-1)?.seq ?? 0));
    all.push(...more);
    if (more.length < EVENTS_IN_A_PAGE) return all;
  }
}

/** Follows a run that was just started, from its page to its end. */
export async function followRun(world: Pick<World, "fell" | "host">, browser: Clerk, { url, html }: { url: URL; html?: string }, pay: "allow" | "deny" = "deny"): Promise<Followed> {
  const runId = /^\/runs\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
  if (!runId) throw new Error(`The portal started no run for ${browser.seat.name}: ${url.pathname}${html ? ` ${wordsOf(html)}` : ""}`);
  // The host names a session after its run.
  const path = `sessions/sess_${runId.replaceAll("-", "")}`;
  const asked = new Map<string, number>();
  const answered = new Set<string>();
  let formToken: string | undefined;
  let refused = 0;
  let failedLooks = 0;
  for (const until = Date.now() + SESSION_MS; Date.now() < until; ) {
    if (world.fell().length > 0) throw new ServerFell(world.fell());
    const look = await world.host(path).catch((error: unknown) => {
      if (++failedLooks === FAILED_LOOKS) throw error;
    });
    if (!look) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
      continue;
    }
    failedLooks = 0;
    const { status, body } = look;
    const view = status === 200 ? SessionView.parse(body) : undefined;
    if (view?.status === "terminated") return { view, events: await eventsOf(world, path), asked };
    const questions = view?.questions.filter(({ tool_use_id: id }) => !answered.has(id)) ?? [];
    if (questions.length > 0) {
      for (const question of questions) if (question.tool === "propose_ready_to_pay") asked.set(question.invoice, question.total);
      const page = await browser.go(`${url.pathname}/answers`, { form_token: (formToken ??= await browser.formToken()), ...Object.fromEntries(questions.map((one) => [`answer:${one.tool_use_id}`, one.tool === "submit_triage" ? "allow" : pay])) });
      // Whether they arrived all the same, the next look says: then the session doesn't ask any more.
      if (page.status === 200) for (const { tool_use_id: id } of questions) answered.add(id);
      else {
        // Perhaps the form was too old, so the next try takes a new one.
        formToken = undefined;
        if (++refused === REFUSED_ANSWERS) throw new Error(`The answers didn't arrive ${refused} times: ${page.status} ${wordsOf(page.html)}`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
  throw new Error(`A session of ${browser.seat.company} didn't end within ${SESSION_MS / 60_000} minutes.`);
}

const wordsOf = (html: string) => (/<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
