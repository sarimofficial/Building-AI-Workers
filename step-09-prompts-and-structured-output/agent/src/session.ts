import { DurableObject } from "cloudflare:workers";
import { problemsOf, type TriageEntry, TriageResult } from "../../shared/triage-result.ts";
import { handOver } from "./acceptance.ts";
import { keyOf, planSession, toPerson, type Selection, type SessionPlan } from "./bills.ts";
import { agreement, orderOf, warningOn, whyNotMatch, type Finding } from "./checks.ts";
import { AFTER_THE_LIST_MS, CALLS_PER_STEP, CHECK_WITHIN_MS, CONNECTOR_CALLS_AT_ONCE, MAX_REPLY_TOKENS, MODEL_TIMEOUT_MS, RETRY, SMALLEST_USEFUL_REPLY_TOKENS } from "./config.ts";
import { Connector, ConnectorError, type ToolDefinition } from "./connector.ts";
import { HostRefused, openDoor, type Fetch, type Send } from "./door.ts";
import { ModelCallError } from "./errors.ts";
import { checkEvidence, problemsWith } from "./evidence.ts";
import { recordNumber, type EventBody, type Question, type SessionEvent, type SessionView, type StopReason } from "./events.ts";
import { hostTool, PageInput, ProposalInput } from "./host-tools.ts";
import { estimateTokens, relayed, workersAi, type AiBinding, type CallModel, type Message, type ModelTool } from "./model.ts";
import { inParallel } from "./parallel.ts";
import { dollars, type Usage } from "./prices.ts";
import { listOpenInvoices, readInvoice, readOrder, type Invoice, type InvoiceName, type OrderRecords } from "./records.ts";
import { AgentConfig, canonical, connectorOf, EnvironmentConfig, isConnectorTool, policyOf } from "./resources.ts";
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
}

const failed = (message: string) => JSON.stringify({ is_error: true, error: message });
const isError = (content: string) => content.startsWith('{"is_error":true');
const usd = (amount: number) => Math.round(amount * 1e6) / 1e6;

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
    const agent = AgentConfig.parse(JSON.parse(agentRow.config));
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
    const day = new Date(this.outside.now()).toISOString().slice(0, 10);
    const budgetUsd = await this.#desk(company).reserve(options.sessionId, day, wanted, limits.company_daily_usd);
    if (budgetUsd <= 0) {
      await vault.close(lease);
      return refuse(429, "This company's money for today is used up. Try again tomorrow (UTC).");
    }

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
      batch: options.batch,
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
      batch: options.batch,
      budget_usd: usd(budgetUsd),
      max_turns: limits.turns,
    });
    this.#emit({ type: "host.vault", what: "opened" });
    this.#emit({ type: "session.status_running" });
    this.#save(state);
    await this.ctx.storage.setAlarm(this.outside.now());
    return { ok: true };
  }

  view(): SessionView | null {
    const state = this.#state;
    if (!state) return null;
    return {
      id: state.id,
      company: state.company,
      person: state.person,
      status: state.status,
      stop_reason: state.stop,
      batch: state.batch,
      batches: state.plan?.batches ?? 0,
      records_read_at: state.recordsReadAt,
      questions: state.outerCheck.until === null ? state.calls.filter((call) => call.state === "waiting").map((call) => this.#question(state, call)) : [],
      work: state.plan && { open: state.plan.sessionOf, settled: state.plan.settled.map(([, line]) => reading(line)), ...this.#listed(state) },
      bills: state.lines.map((line) => ({ ...reading(line), verdict: line.verdict, held_back: line.heldBack })),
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
    if (state.outerCheck.until === null) return refuse(409, "This session doesn't wait for a check.");
    this.#checked(state, answer);
    this.#save(state);
    await this.ctx.storage.setAlarm(this.outside.now());
    return { ok: true };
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
    const list = { inputTokens: estimateTokens([...state.messages, { role: "user", content: feedback }], this.#offered(state)), outputTokens };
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
    if (state.settled) return this.#letGo(state);
    let wait = 0;
    if (state.status === "idle" && state.outerCheck.until !== null) {
      if (this.outside.now() < state.outerCheck.until) return this.ctx.storage.setAlarm(state.outerCheck.until);
      this.#checked(state, { result: "none" });
    } else if (state.status === "idle") {
      // An answer that is on its way counts. Look again in a minute.
      if (this.#answering || this.outside.now() < state.answerBefore!) {
        await this.ctx.storage.setAlarm(Math.max(state.answerBefore!, this.outside.now() + 60_000));
        return this.#letGo(state);
      }
      this.#nobodyAnswered(state);
    } else if (state.status === "running") {
      if (info?.isRetry) this.#emit({ type: "session.status_rescheduled" });
      if (state.openCall) this.#callEnded(state, { requestId: null, outcome: "cut_off" }, state.openCall.worstUsd);
      this.#stepStarted = this.outside.now();
      try {
        wait = await this.#step(state);
      } catch (error) {
        if (error instanceof ConnectorError) this.#end(state, { type: STOPS[error.kind], message: error.message });
        else {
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
      await this.#letGo(state);
    }
    if (status === "terminated") {
      // An alarm that fails here runs again, and only this is left to do.
      await this.#desk(state.company).settle(state.id, state.spentUsd);
      state.settled = true;
      this.#save(state);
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
        state.toRead = [...state.named];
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
        if (state.toRead.length === 0) this.#plan(state);
        return 0;
      }
      case "orders": {
        // An order takes two calls or more: the order itself, and a page of its deliveries.
        const now = state.ordersToRead.slice(0, Math.floor(CALLS_PER_STEP / 2));
        if (now.length > 0) {
          await this.#lookUp(state, "orders", async (connector) => {
            for (const found of await inParallel(now, CONNECTOR_CALLS_AT_ONCE, (poNumber) => readOrder(connector, poNumber))) {
              state.records.purchaseOrders.push(...found.purchaseOrders);
              state.records.goodsReceipts.push(...found.goodsReceipts);
            }
          });
          state.ordersToRead = state.ordersToRead.slice(now.length);
        }
        if (state.ordersToRead.length === 0) {
          state.recordsReadAt = this.#time();
          state.messages.push({ role: "user", content: `Check these open supplier invoices, and no others: ${JSON.stringify(state.plan!.mine.map((invoice) => invoice.invoiceNumber))}` });
          state.phase = "model";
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

  #plan(state: State): void {
    const plan = planSession(state.named, state.open, state.batch, state.agent.policies.session.invoices, state.selection);
    state.plan = plan;
    this.#emit({ type: "host.bills_sorted", open: plan.sessionOf.length, in_this_session: plan.mine.length, settled_by_program: plan.settled.length, batches: plan.batches });
    if (plan.mine.length === 0) return this.#end(state, { type: "end_turn" });
    state.ordersToRead = [...new Set(plan.mine.flatMap(({ poNumber }) => (poNumber === null ? [] : [poNumber])))];
    state.phase = "orders";
  }

  async #model(state: State): Promise<number> {
    const { session: limits } = state.agent.policies;
    const tools = this.#offered(state);
    // Everything is checked before the call is made, retries included. A call that doesn't fit is never sent.
    const inputTokens = estimateTokens(state.messages, tools);
    const left = state.budgetUsd - state.spentUsd - dollars({ inputTokens, outputTokens: 0 });
    const affordable = Math.max(0, Math.floor(left / dollars({ inputTokens: 0, outputTokens: 1 })));
    const remainingMs = this.#remainingMs(state);
    if (state.turns >= limits.turns) return this.#end(state, { type: "turn_limit", message: "the session used all its turns" }), 0;
    if (remainingMs <= 0) return this.#end(state, { type: "time_limit", message: "the session's time was used up" }), 0;
    if (affordable < SMALLEST_USEFUL_REPLY_TOKENS) {
      const next = usd(dollars({ inputTokens, outputTokens: SMALLEST_USEFUL_REPLY_TOKENS }));
      return this.#end(state, { type: "budget_reached", budget_usd: usd(state.budgetUsd), spent_usd: usd(state.spentUsd), next_call_at_least_usd: next }), 0;
    }

    const turn = state.turns + 1;
    const attempt = ++state.attempt;
    const maxReplyTokens = Math.min(MAX_REPLY_TOKENS, affordable);
    const worstUsd = dollars({ inputTokens, outputTokens: maxReplyTokens });
    state.openCall = { turn, attempt, startedAt: this.#time(), worstUsd };
    this.#emit({ type: "span.model_request_start", turn, attempt, max_reply_tokens: maxReplyTokens });
    this.#save(state);

    let reply: Awaited<ReturnType<CallModel>>;
    const startedMs = this.outside.now();
    try {
      // The company in the key keeps two companies from ever sharing a cached prompt.
      reply = await this.outside.callModel({ model: state.agent.model, messages: state.messages, tools, maxReplyTokens, timeoutMs: Math.min(MODEL_TIMEOUT_MS, Math.ceil(remainingMs)), cacheKey: `ap-desk-${state.company}` });
    } catch (error) {
      if (!(error instanceof ModelCallError)) throw error;
      // No answer came back, but the model may have worked. What isn't known counts as the most it can have cost.
      const unknown = error.kind === "timeout" || error.kind === "connection";
      this.#callEnded(state, { requestId: error.requestId ?? null, outcome: error.kind }, unknown ? worstUsd : 0);
      if (!error.retryable || attempt >= RETRY.attempts) return this.#end(state, { type: "failed", message: error.retryable ? `${error.message} (tried ${attempt} times)` : error.message }), 0;
      return RETRY.firstWaitMs * 2 ** (attempt - 1);
    }
    this.#callEnded(state, { requestId: reply.requestId, outcome: reply.finishReason, usage: reply }, dollars(reply));
    state.attempt = 0;
    state.turns = turn;
    state.tokens.input += reply.inputTokens;
    state.tokens.output += reply.outputTokens;
    state.tokens.cached += reply.cachedTokens;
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
      state.decisions.push({ invoice: this.#invoice(state, call) ? input.data.invoice_number : "not in this session", outcome: "refused", why: refusal });
      return failed(`${refusal} It was not proposed, and the program has noted why. Do nothing more about this invoice, and go on with the others.`);
    }
    if (call.name === "fetch_page") return this.#fetchPage(state, call);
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
    if (await this.#desk(state.company).proposedIn(keyOf(invoice))) return `${number} was already proposed in an earlier session.`;
    return undefined;
  }

  // A person's yes is for what they saw. So the program looks again, and writes nothing when anything is different.
  async #carryOut(state: State, approved: Call[]): Promise<void> {
    const startedAt = this.#time();
    let stopped: unknown;
    const bills = approved.map((call) => ({ call, invoice: this.#invoice(state, call)! }));
    const looks: (boolean | undefined)[] = [];
    await this.#lookUp(state, "check_after_yes", async (connector) => {
      looks.push(...(await inParallel(bills, CONNECTOR_CALLS_AT_ONCE, ({ invoice }) => this.#changedSince(state, invoice, connector).catch((error: unknown) => void (stopped ??= error)))));
    });
    // What could be checked counts, also when the connector stopped answering halfway.
    for (const [i, { call, invoice }] of bills.entries()) {
      const changed = looks[i];
      if (changed !== undefined) this.#finishCall(call, await this.#propose(state, invoice, changed), startedAt);
    }
    if (stopped) throw stopped;
  }

  async #changedSince(state: State, invoice: Invoice, connector: Connector): Promise<boolean> {
    const { poNumber } = invoice;
    const [now, orders] = await Promise.all([readInvoice(connector, invoice), poNumber === null ? undefined : readOrder(connector, poNumber)]);
    const before = {
      purchaseOrders: state.records.purchaseOrders.filter((order) => order.poNumber === poNumber),
      goodsReceipts: state.records.goodsReceipts.filter((receipt) => receipt.poNumber === poNumber),
    };
    return canonical([now ?? null, orders ?? null]) !== canonical([invoice, before]);
  }

  #rejected(state: State, { invoiceNumber }: Invoice): string {
    state.decisions.push({ invoice: invoiceNumber, outcome: "rejected", why: "a person said no" });
    return failed("A person said no to this one. Leave it, and go on with the others.");
  }

  async #propose(state: State, invoice: Invoice, changed: boolean): Promise<string> {
    const { invoiceNumber } = invoice;
    const decided = (outcome: Decision["outcome"], why: string) => void state.decisions.push({ invoice: invoiceNumber, outcome, why });
    if (changed) {
      decided("changed", "a person said yes, but the bill, its order or its deliveries had changed since they saw it");
      return failed("The records changed after the person saw them, so it was not proposed. Leave it, and go on with the others.");
    }
    const written = await this.#desk(state.company).propose(keyOf(invoice), {
      invoice: invoiceNumber,
      supplier: invoice.supplierId,
      invoiceDate: invoice.invoiceDate,
      total: invoice.total,
      reason: agreement(invoice),
      sessionId: state.id,
      at: this.#time(),
    });
    if (!written) {
      decided("refused", "another session had already proposed it");
      return failed("Another session has already proposed this one. Leave it, and go on with the others.");
    }
    decided("approved", "a person said yes, and the records were still the same");
    return JSON.stringify({ proposed: invoiceNumber, paid: false });
  }

  // What the list will say about these entries, one line for each, when they come on top of what is already recorded.
  #lines(state: State, entries: TriageEntry[]) {
    const book = this.#book(state);
    for (const entry of entries) book.record(entry);
    const lines = new Map(book.lines("not in the list").map((line) => [line.invoiceNumber, line]));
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

  // ---------- The end ----------

  #end(state: State, stop: StopReason): void {
    // A list that went back is still better than none. When no other one came, a person gets the last one as it was, and
    // the session ends after the answer. Asking for something better must never cost the clerk what was there already.
    // But whoever left a list without an answer for a day is not asked again.
    const last = state.wentBack.at(-1);
    if (last && state.said.length === 0 && !state.listRefused && !state.endsWith && stop.type !== "approval_expired") {
      state.endsWith = stop;
      state.outerCheck = { ...state.outerCheck, on: false, until: null };
      // A later list can have only the bills that were wrong. For the others, what the earlier one said still counts.
      const entries = state.wentBack.flatMap((call) => TriageResult.parse(call.input).invoices);
      const call = { ...last, input: { invoices: [...new Map(entries.map((entry) => [entry.invoice_number, entry])).values()] } };
      state.calls = [call];
      return this.#askPerson(state, [call]);
    }
    for (const call of state.calls.filter((one) => one.state === "approved")) {
      state.decisions.push({ invoice: this.#invoice(state, call)!.invoiceNumber, outcome: "unchecked", why: "a person said yes, but the records couldn't be read again, so it was not proposed" });
      this.#finishCall(call, failed("The records couldn't be read again, so it was not proposed."), this.#time());
    }
    const detail = state.listRefused ? "a person said no to the worker's list" : stop.type === "end_turn" ? "the worker recorded no verdict" : stop.type === "budget_reached" ? "the session's budget was used up" : "message" in stop ? stop.message : "it stopped";
    const { plan } = state;
    const listed: [string, TriageLine][] = plan ? [...plan.settled, ...this.#book(state).lines(detail).map((line, index): [string, TriageLine] => [keyOf(plan.mine[index]!), line])] : state.named.map((one) => [keyOf(one), toPerson(one.invoiceNumber, detail)]);
    const { lines, warning } = handOver(plan ? plan.answersFor : state.named, keyOf, listed);
    state.lines = lines;
    // Whoever said no to the list knows that nothing of it counts.
    state.warning = [!state.listRefused && warning, !plan && state.agent.task.type === "open_invoices" ? "The session stopped before every open bill was read, so there can be more of them than this list shows." : undefined].filter(Boolean).join(" ") || null;
    state.stop = stop;
    state.status = "terminated";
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
