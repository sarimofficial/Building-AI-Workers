import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { planBatches } from "./batches.ts";
import { MODEL } from "./config.ts";
import { COMPANIES, CompanyId, loadCompany, type CompanyData } from "./data.ts";
import { findDuplicates } from "./duplicates.ts";
import { BATCH_SIZE, COMPANY_DAILY_DOLLARS, RETRY, RUN_LIMITS } from "./limits.ts";
import type { Attempt, CallModel } from "./loop.ts";
import { workersAi } from "./model.ts";
import { formatLines, runBatch, runRecord, type RunResult } from "./run.ts";
import { SpendLedger } from "./spend.ts";
import type { TriageLine } from "./verdicts.ts";

export interface JobOptions {
  data: CompanyData;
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
}

const toPerson = (invoiceNumber: string, why: string): TriageLine => ({ invoiceNumber, verdict: "needs a person", reason: `not checked: ${why}`, reached: false });

// One job: all of a company's open invoices, split into runs, inside the company's daily limit.
export async function triageCompany(options: JobOptions): Promise<JobResult> {
  const { data, ledger } = options;
  const lines = new Map<string, TriageLine>();
  // Duplicates go to a person before any model call, so no reply of the model's can turn one into a match.
  const duplicates = findDuplicates(data.invoices);
  for (const [invoiceNumber, earlier] of duplicates) {
    lines.set(invoiceNumber, { invoiceNumber, verdict: "needs a person", reason: `duplicate of ${earlier}`, reached: true });
  }

  const toCheck = data.invoices.filter((invoice) => !duplicates.has(invoice.invoiceNumber));
  const { batches, tooManyForOneOrder } = planBatches(toCheck, BATCH_SIZE);
  for (const invoice of tooManyForOneOrder) {
    lines.set(invoice.invoiceNumber, toPerson(invoice.invoiceNumber, `more than ${BATCH_SIZE} open invoices for order ${invoice.poNumber}`));
  }

  const runs: RunResult[] = [];
  for (const [index, invoices] of batches.entries()) {
    const leftToday = COMPANY_DAILY_DOLLARS - ledger.today(data.company).dollars;
    if (leftToday <= 0) {
      for (const { invoiceNumber } of invoices) lines.set(invoiceNumber, toPerson(invoiceNumber, "the company's daily limit was used up"));
      continue;
    }
    const run = await runBatch({
      data,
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
    ledger.add(data.company, run.dollars);
    runs.push(run);
    for (const line of run.lines) lines.set(line.invoiceNumber, line);
    options.onRun?.(run);
  }

  return { runs, lines: data.invoices.map(({ invoiceNumber }) => lines.get(invoiceNumber) ?? toPerson(invoiceNumber, "it was in no batch")) };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { company: { type: "string" }, "no-cache": { type: "boolean", default: false } } });
  const company = CompanyId.safeParse(values.company);
  if (!company.success) throw new Error(`Say which company: npm run triage -- --company ${COMPANIES.join(" or ")}`);
  const { CLOUDFLARE_ACCOUNT_ID: accountId, WORKERS_AI_API_TOKEN: apiToken } = process.env;
  if (!accountId || !apiToken) throw new Error("CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be in the .env file at the repo root.");

  const root = join(import.meta.dirname, "..");
  const cacheKey = values["no-cache"] ? undefined : `ap-desk-${company.data}`;
  console.log(`Company: ${company.data}\nModel: ${MODEL}\nCache key: ${cacheKey ?? "none"}\n`);
  const { runs, lines } = await triageCompany({
    data: loadCompany(company.data),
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
  const all = formatLines(lines);
  console.log(all);
  // The runs' own records don't have the invoices that no run was given, such as duplicates. This one has them all.
  const folder = join(root, "traces", company.data);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${new Date().toISOString().replaceAll(/[:.]/g, "-")}-job.txt`), `${all}\n`);
  if (runs.some((run) => run.stopReason !== "finished")) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
