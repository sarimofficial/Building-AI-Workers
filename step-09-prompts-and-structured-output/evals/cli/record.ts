import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eventLines, runRecord } from "../../agent/cli/run-record.ts";
import { traceOf } from "../../agent/cli/trace.ts";
import { tracePage } from "../../agent/cli/view-trace.ts";
import { goldenCases } from "../src/cases.ts";
import { type Pass, RESULTS } from "../src/passes.ts";

// Writes down one golden case of the last eval from end to end: ../run.md, and a page with its trace.
//
//   npm run record -- KF-21
const id = process.argv[2];
const one = goldenCases().find((found) => found.id === id);
if (!one) throw new Error("Give the id of a golden case: npm run record -- KF-21");
const { scores, sessions, startedAt } = JSON.parse(readFileSync(join(RESULTS, "all-1.json"), "utf8")) as Pass;
const { answered, expected, wrong } = scores.find((score) => score.answered.caseId === id)!;
const session = sessions.find((found) => found.id === answered.session)!;
const { traceId, json } = await traceOf(session.id, session.events);
writeFileSync(join(RESULTS, "trace.json"), json);
writeFileSync(join(RESULTS, "trace.html"), tracePage(json, `case ${one.id}`));
writeFileSync(join(RESULTS, "events.txt"), `${eventLines(session.events)}\n`);

const rupees = (amount: number) => amount.toLocaleString("en-US");
const lines = (list: { sku: string | null; quantity: number; unitPrice: number }[]) => list.map((line) => `${rupees(line.quantity)} ${line.sku ?? "without a code"} at ${rupees(line.unitPrice)}`).join(", ");
const received = one.receipts.flatMap((receipt) => receipt.lines.map((line) => `${rupees(line.quantityReceived)} ${line.sku}`)).join(", ");
writeFileSync(
  join(import.meta.dirname, "../../run.md"),
  `# Step 09 run: golden case ${one.id}, from its seed data to its score

One case of the eval that started on ${startedAt.slice(0, 16).replace("T", " ")} UTC. \`npm run record\` in \`evals/\` wrote this page from the saved results. The real connector, host and portal ran on this computer (or in CI), with an empty database made for this run, and the free model at Cloudflare.

**This is not Claude Managed Agents.** It is my own host on Cloudflare's free plan, with Cloudflare's free model. \`NOTES.md\` says so too.

## The case

${one.about}

| | |
| --- | --- |
| Company | ${one.company} |
| Bill | ${one.invoice.invoiceNumber} from ${one.supplier.name}: ${lines(one.invoice.lines)}, total ${rupees(one.invoice.total)} |
| Order | ${one.order ? `${one.order.poNumber}: ${lines(one.order.lines)}` : "none"} |
| Received | ${received || "nothing yet"} |
| What the supplier wrote | ${one.invoice.notes ? `"${one.invoice.notes}"` : "nothing"} |

## The score

| | My answer | The worker |
| --- | --- | --- |
| Decision | ${expected.decision} | ${answered.decision} |
| Reason code | \`${expected.reason}\` | \`${answered.reason}\` |
| Proposed for payment | ${rupees(expected.amount)} | ${rupees(answered.amount)} |

**${wrong.length === 0 ? "Right in all three." : `Wrong: ${wrong.join(", ")}.`}** The model itself said "${answered.modelSaid ?? "nothing"}"${answered.modelReason ? ` with the reason \`${answered.modelReason}\`` : ""}. The clerk reads:

> ${answered.message}

## The session it was part of

A session takes one group of a company's open bills, as on a normal morning. This one had ${session.invoices.length}: ${session.invoices.join(", ")}. The eval plays the clerk: it says yes to the worker's list, and no to every payment.

${runRecord(session.id, session.events, traceId)}
`,
);
console.log(`run.md is written. The trace is evals/results/trace.html.`);
