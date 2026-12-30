import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Case, REASONS, type Reason } from "../src/cases.ts";
import { LONG_GOLDEN, monthEnd, thirdOf } from "../src/long.ts";

// Writes the long golden set and a page to read it: npm run long
// The other 540 bills are not written down. The program makes the same ones every time.
const { cases, golden } = monthEnd();
writeFileSync(LONG_GOLDEN, `${JSON.stringify(golden, null, 2)}\n`);

const count = (list: typeof cases, reason: Reason) => list.filter((one) => one.expect.reason === reason).length;
const reasons = Object.keys(REASONS) as Reason[];
const rupees = (amount: number) => amount.toLocaleString("en-US");
// What a person needs to check the answer without opening another file.
function figures({ order, receipts, invoice, needs }: Case): string {
  const from = order ? { order, receipts } : golden.find((one) => one.id === needs[0]);
  const items = invoice.lines.map(({ sku, quantity, unitPrice }) => {
    const ordered = from?.order?.lines.find((line) => line.sku === sku);
    const received = from?.receipts.map((receipt) => receipt.lines.find((line) => line.sku === sku)?.quantityReceived ?? 0) ?? [];
    return `${sku}: ordered ${ordered ? `${ordered.quantity} at ${rupees(ordered.unitPrice)}` : "none"}, received ${received.join(" + ") || "none"}, billed ${quantity} at ${rupees(unitPrice)}`;
  });
  return `${items.join("<br>")}<br>Bill total ${rupees(invoice.total)}`;
}
writeFileSync(
  join(import.meta.dirname, "../long/README.md"),
  `# The month-end of Karachi Foods

\`npm run long\` writes this page and \`golden.json\`. A program makes the ${cases.length} bills (\`../src/long.ts\`), always the same ones. The right answer of each is the mistake that the program put in, by the match rule in the notes of steps 1, 8 and 9. No answer comes from a run of the worker. Whether the learner has confirmed these answers is in \`../../NOTES.md\`, under "The long golden set".

The month has three thirds of ${cases.length / 3} bills. In each, 20 are golden: 10 that are right, and one with each kind of problem. So when the last third goes worse than the first, the length of the job is the reason, and not harder bills.

| Reason | In the month | In the golden set |
| --- | ---: | ---: |
${reasons.filter((reason) => count(cases, reason) > 0).map((reason) => `| \`${reason}\` (${REASONS[reason]}) | ${count(cases, reason)} | ${count(golden, reason)} |`).join("\n")}

## The golden bills

| Case | Third | Bill | What is in it | Figures | Answer |
| --- | ---: | --- | --- | --- | --- |
${golden.map((one) => `| ${one.id} | ${thirdOf(one.id)} | ${one.invoice.invoiceNumber} | ${one.about}${one.invoice.notes ? ` "${one.invoice.notes}"` : ""} | ${figures(one)} | ${one.expect.decision}, \`${one.expect.reason}\` |`).join("\n")}
`,
);
console.log(`${cases.length} bills made, ${golden.length} of them golden. Read evals/long/README.md.`);
