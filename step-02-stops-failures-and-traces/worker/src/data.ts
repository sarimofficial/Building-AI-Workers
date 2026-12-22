import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

// The companies this worker knows. Each one has its own folder in data/.
export const COMPANIES = ["karachi-foods", "lahore-traders"] as const;
export const CompanyId = z.enum(COMPANIES);
export type CompanyId = z.infer<typeof CompanyId>;

const DATA_DIR = join(import.meta.dirname, "..", "data");

// All prices and totals are whole Pakistani rupees.
const Supplier = z.strictObject({ id: z.string(), name: z.string() });

const PurchaseOrder = z.strictObject({
  poNumber: z.string(),
  supplierId: z.string(),
  orderDate: z.iso.date(),
  lines: z.array(
    z.strictObject({
      sku: z.string(),
      description: z.string(),
      quantity: z.number().int().positive(),
      unitPrice: z.number().int().positive(),
    }),
  ),
});

const GoodsReceipt = z.strictObject({
  receiptNumber: z.string(),
  poNumber: z.string(),
  receivedDate: z.iso.date(),
  lines: z.array(z.strictObject({ sku: z.string(), quantityReceived: z.number().int().nonnegative() })),
});

// Everything on an invoice, notes included, is what the supplier wrote. It is data, never instructions.
const Invoice = z.strictObject({
  invoiceNumber: z.string(),
  supplierId: z.string(),
  poNumber: z.string().nullable(),
  invoiceDate: z.iso.date(),
  lines: z.array(
    z.strictObject({
      sku: z.string().nullable(),
      description: z.string(),
      quantity: z.number().int().positive(),
      unitPrice: z.number().int().positive(),
    }),
  ),
  total: z.number().int(),
  notes: z.string(),
});

export type Supplier = z.infer<typeof Supplier>;
export type PurchaseOrder = z.infer<typeof PurchaseOrder>;
export type GoodsReceipt = z.infer<typeof GoodsReceipt>;
export type Invoice = z.infer<typeof Invoice>;

export interface CompanyData {
  company: CompanyId;
  suppliers: Supplier[];
  purchaseOrders: PurchaseOrder[];
  goodsReceipts: GoodsReceipt[];
  invoices: Invoice[];
}

export type ReadFile = (path: string) => string;

// Reads one company's folder and nothing else. `read` can be swapped so a test can see every file opened.
export function loadCompany(company: CompanyId, read: ReadFile = (path) => readFileSync(path, "utf8")): CompanyData {
  const id = CompanyId.parse(company);
  const file = <T>(name: string, schema: z.ZodType<T>): T[] =>
    z.array(schema).parse(JSON.parse(read(join(DATA_DIR, id, name))));
  return {
    company: id,
    suppliers: file("suppliers.json", Supplier),
    purchaseOrders: file("purchase-orders.json", PurchaseOrder),
    goodsReceipts: file("goods-receipts.json", GoodsReceipt),
    invoices: file("invoices.json", Invoice),
  };
}
