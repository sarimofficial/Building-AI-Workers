import { DurableObject } from "cloudflare:workers";
import { problemsOf, type TriageEntry, TriageResult } from "../../shared/triage-result.ts";
import { handOver } from "./acceptance.ts";
import { type ClosedCopy, closedCopy, keyOf, planSession, settledByProgram, toPerson, type Selection, type SessionPlan } from "./bills.ts";
import { agreement, orderOf, warningOn, whyNotMatch, type Finding } from "./checks.ts";
import { AFTER_THE_LIST_MS, CALLS_PER_STEP, CHECK_WITHIN_MS, CONNECTOR_CALLS_AT_ONCE, MAX_REPLY_TOKENS, MODEL_TIMEOUT_MS, RETRY, SMALLEST_USEFUL_REPLY_TOKENS, WINDOW_TOKENS } from "./config.ts";
import type { HandedIn, PileRow, SavedProposal, Start, Yes } from "./company-desk.ts";
import { Connector, ConnectorError, type ToolDefinition } from "./connector.ts";
import { type Measured, outgoing, type Outgoing } from "./context.ts";
import { findDuplicates } from "./duplicates.ts";
import { HostRefused, openDoor, type Fetch, type Send } from "./door.ts";
import { ModelCallError } from "./errors.ts";
import { checkEvidence, problemsWith } from "./evidence.ts";
import { recordNumber, type EventBody, type Question, type SessionEvent, type SessionView, type StopReason } from "./events.ts";
import { hostTool, OpenQuestionsInput, PageInput, ProposalInput } from "./host-tools.ts";
import { estimateTokens, relayed, workersAi, type AiBinding, type CallModel, type Message, type ModelTool } from "./model.ts";
import { agentFor, lineOfJob, newBills, planGroup, withoutWords } from "./month-end.ts";
import { inParallel } from "./parallel.ts";
import { dollars, type Usage } from "./prices.ts";
import { listOpenInvoices, readInvoice, readOrder, type Invoice, type InvoiceName, type OrderRecords } from "./records.ts";
import { AgentConfig, canonical, connectorOf, EnvironmentConfig, hashOf, isConnectorTool, policyOf, type Way } from "./resources.ts";
import { VerdictBook, verdictOf, type Said, type TriageLine } from "./verdicts.ts";

export interface Ref {
  id: string;
  version: number;
}
export interface StartOptions {
  sessionId: string;
  agent: Ref;
  environment: Ref;
  // Whose session this is. The vault knows the person and the company, and gives the session a token while it works.
  vaultId: string;
  trigger: string;
  batch: number;
  budgetUsd?: number | undefined;
  selection?: Selection | undefined;
  // A month-end job, and which of its groups. Without a group: the first one that isn't finished. `batch` is not used then.
  // `seen`: the holder that the person saw, so that nobody is replaced by surprise.
  job?: { id: string; group?: number | undefined; seen?: number | undefined } | undefined;
  // Whoever starts it also checks the worker's list, before a person sees it.
  outerLoop?: boolean | undefined;
}
// What the outer loop says about the list. again: the same session gets this feedback, and gives its list once more.
export type OuterCheck = { result: "passed" | "failed" } | { result: "again"; feedback: string };
export interface Answer {
  callId: string;
  result: "allow" | "deny";
}
export type Outcome = { ok: true } | { ok: false; status: 400 | 401 | 403 | 404 | 409 | 429 | 503; message: string };

// What a session needs from outside itself. The tests put their own in its place.
export interface Outside {
  callModel: CallModel;
  send: Send;
  now: () => number;
  sleep: (milliseconds: number) => Promise<void>;
}

interface Call {
  // My own id, because a model can use one of its ids twice.
  id: string;
  modelId: string;
  name: string;
  input: Record<string, unknown> | null;
  // waiting: for a person. approved: the person said yes, and the records still have to be read again.
  state: "todo" | "waiting" | "approved" | "done";
  content: string;
}
interface Decision {
  invoice: string;
  outcome: "approved" | "rejected" | "nobody" | "refused" | "changed" | "unchecked";
  why: string;
}

// What a session of a month-end job knows about it. The rows are at the company's desk, and only those count.
interface Job {
  id: string;
  group: number;
  holder: number;
  way: Way;
  start: Start;
  // The session whose list the outer loop kept for this group. Null: no list was kept yet.
  acceptedIn: string | null;
  // The job's or the day's money left less than a group may use, so the end of it says nothing about this group.
  isShort: boolean;
  // Something outside the worker broke. Then the group can be done again.
  isBroken: boolean;
  isPaused: boolean;
  measured: Measured | null;
  // This group's bills as the desk had them when the session began.
  rows: PileRow[];
  lines: [key: string, line: TriageLine][];
  // When what the worker read and wrote goes from here too, as it goes from the desk.
  forgetAt: number | null;
}

interface State {
  id: string;
  // From the vault, which has them from a token that the connector signed. Nothing else in the host says whose session this is.
  company: string;
  person: string;
  // Exactly one, for the session's whole life.
  vaultId: string;
  // The session's right to use the vault. Null while it waits for a person, and after it ended: then the vault keeps nothing for it.
  lease: string | null;
  leases: number;
  agentRef: Ref;
  agent: AgentConfig;
  environment: EnvironmentConfig;
  budgetUsd: number;
  batch: number;
  status: "running" | "idle" | "terminated";
  phase: "list" | "invoices" | "orders" | "model" | "tools" | "end";
  selection: Selection;
  // off: nobody checks, or it is done. rounds: how often somebody has looked. until: set while the session waits for it.
  outerCheck: { on: boolean; rounds: number; until: number | null };
  // Working time so far. Waiting for a person is not in it.
  activeMs: number;
  spentUsd: number;
  turns: number;
  attempt: number;
  // A model call that is on its way, and the most it can cost. Saved before the call, so a step that is cut off can't lose the money.
  openCall: { turn: number; attempt: number; startedAt: string; worstUsd: number } | null;
  tokens: { input: number; output: number; cached: number };
  // What the last reply took. Another list takes about the same as the one before.
  lastReply: { outputTokens: number; ms: number } | null;
  // One reply that was cut off at its longest has been asked for again. There is no third time.
  askedShorter: boolean;
  definitions: ToolDefinition[];
  named: InvoiceName[];
  toRead: InvoiceName[];
  open: Invoice[];
  plan: SessionPlan | null;
  ordersToRead: string[];
  records: OrderRecords;
  // This session's bills for goods that a closed bill of their order has too, found while the orders are read.
  closedCopies?: [key: string, copy: ClosedCopy][];
  // Bills that got such a copy between the worker's list and the person's yes. Their line is this one now.
  lateCopies?: [key: string, line: TriageLine][];
  recordsReadAt: string | null;
  messages: Message[];
  calls: Call[];
  said: [string, Said][];
  // The lists that went back to the worker, the first one first.
  wentBack: Call[];
  // Set when the worker is done for, and a person still has to say yes or no to the last list it gave.
  endsWith: StopReason | null;
  // A person said no to the list of verdicts. Then nothing more is recorded or proposed.
  listRefused: boolean;
  decisions: Decision[];
  answerBefore: number | null;
  stop: StopReason | null;
  answer: string;
  lines: TriageLine[];
  warning: string | null;
  settled: boolean;
  job?: Job;
}

const failed = (message: string) => JSON.stringify({ is_error: true, error: message });
const isError = (content: string) => content.startsWith('{"is_error":true');
const usd = (amount: number) => Math.round(amount * 1e6) / 1e6;

// Another session has gone on with the month-end job. This one may write nothing more.
class TakenOver extends Error {}
const TAKEN_OVER: StopReason = { type: "taken_over", message: "another session has gone on with this month-end job, or its time was over" };
/** The desk's answer. It gives null to a session that no longer has the job. */
async function held<T>(answer: Promise<T | null>): Promise<T> {
  const given = await answer;
  if (given === null) throw new TakenOver();
  return given;
}

// One session: one person, one company, one vault, one worker, one budget. It lives in an object of its own and works in small steps, each started
// by an alarm. Between two steps everything is in storage, so a session can wait a day for a person and cost nothing.
export class Session extends DurableObject<Env> {
  outside: Outside = {
    // AI_RELAY is set only while the evals of step 08 run, on the computer that runs them.
    callModel: workersAi(this.env.AI_RELAY ? relayed(this.env.AI_RELAY) : (this.env.AI as unknown as AiBinding)),
    send: (request) => fetch(request),
    now: () => Date.now(),
    sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  };
  // The one copy in memory. Two answers at the same moment both change this one.
  #state: State | undefined;
  #stepStarted: number | undefined;
  // Somebody's answers are on their way in.
  #answering = false;
  #starting: Promise<Outcome> | undefined;
  // The job's conversation before this group. It lies at the desk, and this is only a copy for as long as the object lives.
  #finished: Message[] | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#state = ctx.storage.kv.get<State>("state");
  }

  // ---------- What the host's own address calls ----------

  // A message from a queue can come twice, also at the same moment. The same start then has the same answer.
  async start(options: StartOptions): Promise<Outcome> {
    if (this.#state) return this.#state.vaultId === options.vaultId ? { ok: true } : refuse(409, "This session has already started, for somebody else.");
    return (this.#starting ??= this.#start(options).finally(() => (this.#starting = undefined)));
  }

  async #start(options: StartOptions): Promise<Outcome> {
    const registry = this.ctx.exports.Registry.getByName("all");
    const [agentRow, environmentRow] = await Promise.all([registry.read("agent", options.agent.id, options.agent.version), registry.read("environment", options.environment.id, options.environment.version)]);
    if (!agentRow || !environmentRow) return refuse(404, `There is no such ${agentRow ? "environment" : "agent"} or version. Run npm run apply first.`);
    const { job: wantedJob } = options;
    const config = AgentConfig.parse(JSON.parse(agentRow.config));
    const monthEnd = config.policies.month_end;
    if (wantedJob && (!monthEnd || config.task.type !== "open_invoices")) return refuse(400, "This agent has no month-end job.");
    const agent = agentFor(config, wantedJob !== undefined);
    const environment = EnvironmentConfig.parse(JSON.parse(environmentRow.config));

    const { host, url } = connectorOf(agent);
    if (!environment.networking.allowed_hosts.includes(host)) return refuse(400, `The agent's connector is on ${host}, and the environment doesn't allow that host.`);
    const { session: limits } = agent.policies;
    const wanted = options.budgetUsd ?? limits.budget_usd;
    if (!(wanted > 0) || wanted > limits.budget_usd) return refuse(400, `A session's budget is more than 0 and at most $${limits.budget_usd}, as policies.yaml says.`);

    const vault = this.#vault(options.vaultId);
    const lease = `${options.sessionId}/1`;
    const opened = await vault.open(lease, url.href);
    if (!opened.ok) return refuse(opened.status, opened.message);
    const { company, person } = opened;
    let budgetUsd: number;
    let job: Job | undefined;
    if (wantedJob && monthEnd) {
      const claimed = await this.#desk(company).claim({ job: wantedJob.id, group: wantedJob.group, sessionId: options.sessionId, person, seen: wantedJob.seen, way: monthEnd.way, usd: wanted, jobUsd: monthEnd.job_budget_usd, dailyUsd: limits.company_daily_usd, waitMs: monthEnd.go_on_within_hours * 3_600_000, keepMs: monthEnd.keep_conversation_days * 86_400_000 });
      if (!claimed.ok) {
        await vault.close(lease);
        return refuse(claimed.status, claimed.message);
      }
      const { group, holder, way, start, acceptedIn } = claimed;
      budgetUsd = claimed.budgetUsd;
      job = { id: wantedJob.id, group, holder, way, start, acceptedIn, isShort: budgetUsd < wanted, isBroken: false, isPaused: false, measured: null, rows: [], lines: [], forgetAt: null };
    } else {
      const day = new Date(this.outside.now()).toISOString().slice(0, 10);
      budgetUsd = await this.#desk(company).reserve(options.sessionId, day, wanted, limits.company_daily_usd);
      if (budgetUsd <= 0) {
        await vault.close(lease);
        return refuse(429, "This company's money for today is used up. Try again tomorrow (UTC).");
      }
    }
    const batch = job?.group ?? options.batch;

    const isText = agent.task.type === "text";
    const state: State = {
      id: options.sessionId,
      company,
      person,
      vaultId: options.vaultId,
      lease,
      leases: 1,
      agentRef: options.agent,
      agent,
      environment,
      budgetUsd,
      batch,
      status: "running",
      phase: isText ? "model" : "list",
      selection: options.selection ?? {},
      outerCheck: { on: options.outerLoop === true && !isText, rounds: 0, until: null },
      activeMs: 0,
      spentUsd: 0,
      turns: 0,
      attempt: 0,
      openCall: null,
      tokens: { input: 0, output: 0, cached: 0 },
      lastReply: null,
      askedShorter: false,
      definitions: [],
      named: [],
      toRead: [],
      open: [],
      plan: null,
      ordersToRead: [],
      records: { purchaseOrders: [], goodsReceipts: [] },
      recordsReadAt: null,
      messages: [{ role: "system", content: agent.system }, ...(agent.task.type === "text" ? [{ role: "user" as const, content: agent.task.text }] : [])],
      calls: [],
      said: [],
      wentBack: [],
      endsWith: null,
      listRefused: false,
      decisions: [],
      answerBefore: null,
      stop: null,
      answer: "",
      lines: [],
      warning: null,
      settled: false,
      ...(job && { job }),
    };
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, body TEXT)");
    this.#state = state;
    this.#emit({
      type: "session.created",
      company,
      person,
      agent: { ...options.agent, name: agent.name },
      environment: { ...options.environment, name: environment.name },
      model: agent.model,
      trigger: options.trigger,
      batch,
      budget_usd: usd(budgetUsd),
      max_turns: limits.turns,
    });
    if (job) this.#emitJob(job, "claimed");
    this.#emit({ type: "host.vault", what: "opened" });
    this.#emit({ type: "session.status_running" });
    this.#save(state);
    await this.ctx.storage.setAlarm(this.outside.now());
    return { ok: true };
  }

  view(): SessionView | null {
    const state = this.#state;
    if (!state) return null;
    const { job } = state;
    return {
      id: state.id,
      company: state.company,
      person: state.person,
      // A session of a job has not ended before the desk knows it. Whoever sees the end can start the next group at once.
      status: job && state.status === "terminated" && !state.settled ? "running" : state.status,
      stop_reason: state.stop,
      batch: state.batch,
      batches: state.plan?.batches ?? 0,
      records_read_at: state.recordsReadAt,
      questions: state.outerCheck.until === null && state.status !== "terminated" ? state.calls.filter((call) => call.state === "waiting").map((call) => this.#question(state, call)) : [],
      work: state.plan && { open: state.plan.sessionOf, settled: state.plan.settled.map(([, line]) => reading(line)), ...this.#listed(state) },
      bills: state.lines.map((line) => ({ ...reading(line), verdict: line.verdict, held_back: line.heldBack })),
      ...(job && { job: { id: job.id, group: job.group, holder: job.holder, way: job.way, start: job.start, list_accepted_in: job.acceptedIn, paused: job.isPaused } }),
      outer_checks: state.outerCheck.rounds,
      warning: state.warning,
      // The program's own no is not the last word when the worker came back with the same bill and a person was asked.
      proposals: state.decisions.filter((one, i) => one.outcome !== "refused" || !state.decisions.slice(i + 1).some((later) => later.invoice === one.invoice)),
      answer: state.answer,
    };
  }

  events(after: number): SessionEvent[] {
    if (!this.#state) return [];
    return this.ctx.storage.sql
      .exec<{ seq: number; at: string; body: string }>("SELECT seq, at, body FROM events WHERE seq > ? ORDER BY seq LIMIT 500", after)
      .toArray()
      .map(({ seq, at, body }) => ({ seq, at, ...JSON.parse(body) }) as SessionEvent);
  }

  // The person's answers, to every question at once. Their vault must hold a new credential by now, because the old one was
  // wiped when the session began to wait. So one trip to the sign-in is enough, whatever the number of questions.
  async confirm(answers: Answer[]): Promise<Outcome> {
    const state = this.#state;
    if (!state) return refuse(404, "There is no such session.");
    if (state.stop?.type === "requires_check") return refuse(409, "The program is still checking this list. Try again in a minute.");
    if (state.status !== "idle" || this.#answering) return refuse(409, "Nothing waits for an answer any more.");
    if (this.outside.now() >= state.answerBefore!) return refuse(409, "These answers came too late: the bills go to a person.");
    const waiting = state.calls.filter((call) => call.state === "waiting");
    const given = new Map(answers.map(({ callId, result }) => [callId, result]));
    if (given.size !== answers.length || given.size !== waiting.length || waiting.some((call) => !given.has(call.id))) return refuse(400, "Answer every question that waits, each of them once.");

    this.#answering = true;
    try {
      const lease = `${state.id}/${state.leases + 1}`;
      const opened = await this.#vault(state.vaultId).open(lease, connectorOf(state.agent).url.href);
      if (!opened.ok) return refuse(opened.status, opened.message);
      state.lease = lease;
      state.leases++;
      const startedAt = this.#time();
      if (state.job) {
        try {
          // At the desk first, and the first answer there counts: this session can have been cut off after it was given.
          for (const call of waiting) given.set(call.id, await this.#keepAnswer(state, state.job, call, given.get(call.id)!));
        } catch (error) {
          if (!(error instanceof TakenOver)) {
            await this.#letGo(state);
            throw error;
          }
          return await this.#leaveToOther(state, "these answers were not taken. The questions are there now");
        }
      }
      for (const call of waiting) {
        const result = given.get(call.id)!;
        this.#emit({ type: "user.tool_confirmation", tool_use_id: call.id, result });
        if (call.name === "submit_triage") this.#finishCall(call, result === "allow" ? this.#record(state, call) : this.#refuseList(state), startedAt);
        else if (result === "deny") this.#finishCall(call, this.#rejected(state, this.#invoice(state, call)!), startedAt);
        else call.state = "approved";
      }
      state.status = "running";
      state.stop = null;
      state.answerBefore = null;
      this.#emit({ type: "host.vault", what: "opened" });
      this.#emit({ type: "session.status_running" });
      this.#save(state);
      await this.ctx.storage.setAlarm(this.outside.now());
      return { ok: true };
    } finally {
      this.#answering = false;
    }
  }

  // The outer loop's answer. The session waited with its vault open, so it can go on at once.
  async check(answer: OuterCheck): Promise<Outcome> {
    const state = this.#state;
    if (!state) return refuse(404, "There is no such session.");
    const { job } = state;
    if (job && state.status === "idle") {
      await this.#loadFinished(state);
      // The outer loop keeps a list only after this. So the desk is asked each time, and it writes down whose list is kept.
      const desk = this.#desk(state.company);
      const hasList = state.said.length > 0 || state.calls.some((call) => call.name === "submit_triage" && call.state === "waiting");
      const still = answer.result === "passed" && hasList ? await desk.accepted(job.id, job.holder) : await desk.stillHas(job.id, job.holder, state.spentUsd);
      if (still === null) return this.#leaveToOther(state, "this list was not taken");
      if (typeof still === "string") job.acceptedIn = still;
      // Another check, or an alarm, can have ended the session while the desk was asked. What has ended stays ended.
      if (this.#state?.status === "terminated" && this.#state.stop?.type === "taken_over") return this.#leaveToOther(state, "this list was not taken");
      if (answer.result === "passed" && state.outerCheck.until === null) {
        // Nobody looked in time, so the person has the list already. That it is kept still counts.
        this.#save(state);
        return { ok: true };
      }
    }
    if (state.outerCheck.until === null) return refuse(409, "This session doesn't wait for a check.");
    this.#checked(state, answer);
    this.#save(state);
    await this.ctx.storage.setAlarm(this.outside.now());
    return { ok: true };
  }

  // Another session has the job, and this one hears it only now.
  async #leaveToOther(state: State, what: string): Promise<Outcome> {
    if (state.status !== "terminated") this.#end(state, TAKEN_OVER);
    this.#save(state);
    await this.ctx.storage.setAlarm(this.outside.now());
    return refuse(409, `Another session has gone on with this month-end job, so ${what}.`);
  }

  #checked(state: State, answer: OuterCheck | { result: "none" }): void {
    const { rounds } = state.outerCheck;
    const feedback = answer.result === "again" ? `The program checked your list, and nothing is recorded yet. ${answer.feedback} Correct this, and then give the whole list again with submit_triage.` : undefined;
    const goesBack = feedback !== undefined && this.#canListAgain(state, feedback);
    state.outerCheck = { on: goesBack, rounds: rounds + 1, until: null };
    this.#emit({ type: "host.outer_check", round: rounds + 1, result: answer.result === "again" && !goesBack ? "no_room" : answer.result });
    state.status = "running";
    state.stop = null;
    if (goesBack) {
      const startedAt = this.#time();
      state.wentBack.push(...state.calls.filter((call) => call.name === "submit_triage" && call.state === "waiting").map((call) => ({ ...call })));
      if (state.calls.length === 0) state.messages.push({ role: "user", content: feedback });
      for (const call of state.calls.filter((one) => one.state !== "done")) this.#finishCall(call, failed(call.name === "submit_triage" ? feedback : "Your list has to be right first. Give it again, and after that propose this one again."), startedAt);
      state.phase = state.calls.length === 0 ? "model" : "tools";
    } else state.phase = state.calls.length === 0 ? "end" : "tools";
    this.#emit({ type: "session.status_running" });
  }

  // Another list takes about what the last one took, and after it the matches still have to be proposed. Without room for
  // both, the list stays as it is, and a person gets it with everything that the program found in it.
  #canListAgain(state: State, feedback: string): boolean {
    if (!state.lastReply) return true;
    const { outputTokens, ms } = state.lastReply;
    // The same high guess that #model makes before each call. What is let through here must not be stopped there.
    const list = { inputTokens: this.#outgoing(state, this.#offered(state), [{ role: "user", content: feedback }]).inputTokens, outputTokens };
    const proposals = { inputTokens: list.inputTokens + estimateTokens(state.messages.slice(-1), []), outputTokens: SMALLEST_USEFUL_REPLY_TOKENS };
    const hasMoney = state.spentUsd + dollars(list) + dollars(proposals) <= state.budgetUsd;
    return hasMoney && this.#remainingMs(state) >= ms + AFTER_THE_LIST_MS && state.turns + 2 <= state.agent.policies.session.turns;
  }

  #waitForCheck(state: State): void {
    state.status = "idle";
    state.outerCheck.until = this.outside.now() + CHECK_WITHIN_MS;
    state.stop = { type: "requires_check", check_before: new Date(state.outerCheck.until).toISOString() };
    this.#emit({ type: "session.status_idle", stop_reason: state.stop });
  }

  // ---------- The steps ----------

  override async alarm(info?: AlarmInvocationInfo): Promise<void> {
    const state = this.#state;
    if (!state) return;
    if (state.settled) {
      if (state.job) await this.#forget(state, state.job);
      return this.#letGo(state);
    }
    let wait = 0;
    if (state.status === "idle" && state.outerCheck.until !== null) {
      if (this.outside.now() < state.outerCheck.until) return this.ctx.storage.setAlarm(state.outerCheck.until);
      if (state.job) await this.#loadFinished(state);
      // A check that came meanwhile has answered already, or has ended the session.
      if (state.outerCheck.until !== null) this.#checked(state, { result: "none" });
    } else if (state.status === "idle") {
      // An answer that is on its way counts. Look again in a minute.
      if (this.#answering || this.outside.now() < state.answerBefore!) {
        await this.ctx.storage.setAlarm(Math.max(state.answerBefore!, this.outside.now() + 60_000));
        return this.#letGo(state);
      }
      if (state.job && !(await this.#desk(state.company).stillHas(state.job.id, state.job.holder, state.spentUsd))) this.#end(state, TAKEN_OVER);
      else this.#nobodyAnswered(state);
    } else if (state.status === "running") {
      if (info?.isRetry) this.#emit({ type: "session.status_rescheduled" });
      if (state.openCall) this.#callEnded(state, { requestId: null, outcome: "cut_off" }, state.openCall.worstUsd);
      this.#stepStarted = this.outside.now();
      try {
        wait = await this.#step(state);
      } catch (error) {
        if (error instanceof ConnectorError) this.#end(state, { type: STOPS[error.kind], message: error.message });
        else if (error instanceof TakenOver) this.#end(state, TAKEN_OVER);
        else {
          if (state.job) state.job.isBroken = true;
          console.error("A step failed:", error instanceof Error ? error.stack : error);
          this.#end(state, { type: "failed", message: "the host had an error of its own" });
        }
      }
      state.activeMs = this.#activeMs(state) + wait;
      this.#stepStarted = undefined;
    }
    this.#save(state);
    // By now #step or #end can have changed it.
    const status = state.status as State["status"];
    if (status === "running") await this.ctx.storage.setAlarm(this.outside.now() + wait);
    if (status === "idle" && state.outerCheck.until !== null) await this.ctx.storage.setAlarm(state.outerCheck.until);
    else if (status === "idle") {
      await this.ctx.storage.setAlarm(state.answerBefore!);
      if (state.job) await this.#desk(state.company).waits(state.job.id, state.job.holder, state.answerBefore!);
      await this.#letGo(state);
    }
    if (status === "terminated") {
      if (state.job) await this.#leaveJob(state, state.job);
      // An alarm that fails here runs again, and only this is left to do.
      await this.#desk(state.company).settle(state.id, state.spentUsd);
      state.settled = true;
      if (state.job) state.job.forgetAt = this.outside.now() + state.agent.policies.month_end!.keep_conversation_days * 86_400_000;
      this.#save(state);
      if (state.job) await this.#forget(state, state.job);
      await this.#letGo(state);
    }
  }

  // The session does nothing now, so the person's credential must not lie in the vault for it.
  async #letGo(state: State): Promise<void> {
    const { lease } = state;
    if (!lease) return;
    try {
      await this.#vault(state.vaultId).close(lease);
    } catch (error) {
      console.error("The vault was not closed yet:", error instanceof Error ? error.stack : error);
      return this.ctx.storage.setAlarm(this.outside.now() + 60_000);
    }
    // An answer can have come in the meantime, with a lease of its own.
    if (state.lease !== lease) return;
    state.lease = null;
    this.#emit({ type: "host.vault", what: "closed" });
    this.#save(state);
  }

  // Does one step, and returns how long to wait before the next.
  async #step(state: State): Promise<number> {
    if (state.endsWith) return this.#end(state, state.endsWith), 0;
    switch (state.phase) {
      case "list":
        await this.#lookUp(state, "open_invoices", async (connector) => {
          state.definitions = await connector.definitions();
          state.named = await listOpenInvoices(connector);
        });
        state.toRead = state.job ? await this.#toRead(state, state.job) : [...state.named];
        state.phase = "invoices";
        return 0;
      case "invoices": {
        const now = state.toRead.slice(0, CALLS_PER_STEP);
        if (now.length > 0) {
          await this.#lookUp(state, "invoices", async (connector) => {
            const found = await inParallel(now, CONNECTOR_CALLS_AT_ONCE, (one) => readInvoice(connector, one));
            state.open.push(...found.filter((one) => one !== undefined));
          });
          state.toRead = state.toRead.slice(now.length);
        }
        if (state.toRead.length === 0) await (state.job ? this.#planGroup(state, state.job) : this.#plan(state));
        return 0;
      }
      case "orders": {
        // An order takes two calls or more: the order itself, and a page of its deliveries.
        const now = state.ordersToRead.slice(0, Math.floor(CALLS_PER_STEP / 2));
        if (now.length > 0) {
          await this.#lookUp(state, "orders", async (connector) => {
            for (const [i, { records, closed }] of (await inParallel(now, CONNECTOR_CALLS_AT_ONCE, (poNumber) => readOrder(connector, poNumber))).entries()) {
              state.records.purchaseOrders.push(...records.purchaseOrders);
              state.records.goodsReceipts.push(...records.goodsReceipts);
              // Only what they mean for a bill is kept, because the state is written after each step.
              for (const invoice of state.plan!.mine.filter(({ poNumber }) => poNumber === now[i])) {
                const copy = closedCopy(invoice, closed);
                if (copy) (state.closedCopies ??= []).push([keyOf(invoice), copy]);
              }
            }
          });
          state.ordersToRead = state.ordersToRead.slice(now.length);
        }
        if (state.ordersToRead.length === 0) {
          state.recordsReadAt = this.#time();
          await this.#leaveCopies(state);
          if (state.job) await this.#beginGroup(state, state.job);
          else if (state.plan!.mine.length === 0) this.#end(state, { type: "end_turn" });
          else {
            state.messages.push(taskOf(state.plan!));
            state.phase = "model";
          }
        }
        return 0;
      }
      case "model":
        return this.#model(state);
      case "tools":
        await this.#tools(state);
        return 0;
      case "end":
        this.#end(state, { type: "end_turn" });
        return 0;
    }
  }

  async #plan(state: State): Promise<void> {
    this.#planned(state, planSession(state.named, state.open, state.batch, state.agent.policies.session.invoices, state.selection, { taken: new Map(await this.#takenLines(state)) }));
  }
  #planned(state: State, plan: SessionPlan): void {
    state.plan = plan;
    this.#emitSorted(plan);
    if (plan.mine.length === 0) return this.#end(state, { type: "end_turn" });
    state.ordersToRead = [...new Set(plan.mine.flatMap(({ poNumber }) => (poNumber === null ? [] : [poNumber])))];
    state.phase = "orders";
  }
  #emitSorted(plan: SessionPlan): void {
    this.#emit({ type: "host.bills_sorted", open: plan.sessionOf.length, in_this_session: plan.mine.length, settled_by_program: plan.settled.length, batches: plan.batches });
  }
  // The bills whose goods a closed bill has billed already. Only the orders say so, and they are read after the plan. So the
  // plan stays the same for every session, and each one takes such a copy out of its own bills before the worker sees it.
  async #leaveCopies(state: State): Promise<void> {
    const plan = state.plan!;
    let isLess = false;
    for (const [key, copy] of state.closedCopies ?? []) {
      const invoice = plan.mine.find((one) => keyOf(one) === key)!;
      if ("repeat" in copy) {
        const open = plan.repeats.find(([one]) => one === key);
        plan.repeats = [...plan.repeats.filter((one) => one !== open), [key, [open?.[1], copy.repeat].filter(Boolean).join(". ")]];
        continue;
      }
      // An earlier session of this job is through with it, so there is nothing left to stop.
      const at = state.job?.rows.find((row) => row.key === key)?.state;
      if (at === "proposed" || at === "refused" || at === "no") continue;
      await this.#takeOut(state, invoice, copy.line);
      isLess = true;
    }
    if (isLess) this.#emitSorted(plan);
  }

  async #model(state: State): Promise<number> {
    const { session: limits } = state.agent.policies;
    const tools = this.#offered(state);
    // Everything is checked before the call is made, retries included. A call that doesn't fit is never sent.
    if (state.job) await this.#loadFinished(state);
    const { messages, inputTokens, chars, cleared, tokensBefore } = this.#outgoing(state, tools);
    const left = state.budgetUsd - state.spentUsd - dollars({ inputTokens, outputTokens: 0 });
    const affordable = Math.max(0, Math.floor(left / dollars({ inputTokens: 0, outputTokens: 1 })));
    const remainingMs = this.#remainingMs(state);
    if (state.turns >= limits.turns) return this.#end(state, { type: "turn_limit", message: "the session used all its turns" }), 0;
    if (remainingMs <= 0) return this.#end(state, { type: "time_limit", message: "the session's time was used up" }), 0;
    if (state.job && inputTokens + MAX_REPLY_TOKENS > WINDOW_TOKENS) return this.#end(state, { type: "context_full", message: `the conversation has about ${inputTokens} tokens, and with a whole reply that is more than the ${WINDOW_TOKENS} that fit into the model` }), 0;
    if (affordable < SMALLEST_USEFUL_REPLY_TOKENS) {
      const next = usd(dollars({ inputTokens, outputTokens: SMALLEST_USEFUL_REPLY_TOKENS }));
      return this.#end(state, { type: "budget_reached", budget_usd: usd(state.budgetUsd), spent_usd: usd(state.spentUsd), next_call_at_least_usd: next }), 0;
    }

    const turn = state.turns + 1;
    const attempt = ++state.attempt;
    const maxReplyTokens = Math.min(MAX_REPLY_TOKENS, affordable);
    const worstUsd = dollars({ inputTokens, outputTokens: maxReplyTokens });
    if (state.job) await held(this.#desk(state.company).stillHas(state.job.id, state.job.holder, state.spentUsd + worstUsd));
    state.openCall = { turn, attempt, startedAt: this.#time(), worstUsd };
    if (cleared > 0) this.#emit({ type: "host.context_edited", turn, results_cleared: cleared, tokens_before: tokensBefore, tokens_after: inputTokens });
    this.#emit({ type: "span.model_request_start", turn, attempt, max_reply_tokens: maxReplyTokens });
    this.#save(state);

    let reply: Awaited<ReturnType<CallModel>>;
    const startedMs = this.outside.now();
    try {
      // The company in the key keeps two companies from ever sharing a cached prompt.
      reply = await this.outside.callModel({ model: state.agent.model, messages, tools, maxReplyTokens, timeoutMs: Math.min(MODEL_TIMEOUT_MS, Math.ceil(remainingMs)), cacheKey: `ap-desk-${state.company}` });
    } catch (error) {
      if (!(error instanceof ModelCallError)) throw error;
      // No answer came back, but the model may have worked. What isn't known counts as the most it can have cost.
      const unknown = error.kind === "timeout" || error.kind === "connection";
      this.#callEnded(state, { requestId: error.requestId ?? null, outcome: error.kind }, unknown ? worstUsd : 0);
      if (state.job) state.job.isBroken = !error.retryable || attempt >= RETRY.attempts;
      if (!error.retryable || attempt >= RETRY.attempts) return this.#end(state, { type: "failed", message: error.retryable ? `${error.message} (tried ${attempt} times)` : error.message }), 0;
      return RETRY.firstWaitMs * 2 ** (attempt - 1);
    }
    this.#callEnded(state, { requestId: reply.requestId, outcome: reply.finishReason, usage: reply }, dollars(reply));
    state.attempt = 0;
    state.turns = turn;
    state.tokens.input += reply.inputTokens;
    state.tokens.output += reply.outputTokens;
    state.tokens.cached += reply.cachedTokens;
    if (state.job) state.job.measured = { tokens: reply.inputTokens, chars };
    state.lastReply = { outputTokens: reply.outputTokens, ms: this.outside.now() - startedMs };
    if (reply.finishReason === "length" && maxReplyTokens === MAX_REPLY_TOKENS && !state.askedShorter) {
      // Half a reply is no reply, so nothing of it is kept. Most of the time the model had lost its way, and finds it at the
      // second try. In step 08 one such reply cost a clerk the verdicts on 11 bills.
      state.askedShorter = true;
      state.messages.push({ role: "user", content: "Your last reply was longer than a reply can be. It was cut off, and nothing of it was used. Give it again and keep it short: think briefly, and write each thing once." });
      return 0;
    }
    state.messages.push(reply.message);

    // Only "tool_calls" goes round again. Every other reason ends the session.
    const calls = reply.message.tool_calls ?? [];
    if (reply.finishReason === "tool_calls" && calls.length > 0) {
      state.calls = calls.map((call, index) => this.#newCall(state, `call_${turn}_${index + 1}`, call));
      state.phase = "tools";
    } else if (reply.finishReason === "stop" && calls.length === 0) {
      state.answer = (reply.message.content ?? "").slice(0, 2000);
      // It says it is done. Whether that is so, the outer loop decides.
      if (state.outerCheck.on) this.#waitForCheck(state);
      else this.#end(state, { type: "end_turn" });
    } else if (reply.finishReason === "content_filter") this.#end(state, { type: "model_declined", message: "the model declined" });
    else if (reply.finishReason === "length") this.#end(state, { type: "failed", message: maxReplyTokens < MAX_REPLY_TOKENS ? "the last of the session's money ended in the middle of a reply" : "a reply was cut off at the token limit" });
    else this.#end(state, { type: "failed", message: `unexpected stop: ${reply.finishReason} with ${calls.length} tool calls` });
    return 0;
  }

  #callEnded(state: State, { requestId, outcome, usage }: { requestId: string | null; outcome: string; usage?: Usage }, cost: number): void {
    const { turn, attempt, startedAt } = state.openCall!;
    state.openCall = null;
    state.spentUsd += cost;
    this.#emit({
      type: "span.model_request_end",
      turn,
      attempt,
      started_at: startedAt,
      request_id: requestId,
      outcome,
      is_error: !usage,
      model_usage: { input_tokens: usage?.inputTokens ?? 0, output_tokens: usage?.outputTokens ?? 0, cache_read_input_tokens: usage?.cachedTokens ?? 0 },
      cost_usd: usd(cost),
    });
  }

  // The policy decides here, once for each call, whatever the model was offered.
  #newCall(state: State, id: string, { id: modelId, function: { name, arguments: raw } }: { id: string; function: { name: string; arguments: string } }): Call {
    const known = state.agent.tools.some((tool) => tool.name === name);
    const call: Call = { id, modelId, name: known ? name : "unknown_tool", input: readArguments(raw), state: "todo", content: "" };
    const policy = policyOf(state.agent, name);
    let permission: "allow" | "ask" | "deny" = policy.policy;
    let refusal: string | undefined;
    if (permission === "deny") refusal = "This tool may not be used here.";
    else if (!call.input) refusal = "The arguments must be one JSON object.";
    else if (policy.policy === "allow" && policy.only === "this_session" && !this.#isOurs(state, name, call.input)) {
      permission = "deny";
      refusal = "That is not one of this session's bills, nor an order of one. Use only the numbers from your task.";
    }
    const kind = isConnectorTool(name) ? "agent.mcp_tool_use" : "agent.tool_use";
    this.#emit({ type: kind, tool_use_id: id, name: call.name, input_summary: summary(call), evaluated_permission: permission });
    if (refusal) this.#finishCall(call, failed(refusal), this.#time());
    return call;
  }

  // My second row of the design call: only this session's own bills, their orders and their deliveries.
  #isOurs(state: State, tool: string, input: Record<string, unknown>): boolean {
    const mine = state.plan?.mine ?? [];
    if (tool === "get_invoice") return mine.some((invoice) => invoice.invoiceNumber === input.invoice_number && (input.supplier_id === undefined || input.supplier_id === invoice.supplierId) && (input.year === undefined || String(input.year) === invoice.invoiceDate.slice(0, 4)));
    const { po_number: asked } = input;
    return typeof asked === "string" && mine.some(({ poNumber }) => poNumber !== null && poNumber === asked.trim());
  }

  async #tools(state: State): Promise<void> {
    const approved = state.calls.filter((call) => call.state === "approved").slice(0, Math.floor(CALLS_PER_STEP / 3));
    if (approved.length > 0) {
      await this.#carryOut(state, approved);
      if (state.calls.some((call) => call.state === "approved")) return;
    }
    const reads = state.calls.filter((call) => call.state === "todo" && isConnectorTool(call.name)).slice(0, CALLS_PER_STEP);
    if (reads.length > 0) {
      await this.#connected(state, async (connector) => {
        // When the connector stops answering, the calls that did work still count.
        let stopped: unknown;
        await inParallel(reads, CONNECTOR_CALLS_AT_ONCE, async (call) => {
          const callStarted = this.#time();
          try {
            if (!isConnectorTool(call.name)) return;
            const input = withYear(state, call);
            const answer = await connector.call(call.name, input);
            this.#finishCall(call, answer.isError ? failed(answer.text) : answer.text, callStarted);
          } catch (error) {
            stopped ??= error;
            this.#finishCall(call, failed(error instanceof Error ? error.message : "no answer"), callStarted);
          }
        });
        if (stopped) throw stopped;
      });
      // The rest gets a step of its own, with new requests to make.
      if (state.calls.some((call) => call.state === "todo")) return;
    }
    // The other tools run here, one after the other. Nothing is proposed while a person still looks at the verdicts.
    for (const call of state.calls) {
      if (call.state !== "todo") continue;
      if (call.name === "propose_ready_to_pay" && state.calls.some((one) => one.name === "submit_triage" && one.state === "waiting")) continue;
      const startedAt = this.#time();
      const result = await this.#hostCall(state, call);
      if (result === undefined) call.state = "waiting";
      else this.#finishCall(call, result, startedAt);
    }
    const waiting = state.calls.filter((call) => call.state === "waiting");
    if (waiting.length > 0 && state.outerCheck.on) return this.#waitForCheck(state);
    if (waiting.length > 0) return this.#askPerson(state, waiting);
    // Exactly one result for each call, matched by the model's own id.
    state.messages.push(...state.calls.map((call): Message => ({ role: "tool", tool_call_id: call.modelId, content: call.content })));
    state.calls = [];
    state.phase = "model";
  }

  #askPerson(state: State, waiting: Call[]): void {
    state.status = "idle";
    state.answerBefore = this.outside.now() + state.agent.policies.session.answer_within_hours * 3_600_000;
    state.stop = { type: "requires_action", event_ids: waiting.map((call) => call.id), answer_before: new Date(state.answerBefore).toISOString() };
    this.#emit({ type: "session.status_idle", stop_reason: state.stop });
  }

  // Returns the tool's result, or undefined when a person has to answer first.
  async #hostCall(state: State, call: Call): Promise<string | undefined> {
    const asks = policyOf(state.agent, call.name).policy === "ask";
    if (call.name === "submit_triage") {
      const input = TriageResult.safeParse(call.input);
      // The schema was in the tool, and a model can still get it wrong. It hears where, so it can correct just that.
      if (!input.success) return failed(`Nothing was recorded, because the result is not in the right form: ${problemsOf(input.error).join("; ")}. Correct this, and give the whole list again.`);
      const { invoices } = input.data;
      if (state.listRefused) return failed("A person said no to your list. Do not record it again. Reply: Done.");
      const strange = invoices.filter((one) => !state.plan?.mine.some((invoice) => invoice.invoiceNumber === one.invoice_number));
      if (strange.length > 0) return failed(`Nothing was recorded: ${strange.length} of these invoices are not in your task. Give the whole list again, with only the numbers from your task.`);
      // What a person has already said yes to needs no second yes. As soon as one line would read differently, it does.
      const before = new Set(this.#lines(state, state.said.map(([, { entry }]) => entry)).map(canonical));
      const isNew = this.#lines(state, invoices).some((line) => !before.has(canonical(line)));
      if (state.job && isNew) return this.#handIn(state, state.job, call, invoices);
      return asks && isNew ? undefined : this.#record(state, call);
    }
    if (call.name === "propose_ready_to_pay") {
      const input = ProposalInput.safeParse(call.input);
      if (!input.success) return failed("Give only invoice_number.");
      // Too early is not refused. Otherwise a right bill would be lost here, and a wrong one would get its answer from the program
      // before the worker had given its own.
      const { invoice_number: number } = input.data;
      if (this.#invoice(state, call) && !state.listRefused && !state.said.some(([said]) => said === number)) return failed("There is no recorded decision on this invoice yet. Give the whole list with submit_triage first, and after that propose this one again.");
      const refusal = await this.#whyNotPropose(state, call, input.data.invoice_number);
      if (refusal === undefined) return undefined;
      if (state.job && refusal === ASKED_ALREADY) return failed(`${number} was already decided or put to a person in this job. Do nothing more about this invoice, and go on with the others.`);
      state.decisions.push({ invoice: this.#invoice(state, call) ? input.data.invoice_number : "not in this session", outcome: "refused", why: refusal });
      return failed(`${refusal} It was not proposed, and the program has noted why. Do nothing more about this invoice, and go on with the others.`);
    }
    if (call.name === "fetch_page") return this.#fetchPage(state, call);
    if (call.name === "add_open_questions" && state.job) return this.#noteQuestions(state, state.job, call);
    return failed("There is no such tool.");
  }

  async #fetchPage(state: State, call: Call): Promise<string> {
    const input = PageInput.safeParse(call.input);
    if (!input.success) return failed("Give the full address, starting with https://.");
    try {
      const response = await this.#door(state.environment)(input.data.url, { signal: AbortSignal.timeout(10_000) });
      return JSON.stringify({ status: response.status, text: (await response.text()).slice(0, 1000) });
    } catch (error) {
      return failed(error instanceof HostRefused ? `${error.message}.` : "The page couldn't be fetched.");
    }
  }

  // ---------- Verdicts and proposals ----------

  #findProblem(state: State, invoice: Invoice): Finding | undefined {
    if (!state.recordsReadAt) return { why: "the program has no records to check it against", code: "other", also: [], isMismatch: false };
    const finding = whyNotMatch(state.records, invoice);
    // The worker isn't told about other bills, so this is only for the clerk. There is always a finding: such a bill has a note.
    const repeats = state.plan?.repeats.find(([key]) => key === keyOf(invoice));
    return finding && repeats ? { ...finding, why: `${finding.why}. Besides, ${repeats[1]}` } : finding;
  }
  #book(state: State): VerdictBook {
    return new VerdictBook(
      new Map((state.plan?.mine ?? []).map((invoice) => [invoice.invoiceNumber, invoice])),
      { problemOf: (invoice) => this.#findProblem(state, invoice), evidenceOf: (entry, invoice) => checkEvidence(entry, invoice, state.records), warningOf: (invoice) => warningOn(invoice, orderOf(state.records, invoice)) },
      state.said,
    );
  }
  #invoice(state: State, call: Call): Invoice | undefined {
    return state.plan?.mine.find((invoice) => invoice.invoiceNumber === call.input?.invoice_number);
  }

  #record(state: State, call: Call): string {
    const book = this.#book(state);
    const { invoices } = TriageResult.parse(call.input);
    for (const entry of invoices) book.record(entry);
    state.said = book.said;
    return JSON.stringify({ recorded: invoices.length, still_to_do: book.stillToDo });
  }
  #refuseList(state: State): string {
    state.listRefused = true;
    return failed("A person said no to this list. Nothing was recorded. Do not record or propose anything again. Reply: Done.");
  }

  // The program's own check, before any person is asked.
  async #whyNotPropose(state: State, call: Call, number: string): Promise<string | undefined> {
    const invoice = this.#invoice(state, call);
    if (!invoice) return "That invoice is not in this session.";
    if (state.listRefused) return "A person said no to the list, so nothing in it is proposed.";
    const problem = this.#findProblem(state, invoice);
    if (problem) return `${number} is not a full match: ${problem.why}.`;
    const book = this.#book(state);
    const verdict = book.verdictOf(number);
    if (verdict !== "match") return `${number} is recorded as ${verdict}, not as a match.`;
    const line = book.lines("not in the list").find((one) => one.invoiceNumber === number)!;
    if (line.heldBack) return `${number} was held back: ${line.reason}.`;
    const asked = state.decisions.some((made) => made.invoice === number && made.outcome !== "refused") || state.calls.some((one) => one !== call && one.state === "waiting" && one.input?.invoice_number === number);
    if (asked) return `${number} was already put to a person in this session.`;
    const desk = this.#desk(state.company);
    if (await desk.proposedIn(keyOf(invoice))) return `${number} was already proposed in an earlier session.`;
    if (state.job) return (await held(desk.askPayment(state.job.id, state.job.holder, keyOf(invoice)))) ? undefined : ASKED_ALREADY;
    const job = await desk.jobOf(keyOf(invoice));
    return job === null ? undefined : `${number} is in the month-end job ${job} by now, and only that job can propose it.`;
  }

  // A person's yes is for what they saw. So the program looks again, and writes nothing when anything is different.
  async #carryOut(state: State, approved: Call[]): Promise<void> {
    const startedAt = this.#time();
    let stopped: unknown;
    const bills = approved.map((call) => ({ call, invoice: this.#invoice(state, call)! }));
    // The line that a person gets instead of the proposal, null when nothing is different.
    const looks: (TriageLine | null | undefined)[] = [];
    await this.#lookUp(state, "check_after_yes", async (connector) => {
      looks.push(...(await inParallel(bills, CONNECTOR_CALLS_AT_ONCE, ({ invoice }) => this.#changedSince(state, invoice, connector).catch((error: unknown) => void (stopped ??= error)))));
    });
    // What could be checked counts, also when the connector stopped answering halfway.
    for (const [i, { call, invoice }] of bills.entries()) {
      const changed = looks[i];
      // Undefined: it couldn't be looked at.
      if (changed !== undefined) this.#finishCall(call, await this.#propose(state, invoice, changed), startedAt);
    }
    if (stopped) throw stopped;
  }

  async #changedSince(state: State, invoice: Invoice, connector: Connector): Promise<TriageLine | null> {
    const { poNumber } = invoice;
    const [now, order] = await Promise.all([readInvoice(connector, invoice), poNumber === null ? undefined : readOrder(connector, poNumber)]);
    if (canonical([now ?? null, order?.records ?? null]) !== canonical(recordsFor(state, invoice))) return settledByProgram(invoice.invoiceNumber, HAS_CHANGED);
    // Another bill of the order can have been approved since then. That stops this one only when it has the same goods.
    const copy = order && closedCopy(invoice, order.closed);
    return copy && "line" in copy ? copy.line : null;
  }

  #rejected(state: State, { invoiceNumber }: Invoice): string {
    state.decisions.push({ invoice: invoiceNumber, outcome: "rejected", why: "a person said no" });
    return failed("A person said no to this one. Leave it, and go on with the others.");
  }

  async #propose(state: State, invoice: Invoice, changed: TriageLine | null): Promise<string> {
    const { invoiceNumber } = invoice;
    const decided = (outcome: Decision["outcome"], why: string) => void state.decisions.push({ invoice: invoiceNumber, outcome, why });
    if (changed) {
      const isCopy = changed.reason !== HAS_CHANGED;
      decided("changed", isCopy ? `a person said yes, but by then another bill of its order was closed: ${changed.reason}` : changed.reason);
      if (isCopy) (state.lateCopies ??= []).push([keyOf(invoice), changed]);
      if (state.job) await held(this.#desk(state.company).toPerson(state.job.id, state.job.holder, keyOf(invoice), changed));
      return failed("The records changed after the person saw them, so it was not proposed. Leave it, and go on with the others.");
    }
    const desk = this.#desk(state.company);
    const row: SavedProposal = {
      invoice: invoiceNumber,
      supplier: invoice.supplierId,
      invoiceDate: invoice.invoiceDate,
      total: invoice.total,
      reason: agreement(invoice),
      sessionId: state.id,
      at: this.#time(),
    };
    const written = state.job ? await held(desk.proposeFromJob(state.job.id, state.job.holder, keyOf(invoice), row)) : await desk.propose(keyOf(invoice), row);
    if (!written) {
      decided("refused", "another session had already proposed it");
      return failed("Another session has already proposed this one. Leave it, and go on with the others.");
    }
    decided("approved", "a person said yes, and the records were still the same");
    return JSON.stringify({ proposed: invoiceNumber, paid: false });
  }

  // What the list will say about these entries, one line for each, when they come on top of what is already recorded.
  #judged(state: State, entries: TriageEntry[]): Map<string, TriageLine> {
    const book = this.#book(state);
    for (const entry of entries) book.record(entry);
    return new Map(book.lines("not in the list").map((line) => [line.invoiceNumber, line]));
  }
  #lines(state: State, entries: TriageEntry[]) {
    const lines = this.#judged(state, entries);
    return entries.map((entry) => {
      const line = lines.get(entry.invoice_number)!;
      return { ...reading(line), worker_says: verdictOf(entry), worker_reason: entry.reason, list_will_say: line.verdict, held_back: line.heldBack };
    });
  }
  // Everything the worker has given so far: what is recorded, and the list that still waits.
  #listed(state: State) {
    const waiting = state.calls.filter((call) => call.state === "waiting" && call.name === "submit_triage").flatMap((call) => TriageResult.parse(call.input).invoices);
    const again = new Set(waiting.map((one) => one.invoice_number));
    const entries = [...state.said.filter(([number]) => !again.has(number)).map(([, { entry }]) => entry), ...waiting];
    const lines = this.#lines(state, entries);
    const went_back = state.wentBack.map((call) => {
      const result = TriageResult.parse(call.input);
      const problems = result.invoices.map((entry) => ({ invoice: entry.invoice_number, problems: this.#problemsWith(state, entry) }));
      return { result, problems: problems.filter((one) => one.problems.length > 0) };
    });
    return { listed: entries.map((entry, i) => ({ ...lines[i]!, problems: this.#problemsWith(state, entry) })), result: entries.length > 0 ? { invoices: entries } : null, went_back };
  }
  // What the worker has to correct, although the form was right.
  #problemsWith(state: State, entry: TriageEntry): string[] {
    const invoice = state.plan!.mine.find((one) => one.invoiceNumber === entry.invoice_number)!;
    return problemsWith(entry, invoice, state.records, this.#findProblem(state, invoice));
  }

  #question(state: State, call: Call): Question {
    if (call.name === "submit_triage") return { tool: "submit_triage", tool_use_id: call.id, bills: this.#lines(state, TriageResult.parse(call.input).invoices) };
    const invoice = this.#invoice(state, call)!;
    return { tool: "propose_ready_to_pay", tool_use_id: call.id, invoice: invoice.invoiceNumber, invoice_date: invoice.invoiceDate, supplier: invoice.supplierId, order: invoice.poNumber ?? "none", total: invoice.total, reason: agreement(invoice) };
  }

  #nobodyAnswered(state: State): void {
    for (const call of state.calls.filter((one) => one.state === "waiting")) {
      const invoice = call.name === "propose_ready_to_pay" ? this.#invoice(state, call) : undefined;
      if (invoice) state.decisions.push({ invoice: invoice.invoiceNumber, outcome: "nobody", why: "nobody answered in time" });
      this.#finishCall(call, failed("Nobody answered in time."), this.#time());
    }
    this.#end(state, { type: "approval_expired", message: `nobody answered within ${state.agent.policies.session.answer_within_hours} hours` });
  }

  // ---------- A month-end job ----------
  // The desk has the rows, and each write says which holder it comes from. So a session that was replaced can't decide anything.

  async #takenLines(state: State): Promise<[string, TriageLine][]> {
    const taken = await this.#desk(state.company).taken(state.named.map(keyOf), state.job?.id ?? null);
    const open = new Map(state.open.map((invoice) => [keyOf(invoice), invoice]));
    return Promise.all(taken.map(async (row): Promise<[string, TriageLine]> => [row.key, lineOfJob(row, open.has(row.key) ? await hashOf(open.get(row.key)) : undefined)]));
  }

  // A later group reads only its own bills, and those that are new since the pile was sorted. The desk has the others' lines.
  // Of the bills that another job has, it reads those that one of these can be a copy of. They never get into a group here.
  async #toRead(state: State, job: Job): Promise<InvoiceName[]> {
    const desk = this.#desk(state.company);
    const [pile, taken] = await Promise.all([desk.pile(job.id, job.group), desk.taken(state.named.map(keyOf), job.id)]);
    const groupOf = new Map(pile.map((row) => [row.key, row.group]));
    const isTaken = new Set(taken.map((row) => row.key));
    const own = state.named.filter((one) => (groupOf.has(keyOf(one)) ? groupOf.get(keyOf(one)) === job.group : !isTaken.has(keyOf(one))));
    // What findDuplicates and sortBills compare: the supplier's order, and the bare number.
    const marksOf = ({ invoiceNumber, supplierId, poNumber }: InvoiceName) => [invoiceNumber, ...(poNumber ? [JSON.stringify([supplierId, poNumber])] : [])];
    const marks = new Set(own.flatMap(marksOf));
    return [...own, ...state.named.filter((one) => isTaken.has(keyOf(one)) && marksOf(one).some((mark) => marks.has(mark)))];
  }

  async #planGroup(state: State, job: Job): Promise<void> {
    const desk = this.#desk(state.company);
    let pile = await desk.pile(job.id, job.group);
    const taken = await this.#takenLines(state);
    const isTaken = new Set(taken.map(([key]) => key));
    const elsewhere = state.open.filter((one) => isTaken.has(keyOf(one)));
    // Everything but `key` that came before a bill which is new or was changed.
    const before = (key?: string) => [...pile.flatMap((row) => (row.key !== key && row.frozen ? [row.frozen.invoice] : [])), ...elsewhere];
    const known = new Set([...pile.map((row) => row.key), ...isTaken]);
    const isNew = (one: InvoiceName) => !known.has(keyOf(one));
    const added = await newBills(state.named.filter(isNew), state.open.filter(isNew), before(), state.agent.policies.session.invoices, state.selection.hold, keyOf);
    if (added.length > 0) {
      await held(desk.freeze(job.id, job.holder, added));
      pile = await desk.pile(job.id, job.group);
    }
    job.rows = pile.filter((row) => row.group === job.group);
    state.plan = planGroup({ group: job.group, named: state.named, open: state.open, pile, taken, isNew: (key) => !known.has(key), keyOf });
    const { mine } = state.plan;
    for (const row of job.rows) {
      const invoice = mine.find((one) => keyOf(one) === row.key);
      if (!invoice) await held(desk.toPerson(job.id, job.holder, row.key, toPerson(row.invoiceNumber, "it was not open any more, or could not be read")));
      else if (row.state === "open" && row.seen !== (await hashOf(invoice)) && invoice.notes.trim() === "") {
        // It changed after the pile was sorted, so it can have become a copy of any other bill.
        const copy = findDuplicates([invoice], before(row.key)).get(invoice.invoiceNumber);
        if (copy) await this.#takeOut(state, invoice, settledByProgram(invoice.invoiceNumber, `it was changed, and now it asks for goods that are on ${copy.of} too`, "duplicate"));
      }
    }
    // The state is written after each step, and the whole pile lies at the desk.
    state.open = [];
    this.#planned(state, state.plan);
  }
  // One of this session's bills goes to a person before the worker sees it.
  async #takeOut(state: State, invoice: Invoice, line: TriageLine): Promise<void> {
    const { job } = state;
    const plan = state.plan!;
    if (job) await held(this.#desk(state.company).toPerson(job.id, job.holder, keyOf(invoice), line));
    plan.mine = plan.mine.filter((one) => one !== invoice);
    plan.settled.push([keyOf(invoice), line]);
    // The outer loop looks for a job's lines by the program in the first group. An ordinary session answers for its own bills.
    if (job) plan.sessionOf = plan.sessionOf.map((one) => (one.invoice === invoice.invoiceNumber && one.batch === job.group ? { ...one, batch: 1 } : one));
  }

  // The group's task. When an earlier session got further than that, what it did is put back as if this one had done it: a
  // list is not made twice, and nothing that a person has answered is asked again.
  async #beginGroup(state: State, job: Job): Promise<void> {
    const desk = this.#desk(state.company);
    const plan = state.plan!;
    const rowOf = new Map(job.rows.map((row) => [row.key, row]));
    for (const invoice of [...plan.mine]) {
      const { state: at, print } = rowOf.get(keyOf(invoice))!;
      // The yes was for records that are not there any more. A new decision would be the second one, so a person has it.
      if ((at === "handed_in" || at === "yes" || at === "asked") && print !== (await hashOf(recordsFor(state, invoice)))) await this.#takeOut(state, invoice, settledByProgram(invoice.invoiceNumber, "the bill, its order or its deliveries changed after the worker had handed in its verdict"));
    }
    if (plan.mine.length === 0) return this.#end(state, { type: "end_turn" });
    if (job.start === "progress") {
      const progress = await desk.progress(job.id, state.company);
      state.messages.push({ role: "user", content: `You go on with a month-end job that stopped. This is its progress file, ${progress!.file}. Read it first.\n\n${progress!.text}` });
    }
    state.messages.push(taskOf(plan));
    state.phase = "model";

    const rows = plan.mine.map((invoice) => rowOf.get(keyOf(invoice))!);
    const entriesOf = (...states: PileRow["state"][]) => rows.flatMap((row) => (row.entry && states.includes(row.state) ? [row.entry] : []));
    const decided = entriesOf("yes", "asked", "proposed", "refused");
    const waiting = entriesOf("handed_in");
    if (rows.some((row) => row.state === "no")) {
      state.listRefused = true;
      return this.#end(state, { type: "end_turn" });
    }
    if (decided.length === 0 && waiting.length === 0) return;
    this.#emitJob(job, "resumed");
    if (decided.length > 0) {
      state.said = decided.map((entry) => [entry.invoice_number, { entry, conflict: false }]);
      state.messages.push(callsOf([["resumed_list", "submit_triage", this.#shown(state, "submit_triage", { invoices: decided })]]), { role: "tool", tool_call_id: "resumed_list", content: JSON.stringify({ recorded: decided.length, still_to_do: this.#book(state).stillToDo }) });
      for (const row of rows) {
        if (row.state === "proposed") state.decisions.push({ invoice: row.invoiceNumber, outcome: "approved", why: "a person said yes in an earlier session of this job" });
        if (row.state === "refused") state.decisions.push({ invoice: row.invoiceNumber, outcome: "rejected", why: row.pay === "deny" ? "a person said no in an earlier session of this job" : "another session had already proposed it" });
      }
    }
    const toAsk = rows.filter((row) => row.state === "asked" || (row.state === "yes" && row.line?.verdict === "match"));
    state.calls = [
      ...(waiting.length > 0 ? [{ name: "submit_triage", input: { invoices: waiting }, state: "todo" as const }] : []),
      ...toAsk.map((row) => ({ name: "propose_ready_to_pay", input: { invoice_number: row.invoiceNumber }, state: row.pay === "allow" ? ("approved" as const) : ("todo" as const) })),
    ].map((call, i): Call => ({ ...call, id: `call_0_${i + 1}`, modelId: `resumed_${i + 1}`, content: "" }));
    if (state.calls.length > 0) {
      state.messages.push(callsOf(state.calls.map(({ modelId, name, input }) => [modelId, name, this.#shown(state, name, input)])));
      state.phase = "tools";
      // Every verdict has a person's yes already, so no other list can come. The outer loop looks at this one, and holds up no payment.
      if (decided.length === rows.length) state.outerCheck.on = false;
    } else if (decided.length === rows.length) this.#end(state, { type: "end_turn" });
  }

  // What the model reads of a list that comes back as its own call. The person always sees all of it. A sentence that
  // another person's session wrote is never in it, whichever way the job is done and however this session began.
  #shown(state: State, name: string, input: Record<string, unknown> | null): Record<string, unknown> | null {
    const { job } = state;
    if (name !== "submit_triage" || !job) return input;
    const isOurs = new Map(job.rows.map((row) => [row.invoiceNumber, !row.entry || row.by === state.person]));
    return { invoices: TriageResult.parse(input).invoices.map((entry) => (job.start !== "progress" && isOurs.get(entry.invoice_number) ? entry : withoutWords(entry, state.records))) };
  }

  // Keeps the list at the desk before anybody looks at it. A decided bill is refused here, whatever the new entry says.
  async #handIn(state: State, job: Job, call: Call, entries: TriageEntry[]): Promise<string | undefined> {
    const decidedAlready = () => failed(`Nothing was recorded. Some of these invoices are decided already, and nothing is decided twice. Give only the ones that are still to do: ${JSON.stringify(this.#book(state).stillToDo)}`);
    const given = new Set(entries.map((entry) => entry.invoice_number));
    if (state.said.some(([number]) => given.has(number))) return decidedAlready();
    if (state.calls.some((one) => one !== call && one.name === "submit_triage" && one.state === "waiting" && TriageResult.parse(one.input).invoices.some((entry) => given.has(entry.invoice_number)))) return failed("Nothing was recorded. An invoice in this list is in another list of the same reply. Give each invoice once.");
    const lines = this.#judged(state, entries);
    const list = await Promise.all(
      entries.map(async (entry): Promise<HandedIn> => {
        const invoice = state.plan!.mine.find((one) => one.invoiceNumber === entry.invoice_number)!;
        return { key: keyOf(invoice), entry, line: lines.get(entry.invoice_number)!, print: await hashOf(recordsFor(state, invoice)), seen: await hashOf(invoice) };
      }),
    );
    const { decided } = await held(this.#desk(state.company).handIn(job.id, job.holder, list));
    return decided.length > 0 ? decidedAlready() : undefined;
  }

  async #keepAnswer(state: State, job: Job, call: Call, answer: Yes): Promise<Yes> {
    const desk = this.#desk(state.company);
    if (call.name !== "submit_triage") return held(desk.answerPayment(job.id, job.holder, keyOf(this.#invoice(state, call)!), answer));
    const given = new Set(TriageResult.parse(call.input).invoices.map((entry) => entry.invoice_number));
    return held(desk.answerList(job.id, job.holder, state.plan!.mine.filter((invoice) => given.has(invoice.invoiceNumber)).map(keyOf), answer));
  }

  async #noteQuestions(state: State, job: Job, call: Call): Promise<string> {
    const input = OpenQuestionsInput.safeParse(call.input);
    if (!input.success) return failed("Nothing was added. Give for each question only invoice_number and one of the reasons, and no words of your own.");
    const book = this.#book(state);
    const { questions } = input.data;
    const wrong = questions.filter(({ invoice_number: number }) => !["mismatch", "needs a person"].includes(book.verdictOf(number) ?? ""));
    if (wrong.length > 0) return failed(`Nothing was added. ${wrong.length} of these are not invoices of this group that are recorded as a mismatch or as needing a person.`);
    const keys = new Map(state.plan!.mine.map((invoice) => [invoice.invoiceNumber, keyOf(invoice)]));
    await held(this.#desk(state.company).note(job.id, job.holder, questions.map(({ invoice_number, reason }) => ({ key: keys.get(invoice_number)!, reason }))));
    return JSON.stringify({ added: questions.length });
  }

  async #loadFinished(state: State): Promise<void> {
    const { job } = state;
    if (!job || this.#finished) return;
    const before = await this.#desk(state.company).conversation(job.id, job.holder);
    this.#finished = (before?.messages ?? []).flatMap((group) => JSON.parse(group) as Message[]);
    job.measured ??= before?.measured ?? null;
  }
  // What the next request has in it, and a high guess of its tokens. Only a month-end job has more than its own messages.
  #outgoing(state: State, tools: ModelTool[], more: Message[] = []): Outgoing {
    const { job, messages } = state;
    if (!job) {
      const all = more.length > 0 ? [...messages, ...more] : messages;
      const inputTokens = estimateTokens(all, tools);
      return { messages: all, chars: 0, inputTokens, cleared: 0, tokensBefore: inputTokens };
    }
    const [system, ...own] = messages;
    return outgoing({ system: system!, finished: this.#finished ?? [], current: [...own, ...more], tools, measured: job.measured, clearing: job.way === "everything" ? null : state.agent.policies.month_end!.clearing });
  }

  // Whether somebody can do this group again: something outside the worker stopped it, or the conversation is full.
  #isPause(state: State, stop: StopReason): boolean {
    const { job } = state;
    if (!job || stop.type === "taken_over") return false;
    return job.isBroken || !state.plan || stop.type === "connector_down" || stop.type === "permission_ended" || stop.type === "context_full" || (stop.type === "budget_reached" && job.isShort);
  }
  // Tells the desk how the group ended. An alarm that fails here runs again, and the desk takes the same end twice.
  async #leaveJob(state: State, job: Job): Promise<void> {
    const desk = this.#desk(state.company);
    const { id, holder } = job;
    const isReplaced = state.stop?.type === "taken_over";
    // A list that had gone back, and that the person got in the end all the same. Further up it stands with the feedback as
    // its result, so with the person's answer it stands here once more.
    const last = state.endsWith ? [callsOf(state.calls.map((call) => [call.modelId, call.name, this.#shown(state, call.name, call.input)]))] : [];
    const written = isReplaced
      ? null
      : job.isPaused
        ? await desk.pause(id, holder, state.spentUsd)
        : await desk.finish(id, holder, { lines: job.lines, messages: JSON.stringify(wholeCalls([...state.messages, ...last], state.calls).slice(1)), fresh: job.start !== "conversation", measured: job.measured, spentUsd: state.spentUsd });
    this.#emitJob(job, written === null ? "replaced" : job.isPaused ? "paused" : "finished");
    // The conversation lies at the desk for 7 days, and nowhere for longer.
    state.messages = [];
    // But a list of this session that was accepted counts for the next one too. Whoever keeps it must still find it here,
    // because perhaps that didn't work the first time.
    state.calls = isReplaced && job.acceptedIn === state.id ? state.calls.filter((call) => call.name === "submit_triage" && call.state === "waiting") : [];
    this.#finished = undefined;
  }
  // After the same days the bills that the worker read and the lists that it wrote go from here too. What was decided stays.
  async #forget(state: State, job: Job): Promise<void> {
    if (job.forgetAt === null) return;
    if (this.outside.now() < job.forgetAt) return this.ctx.storage.setAlarm(job.forgetAt);
    Object.assign(state, { open: [], records: { purchaseOrders: [], goodsReceipts: [] }, calls: [], said: [], wentBack: [], answer: "", closedCopies: [], lateCopies: [], plan: state.plan && { ...state.plan, mine: [], answersFor: [], repeats: [] } } satisfies Partial<State>);
    Object.assign(job, { rows: [], forgetAt: null } satisfies Partial<Job>);
    this.#save(state);
  }
  #emitJob({ id, group, holder, way, start }: Job, what: Extract<EventBody, { type: "host.job" }>["what"]): void {
    this.#emit({ type: "host.job", what, job: id, group, holder, way, start });
  }

  // ---------- The end ----------

  #end(state: State, stop: StopReason): void {
    const isPause = this.#isPause(state, stop);
    // A list that went back is still better than none. When no other one came, a person gets the last one as it was, and
    // the session ends after the answer. Asking for something better must never cost the clerk what was there already.
    // But whoever left a list without an answer for a day is not asked again.
    const last = state.wentBack.at(-1);
    // A job that waits has the list at its desk, and the session that goes on shows it.
    if (last && state.said.length === 0 && !state.listRefused && !state.endsWith && stop.type !== "approval_expired" && stop.type !== "taken_over" && !isPause) {
      state.endsWith = stop;
      state.outerCheck = { ...state.outerCheck, on: false, until: null };
      // A later list can have only the bills that were wrong. For the others, what the earlier one said still counts.
      const entries = state.wentBack.flatMap((call) => TriageResult.parse(call.input).invoices);
      const call = { ...last, modelId: "last_list", input: { invoices: [...new Map(entries.map((entry) => [entry.invoice_number, entry])).values()] } };
      state.calls = [call];
      return this.#askPerson(state, [call]);
    }
    for (const call of state.calls.filter((one) => one.state === "approved")) {
      state.decisions.push({ invoice: this.#invoice(state, call)!.invoiceNumber, outcome: "unchecked", why: isPause ? "a person said yes, and the records are read again when somebody goes on with this job" : "a person said yes, but the records couldn't be read again, so it was not proposed" });
      this.#finishCall(call, failed("The records couldn't be read again, so it was not proposed."), this.#time());
    }
    const detail = state.listRefused ? "a person said no to the worker's list" : stop.type === "end_turn" ? "the worker recorded no verdict" : stop.type === "budget_reached" ? "the session's budget was used up" : "message" in stop ? stop.message : "it stopped";
    const { plan, job } = state;
    const late = new Map(state.lateCopies);
    const listed: [string, TriageLine][] = plan ? [...plan.settled, ...this.#book(state).lines(detail).map((line, index): [string, TriageLine] => [keyOf(plan.mine[index]!), late.get(keyOf(plan.mine[index]!)) ?? line])] : state.named.map((one) => [keyOf(one), toPerson(one.invoiceNumber, detail)]);
    if (job) {
      job.isPaused = isPause;
      job.lines = listed.filter(([key]) => job.rows.some((row) => row.key === key));
    }
    const { lines, warning } = handOver(plan ? plan.answersFor : state.named, keyOf, listed);
    state.lines = lines;
    // Whoever said no to the list knows that nothing of it counts.
    state.warning = [!state.listRefused && warning, !plan && state.agent.task.type === "open_invoices" ? "The session stopped before every open bill was read, so there can be more of them than this list shows." : undefined].filter(Boolean).join(" ") || null;
    state.stop = stop;
    state.status = "terminated";
    // Nobody's check can wake it up again.
    state.outerCheck.until = null;
    if (state.agent.task.type === "open_invoices") {
      this.#emit({
        type: "host.result",
        bills: lines.map((line) => ({ invoice: recordNumber(line.invoiceNumber), verdict: line.verdict, reached: line.reached, held_back: line.heldBack })),
        proposals: state.decisions.map(({ invoice, outcome }) => ({ invoice: recordNumber(invoice), outcome })),
      });
    }
    this.#emit({
      type: "session.usage",
      turns: state.turns,
      input_tokens: state.tokens.input,
      output_tokens: state.tokens.output,
      cache_read_input_tokens: state.tokens.cached,
      list_cost_usd: usd(state.spentUsd),
      budget_usd: usd(state.budgetUsd),
      active_seconds: Math.round(this.#activeMs(state) / 100) / 10,
    });
    this.#emit({ type: "session.status_idle", stop_reason: stop });
    this.#emit({ type: "session.status_terminated" });
  }

  // ---------- Small parts ----------

  #offered(state: State): ModelTool[] {
    return state.agent.tools.flatMap(({ name }): ModelTool[] => {
      if (policyOf(state.agent, name).policy === "deny") return [];
      if (!isConnectorTool(name)) return [{ type: "function", function: { ...hostTool(name), strict: true } }];
      const definition = state.definitions.find((one) => one.name === name);
      return definition ? [{ type: "function", function: definition }] : [];
    });
  }

  #desk(company: string) {
    return this.ctx.exports.CompanyDesk.getByName(`company:${company}`);
  }
  #vault(id: string) {
    return this.ctx.exports.Vault.getByName(id);
  }
  #door(environment: EnvironmentConfig): Fetch {
    return openDoor(environment.networking.allowed_hosts, (request) => this.outside.send(request), (host) => {
      if (this.#state) this.#emit({ type: "environment.host_refused", host });
    });
  }

  // The person's token, for one request to the connector. It is never kept: not in the state, not in an event.
  async #token(state: State): Promise<string> {
    const answer = state.lease ? await this.#vault(state.vaultId).token(state.lease) : undefined;
    if (answer?.ok) return answer.token;
    throw new ConnectorError(answer?.reason === "unreachable" ? "unreachable" : "refused", answer?.message ?? "the session has no permission while it waits");
  }

  // Opens the connector for as long as the work takes.
  async #connected<T>(state: State, work: (connector: Connector) => Promise<T>): Promise<T> {
    const connector = await Connector.open({
      url: connectorOf(state.agent).url,
      token: () => this.#token(state),
      fetch: this.#door(state.environment),
      retry: RETRY,
      sleep: this.outside.sleep,
      remainingMs: () => this.#remainingMs(state),
    });
    try {
      return await work(connector);
    } finally {
      await connector.close();
    }
  }
  async #lookUp(state: State, what: Extract<EventBody, { type: "host.lookup" }>["what"], work: (connector: Connector) => Promise<void>): Promise<void> {
    const started_at = this.#time();
    await this.#connected(state, async (connector) => {
      try {
        await work(connector);
      } finally {
        this.#emit({ type: "host.lookup", what, calls: connector.calls, started_at });
      }
    });
  }

  #finishCall(call: Call, content: string, started_at: string): void {
    call.state = "done";
    call.content = content;
    this.#emit({ type: isConnectorTool(call.name) ? "agent.mcp_tool_result" : "agent.tool_result", tool_use_id: call.id, name: call.name, is_error: isError(content), started_at });
  }

  #activeMs(state: State): number {
    return state.activeMs + (this.#stepStarted === undefined ? 0 : this.outside.now() - this.#stepStarted);
  }
  #remainingMs(state: State): number {
    return Math.max(0, state.agent.policies.session.active_minutes * 60_000 - this.#activeMs(state));
  }
  #time(): string {
    return new Date(this.outside.now()).toISOString();
  }
  #emit(body: EventBody): void {
    this.ctx.storage.sql.exec("INSERT INTO events (at, body) VALUES (?, ?)", this.#time(), JSON.stringify(body));
  }
  #save(state: State): void {
    this.ctx.storage.kv.put("state", state);
  }
}

// What the session's end is called when the connector gave no answer.
const STOPS = { out_of_time: "time_limit", refused: "permission_ended", unreachable: "connector_down", bad_answer: "connector_down" } as const;

const ASKED_ALREADY = "asked already";
const HAS_CHANGED = "a person said yes, but the bill, its order or its deliveries had changed since they saw it";

const taskOf = (plan: SessionPlan): Message => ({ role: "user", content: `Check these open supplier invoices, and no others: ${JSON.stringify(plan.mine.map((invoice) => invoice.invoiceNumber))}` });
// A bill with its order and its deliveries, as the program read them. A yes is for exactly this.
const recordsFor = ({ records }: Pick<State, "records">, invoice: Invoice): [Invoice, OrderRecords] => [
  invoice,
  { purchaseOrders: records.purchaseOrders.filter((order) => order.poNumber === invoice.poNumber), goodsReceipts: records.goodsReceipts.filter((receipt) => receipt.poNumber === invoice.poNumber) },
];
const callsOf = (calls: [id: string, name: string, input: unknown][]): Message => ({ role: "assistant", content: null, tool_calls: calls.map(([id, name, input]) => ({ id, type: "function", function: { name, arguments: JSON.stringify(input) } })) });
// A conversation that is kept for the next group. In it each call has its one result right after it, and no result stands
// alone: a provider can refuse any other. A reply that was cut off, or that nobody carried out, keeps only its words.
function wholeCalls(messages: Message[], calls: Call[]): Message[] {
  const all = [...messages, ...(calls.every((call) => call.state === "done") ? calls.map((call): Message => ({ role: "tool", tool_call_id: call.modelId, content: call.content })) : [])];
  return all.flatMap((message, at): Message[] => {
    if (message.role === "tool") return [];
    if (message.role !== "assistant") return [message];
    const asked = message.tool_calls ?? [];
    const results = all.slice(at + 1, at + 1 + asked.length);
    if (asked.length > 0 && asked.every(({ id }, i) => results[i]?.role === "tool" && results[i].tool_call_id === id)) return [message, ...results];
    return message.content ? [{ role: "assistant", content: message.content }] : [];
  });
}

const refuse = (status: Exclude<Outcome, { ok: true }>["status"], message: string): Outcome => ({ ok: false, status, message });

// The part of a line that a person reads.
const reading = ({ invoiceNumber, reason, code, also, question, warning }: TriageLine) => ({ invoice: invoiceNumber, reason, code, also, question: question ?? null, warning: warning ?? null });

function readArguments(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw || "{}");
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// Record numbers and verdicts, never a supplier's own words.
function summary({ name, input }: Call): string {
  if (name === "submit_triage") {
    const read = TriageResult.safeParse(input);
    return read.success ? read.data.invoices.map((one) => `${recordNumber(one.invoice_number)}: ${verdictOf(one)}`).join(", ") : "not valid input";
  }
  if (name === "fetch_page") {
    const read = PageInput.safeParse(input);
    return read.success ? new URL(read.data.url).host : "not valid input";
  }
  return ["invoice_number", "po_number"].flatMap((key) => (typeof input?.[key] === "string" ? [recordNumber(input[key])] : [])).join(", ");
}

// A supplier can use a number again another year. The session knows which bill it means, so the model needn't say.
function withYear(state: State, call: Call): Record<string, unknown> {
  const mine = call.name === "get_invoice" ? state.plan?.mine.find((invoice) => invoice.invoiceNumber === call.input?.invoice_number) : undefined;
  return mine ? { ...call.input, supplier_id: mine.supplierId, year: Number(mine.invoiceDate.slice(0, 4)) } : (call.input ?? {});
}
