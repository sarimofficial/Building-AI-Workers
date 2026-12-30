import type { Client } from "pg";

// When are two events the same? The design call in ../../NOTES.md (24 December 2026):
//   - the hash of the bill decides, as this server reads it, and never an ID that a sender writes;
//   - only the last hash of a bill counts, so an amount that goes back to an older one is news;
//   - an event whose run failed doesn't count as seen;
//   - a bill that changed starts nothing by itself: the clerk is asked first.

const BILL = `SELECT i.invoice_id, i.invoice_number, i.supplier_id, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date, i.po_number, i.total::text AS total, i.status,
    (SELECT coalesce(json_agg(json_build_array(l.sku, l.description, l.quantity, l.unit_price::text) ORDER BY l.line_no), '[]'::json)
     FROM public.supplier_invoice_lines l WHERE l.org_id = i.org_id AND l.invoice_id = i.invoice_id) AS lines
  FROM public.supplier_invoices i WHERE i.org_id = $1`;
export const OPEN_BILLS_SQL = `${BILL} AND i.status = 'open' ORDER BY i.invoice_date, i.invoice_id`;
export const FIND_BILL_SQL = `${BILL} AND i.invoice_number = $2 AND ($3::text IS NULL OR i.supplier_id = $3) AND ($4::int IS NULL OR i.invoice_year = $4) LIMIT 2`;
export const MARKS_SQL = `
  SELECT m.invoice_id, m.decided_hash, e.event_id, e.user_id, e.request_id, e.bill_hash, e.state
  FROM public.bill_marks m LEFT JOIN public.inbox_events e ON e.org_id = m.org_id AND e.event_id = m.event_id
  WHERE m.org_id = $1`;

export interface BillName {
  invoice_number: string;
  supplier_id: string;
  year: number;
}
export interface SeenBill extends BillName {
  id: number;
  isOpen: boolean;
  hash: string;
}
interface Row {
  invoice_id: number;
  invoice_number: string;
  supplier_id: string;
  invoice_date: string;
  po_number: string | null;
  total: string;
  status: string;
  lines: unknown[];
}

async function seen({ invoice_id, invoice_number, supplier_id, invoice_date, po_number, total, status, lines }: Row): Promise<SeenBill> {
  // Everything on the paper that a decision could rest on. Not our own status, and not the supplier's free text.
  const text = JSON.stringify([supplier_id, invoice_number, invoice_date, po_number, total, lines]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { id: invoice_id, invoice_number, supplier_id, year: Number(invoice_date.slice(0, 4)), isOpen: status === "open", hash };
}
export const openBills = async (db: Client, orgId: string): Promise<SeenBill[]> => Promise.all((await db.query<Row>(OPEN_BILLS_SQL, [orgId])).rows.map(seen));
/** The one bill with that name, or null when there is none or when the name fits two. */
export async function findBill(db: Client, orgId: string, name: { invoice_number: string; supplier_id?: string | undefined; year?: number | undefined }): Promise<SeenBill | null> {
  const { rows } = await db.query<Row>(FIND_BILL_SQL, [orgId, name.invoice_number, name.supplier_id ?? null, name.year ?? null]);
  return rows.length === 1 ? seen(rows[0]!) : null;
}

export interface Mark {
  decidedHash: string | null;
  // The newest event about this bill.
  event: { id: string; userId: string; requestId: string; hash: string; state: string } | null;
}
type MarkRow = { invoice_id: number; decided_hash: string | null; event_id: string | null; user_id: string; request_id: string; bill_hash: string; state: string };
/** What was last seen of the bills. The rows stay locked until this transaction ends, so two copies of a webhook are judged one after the other. */
export async function marksOf(db: Client, orgId: string, invoiceId?: number): Promise<Map<number, Mark>> {
  const { rows } = await db.query<MarkRow>(`${MARKS_SQL} AND ($2::int IS NULL OR m.invoice_id = $2) ORDER BY m.invoice_id FOR UPDATE OF m`, [orgId, invoiceId ?? null]);
  return new Map(
    rows.map((row) => [row.invoice_id, { decidedHash: row.decided_hash, event: row.event_id === null ? null : { id: row.event_id, userId: row.user_id, requestId: row.request_id, hash: row.bill_hash, state: row.state } }]),
  );
}

// An event that failed, or that a newer one replaced, was not seen.
const COUNTS = ["recorded", "queued", "held", "declined"];
/** duplicate: nothing new. run: start a run. ask: the bill changed since it was last seen, so the clerk decides. */
export function judge(hash: string, mark: Mark | undefined): "duplicate" | "run" | "ask" {
  const event = mark?.event;
  // Its run failed. When the clerk had said yes to this very bill, they are not asked a second time.
  if (event?.state === "failed" && event.hash === hash) return "run";
  const last = event && COUNTS.includes(event.state) ? event.hash : (mark?.decidedHash ?? null);
  if (last === hash) return "duplicate";
  return last === null ? "run" : "ask";
}
/** A person looks at this one, so no automatic run gives a verdict on it. */
export const isHeld = (mark: Mark | undefined) => mark?.event?.state === "held" || mark?.event?.state === "declined";
