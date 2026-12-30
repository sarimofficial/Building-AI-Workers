import type { Client } from "pg";
import { decodeCursor, encodeCursor } from "./orders";

// Reads a company's supplier invoices, purchase orders and goods receipts (db/migrations/0009).
// Like src/sales.ts: every query is fixed SQL with $-parameters, $1 is always the caller's company and
// every join matches org_id. They run only inside forTenant (src/tenant.ts), so row-level security
// checks every row as well. The Worker's role may only SELECT these tables.

const LIST = "list_open_invoices"; // a cursor made here works in no other list

export const LIST_OPEN_INVOICES_SQL = `
  SELECT i.invoice_id, i.invoice_number, i.supplier_id, s.name AS supplier, i.po_number,
         to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date, i.total::float8 AS total
  FROM public.supplier_invoices i
  JOIN public.suppliers s ON s.org_id = i.org_id AND s.supplier_id = i.supplier_id
  WHERE i.org_id = $1 AND i.status = 'open'
    AND ($2::date IS NULL OR (i.invoice_date, i.invoice_id) > ($2::date, $3::int))
  ORDER BY i.invoice_date, i.invoice_id
  LIMIT $4`;

export interface OpenInvoice {
  invoice_number: string;
  supplier_id: string;
  supplier: string;
  po_number: string | null;
  invoice_date: string;
  total: number;
}

// Oldest first, a page at a time. Returns null for a cursor that isn't this company's.
export async function listOpenInvoices(db: Client, orgId: string, cursor: string | undefined, limit: number) {
  const after = cursor === undefined ? null : await decodeCursor(orgId, cursor, LIST);
  if (cursor !== undefined && after === null) return null;
  // One row more than asked: if it comes back, there is another page.
  const { rows } = await db.query<OpenInvoice & { invoice_id: number }>(LIST_OPEN_INVOICES_SQL, [
    orgId,
    after?.d ?? null,
    after?.i ?? null,
    limit + 1,
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > limit && last ? await encodeCursor(orgId, { d: last.invoice_date, i: last.invoice_id }, LIST) : null;
  // invoice_id is the database's internal number; people use the supplier's number.
  return { invoices: page.map(({ invoice_id: _id, ...invoice }): OpenInvoice => invoice), nextCursor };
}

// Two suppliers can use the same number, and one supplier can use it again next year, so this can find
// several. Six is enough to tell the caller which ones there are.
export const FIND_INVOICES_SQL = `
  SELECT i.invoice_id, i.invoice_number, i.supplier_id, s.name AS supplier, i.po_number,
         to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date, i.total::float8 AS total, i.notes, i.status
  FROM public.supplier_invoices i
  JOIN public.suppliers s ON s.org_id = i.org_id AND s.supplier_id = i.supplier_id
  WHERE i.org_id = $1 AND i.invoice_number = $2
    AND ($3::text IS NULL OR i.supplier_id = $3)
    AND ($4::int IS NULL OR i.invoice_year = $4)
  ORDER BY i.invoice_date DESC, i.invoice_id DESC
  LIMIT 6`;
export const INVOICE_LINES_SQL = `
  SELECT sku, description, quantity, unit_price::float8 AS unit_price
  FROM public.supplier_invoice_lines WHERE org_id = $1 AND invoice_id = $2 ORDER BY line_no`;

interface InvoiceHead extends OpenInvoice {
  invoice_id: number;
  notes: string;
  status: string;
}
export interface InvoiceLine {
  sku: string | null;
  description: string;
  quantity: number;
  unit_price: number;
}

export async function getInvoice(db: Client, orgId: string, find: { invoiceNumber: string; supplierId?: string; year?: number }) {
  const found = (await db.query<InvoiceHead>(FIND_INVOICES_SQL, [orgId, find.invoiceNumber, find.supplierId ?? null, find.year ?? null])).rows;
  const [head] = found;
  if (!head) return { kind: "none" as const };
  if (found.length > 1) {
    return { kind: "many" as const, choices: found.map((invoice) => ({ supplier_id: invoice.supplier_id, year: Number(invoice.invoice_date.slice(0, 4)) })) };
  }
  const { invoice_id: id, ...invoice } = head;
  const lines = (await db.query<InvoiceLine>(INVOICE_LINES_SQL, [orgId, id])).rows;
  return { kind: "one" as const, invoice: { ...invoice, lines } };
}

export const PURCHASE_ORDER_SQL = `
  SELECT p.po_number, p.supplier_id, s.name AS supplier, to_char(p.order_date, 'YYYY-MM-DD') AS order_date
  FROM public.purchase_orders p
  JOIN public.suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
  WHERE p.org_id = $1 AND p.po_number = $2`;
export const PURCHASE_ORDER_LINES_SQL = `
  SELECT sku, description, quantity, unit_price::float8 AS unit_price
  FROM public.purchase_order_lines WHERE org_id = $1 AND po_number = $2 ORDER BY line_no`;

// The order's bills that somebody has decided on already, whoever that was: a supplier can bill the same goods again
// under a new number, long after the first bill has left the list of open ones. A rejected bill bills nothing. The supplier
// typed the order number, so the spaces around it go, all that JavaScript's trim takes too. The notes stay out.
export const CLOSED_INVOICES_SQL = `
  SELECT i.invoice_number, i.supplier_id, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date, i.total::float8 AS total, i.status,
         (SELECT coalesce(json_agg(json_build_object('sku', l.sku, 'description', l.description, 'quantity', l.quantity, 'unit_price', l.unit_price::float8)
                                   ORDER BY l.line_no), '[]'::json)
          FROM public.supplier_invoice_lines l WHERE l.org_id = i.org_id AND l.invoice_id = i.invoice_id) AS lines
  FROM public.supplier_invoices i
  WHERE i.org_id = $1 AND btrim(i.po_number, $3) = $2 AND i.status NOT IN ('open', 'rejected')
  ORDER BY i.invoice_date DESC, i.invoice_id DESC
  LIMIT $4`;
export const SPACES = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
export const MOST_CLOSED_INVOICES = 50;

export interface ClosedInvoice {
  invoice_number: string;
  supplier_id: string;
  invoice_date: string;
  total: number;
  status: string;
  lines: InvoiceLine[];
}

interface PurchaseOrderHead {
  po_number: string;
  supplier_id: string;
  supplier: string;
  order_date: string;
}

export async function getPurchaseOrder(db: Client, orgId: string, poNumber: string) {
  const head = (await db.query<PurchaseOrderHead>(PURCHASE_ORDER_SQL, [orgId, poNumber])).rows[0];
  if (!head) return null;
  const lines = (await db.query<InvoiceLine & { sku: string }>(PURCHASE_ORDER_LINES_SQL, [orgId, poNumber])).rows;
  // One more than is given, so that the answer can say whether there are others.
  const closed = (await db.query<ClosedInvoice>(CLOSED_INVOICES_SQL, [orgId, poNumber, SPACES, MOST_CLOSED_INVOICES + 1])).rows;
  return {
    order: { ...head, lines },
    closed: { closed_invoices: closed.slice(0, MOST_CLOSED_INVOICES), closed_invoices_cut: closed.length > MOST_CLOSED_INVOICES },
  };
}

// What is short NOW comes from the order and all its receipts, never from one receipt's quantity_short:
// the first of two deliveries still says "20 short" after the other 20 have arrived.
export const ORDER_PROGRESS_SQL = `
  SELECT l.sku, l.quantity AS ordered, coalesce(sum(r.quantity_received), 0)::int AS received,
         greatest(l.quantity - coalesce(sum(r.quantity_received), 0), 0)::int AS short_now
  FROM public.purchase_order_lines l
  LEFT JOIN public.goods_receipt_lines r ON r.org_id = l.org_id AND r.po_number = l.po_number AND r.sku = l.sku
  WHERE l.org_id = $1 AND l.po_number = $2
  GROUP BY l.sku, l.quantity, l.line_no
  ORDER BY l.line_no`;
export const RECEIPTS_SQL = `
  SELECT g.receipt_number, to_char(g.received_date, 'YYYY-MM-DD') AS received_date,
         json_agg(json_build_object('sku', r.sku, 'quantity_received', r.quantity_received, 'short_that_day', r.quantity_short)
                  ORDER BY r.sku) AS lines
  FROM public.goods_receipts g
  JOIN public.goods_receipt_lines r ON r.org_id = g.org_id AND r.receipt_number = g.receipt_number
  WHERE g.org_id = $1 AND g.po_number = $2
  GROUP BY g.receipt_number, g.received_date
  ORDER BY g.received_date, g.receipt_number
  LIMIT $3 OFFSET $4`;

export interface OrderProgress {
  sku: string;
  ordered: number;
  received: number;
  short_now: number;
}
export interface Receipt {
  receipt_number: string;
  received_date: string;
  lines: { sku: string; quantity_received: number; short_that_day: number }[];
}

export const RECEIPTS_PER_PAGE = 20;

// The totals always cover every receipt, whichever page of receipts is asked for.
export async function getGoodsReceipts(db: Client, orgId: string, poNumber: string, page: number) {
  const progress = (await db.query<OrderProgress>(ORDER_PROGRESS_SQL, [orgId, poNumber])).rows;
  if (progress.length === 0) return null; // every order has at least one line, so there is no such order
  const rows = (await db.query<Receipt>(RECEIPTS_SQL, [orgId, poNumber, RECEIPTS_PER_PAGE + 1, (page - 1) * RECEIPTS_PER_PAGE])).rows;
  return {
    po_number: poNumber,
    order_lines: progress,
    receipts: rows.slice(0, RECEIPTS_PER_PAGE),
    next_page: rows.length > RECEIPTS_PER_PAGE ? page + 1 : null,
  };
}
