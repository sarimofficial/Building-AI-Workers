// Types for scripts/seed-payables-lib.mjs, so the TypeScript test setup can import it.
import type { Client } from "pg";

export const SEED_COMPANIES: string[];
export function seedPayables(client: Client, orgId: string, company: string): Promise<number>;

interface Line {
  description: string;
  quantity: number;
  unitPrice: number;
}
export interface PayableRecords {
  suppliers: { id: string; name: string }[];
  "purchase-orders": { poNumber: string; supplierId: string; orderDate: string; lines: ({ sku: string } & Line)[] }[];
  "goods-receipts": { receiptNumber: string; poNumber: string; receivedDate: string; lines: { sku: string; quantityReceived: number }[] }[];
  invoices: { invoiceNumber: string; supplierId: string; poNumber: string | null; invoiceDate: string; lines: ({ sku: string | null } & Line)[]; total: number; notes: string }[];
}
export function writePayables(client: Client, orgId: string, records: PayableRecords): Promise<number>;
