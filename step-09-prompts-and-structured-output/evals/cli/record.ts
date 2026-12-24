import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { eventLines, runRecord } from "../../agent/cli/run-record.ts";
import { traceOf } from "../../agent/cli/trace.ts";
import { tracePage } from "../../agent/cli/view-trace.ts";
import { goldenCases } from "../src/cases.ts";
import { saidOf } from "../src/compare.ts";
import { type Pass, RESULTS } from "../src/passes.ts";
import { NO_RESULT, REHEARSED } from "../src/rehearsal.ts";

// Writes down one golden case of the last eval from end to end: ../run.md, and a page with its trace.
//
//   npm run record -- KF-21
//   npm run record -- KF-21 --rehearse      from the last rehearsal, and everything stays in its folder
const { values, positionals } = parseArgs({ allowPositionals: true, options: { rehearse: { type: "boolean", default: false } } });
const id = positionals[0];
const folder = values.rehearse ? REHEARSED : RESULTS;
const one = goldenCases().find((found) => found.id === id);
if (!one) throw new Error("Give the id of a golden case: npm run record -- KF-21");
const { scores, sessions, startedAt, version, instructions } = JSON.parse(readFileSync(join(folder, "all-1.json"), "utf8")) as Pass;
const { answered, expected, wrong } = scores.find((score) => score.answered.caseId === id)!;
const session = sessions.find((found) => found.id === answered.session)!;
const { traceId, json } = await traceOf(session.id, session.events);
writeFileSync(join(folder, "trace.json"), json);
writeFileSync(join(folder, "trace.html"), tracePage(json, `case ${one.id}`));
writeFileSync(join(folder, "events.txt"), `${eventLines(session.events)}\n`);

const rupees = (amount: number) => amount.toLocaleString("en-US");
const lines = (list: { sku: string | null; quantity: number; unitPrice: number }[]) => list.map((line) => `${rupees(line.quantity)} ${line.sku ?? "without a code"} at ${rupees(line.unitPrice)}`).join(", ");
// What the worker handed in for this one bill: in its first list, and in its last one when the program gave some back.
const numberOf = one.invoice.invoiceNumber;
const handedIn = session.lists.flatMap(({ invoices, problems }, i) => {
  const entry = invoices.find((found) => found.invoice_number === numberOf);
  const isShown = i === 0 || i === session.lists.length - 1;
  return entry && isShown ? [{ name: session.lists.length === 1 ? "The list" : i === 0 ? "The first list" : "The last list", entry, wrong: problems.find(({ invoice }) => invoice === numberOf)?.problems ?? [] }] : [];
});
const received = one.receipts.flatMap((receipt) => receipt.lines.map((line) => `${rupees(line.quantityReceived)} ${line.sku}`)).join(", ");
writeFileSync(
  values.rehearse ? join(folder, "run.md") : join(import.meta.dirname, "../../run.md"),
  `${values.rehearse ? `**${NO_RESULT}**\n\n` : ""}# Step 09 run: golden case ${one.id}, from its seed data to its score

One case of the eval that started on ${startedAt.slice(0, 16).replace("T", " ")} UTC, with the worker \`${version}\` and the instructions \`${instructions}\` of \`agent/prompts/CHANGELOG.md\`. \`npm run record\` in \`evals/\` wrote this page from the saved results. The real connector, host and portal ran on this computer (or in CI), with an empty database made for this run, and the free model at Cloudflare.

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

**${wrong.length === 0 ? "Right in all three." : `Wrong: ${wrong.join(", ")}.`}** The worker itself said: ${saidOf(answered)}. The clerk reads:

> ${answered.message}

## What the worker handed in for this bill

${handedIn.length === 0 ? "Nothing. The program settled this bill alone, or held it back because no answer came." : `Its tool takes only this form, and the program looks up every line that it cites in the company's own records.

${handedIn.map(({ name, entry, wrong: found }) => `**${name}.** ${found.length === 0 ? "The program found nothing to correct in it." : `The program found: ${found.join("; ")}.`}

\`\`\`json
${JSON.stringify(entry, null, 2)}
\`\`\``).join("\n\n")}`}

## The session it was part of

A session takes one group of a company's open bills, as on a normal morning. This one had ${session.invoices.length}: ${session.invoices.join(", ")}. The eval plays the clerk: it says yes to the worker's list, and no to every payment.

${runRecord(session.id, session.events, traceId)}
`,
);
console.log(`run.md is written${values.rehearse ? " in evals/results/rehearsal" : ""}. The trace is evals/results/${values.rehearse ? "rehearsal/" : ""}trace.html.`);
