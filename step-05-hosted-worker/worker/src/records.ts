import { z } from "zod";
import { CONNECTOR_CALLS_AT_ONCE } from "./config.ts";
import { ConnectorError, type Connector, type ConnectorTool } from "./connector.ts";
import { inParallel } from "./parallel.ts";

// What the program reads for itself, through the same four tools the model has (ARCHITECTURE.md, rule 5).
// Its search for duplicates and its check of every verdict use this, never what the model says it saw.

// Rupees, with at most two decimals.
const Money = z.number();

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
    poNumber: found.po_number,
    invoiceDate: found.invoice_date,
    lines: found.lines.map(({ sku, description, quantity, unit_price }) => ({ sku, description, quantity, unitPrice: unit_price })),
    total: found.total,
    notes: found.notes,
  },
}));
const OrderAnswer = z
  .object({
    po_number: z.string(),
    supplier_id: z.string(),
    order_date: z.iso.date(),
    lines: z.array(z.object({ sku: z.string(), description: z.string(), quantity: z.number(), unit_price: Money })),
  })
  .transform((order) => ({
    poNumber: order.po_number,
    supplierId: order.supplier_id,
    orderDate: order.order_date,
    lines: order.lines.map(({ sku, description, quantity, unit_price }) => ({ sku, description, quantity, unitPrice: unit_price })),
  }));
const ReceiptAnswer = z.object({
  receipt_number: z.string(),
  received_date: z.iso.date(),
  lines: z.array(z.object({ sku: z.string(), quantity_received: z.number() })),
});
const ReceiptPage = z.object({ receipts: z.array(ReceiptAnswer), next_page: z.number().nullable() });

export type Invoice = z.infer<typeof InvoiceAnswer>["invoice"];
export type PurchaseOrder = z.infer<typeof OrderAnswer>;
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

// An open invoice as the list names it. The number alone is not enough: two suppliers can use the same one.
export interface InvoiceName {
  invoiceNumber: string;
  supplierId: string;
  invoiceDate: string;
}

export interface OpenInvoices {
  // Every open invoice the list named.
  named: InvoiceName[];
  // The ones that could be read in full.
  invoices: Invoice[];
  // Set when the connector stopped before everything was read. `named` can then be too short.
  failure?: ConnectorError;
}

// Undefined when the connector says there is no such record. Throws a ConnectorError when it gives no usable answer.
async function ask<T>(connector: Connector, tool: ConnectorTool, args: Record<string, unknown>, schema: z.ZodType<T>, remainingMs?: () => number): Promise<T | undefined> {
  const answer = await connector.call(tool, args, remainingMs);
  if (answer.isError) return undefined;
  const read = schema.safeParse(answer.data);
  if (!read.success) throw new ConnectorError("bad_answer", `the connector's ${tool} answer is not in the form this worker knows`);
  return read.data;
}

const noPage = (tool: ConnectorTool) => new ConnectorError("bad_answer", `the connector's ${tool} gave no next page`);

export async function readOpenInvoices(connector: Connector): Promise<OpenInvoices> {
  const named: InvoiceName[] = [];
  try {
    const seen = new Set<string>();
    for (let cursor: string | null | undefined; cursor !== null; ) {
      const page: z.infer<typeof InvoicePage> | undefined = await ask(connector, "list_open_invoices", { limit: 50, ...(cursor && { cursor }) }, InvoicePage);
      if (!page || (page.next_cursor !== null && seen.has(page.next_cursor))) throw noPage("list_open_invoices");
      named.push(...page.invoices.map((row) => ({ invoiceNumber: row.invoice_number, supplierId: row.supplier_id, invoiceDate: row.invoice_date })));
      if (page.next_cursor !== null) seen.add(page.next_cursor);
      cursor = page.next_cursor;
    }
    const found = await inParallel(named, CONNECTOR_CALLS_AT_ONCE, ({ invoiceNumber, supplierId, invoiceDate }) =>
      ask(connector, "get_invoice", { invoice_number: invoiceNumber, supplier_id: supplierId, year: Number(invoiceDate.slice(0, 4)) }, InvoiceAnswer),
    );
    // One that a person decided on since the list was made is no longer open.
    return { named, invoices: found.flatMap((one) => (one?.status === "open" ? [one.invoice] : [])) };
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    return { named, invoices: [], failure: error };
  }
}

// The orders these invoices name, and every delivery for them. An order that doesn't exist is left out, and the check then says so.
export async function readOrderRecords(connector: Connector, invoices: Invoice[], remainingMs: () => number): Promise<OrderRecords> {
  const poNumbers = [...new Set(invoices.flatMap(({ poNumber }) => (poNumber === null ? [] : [poNumber])))];
  const found = await inParallel(poNumbers, CONNECTOR_CALLS_AT_ONCE, async (poNumber) => {
    const order = await ask(connector, "get_purchase_order", { po_number: poNumber }, OrderAnswer, remainingMs);
    if (!order) return { orders: [], receipts: [] };
    const receipts: GoodsReceipt[] = [];
    for (let page: number | null = 1; page !== null; ) {
      const answer: z.infer<typeof ReceiptPage> | undefined = await ask(connector, "get_goods_receipt", { po_number: poNumber, page }, ReceiptPage, remainingMs);
      if (!answer || (answer.next_page !== null && answer.next_page <= page)) throw noPage("get_goods_receipt");
      receipts.push(
        ...answer.receipts.map((receipt) => ({
          receiptNumber: receipt.receipt_number,
          poNumber,
          receivedDate: receipt.received_date,
          lines: receipt.lines.map((line) => ({ sku: line.sku, quantityReceived: line.quantity_received })),
        })),
      );
      page = answer.next_page;
    }
    return { orders: [order], receipts };
  });
  return { purchaseOrders: found.flatMap(({ orders }) => orders), goodsReceipts: found.flatMap(({ receipts }) => receipts) };
}
