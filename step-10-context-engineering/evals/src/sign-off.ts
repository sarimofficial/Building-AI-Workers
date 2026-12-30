import { createHash } from "node:crypto";
import type { Case } from "./cases.ts";

// One row of golden/README.md for each case. The fingerprint covers the whole case, so a case that is changed after the
// learner confirmed it no longer has a row, and the tests say so.
export const fingerprint = (one: Case) => createHash("sha256").update(JSON.stringify(one)).digest("hex").slice(0, 12);

export function signOffRow(one: Case): string {
  const { id, invoice, expect } = one;
  return `| ${id} | ${invoice.invoiceNumber} | ${expect.decision} | \`${expect.reason}\` | ${expect.amount.toLocaleString("en-US")} | \`${fingerprint(one)}\` |`;
}
