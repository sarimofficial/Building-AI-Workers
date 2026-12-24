// Loads one made-up company's suppliers, orders, receipts and invoices from db/seed/ into one real
// company's rows. Used by scripts/seed-payables.mjs and by the tests.
//
// It writes the way every script does: as the owner, but with app.tenant_id set, in ONE transaction,
// so all of it lands or none does.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const SEED_COMPANIES = ["karachi-foods", "lahore-traders"];

const Line = { quantity: z.number().int().positive(), unitPrice: z.number().int().positive(), description: z.string() };
const FILES = {
  suppliers: z.array(z.strictObject({ id: z.string(), name: z.string() })),
  "purchase-orders": z.array(
    z.strictObject({
      poNumber: z.string(),
      supplierId: z.string(),
      orderDate: z.iso.date(),
      lines: z.array(z.strictObject({ sku: z.string(), ...Line })).min(1),
    }),
  ),
  "goods-receipts": z.array(
    z.strictObject({
      receiptNumber: z.string(),
      poNumber: z.string(),
      receivedDate: z.iso.date(),
      lines: z.array(z.strictObject({ sku: z.string(), quantityReceived: z.number().int().nonnegative() })).min(1),
    }),
  ),
  invoices: z.array(
    z.strictObject({
      invoiceNumber: z.string(),
      supplierId: z.string(),
      poNumber: z.string().nullable(),
      invoiceDate: z.iso.date(),
      lines: z.array(z.strictObject({ sku: z.string().nullable(), ...Line })),
      total: z.number().int(),
      notes: z.string(),
    }),
  ),
};

async function load(company, name) {
  const path = fileURLToPath(new URL(`../db/seed/${company}/${name}.json`, import.meta.url));
  return FILES[name].parse(JSON.parse(await readFile(path, "utf8")));
}

// Returns how many invoices were added: 0 when the company already has some, so running it twice is safe.
export async function seedPayables(client, orgId, company) {
  if (!SEED_COMPANIES.includes(company)) throw new Error(`No seed data for ${company}. Use one of: ${SEED_COMPANIES.join(", ")}.`);
  const names = Object.keys(FILES);
  const loaded = await Promise.all(names.map((name) => load(company, name)));
  return writePayables(client, orgId, Object.fromEntries(names.map((name, i) => [name, loaded[i]])));
}

// The same for records that somebody else made and checked: the cases of step 08's evals.
export async function writePayables(client, orgId, { suppliers, "purchase-orders": orders, "goods-receipts": receipts, invoices }) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const existing = await client.query("SELECT count(*)::int AS n FROM public.supplier_invoices WHERE org_id = $1", [orgId]);
    if (existing.rows[0].n > 0) {
      await client.query("ROLLBACK");
      return 0;
    }
    for (const { id, name } of suppliers) {
      await client.query("INSERT INTO public.suppliers (org_id, supplier_id, name) VALUES ($1, $2, $3)", [orgId, id, name]);
    }
    const missing = new Map(); // "order item" -> how many haven't arrived yet
    for (const order of orders) {
      await client.query("INSERT INTO public.purchase_orders (org_id, po_number, supplier_id, order_date) VALUES ($1, $2, $3, $4)", [
        orgId,
        order.poNumber,
        order.supplierId,
        order.orderDate,
      ]);
      for (const [index, line] of order.lines.entries()) {
        missing.set(`${order.poNumber} ${line.sku}`, line.quantity);
        await client.query(
          `INSERT INTO public.purchase_order_lines (org_id, po_number, sku, line_no, description, quantity, unit_price)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [orgId, order.poNumber, line.sku, index + 1, line.description, line.quantity, line.unitPrice],
        );
      }
    }
    // In date order, so each receipt records what was still missing on its own day.
    for (const receipt of receipts.toSorted((a, b) => a.receivedDate.localeCompare(b.receivedDate))) {
      await client.query("INSERT INTO public.goods_receipts (org_id, receipt_number, po_number, received_date) VALUES ($1, $2, $3, $4)", [
        orgId,
        receipt.receiptNumber,
        receipt.poNumber,
        receipt.receivedDate,
      ]);
      for (const line of receipt.lines) {
        const key = `${receipt.poNumber} ${line.sku}`;
        const short = Math.max(missing.get(key) - line.quantityReceived, 0);
        missing.set(key, short);
        await client.query(
          `INSERT INTO public.goods_receipt_lines (org_id, receipt_number, po_number, sku, quantity_received, quantity_short)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [orgId, receipt.receiptNumber, receipt.poNumber, line.sku, line.quantityReceived, short],
        );
      }
    }
    // Every paper arrives as an open invoice, the suppliers' credit papers too (the design call in NOTES.md).
    for (const invoice of invoices) {
      const added = await client.query(
        `INSERT INTO public.supplier_invoices (org_id, supplier_id, invoice_number, invoice_date, po_number, total, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING invoice_id`,
        [orgId, invoice.supplierId, invoice.invoiceNumber, invoice.invoiceDate, invoice.poNumber, invoice.total, invoice.notes],
      );
      for (const [index, line] of invoice.lines.entries()) {
        await client.query(
          `INSERT INTO public.supplier_invoice_lines (org_id, invoice_id, line_no, sku, description, quantity, unit_price)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [orgId, added.rows[0].invoice_id, index + 1, line.sku, line.description, line.quantity, line.unitPrice],
        );
      }
    }
    await client.query("COMMIT");
    return invoices.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
