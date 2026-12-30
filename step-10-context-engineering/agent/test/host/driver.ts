import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env as bindings, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { whyNotMatch } from "../../src/checks.ts";
import { PLACEHOLDER } from "../../src/context.ts";
import { ModelCallError } from "../../src/errors.ts";
import type { SessionEvent, SessionView } from "../../src/events.ts";
import type { Selection } from "../../src/bills.ts";
import type { ModelReply, ModelRequest } from "../../src/model.ts";
import type { AgentConfig, EnvironmentConfig } from "../../src/resources.ts";
import type { TriageResult } from "../../../shared/triage-result.ts";
import { AHEAD, CONNECTOR, connector, karachi, type Records, triage } from "../pretend.ts";

export const HOST = new URL(CONNECTOR).host;
export const HOUR = 3_600_000;
let count = 0;
export const fresh = (word: string) => `${word}-${++count}`;

export const POLICIES: AgentConfig["policies"] = {
  tools: {
    get_invoice: { policy: "allow", only: "this_session" },
    get_purchase_order: { policy: "allow", only: "this_session" },
    get_goods_receipt: { policy: "allow", only: "this_session" },
    list_open_invoices: { policy: "deny" },
    submit_triage: { policy: "ask" },
    propose_ready_to_pay: { policy: "ask" },
  },
  session: { budget_usd: 0.012, turns: 10, active_minutes: 5, answer_within_hours: 24, invoices: 15, company_daily_usd: 0.15 },
};
export const deskAgent = (): AgentConfig => ({
  name: fresh("lsiw-step-10-desk"),
  description: "a test",
  model: "@cf/zai-org/glm-4.7-flash",
  task: { type: "open_invoices" },
  mcp_servers: [{ name: "ap_connector", type: "url", url: `${CONNECTOR}/mcp` }],
  tools: [
    ...(["list_open_invoices", "get_invoice", "get_purchase_order", "get_goods_receipt"] as const).map((name) => ({ name, runs_on: "ap_connector" })),
    { name: "submit_triage", runs_on: "host" },
    { name: "propose_ready_to_pay", runs_on: "host" },
  ],
  system: "Check the bills.",
  policies: structuredClone(POLICIES),
});
type MonthEnd = NonNullable<AgentConfig["policies"]["month_end"]>;
/** The same worker with the limits of a month-end job, as in policies.yaml. */
export const jobAgent = (change: Partial<MonthEnd> = {}): AgentConfig => {
  const agent = deskAgent();
  agent.tools.push({ name: "add_open_questions", runs_on: "host" });
  agent.policies.tools.add_open_questions = { policy: "allow" };
  agent.policies.month_end = { way: "everything", budget_usd: 0.035, job_budget_usd: 0.1, turns: 12, active_minutes: 15, invoices: 15, clearing: { after_tokens: 12_000, keep_reads: 45 }, go_on_within_hours: 24, keep_conversation_days: 7, ...change };
  return { ...agent, month_end_system: "This is a month-end job." };
};
export const doorAgent = (): AgentConfig => ({
  ...deskAgent(),
  task: { type: "text", text: "Fetch https://example.com/" },
  tools: [{ name: "fetch_page", runs_on: "host" }],
  policies: { tools: { fetch_page: { policy: "allow" } }, session: POLICIES.session },
});
export const environment = (host = HOST): EnvironmentConfig => ({ name: fresh("lsiw-step-10-env"), networking: { type: "limited", allowed_hosts: [host] } });

// ---------- The pretend model: its replies, in order ----------

export type Reply = (request: ModelRequest) => ModelReply;
const usage = { inputTokens: 2000, outputTokens: 200, cachedTokens: 0 };
export const calls = (...list: [name: string, input: unknown][]): Reply => () => ({
  requestId: "req",
  finishReason: "tool_calls",
  message: { role: "assistant", content: null, tool_calls: list.map(([name, input], i) => ({ id: `m${i}`, type: "function", function: { name, arguments: typeof input === "string" ? input : JSON.stringify(input) } })) },
  ...usage,
});
export const says = (text: string): Reply => () => ({ requestId: "req", finishReason: "stop", message: { role: "assistant", content: text }, ...usage });
// Eight thousand tokens, and still no end: half a list, of which nothing can be used.
export const cutOff: Reply = () => ({ requestId: "req", finishReason: "length", message: { role: "assistant", content: null }, inputTokens: 2000, outputTokens: 8000, cachedTokens: 0 });
export const breaks = (kind: ConstructorParameters<typeof ModelCallError>[0]): Reply => () => {
  throw new ModelCallError(kind, `pretend ${kind}`);
};
export const verdicts = (of: Record<string, string>, records?: Records) => calls(["submit_triage", triage(of, records)]);
// The same careful result, with something wrong in it.
export const spoiled = (spoil: (result: TriageResult) => void, of = RIGHT) => {
  const result = triage(of);
  spoil(result);
  return calls(["submit_triage", result]);
};
export const entryOf = (result: TriageResult, number: string) => result.invoices.find((one) => one.invoice_number === number)!;
export const propose = (...numbers: string[]) => calls(...numbers.map((invoice_number): [string, unknown] => ["propose_ready_to_pay", { invoice_number }]));

export const MATCHES = ["IRM-1187", "CP-0764", "SSH-219", "MSD-5510", "POT-3318", "SSH-226", "IRM-1219", "SSH-234"];
export const RIGHT: Record<string, string> = { ...Object.fromEntries(MATCHES.map((n) => [n, "match"])), "POT-3301": "mismatch", "CP-0779": "mismatch", "IRM-1203": "mismatch", "MSD-5533": "mismatch", "POT-3340": "needs a person", "WAPSI-41": "needs a person" };

// ---------- One session, driven step by step ----------

export interface Setup {
  agent?: AgentConfig;
  env?: EnvironmentConfig;
  company?: string;
  person?: string;
  id?: string;
  // Another session's vault.
  vaultId?: string;
  records?: Records;
  server?: ReturnType<typeof connector>;
  // One reply after the other, or one that looks at the request.
  model?: Reply[] | Reply;
  budgetUsd?: number;
  batch?: number;
  selection?: Selection;
  job?: { id: string; group?: number; seen?: number };
  outerLoop?: boolean;
  // Starts it through the host's address, as the portal does. `id` and `vaultId` then need the form that the address asks for.
  asPortal?: Record<string, unknown>;
}
export const startAsPortal = (body: Record<string, unknown>) =>
  exports.default.fetch(new Request("https://host.example/v1/sessions", { method: "POST", headers: { authorization: `Bearer ${bindings.HOST_API_KEY}` }, body: JSON.stringify({ trigger: "a test", ...body }) }));
export async function session(setup: Setup = {}) {
  const company = setup.company ?? fresh("org");
  const person = setup.person ?? "a-person";
  const records = setup.records ?? karachi();
  const server = setup.server ?? connector({ [company]: records });
  const registry = exports.Registry.getByName("all");
  const made = async (kind: "agent" | "environment", config: unknown) => {
    const written = await registry.write(kind, config);
    if (!written.ok) throw new Error(written.message);
    return { id: written.resource.id, version: written.resource.version };
  };
  const agent = await made("agent", setup.agent ?? deskAgent());
  const env = await made("environment", setup.env ?? environment());
  const clock = { ahead: AHEAD };
  const sent: ModelRequest[] = [];
  const waits: number[] = [];
  const id = setup.id ?? fresh("sess");
  const stub = exports.Session.getByName(id);
  const vaultId = setup.vaultId ?? fresh("vlt");
  const vault = exports.Vault.getByName(vaultId);
  // An object that was out of use for a while loses these, so a session that sleeps long needs them again.
  const plugIn = async () => {
    await runInDurableObject(vault, (instance) => {
      instance.outside = { now: () => Date.now() + clock.ahead, sleep: async (ms) => void waits.push(ms), send: server.send };
    });
    await runInDurableObject(stub, (instance) => {
      instance.outside = {
        now: () => Date.now() + clock.ahead,
        sleep: async (ms) => void waits.push(ms),
        send: server.send,
        callModel: async (request) => {
          sent.push(structuredClone(request));
          const next = typeof setup.model === "function" ? setup.model : setup.model?.[sent.length - 1];
          if (!next) throw new ModelCallError("our_request", "the test expected no more model calls");
          return next(request);
        },
      };
    });
  };
  await plugIn();
  server.state.now = () => Date.now() + clock.ahead;
  await vault.create(vaultId, { company, person });
  const desk = exports.CompanyDesk.getByName(`company:${company}`);
  await runInDurableObject(desk, (instance) => {
    instance.outside = { now: () => Date.now() + clock.ahead };
  });
  // The person signs in, and the portal puts what they allow into their vault.
  const signIn = async () => expect(await vault.put(await server.credential(company, person))).toEqual({ ok: true });
  await signIn();
  const started = setup.asPortal
    ? await (await startAsPortal({ agent, environment: env, vault_ids: [vaultId], ...setup.asPortal })).json()
    : await stub.start({ sessionId: id, agent, environment: env, vaultId, trigger: "a test", batch: setup.batch ?? 1, budgetUsd: setup.budgetUsd, selection: setup.selection, job: setup.job, outerLoop: setup.outerLoop });
  const view = async () => (await stub.view()) as SessionView;
  const events = async () => (await stub.events(0)) as SessionEvent[];
  // Runs the steps until the session waits or has ended.
  const run = async () => {
    for (let i = 0; i < 120; i++) {
      const now = await view();
      if (now.status !== "running") return now;
      await runDurableObjectAlarm(stub);
    }
    throw new Error("The session never stopped.");
  };
  // Answers everything it waits for: yes, except for the bills named here.
  const yesTo = async (no: string[] = []) => (await view()).questions.map((question) => ({ callId: question.tool_use_id, result: question.tool === "propose_ready_to_pay" && no.includes(question.invoice) ? ("deny" as const) : ("allow" as const) }));
  const answerAll = async (no: string[] = []) => {
    await signIn();
    expect(await stub.confirm(await yesTo(no))).toEqual({ ok: true });
  };
  return { id, company, agentRef: agent, envRef: env, records, server, stub, started, view, events, run, vault, signIn, yesTo, answerAll, desk, clock, sent, waits, plugIn };
}
export const typesOf = (events: SessionEvent[]) => events.map((event) => event.type);
export const of = <T extends SessionEvent["type"]>(events: SessionEvent[], type: T) => events.filter((event): event is Extract<SessionEvent, { type: T }> => event.type === type);

// ---------- A month-end ----------

/** A worker that does what its instructions say, from what is in the request and nothing else. */
export const careful = (records: Records): Reply => (request) => {
  const { messages, tools } = request;
  const from = messages.findLastIndex((message) => message.role === "user" && message.content.startsWith("Check these open"));
  const task = messages[from]!.content!;
  const mine = JSON.parse(task.slice(task.indexOf("["))) as string[];
  const after = messages.slice(from + 1);
  // What it works with must be there.
  if (JSON.stringify(after).includes(PLACEHOLDER)) throw new Error("A result of the group that is worked on was removed.");
  const asked = after.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []) : []));
  const did = (name: string) => asked.some((call) => call.function.name === name);
  // By their place, because these replies use the same ids again and again.
  const answers = after.filter((message) => message.role === "tool").flatMap((message, i) => (asked[i]!.function.name === "submit_triage" ? [message.content] : []));
  const bills = mine.map((number) => records.invoices.find((one) => one.invoiceNumber === number)!);
  const verdictOf = (number: string) => {
    const finding = whyNotMatch(records, bills.find((one) => one.invoiceNumber === number)!);
    return !finding ? "match" : finding.isMismatch ? "mismatch" : "needs a person";
  };
  const reply = ((): Reply => {
    const list = answers.at(-1);
    if (list?.includes("A person said no")) return says("Done.");
    if (list === undefined && !did("get_invoice")) return calls(...mine.map((invoice_number): [string, unknown] => ["get_invoice", { invoice_number }]));
    const orders = [...new Set(bills.flatMap(({ poNumber }) => poNumber ?? []))];
    if (list === undefined && orders.length > 0 && !did("get_purchase_order")) return calls(...orders.flatMap((po_number): [string, unknown][] => [["get_purchase_order", { po_number }], ["get_goods_receipt", { po_number }]]));
    const still = list?.startsWith('{"recorded"') ? (JSON.parse(list) as { still_to_do: string[] }).still_to_do : mine;
    if (still.length > 0) return verdicts(Object.fromEntries(still.map((number) => [number, verdictOf(number)])), records);
    const matches = mine.filter((number) => verdictOf(number) === "match");
    const others = mine.filter((number) => verdictOf(number) !== "match");
    const next: [string, unknown][] = [
      ...(did("propose_ready_to_pay") ? [] : matches.map((invoice_number): [string, unknown] => ["propose_ready_to_pay", { invoice_number }])),
      ...(did("add_open_questions") || others.length === 0 ? [] : [["add_open_questions", { questions: others.map((invoice_number) => ({ invoice_number, reason: "other" })) }] as [string, unknown]]),
    ];
    return next.length > 0 ? calls(...next) : says("Done.");
  })()(request);
  return { ...reply, inputTokens: Math.ceil((JSON.stringify(messages).length + JSON.stringify(tools).length) / 4) };
};

/** A pile of bills, each with an order of its own. Every fifth has a mistake or a note, and every fiftieth is a copy of the one before it. */
export function pile(size: number, prefix = "ME"): Records {
  const records: Records = { invoices: [], purchaseOrders: [], goodsReceipts: [] };
  for (let i = 1; i <= size; i++) {
    const invoiceDate = `2026-12-${String(1 + Math.floor((i * 27) / (size + 1))).padStart(2, "0")}`;
    const [quantity, unitPrice] = [10 + (i % 7), 100 + i];
    const before = records.invoices.at(-1);
    if (i % 50 === 0 && before) {
      records.invoices.push({ ...structuredClone(before), invoiceNumber: `${prefix}-${1000 + i}`, invoiceDate, notes: "" });
      continue;
    }
    const poNumber = `${prefix}PO-${1000 + i}`;
    const line = { sku: "RICE-25", description: "Rice", quantity, unitPrice };
    const wrong = i % 5 === 0 ? 1 : 0;
    records.invoices.push({ invoiceNumber: `${prefix}-${1000 + i}`, supplierId: "S-101", poNumber, invoiceDate, lines: [{ ...line, unitPrice: unitPrice + wrong }], total: quantity * (unitPrice + wrong), notes: i % 7 === 0 ? "Thank you for the order." : "" });
    records.purchaseOrders.push({ poNumber, supplierId: "S-101", orderDate: "2026-11-20", lines: [line] });
    records.goodsReceipts.push({ receiptNumber: `GRN-${prefix}-${1000 + i}`, poNumber, receivedDate: "2026-11-28", lines: [{ sku: "RICE-25", quantityReceived: quantity }] });
  }
  return records;
}

type Started = Awaited<ReturnType<typeof session>>;
/** Answers a session until it ends, as the portal and a clerk do. `until` stops it halfway. */
export async function toTheEnd(s: Started, { no = [], check, until }: { no?: string[]; check?: (view: SessionView) => string[]; until?: (view: SessionView) => boolean } = {}): Promise<SessionView> {
  for (let i = 0; i < 20; i++) {
    const view = await s.run();
    if (view.status === "terminated" || until?.(view)) return view;
    if (view.stop_reason?.type === "requires_check") {
      expect(check?.(view) ?? []).toEqual([]);
      expect(await s.stub.check({ result: "passed" })).toEqual({ ok: true });
    } else await s.answerAll(no);
  }
  throw new Error("The session never ended.");
}
