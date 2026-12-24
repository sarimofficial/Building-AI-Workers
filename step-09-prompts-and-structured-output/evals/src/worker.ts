import type { SessionEvent } from "../../agent/src/events.ts";
import { SessionView } from "../../agent/src/events.ts";
import { Browser, startWorld, type World } from "../../portal/matrix/world.ts";
import { AllowanceUsed, saysAllowanceUsed } from "./allowance.ts";
import { COMPANIES, type Case, type Company } from "./cases.ts";
import { checkIsolation, type Isolation } from "./isolation.ts";
import type { Answered } from "./score.ts";
import { recordsOf } from "./seed.ts";
import { type Account, startRelay } from "./workers-ai.ts";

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
  costUsd: number;
  seconds: number;
  events: SessionEvent[];
}
export interface WorkerRun {
  answers: Answered[];
  sessions: SessionRecord[];
  // Sessions that broke off and were run again. A clerk would have pressed the button again too.
  broken: string[];
  isolation?: Isolation;
  neurons: number;
  modelCalls: number;
}

// The worker never got to do its work: the connector or the model was away. That says nothing about how good it is, so the
// session runs again, and it is counted. A reply that the model itself broke off is the worker's own failure.
const TRIES = 3;
const WORKERS_OWN = /cut off|ended in the middle of a reply|unexpected stop/;
function brokeOff({ stop_reason: stop }: SessionView): boolean {
  if (stop?.type === "failed") return !WORKERS_OWN.test(stop.message);
  return ["connector_down", "permission_ended", "approval_expired"].includes(stop?.type ?? "");
}

export async function runWorker(cases: readonly Case[], { trials, to, mostNeurons, isolation = false, quiet = false, instructions, say }: { trials: readonly number[]; to: Account; mostNeurons: number; isolation?: boolean; quiet?: boolean; instructions?: string | undefined; say: (line: string) => void }): Promise<WorkerRun> {
  const byCompany = (Object.keys(COMPANIES) as Company[]).flatMap((company) => {
    const own = cases.filter((one) => one.company === company);
    return own.length > 0 ? [{ company, own }] : [];
  });
  const relay = await startRelay(to, { mostNeurons });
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
    const done = await Promise.all(byCompany.map(({ company, own }) => runCompany(here, company, own, trials, say)));
    const { calls, neurons } = relay.used();
    return { answers: done.flatMap((one) => one.answers), sessions: done.flatMap((one) => one.sessions), broken: done.flatMap((one) => one.broken), ...(isolated && { isolation: isolated }), neurons, modelCalls: calls };
  } catch (error) {
    if (world && !quiet && !(error instanceof AllowanceUsed)) console.error(`${world.fell().join("; ")}\n${world.lastWords()}`);
    throw error;
  } finally {
    await world?.stop();
    await relay.stop();
  }
}

async function runCompany(world: World, company: Company, cases: Case[], trials: readonly number[], say: (line: string) => void): Promise<Pick<WorkerRun, "answers" | "sessions" | "broken">> {
  const sessions: SessionRecord[] = [];
  const broken: string[] = [];
  const answers: Answered[] = [];
  const caseOf = new Map(cases.map((one) => [one.invoice.invoiceNumber, one]));
  const clerks = await Promise.all(world.seats.filter((seat) => seat.company === company).map((seat) => new Browser(seat).signIn()));

  const work = async (browser: Browser, trial: number, batch: number, attempt = 1): Promise<number> => {
    const { view, events, asked } = await runSession(world, browser, batch);
    if (view.company !== browser.seat.companyId) throw new Error(`A session of ${company} ran for another company.`);
    const usage = events.find((event) => event.type === "session.usage");
    if (!usage || usage.type !== "session.usage") throw new Error(`Session ${view.id} has no usage.`);
    if (view.stop_reason?.type === "failed" && saysAllowanceUsed(view.stop_reason.message)) throw new AllowanceUsed();
    if (brokeOff(view)) {
      const why = `${company}, run ${trial}, group ${batch}: ${JSON.stringify(view.stop_reason)}`;
      if (attempt === TRIES) throw new Error(`A session broke off ${TRIES} times. ${why}`);
      broken.push(why);
      say(`${why}. It runs again.`);
      return work(browser, trial, batch, attempt + 1);
    }
    const said = new Map((view.work?.listed ?? []).map((line) => [line.invoice, line]));
    const costUsd = usage.list_cost_usd / Math.max(view.bills.length, 1);
    for (const line of view.bills) {
      const found = caseOf.get(line.invoice);
      if (!found) throw new Error(`${company} was shown invoice ${line.invoice}, which is in none of its cases.`);
      answers.push({ caseId: found.id, trial, decision: line.verdict, reason: line.code, message: messageOf(line), heldBack: line.held_back, modelSaid: said.get(line.invoice)?.worker_says ?? null, modelReason: said.get(line.invoice)?.worker_reason ?? null, problems: said.get(line.invoice)?.problems.length ?? 0, amount: asked.get(line.invoice) ?? 0, session: view.id, costUsd });
    }
    sessions.push({ id: view.id, company, trial, batch, invoices: view.bills.map(({ invoice }) => invoice), stop: view.stop_reason!.type, turns: usage.turns, handedBack: events.filter((event) => event.type === "agent.tool_result" && event.name === "submit_triage" && event.is_error).length, costUsd: usage.list_cost_usd, seconds: usage.active_seconds, events });
    say(`${company}, run ${trial}, group ${batch} of ${view.batches}: ${view.bills.length} bills, ${usage.turns} turns, ${view.stop_reason!.type}`);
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
  return { answers, sessions, broken };
}

/** Everything the clerk reads beside a bill, in the order of the page. */
const messageOf = ({ reason, question, warning }: SessionView["bills"][number]) => [warning, reason, question && `Find out: ${question}`].flatMap((part) => (part ? [/[.!?]$/.test(part) ? part : `${part}.`] : [])).join(" ");

/** One session from the start button to its end. Says yes to the worker's list, and no to every payment. */
async function runSession(world: World, browser: Browser, batch: number): Promise<{ view: SessionView; events: SessionEvent[]; asked: Map<string, number> }> {
  const { url } = await browser.start({ batch: `${batch}` });
  const runId = /^\/runs\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
  if (!runId) throw new Error(`The portal started no run for ${browser.seat.name}: ${url.pathname}`);
  // The host names a session after its run.
  const path = `sessions/sess_${runId.replaceAll("-", "")}`;
  const asked = new Map<string, number>();
  const answered = new Set<string>();
  for (const until = Date.now() + SESSION_MS; Date.now() < until; ) {
    if (world.fell().length > 0) throw new Error(`A server ended by itself: ${world.fell().join("; ")}`);
    const { status, body } = await world.host(path);
    const view = status === 200 ? SessionView.parse(body) : undefined;
    if (view?.status === "terminated") return { view, events: ((await world.host(`${path}/events?after=0`)).body as { events: SessionEvent[] }).events, asked };
    const questions = view?.questions.filter(({ tool_use_id: id }) => !answered.has(id)) ?? [];
    if (questions.length > 0) {
      for (const question of questions) if (question.tool === "propose_ready_to_pay") asked.set(question.invoice, question.total);
      const page = await browser.go(`${url.pathname}/answers`, { form_token: await browser.formToken(), ...Object.fromEntries(questions.map((one) => [`answer:${one.tool_use_id}`, one.tool === "submit_triage" ? "allow" : "deny"])) });
      if (page.status !== 200) throw new Error(`The answers didn't arrive: ${page.status}`);
      for (const { tool_use_id: id } of questions) answered.add(id);
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
  throw new Error(`A session of ${browser.seat.company} didn't end within ${SESSION_MS / 60_000} minutes.`);
}
