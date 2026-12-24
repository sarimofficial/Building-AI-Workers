// Types for scripts/seed-payables-lib.mjs, so the TypeScript test setup can import it.
import type { Client } from "pg";

export const SEED_COMPANIES: string[];
export function seedPayables(client: Client, orgId: string, company: string): Promise<number>;
