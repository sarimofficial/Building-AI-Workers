import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { handOver, type HandOver } from "./acceptance.ts";
import { agentSdk } from "./agent.ts";
import { askOnCommandLine } from "./ask.ts";
import { planBatches } from "./batches.ts";
import { openConnector, type Connector } from "./connector.ts";
import { findDuplicates } from "./duplicates.ts";
import type { Attempt, Engine } from "./engine.ts";
import { identityFor } from "./identity.ts";
import { BATCH_SIZE, COMPANY_DAILY_DOLLARS, RETRY, RUN_LIMITS } from "./limits.ts";
import { ownLoop } from "./loop.ts";
import { workersAi } from "./model.ts";
import type { AskPerson } from "./proposals.ts";
import { readOpenInvoices, type InvoiceName } from "./records.ts";
import { formatLines, runBatch, runRecord, type RunResult } from "./run.ts";
import { SpendLedger } from "./spend.ts";
import type { TriageLine } from "./verdicts.ts";

export interface JobOptions {
  company: string;
  connector: Connector;
  trigger: string;
  engine: Engine;
  ledger: SpendLedger;
  askPerson: AskPerson;
  approvalsFile: string;
  now?: () => number;
  onAttempt?: (attempt: Attempt) => void;
  onRun?: (run: RunResult) => void;
}

// One line for every open invoice, whatever happened.
export interface JobResult extends HandOver {
  runs: RunResult[];
  // Set when the connector stopped before it had named every open invoice, so there can be more than `lines` shows.
  listCutShort?: string;
}

// No verdict on this one: a person has to start from the bill itself.
const toPerson = (invoiceNumber: string, why: string): TriageLine => ({ invoiceNumber, verdict: "needs a person", reason: `not checked: ${why}`, reached: false, heldBack: true });
// The program itself knows why this one is for a person.
const settledByProgram = (invoiceNumber: string, reason: string): TriageLine => ({ invoiceNumber, verdict: "needs a person", reason, reached: true, heldBack: false });

// Two suppliers can write the same number, and one supplier can use it again next year.
const keyOf = ({ invoiceNumber, supplierId, invoiceDate }: InvoiceName) => JSON.stringify([supplierId, invoiceNumber, invoiceDate.slice(0, 4)]);

// One job: all of a company's open invoices, split into runs, inside the company's daily limit.
export async function triageCompany(options: JobOptions): Promise<JobResult> {
  const { company, connector, ledger } = options;
  const { named, invoices: open, failure } = await readOpenInvoices(connector);
  // The duplicate check needs every bill, so with some of them missing no bill can be called a match.
  if (failure) return { runs: [], ...handOver(named, keyOf, named.map((invoice) => [keyOf(invoice), toPerson(invoice.invoiceNumber, failure.message)])), listCutShort: failure.message };

  const triage: [key: string, line: TriageLine][] = [];
  const settle = (invoice: InvoiceName, line: TriageLine) => triage.push([keyOf(invoice), line]);
  // Duplicates go to a person before any model call, so no reply of the model's can turn one into a match.
  const duplicates = findDuplicates(open);
  const sameNumber = Map.groupBy(open, ({ invoiceNumber }) => invoiceNumber);
  const toCheck = open.filter((invoice) => {
    const { invoiceNumber } = invoice;
    const earlier = duplicates.get(invoiceNumber);
    if ((sameNumber.get(invoiceNumber)?.length ?? 0) > 1) {
      // The model names an invoice by its number, so with two of them nobody could tell which one a verdict is for.
      settle(invoice, settledByProgram(invoiceNumber, `another open invoice has the same number. This one is from supplier ${invoice.supplierId}, ${invoice.invoiceDate}`));
    } else if (earlier !== undefined) {
      settle(invoice, settledByProgram(invoiceNumber, `duplicate of ${earlier}`));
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
      engine: options.engine,
      askPerson: options.askPerson,
      approvalsFile: options.approvalsFile,
      ...(options.now && { now: options.now }),
      ...(options.onAttempt && { onAttempt: options.onAttempt }),
    });
    ledger.add(company, run.dollars);
    runs.push(run);
    // Every line as the run gave it: a bill that is missing or there twice is for the last check to find.
    const inBatch = new Map(invoices.map((invoice) => [invoice.invoiceNumber, invoice]));
    for (const line of run.lines) {
      const invoice = inBatch.get(line.invoiceNumber);
      if (invoice) settle(invoice, line);
    }
    // The next batches don't wait for a connector that has stopped answering: their invoices go to a person.
    if (run.stopReason === "connector_down") connectorDown = run.detail;
    options.onRun?.(run);
  }

  const read = new Set(open.map(keyOf));
  for (const invoice of named) if (!read.has(keyOf(invoice))) settle(invoice, toPerson(invoice.invoiceNumber, "it was not open any more, or could not be read"));
  return { runs, ...handOver(named, keyOf, triage) };
}

// The answer a person reads, what was held back at the top.
export function formatJob({ lines, warning, listCutShort }: JobResult): string {
  const heldBack = lines.filter((line) => line.heldBack);
  const part = (title: string, of: TriageLine[]) => (of.length > 0 ? `${title}\n${formatLines(of)}` : undefined);
  return [
    `Acceptance check: ${lines.length} open bills, each listed once. ${lines.length - heldBack.length} passed, ${heldBack.length} held back.`,
    warning && `WARNING: ${warning}`,
    part("HELD BACK. Look at these first: the worker's verdict on them is not used.", heldBack),
    part("PASSED THE CHECK", lines.slice(heldBack.length)),
    listCutShort && `The connector stopped before every bill was read: ${listCutShort}. There can be more open invoices than these ${lines.length}.`,
  ].filter(Boolean).join("\n\n");
}

// My own loop on the free model, unless the command asks for the Agent SDK. That one needs Claude, so it is never a default.
function chooseEngine(name: string | undefined): Engine {
  const { CLOUDFLARE_ACCOUNT_ID: accountId, WORKERS_AI_API_TOKEN: apiToken, CLAUDE_CODE_OAUTH_TOKEN } = process.env;
  if (name === "sdk") {
    // Only this token goes to the SDK, never an ANTHROPIC_API_KEY that lies beside it: a key costs money.
    if (!CLAUDE_CODE_OAUTH_TOKEN) throw new Error("The Agent SDK needs CLAUDE_CODE_OAUTH_TOKEN in the .env file at the repo root: the token of a Claude plan you may use, from the command claude setup-token.");
    return agentSdk({ CLAUDE_CODE_OAUTH_TOKEN });
  }
  if (name !== undefined && name !== "own") throw new Error("--engine is own (my loop, on the free model) or sdk (the Claude Agent SDK).");
  if (!accountId || !apiToken) throw new Error("CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be in the .env file at the repo root.");
  return ownLoop(workersAi({ accountId, apiToken }));
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { company: { type: "string" }, engine: { type: "string" } } });
  if (!values.company) throw new Error("Say which company: npm run triage -- --company karachi-foods");
  const engine = chooseEngine(values.engine);

  const root = join(import.meta.dirname, "..");
  const envFile = join(root, ".env");
  const identity = identityFor(values.company, existsSync(envFile) ? readFileSync(envFile, "utf8") : "");
  const { company } = identity;
  console.log(`Company: ${company}\nWorker: ${identity.clientId}\nConnector: ${identity.url}\nModel: ${engine.model}, on ${engine.name}\n`);
  const connector = await openConnector(identity, { retry: RETRY });
  console.log(`Tools from the connector: ${connector.tools.map((tool) => tool.name).join(", ")}\n`);
  const job = await triageCompany({
    company,
    connector,
    trigger: "a person ran npm run triage",
    engine,
    ledger: new SpendLedger(join(root, ".spend")),
    askPerson: askOnCommandLine(),
    approvalsFile: join(root, "approvals.csv"),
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
  const all = formatJob(job);
  console.log(all);
  // The runs' own records don't have the invoices that no run was given, such as duplicates. This one has them all.
  const folder = join(root, "traces", company);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${new Date().toISOString().replaceAll(/[:.]/g, "-")}-job.txt`), `${all}\n`);
  if (job.listCutShort || job.warning || job.runs.some((run) => run.stopReason !== "finished")) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
