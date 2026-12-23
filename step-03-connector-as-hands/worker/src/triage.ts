import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { planBatches } from "./batches.ts";
import { MODEL } from "./config.ts";
import { openConnector, type Connector } from "./connector.ts";
import { findDuplicates } from "./duplicates.ts";
import { identityFor } from "./identity.ts";
import { BATCH_SIZE, COMPANY_DAILY_DOLLARS, RETRY, RUN_LIMITS } from "./limits.ts";
import type { Attempt, CallModel } from "./loop.ts";
import { workersAi } from "./model.ts";
import { readOpenInvoices, type InvoiceName } from "./records.ts";
import { formatLines, runBatch, runRecord, type RunResult } from "./run.ts";
import { SpendLedger } from "./spend.ts";
import type { TriageLine } from "./verdicts.ts";

export interface JobOptions {
  company: string;
  connector: Connector;
  trigger: string;
  callModel: CallModel;
  ledger: SpendLedger;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  onAttempt?: (attempt: Attempt) => void;
  onRun?: (run: RunResult) => void;
}

export interface JobResult {
  runs: RunResult[];
  // One line for every open invoice, whatever happened.
  lines: TriageLine[];
  // Set when the connector stopped before it had named every open invoice, so there can be more than `lines` shows.
  listCutShort?: string;
}

const toPerson = (invoiceNumber: string, why: string): TriageLine => ({ invoiceNumber, verdict: "needs a person", reason: `not checked: ${why}`, reached: false });

// Two suppliers can write the same number, and one supplier can use it again next year.
const keyOf = ({ invoiceNumber, supplierId, invoiceDate }: InvoiceName) => JSON.stringify([supplierId, invoiceNumber, invoiceDate.slice(0, 4)]);

// One job: all of a company's open invoices, split into runs, inside the company's daily limit.
export async function triageCompany(options: JobOptions): Promise<JobResult> {
  const { company, connector, ledger } = options;
  const { named, invoices: open, failure } = await readOpenInvoices(connector);
  // The duplicate check needs every bill, so with some of them missing no bill can be called a match.
  if (failure) return { runs: [], lines: named.map(({ invoiceNumber }) => toPerson(invoiceNumber, failure.message)), listCutShort: failure.message };

  const lines = new Map<string, TriageLine>();
  const settle = (invoice: InvoiceName, line: TriageLine) => lines.set(keyOf(invoice), line);
  // Duplicates go to a person before any model call, so no reply of the model's can turn one into a match.
  const duplicates = findDuplicates(open);
  const sameNumber = Map.groupBy(open, ({ invoiceNumber }) => invoiceNumber);
  const toCheck = open.filter((invoice) => {
    const { invoiceNumber } = invoice;
    const earlier = duplicates.get(invoiceNumber);
    if ((sameNumber.get(invoiceNumber)?.length ?? 0) > 1) {
      // The model names an invoice by its number, so with two of them nobody could tell which one a verdict is for.
      settle(invoice, { invoiceNumber, verdict: "needs a person", reason: `another open invoice has the same number. This one is from supplier ${invoice.supplierId}, ${invoice.invoiceDate}`, reached: true });
    } else if (earlier !== undefined) {
      settle(invoice, { invoiceNumber, verdict: "needs a person", reason: `duplicate of ${earlier}`, reached: true });
    } else return true;
    return false;
  });
  const { batches, tooManyForOneOrder } = planBatches(toCheck, BATCH_SIZE);
  for (const invoice of tooManyForOneOrder) {
    settle(invoice, toPerson(invoice.invoiceNumber, `more than ${BATCH_SIZE} open invoices for order ${invoice.poNumber}`));
  }

  const runs: RunResult[] = [];
  let connectorDown: string | undefined;
  for (const [index, invoices] of batches.entries()) {
    const leftToday = COMPANY_DAILY_DOLLARS - ledger.today(company).dollars;
    const why = connectorDown ?? (leftToday <= 0 ? "the company's daily limit was used up" : undefined);
    if (why) {
      for (const invoice of invoices) settle(invoice, toPerson(invoice.invoiceNumber, why));
      continue;
    }
    const run = await runBatch({
      company,
      connector,
      invoices,
      trigger: options.trigger,
      batch: `${index + 1} of ${batches.length}`,
      limits: { ...RUN_LIMITS, dollars: Math.min(RUN_LIMITS.dollars, leftToday) },
      retry: RETRY,
      callModel: options.callModel,
      ...(options.now && { now: options.now }),
      ...(options.sleep && { sleep: options.sleep }),
      ...(options.onAttempt && { onAttempt: options.onAttempt }),
    });
    ledger.add(company, run.dollars);
    runs.push(run);
    const answered = new Map(run.lines.map((line) => [line.invoiceNumber, line]));
    for (const invoice of invoices) settle(invoice, answered.get(invoice.invoiceNumber) ?? toPerson(invoice.invoiceNumber, "its run gave no line for it"));
    // The next batches don't wait for a connector that has stopped answering: their invoices go to a person.
    if (run.stopReason === "connector_down") connectorDown = run.detail;
    options.onRun?.(run);
  }

  return { runs, lines: named.map((invoice) => lines.get(keyOf(invoice)) ?? toPerson(invoice.invoiceNumber, "it was not open any more, or could not be read")) };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { company: { type: "string" }, "no-cache": { type: "boolean", default: false } } });
  if (!values.company) throw new Error("Say which company: npm run triage -- --company karachi-foods");
  const { CLOUDFLARE_ACCOUNT_ID: accountId, WORKERS_AI_API_TOKEN: apiToken } = process.env;
  if (!accountId || !apiToken) throw new Error("CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be in the .env file at the repo root.");

  const root = join(import.meta.dirname, "..");
  const envFile = join(root, ".env");
  const identity = identityFor(values.company, existsSync(envFile) ? readFileSync(envFile, "utf8") : "");
  const { company } = identity;
  const cacheKey = values["no-cache"] ? undefined : `ap-desk-${company}`;
  console.log(`Company: ${company}\nWorker: ${identity.clientId}\nConnector: ${identity.url}\nModel: ${MODEL}\nCache key: ${cacheKey ?? "none"}\n`);
  const connector = await openConnector(identity, { retry: RETRY });
  console.log(`Tools from the connector: ${connector.tools.map((tool) => tool.name).join(", ")}\n`);
  const { runs, lines, listCutShort } = await triageCompany({
    company,
    connector,
    trigger: "a person ran npm run triage",
    callModel: workersAi({ accountId, apiToken, ...(cacheKey && { cacheKey }) }),
    ledger: new SpendLedger(join(root, ".spend")),
    onAttempt: (a) => console.log(`turn ${a.turn}, attempt ${a.attempt}: ${a.outcome}  request ${a.requestId ?? "none"}  tokens ${a.inputTokens} in (${a.cachedTokens} cached), ${a.outputTokens} out`),
    onRun: (run) => {
      const folder = join(root, "traces", run.company);
      mkdirSync(folder, { recursive: true });
      const file = join(folder, run.startedAt.replaceAll(/[:.]/g, "-"));
      writeFileSync(`${file}.json`, run.traceJson);
      writeFileSync(`${file}.md`, runRecord(run));
      console.log(`\nRun ${run.batch} ended: ${run.stopReason} (${run.detail}). $${run.dollars.toFixed(5)}, ${(run.milliseconds / 1000).toFixed(1)} s.\nTrace: ${file}.json\n`);
    },
  });
  const cutShort = listCutShort && `The connector stopped before every bill was read: ${listCutShort}. There can be more open invoices than these ${lines.length}.`;
  const all = [formatLines(lines), cutShort].filter(Boolean).join("\n\n");
  console.log(all);
  // The runs' own records don't have the invoices that no run was given, such as duplicates. This one has them all.
  const folder = join(root, "traces", company);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${new Date().toISOString().replaceAll(/[:.]/g, "-")}-job.txt`), `${all}\n`);
  if (listCutShort || runs.some((run) => run.stopReason !== "finished")) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
