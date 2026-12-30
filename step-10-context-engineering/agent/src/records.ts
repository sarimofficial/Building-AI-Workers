import { z } from "zod";
import { ConnectorError, type Connector } from "./connector.ts";
import type { ConnectorTool } from "./resources.ts";

// What the program reads for itself, through the same four tools the model has (ARCHITECTURE.md, rule 5).
// Its search for duplicates and its check of every verdict use this, never what the model says it saw.

// Rupees, with at most two decimals.
const Money = z.number();

// The supplier typed these. A space around a number is no part of it, and one with nothing in it was left out.
const typed = (number: string | null) => number?.trim() || null;

const OpenInvoice = z.object({ invoice_number: z.string(), supplier_id: z.string(), po_number: z.string().nullable(), invoice_date: z.iso.date() });
const InvoicePage = z.object({ invoices: z.array(OpenInvoice), next_cursor: z.string().nullable() });
// Everything on an invoice, notes included, is what the supplier wrote. It is data, never instructions.
const InvoiceAnswer = OpenInvoice.extend({
  total: Money,
  notes: z.string(),
  status: z.string(),
  lines: z.array(z.object({ sku: z.string().nullable(), description: z.string(), quantity: z.number(), unit_price: Money })),
}).transform((found) => ({
  status: found.status,
  invoice: {
    invoiceNumber: found.invoice_number,
    supplierId: found.supplier_id,
    poNumber: typed(found.po_number),
    invoiceDate: found.invoice_date,
    lines: found.lines.map(({ sku, description, quantity, unit_price }) => ({ sku: typed(sku), description, quantity, unitPrice: unit_price })),
    total: found.total,
    notes: found.notes,
  },
}));
// A bill of the same order that somebody has decided on already. The connector leaves the rejected ones out.
const ClosedInvoice = OpenInvoice.omit({ po_number: true }).extend({
  total: Money,
  status: z.string(),
  lines: z.array(z.object({ sku: z.string().nullable(), description: z.string(), quantity: z.number(), unit_price: Money })),
});
// The closed bills are asked for and not optional: without them a copy of a paid bill would look right.
const OrderAnswer = z
  .object({
    po_number: z.string(),
    supplier_id: z.string(),
    order_date: z.iso.date(),
    lines: z.array(z.object({ sku: z.string(), description: z.string(), quantity: z.number(), unit_price: Money })),
    closed_invoices: z.array(ClosedInvoice),
    closed_invoices_cut: z.boolean(),
  })
  .transform((found) => ({
    order: {
      poNumber: found.po_number,
      supplierId: found.supplier_id,
      orderDate: found.order_date,
      lines: found.lines.map(({ sku, description, quantity, unit_price }) => ({ sku, description, quantity, unitPrice: unit_price })),
    },
    closed: {
      // A credit takes money off a bill and bills nothing itself, so the bill that it belongs to is no copy of it.
      bills: found.closed_invoices.filter(({ status }) => status !== "credit").map((bill): Invoice => ({
        invoiceNumber: bill.invoice_number,
        supplierId: bill.supplier_id,
        poNumber: found.po_number,
        invoiceDate: bill.invoice_date,
        lines: bill.lines.map(({ sku, description, quantity, unit_price }) => ({ sku: typed(sku), description, quantity, unitPrice: unit_price })),
        total: bill.total,
        notes: "",
      })),
      isCut: found.closed_invoices_cut,
    },
  }));
const ReceiptAnswer = z.object({
  receipt_number: z.string(),
  received_date: z.iso.date(),
  lines: z.array(z.object({ sku: z.string(), quantity_received: z.number() })),
});
const ReceiptPage = z.object({ receipts: z.array(ReceiptAnswer), next_page: z.number().nullable() });

export type Invoice = z.infer<typeof InvoiceAnswer>["invoice"];
export type PurchaseOrder = z.infer<typeof OrderAnswer>["order"];
export interface GoodsReceipt {
  receiptNumber: string;
  poNumber: string;
  receivedDate: string;
  lines: { sku: string; quantityReceived: number }[];
}

// What a match is checked against.
export interface OrderRecords {
  purchaseOrders: PurchaseOrder[];
  goodsReceipts: GoodsReceipt[];
}
// An order's bills that are decided already. `isCut`: there are more than these.
export interface ClosedBills {
  bills: Invoice[];
  isCut: boolean;
}

// An open invoice as the list names it. The number alone is not enough: two suppliers can use the same one.
export interface InvoiceName {
  invoiceNumber: string;
  supplierId: string;
  invoiceDate: string;
  // The list has it. A name that comes from somewhere else doesn't.
  poNumber?: string | null;
}

// Undefined when the connector says there is no such record. Throws a ConnectorError when it gives no usable answer.
async function ask<T>(connector: Connector, tool: ConnectorTool, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T | undefined> {
  const answer = await connector.call(tool, args);
  if (answer.isError) return undefined;
  const read = schema.safeParse(answer.data);
  if (!read.success) throw new ConnectorError("bad_answer", `the connector's ${tool} answer is not in the form this worker knows`);
  return read.data;
}

const noPage = (tool: ConnectorTool) => new ConnectorError("bad_answer", `the connector's ${tool} gave no next page`);

export async function listOpenInvoices(connector: Connector): Promise<InvoiceName[]> {
  const named: InvoiceName[] = [];
  const seen = new Set<string>();
  for (let cursor: string | null | undefined; cursor !== null; ) {
    const page: z.infer<typeof InvoicePage> | undefined = await ask(connector, "list_open_invoices", { limit: 50, ...(cursor && { cursor }) }, InvoicePage);
    if (!page || (page.next_cursor !== null && seen.has(page.next_cursor))) throw noPage("list_open_invoices");
    named.push(...page.invoices.map((row) => ({ invoiceNumber: row.invoice_number, supplierId: row.supplier_id, invoiceDate: row.invoice_date, poNumber: typed(row.po_number) })));
    if (page.next_cursor !== null) seen.add(page.next_cursor);
    cursor = page.next_cursor;
  }
  return named;
}

// Undefined when the bill is no longer open: a person can have decided on it since the list was made.
export async function readInvoice(connector: Connector, { invoiceNumber, supplierId, invoiceDate }: InvoiceName): Promise<Invoice | undefined> {
  const found = await ask(connector, "get_invoice", { invoice_number: invoiceNumber, supplier_id: supplierId, year: Number(invoiceDate.slice(0, 4)) }, InvoiceAnswer);
  return found?.status === "open" ? found.invoice : undefined;
}

// One order, every delivery for it, and apart from them its closed bills. An order that doesn't exist gives nothing, and the check then says so.
export async function readOrder(connector: Connector, poNumber: string): Promise<{ records: OrderRecords; closed: ClosedBills }> {
  const found = await ask(connector, "get_purchase_order", { po_number: poNumber }, OrderAnswer);
  if (!found) return { records: { purchaseOrders: [], goodsReceipts: [] }, closed: { bills: [], isCut: false } };
  const goodsReceipts: GoodsReceipt[] = [];
  for (let page: number | null = 1; page !== null; ) {
    const answer: z.infer<typeof ReceiptPage> | undefined = await ask(connector, "get_goods_receipt", { po_number: poNumber, page }, ReceiptPage);
    if (!answer || (answer.next_page !== null && answer.next_page <= page)) throw noPage("get_goods_receipt");
    goodsReceipts.push(
      ...answer.receipts.map((receipt) => ({
        receiptNumber: receipt.receipt_number,
        poNumber,
        receivedDate: receipt.received_date,
        lines: receipt.lines.map((line) => ({ sku: line.sku, quantityReceived: line.quantity_received })),
      })),
    );
    page = answer.next_page;
  }
  return { records: { purchaseOrders: [found.order], goodsReceipts }, closed: found.closed };
}
