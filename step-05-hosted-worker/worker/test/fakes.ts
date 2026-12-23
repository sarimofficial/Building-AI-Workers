import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatCompletionMessage, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { agentSdk } from "../src/agent.ts";
import { Connector, CONNECTOR_TOOLS, type ConnectorTool, type ToolAnswer, type ToolServer } from "../src/connector.ts";
import type { Engine } from "../src/engine.ts";
import { kindOfStatus, ModelCallError } from "../src/errors.ts";
import { RETRY, RUN_LIMITS, type RunLimits } from "../src/limits.ts";
import { ownLoop } from "../src/loop.ts";
import type { AskPerson } from "../src/proposals.ts";
import type { GoodsReceipt, Invoice, PurchaseOrder } from "../src/records.ts";
import { runBatch } from "../src/run.ts";
import { SpendLedger } from "../src/spend.ts";
import { onSdk } from "../src/tools.ts";

export const COMPANIES = ["karachi-foods", "lahore-traders"] as const;

// One company's records, as the connector's own seed script loads them into its database.
export interface Seed {
  company: string;
  suppliers: { id: string; name: string }[];
  invoices: Invoice[];
  purchaseOrders: PurchaseOrder[];
  goodsReceipts: GoodsReceipt[];
  // Invoices a person decided on after the list was made.
  decided?: string[];
}
export function loadSeed(company: (typeof COMPANIES)[number]): Seed {
  const file = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "../../connector/db/seed", company, `${name}.json`), "utf8"));
  return { company, suppliers: file("suppliers"), invoices: file("invoices"), purchaseOrders: file("purchase-orders"), goodsReceipts: file("goods-receipts") };
}

const INPUTS: Record<ConnectorTool, string[]> = {
  list_open_invoices: ["limit", "cursor"],
  get_invoice: ["invoice_number", "supplier_id", "year"],
  get_purchase_order: ["po_number"],
  get_goods_receipt: ["po_number", "page"],
};

// A pretend connector that holds one company's records and answers in the real one's form.
// `before` runs ahead of each answer and can throw, the way a broken connection does.
export function fakeServer(seed: Seed, before: (name: ConnectorTool, args: Record<string, unknown>, callNumber: number) => void = () => {}) {
  const asked: { name: ConnectorTool; args: Record<string, unknown> }[] = [];
  const supplier = (id: string) => seed.suppliers.find((one) => one.id === id)?.name ?? id;
  const lines = (of: { sku: string | null; description: string; quantity: number; unitPrice: number }[]) =>
    of.map(({ sku, description, quantity, unitPrice }) => ({ sku, description, quantity, unit_price: unitPrice }));
  const row = (i: Invoice) => ({ invoice_number: i.invoiceNumber, supplier_id: i.supplierId, supplier: supplier(i.supplierId), po_number: i.poNumber, invoice_date: i.invoiceDate, total: i.total });
  const good = (data: unknown): ToolAnswer => ({ isError: false, text: JSON.stringify(data), data });
  const bad = (text: string): ToolAnswer => ({ isError: true, text, data: undefined });

  const answer = (name: ConnectorTool, args: Record<string, unknown>): ToolAnswer => {
    const extra = Object.keys(args).find((key) => !INPUTS[name].includes(key));
    if (extra) return bad(`Unrecognized key: "${extra}"`);
    if (name === "list_open_invoices") {
      const from = Number(args.cursor ?? 0);
      const to = from + Number(args.limit ?? 25);
      return good({ invoices: seed.invoices.slice(from, to).map(row), next_cursor: to < seed.invoices.length ? String(to) : null });
    }
    if (name === "get_invoice") {
      const found = seed.invoices.filter((i) => i.invoiceNumber === args.invoice_number && (args.supplier_id ?? i.supplierId) === i.supplierId && String(args.year ?? i.invoiceDate).slice(0, 4) === i.invoiceDate.slice(0, 4));
      if (found.length > 1) return bad(`Several invoices have the number ${args.invoice_number}`);
      return found[0] ? good({ ...row(found[0]), notes: found[0].notes, status: seed.decided?.includes(found[0].invoiceNumber) ? "approved" : "open", lines: lines(found[0].lines) }) : bad(`No invoice ${args.invoice_number} was found in your company.`);
    }
    const order = seed.purchaseOrders.find((one) => one.poNumber === args.po_number);
    if (!order) return bad(`No purchase order ${args.po_number} was found in your company.`);
    if (name === "get_purchase_order") return good({ po_number: order.poNumber, supplier_id: order.supplierId, supplier: supplier(order.supplierId), order_date: order.orderDate, lines: lines(order.lines) });
    // One delivery a page, so that a reader who forgets the next page is caught.
    const receipts = seed.goodsReceipts.filter((one) => one.poNumber === order.poNumber);
    const page = Number(args.page ?? 1);
    return good({
      po_number: order.poNumber,
      order_lines: [],
      receipts: receipts.slice(page - 1, page).map((r) => ({ receipt_number: r.receiptNumber, received_date: r.receivedDate, lines: r.lines.map((l) => ({ sku: l.sku, quantity_received: l.quantityReceived, short_that_day: 0 })) })),
      next_page: page < receipts.length ? page + 1 : null,
    });
  };
  const server: ToolServer = {
    tools: CONNECTOR_TOOLS.map((name) => ({ name, description: name, parameters: { type: "object" } })),
    call: async (name, args) => {
      asked.push({ name, args });
      before(name, args, asked.length);
      return answer(name, args);
    },
  };
  return { server, asked };
}

export const connectorFor = (seed: Seed, before?: Parameters<typeof fakeServer>[1]) => new Connector(fakeServer(seed, before).server, { retry: RETRY, sleep: async () => {} });

export type Call = [id: string, name: string, args: unknown];

// What the pretend model answers one request with: a reply, or an HTTP error.
export interface Reply {
  stop: string;
  text: string | null;
  calls: Call[];
  tokens: { input: number; output: number; cached?: number };
  // How long the model thinks before it sends anything.
  afterMs?: number;
}
export interface Failure {
  status: number;
  type: string;
}
// What an engine sent to the model, in the Messages API's form, whichever engine it was.
export interface Sent {
  model?: string;
  system: { text: string }[];
  messages: { role: string; content: string | Block[] }[];
  tools?: { name: string; description?: string }[];
  max_tokens: number;
  timeoutMs?: number;
}
export interface FakeModel {
  engine: Engine;
  sent: Sent[];
}
interface Block {
  type: string;
  text?: string;
  id?: string;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

export const reply = (stop: string, text: string | null, calls: Call[] = [], tokens: Reply["tokens"] = { input: 1000, output: 100 }): Reply => ({ stop, text, calls, tokens });
export const fails = (status: number, type = "api_error"): Failure => ({ status, type });
export const verdict = (invoice: string, value = "match", note?: string): Call => [`v-${invoice}`, "record_verdicts", { verdicts: [{ invoice_number: invoice, verdict: value, ...(note !== undefined && { note }) }] }];

type Step = Reply | Failure | (() => Reply);
interface Script {
  steps: Step[];
  sent: Sent[];
}
const scripts = new Map<string, Script>();

// A pretend Messages API on this computer. The real SDK talks to it, so the tests show what the SDK does, and nothing is paid for.
const api = createServer((request, response) => {
  const [, id = "", ...path] = (request.url ?? "").split("/");
  const script = scripts.get(id);
  let body = "";
  request.on("data", (part) => (body += part));
  request.on("end", async () => {
    if (!script || !path.join("/").startsWith("v1/messages") || path.join("/").includes("count_tokens")) return void response.writeHead(404).end("{}");
    script.sent.push(JSON.parse(body));
    const number = script.sent.length;
    const next = script.steps[number - 1];
    const step = typeof next === "function" ? next() : (next ?? fails(403, "the_test_expected_no_more_calls"));
    const requestId = `req_${number}`;
    if ("status" in step) return void response.writeHead(step.status, { "content-type": "application/json", "request-id": requestId }).end(JSON.stringify({ type: "error", error: { type: step.type, message: "pretend" } }));
    if (step.afterMs) await new Promise((done) => setTimeout(done, step.afterMs));
    response.writeHead(200, { "content-type": "text/event-stream", "request-id": requestId });
    const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const { input, output, cached = 0 } = step.tokens;
    send("message_start", { message: { id: `msg_${number}`, type: "message", role: "assistant", model: "pretend", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: input - cached, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: 1 } } });
    const blocks: [object, object][] = [];
    if (step.text !== null) blocks.push([{ type: "text", text: "" }, { type: "text_delta", text: step.text }]);
    for (const [callId, name, args] of step.calls) {
      const partial_json = typeof args === "string" ? args : JSON.stringify(args);
      blocks.push([{ type: "tool_use", id: callId, name: name.startsWith("=") ? name.slice(1) : onSdk(name), input: {} }, { type: "input_json_delta", partial_json }]);
    }
    for (const [index, [block, delta]] of blocks.entries()) {
      send("content_block_start", { index, content_block: block });
      send("content_block_delta", { index, delta });
      send("content_block_stop", { index });
    }
    send("message_delta", { delta: { stop_reason: step.stop, stop_sequence: null }, usage: { output_tokens: output } });
    send("message_stop", {});
    response.end();
  });
});
await new Promise<void>((ready) => api.listen(0, "127.0.0.1", ready));
api.unref();

// Both kinds of pretend model give these replies in order and record what they were sent. For the SDK a tool's name
// gets the SDK's prefix, unless it starts with "=": then it goes out as it is written.
export function onTheSdk(...steps: Step[]): FakeModel {
  const id = `script-${scripts.size + 1}`;
  const script: Script = { steps, sent: [] };
  scripts.set(id, script);
  const { port } = api.address() as AddressInfo;
  return { engine: agentSdk({ ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}/${id}`, ANTHROPIC_API_KEY: "not-a-real-key" }), sent: script.sent };
}

// The same for my own loop, in the free model's words.
const STOPS: Record<string, string> = { tool_use: "tool_calls", end_turn: "stop", max_tokens: "length", refusal: "content_filter" };

export function onMyLoop(...steps: Step[]): FakeModel & { withClock: (clock: ReturnType<typeof fakeClock>) => Engine } {
  const sent: Sent[] = [];
  const callModel: Parameters<typeof ownLoop>[0] = async ({ messages, tools, maxReplyTokens, timeoutMs }) => {
    sent.push({ system: messages.filter((m) => m.role === "system").map((m) => ({ text: String(m.content) })), messages: messages.filter((m) => m.role !== "system").map(asBlocks), tools: tools.map((tool) => tool.function as { name: string }), max_tokens: maxReplyTokens, timeoutMs });
    const next = steps[sent.length - 1];
    const step = typeof next === "function" ? next() : (next ?? fails(403, "the_test_expected_no_more_calls"));
    const requestId = `req_${sent.length}`;
    if ("status" in step) throw new ModelCallError(kindOfStatus(step.status, step.type), `HTTP ${step.status} pretend`, requestId);
    const message: ChatCompletionMessage = { role: "assistant", content: step.text, refusal: null };
    if (step.calls.length > 0) message.tool_calls = step.calls.map(([id, name, args]) => ({ id, type: "function", function: { name: name.replace(/^=/, ""), arguments: typeof args === "string" ? args : JSON.stringify(args) } }));
    return { requestId, message, finishReason: STOPS[step.stop] ?? step.stop, inputTokens: step.tokens.input, outputTokens: step.tokens.output, cachedTokens: step.tokens.cached ?? 0 };
  };
  return { engine: ownLoop(callModel, async () => {}), sent, withClock: (clock) => ownLoop(callModel, clock.sleep) };
}

function asBlocks(message: ChatCompletionMessageParam): Sent["messages"][number] {
  if (message.role !== "tool") return { role: message.role, content: JSON.stringify(message.role === "assistant" ? [message.content, message.tool_calls] : message.content) };
  return { role: "user", content: [{ type: "tool_result", tool_use_id: message.tool_call_id, content: message.content, is_error: String(message.content).startsWith('{"is_error":true') }] };
}

// Every promise of the worker is tested on both.
export const ENGINES = [["my own loop", onMyLoop], ["the Agent SDK", onTheSdk]] as const;

// The results the model got back in its last request, and everything it was sent as text.
export const toolResults = (sent: Sent | undefined) => (sent?.messages ?? []).flatMap((message) => (Array.isArray(message.content) ? message.content.filter((block) => block.type === "tool_result") : []));
export const textOf = (value: unknown): string => (typeof value === "string" ? value : Array.isArray(value) ? value.map((part) => textOf((part as Block).text ?? (part as Block).content)).join("\n") : "");
export const taskOf = (sent: Sent | undefined) => textOf(sent?.messages.find((message) => message.role === "user")?.content).replaceAll("\\\"", '"');

// A clock that only moves when a test moves it, or when the code sleeps.
export function fakeClock() {
  let time = 0;
  const waits: number[] = [];
  return {
    now: () => time,
    pass: (milliseconds: number) => void (time += milliseconds),
    sleep: async (milliseconds: number) => {
      waits.push(milliseconds);
      time += milliseconds;
    },
    waits,
  };
}

export function run(seed: Seed, engine: Engine, options: { limits?: Partial<RunLimits>; clock?: ReturnType<typeof fakeClock>; server?: ToolServer; askPerson?: AskPerson; approvalsFile?: string } = {}) {
  return runBatch({
    company: seed.company,
    connector: new Connector(options.server ?? fakeServer(seed).server, { retry: RETRY, sleep: options.clock?.sleep ?? (async () => {}) }),
    invoices: seed.invoices,
    trigger: "a test",
    batch: "1 of 1",
    limits: { ...RUN_LIMITS, ...options.limits },
    retry: RETRY,
    engine,
    ...nobodyThere(),
    ...(options.askPerson && { askPerson: options.askPerson }),
    ...(options.approvalsFile && { approvalsFile: options.approvalsFile }),
    ...(options.clock && { now: options.clock.now }),
  });
}

export const tempFile = (name: string) => join(mkdtempSync(join(tmpdir(), "lsiw-approvals-")), name);
// For the tests that are not about proposals: no person to ask, and a file of their own that nothing should go to.
export const nobodyThere = (): { askPerson: AskPerson; approvalsFile: string } => ({ askPerson: async () => "nobody", approvalsFile: tempFile("approvals.csv") });
export const propose = (invoice: string): Call => [`p-${invoice}`, "propose_ready_to_pay", { invoice_number: invoice }];

export const newLedger = (now?: () => Date) => new SpendLedger(mkdtempSync(join(tmpdir(), "lsiw-spend-")), now);
