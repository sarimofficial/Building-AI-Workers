import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatCompletionMessage, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { Connector, CONNECTOR_TOOLS, type ConnectorTool, type ToolAnswer, type ToolServer } from "../src/connector.ts";
import { ModelCallError, type FailureKind } from "../src/errors.ts";
import { RETRY, RUN_LIMITS, type RunLimits } from "../src/limits.ts";
import type { CallModel, ModelReply, ModelRequest } from "../src/loop.ts";
import type { GoodsReceipt, Invoice, PurchaseOrder } from "../src/records.ts";
import { runBatch } from "../src/run.ts";
import { SpendLedger } from "../src/spend.ts";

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

export function reply(finishReason: string, content: string | null, calls: Call[] = [], tokens = { input: 1000, output: 100 }): ModelReply {
  const message: ChatCompletionMessage = { role: "assistant", content, refusal: null };
  if (calls.length > 0) {
    message.tool_calls = calls.map(([id, name, args]) => ({ id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }));
  }
  return { requestId: `req-${finishReason}`, message, finishReason, inputTokens: tokens.input, outputTokens: tokens.output, cachedTokens: 0 };
}

export const fails = (kind: FailureKind) => new ModelCallError(kind, `pretend ${kind}`, `req-${kind}`);
export const verdict = (invoice: string, value = "match", reason = "agrees"): Call => [`v-${invoice}`, "record_verdicts", { verdicts: [{ invoice_number: invoice, verdict: value, reason }] }];

// A pretend model: it gives these replies in order, throws the errors, and records what it was sent. No API is called.
export function fakeModel(...script: (ModelReply | Error | (() => ModelReply))[]) {
  const sent: ModelRequest[] = [];
  const callModel: CallModel = async (request) => {
    sent.push(request);
    const next = script[sent.length - 1];
    if (!next) throw new Error("The loop called the model more often than the test expected.");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  };
  return { callModel, sent };
}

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

export function run(seed: Seed, callModel: CallModel, options: { limits?: Partial<RunLimits>; clock?: ReturnType<typeof fakeClock>; server?: ToolServer } = {}) {
  const clock = options.clock ?? fakeClock();
  return runBatch({
    company: seed.company,
    connector: new Connector(options.server ?? fakeServer(seed).server, { retry: RETRY, sleep: clock.sleep }),
    invoices: seed.invoices,
    trigger: "a test",
    batch: "1 of 1",
    limits: { ...RUN_LIMITS, ...options.limits },
    retry: RETRY,
    callModel,
    now: clock.now,
    sleep: clock.sleep,
  });
}

export const newLedger = (now?: () => Date) => new SpendLedger(mkdtempSync(join(tmpdir(), "lsiw-spend-")), now);
export const toolMessages = (messages: ChatCompletionMessageParam[] | undefined) => (messages ?? []).filter((m) => m.role === "tool");
