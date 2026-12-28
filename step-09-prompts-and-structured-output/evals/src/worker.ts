import type { SessionEvent } from "../../agent/src/events.ts";
import { SessionView } from "../../agent/src/events.ts";
import { verdictOf } from "../../agent/src/verdicts.ts";
import { Browser, ServerFell, startWorld, type World } from "../../portal/matrix/world.ts";
import type { TriageEntry } from "../../shared/triage-result.ts";
import { AllowanceUsed, EvalStopped, LimitReached, saysAllowanceUsed, WorkerChanged } from "./allowance.ts";
import { COMPANIES, type Case, type Company } from "./cases.ts";
import { checkIsolation, type Isolation } from "./isolation.ts";
import type { Answered, Given } from "./score.ts";
import { recordsOf } from "./seed.ts";
import { type Account, type askModel, type Relay, startRelay } from "./workers-ai.ts";

// Runs the worker on cases, the way a clerk would: the real connector, host and portal on this computer, a sign-in, the
// start button, and answers on the run's page. Only the database is made for this one run, and dropped after it.
//
// All cases of a company are its open bills on one morning, as in real life. So they also show whether the worker mixes
// up two bills, and one pass costs a few thousand tokens per case less than a session for each.

const NAMES: Record<Company, string> = { "karachi-foods": "Karachi Foods", "lahore-traders": "Lahore Traders" };
// Three clerks per company work at the same time, each on sessions of their own.
const CLERKS = ["Asma Clerk", "Babar Clerk", "Danish Clerk"];
const LOOK_EVERY_MS = 3000;
const SESSION_MS = 15 * 60_000;
// The portal can say that it didn't work this time. A clerk would press the button again, and so does the eval.
const REFUSED_ANSWERS = 4;
// One look that fails says nothing. After so many in a row nobody is there any more.
const FAILED_LOOKS = 5;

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
    const usage = events.find((event) => event.type === "session.usage");
    if (!usage || usage.type !== "session.usage") throw new Error(`Session ${view.id} has no usage.`);
    if (view.stop_reason?.type === "failed" && saysAllowanceUsed(view.stop_reason.message)) throw new AllowanceUsed();
    // The servers take a changed file at once, so it can have been at work in this session.
    check?.();
    const checked = events.findLast((event) => event.type === "host.outer_check")?.result;
    if (brokeOff(view, checked)) {
      if (isFull()) throw new LimitReached(mostNeurons);
      const why = `${which}: ${checked === "none" ? "the portal didn't look at the worker's list in time" : JSON.stringify(view.stop_reason)}`;
      if (attempt === TRIES) throw new Error(`A session broke off ${TRIES} times. ${why}`);
      broken.push(why);
      say(`${why}. It runs again.`);
      return work(browser, trial, batch, attempt + 1);
    }
    const lists = listsOf(view);
    const costUsd = usage.list_cost_usd / Math.max(view.bills.length, 1);
    const answers: Answered[] = [];
    for (const line of view.bills) {
      const found = caseOf.get(line.invoice);
      if (!found) throw new Error(`${company} was shown invoice ${line.invoice}, which is in none of its cases.`);
      answers.push({ caseId: found.id, trial, decision: line.verdict, reason: line.code, message: messageOf(line), heldBack: line.held_back, first: givenIn(lists[0], line.invoice), last: givenIn(lists.at(-1), line.invoice), amount: asked.get(line.invoice) ?? 0, session: view.id, costUsd });
    }
    const session: SessionRecord = { id: view.id, company, trial, batch, invoices: view.bills.map(({ invoice }) => invoice), stop: view.stop_reason!.type, turns: usage.turns, handedBack: events.filter((event) => event.type === "agent.tool_result" && event.name === "submit_triage" && event.is_error).length, lists, accepted: checked === "passed", costUsd: usage.list_cost_usd, seconds: usage.active_seconds, events };
    running.delete(which);
    finished.push({ batches: view.batches, answers, session });
    save();
    say(`${which} of ${view.batches}: ${view.bills.length} bills, ${usage.turns} turns, ${view.stop_reason!.type}${"message" in view.stop_reason! ? ` (${view.stop_reason.message})` : ""}`);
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

/** One session from the start button to its end. Says yes to the worker's list, and no to every payment. */
export async function runSession(world: Pick<World, "fell" | "host">, browser: Pick<Browser, "seat" | "start" | "go" | "formToken">, batch: number): Promise<{ view: SessionView; events: SessionEvent[]; asked: Map<string, number> }> {
  const { url } = await browser.start({ batch: `${batch}` });
  const runId = /^\/runs\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
  if (!runId) throw new Error(`The portal started no run for ${browser.seat.name}: ${url.pathname}`);
  // The host names a session after its run.
  const path = `sessions/sess_${runId.replaceAll("-", "")}`;
  const asked = new Map<string, number>();
  const answered = new Set<string>();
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
    if (view?.status === "terminated") return { view, events: ((await world.host(`${path}/events?after=0`)).body as { events: SessionEvent[] }).events, asked };
    const questions = view?.questions.filter(({ tool_use_id: id }) => !answered.has(id)) ?? [];
    if (questions.length > 0) {
      for (const question of questions) if (question.tool === "propose_ready_to_pay") asked.set(question.invoice, question.total);
      const page = await browser.go(`${url.pathname}/answers`, { form_token: await browser.formToken(), ...Object.fromEntries(questions.map((one) => [`answer:${one.tool_use_id}`, one.tool === "submit_triage" ? "allow" : "deny"])) });
      // Whether they arrived all the same, the next look says: then the session doesn't ask any more.
      if (page.status === 200) for (const { tool_use_id: id } of questions) answered.add(id);
      else if (++refused === REFUSED_ANSWERS) throw new Error(`The answers didn't arrive ${refused} times: ${page.status} ${wordsOf(page.html)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
  throw new Error(`A session of ${browser.seat.company} didn't end within ${SESSION_MS / 60_000} minutes.`);
}

const wordsOf = (html: string) => (/<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
