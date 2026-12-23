import { RunBudget } from "./budget.ts";
import { whyNotMatch } from "./checks.ts";
import { MODEL } from "./config.ts";
import { ConnectorError, type Connector } from "./connector.ts";
import type { RetryPolicy, RunLimits } from "./limits.ts";
import { connectorStop, runLoop, type Attempt, type CallModel, type LoopResult } from "./loop.ts";
import { neurons, PRICES } from "./prices.ts";
import { SYSTEM_PROMPT, taskFor } from "./prompt.ts";
import { readOrderRecords, type Invoice, type OrderRecords } from "./records.ts";
import { runTool, toolDefinitions } from "./tools.ts";
import { failSpan, RunTrace, toOtlpJson } from "./trace.ts";
import { VerdictBook, type TriageLine } from "./verdicts.ts";

export interface RunOptions {
  company: string;
  connector: Connector;
  invoices: Invoice[];
  // What started the run, for the record.
  trigger: string;
  batch: string;
  limits: RunLimits;
  retry: RetryPolicy;
  callModel: CallModel;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  onAttempt?: (attempt: Attempt) => void;
}

export interface RunResult extends LoopResult {
  company: string;
  trigger: string;
  batch: string;
  startedAt: string;
  milliseconds: number;
  dollars: number;
  neurons: number;
  limits: RunLimits;
  lines: TriageLine[];
  // Called a match by the worker, sent to a person by the program.
  refusedMatches: string[];
  // The program's own calls to the connector, for its check of every match.
  programCalls: number;
  traceId: string;
  traceJson: string;
}

// One run: one batch of one company's invoices, inside one budget, with one trace.
export async function runBatch(options: RunOptions): Promise<RunResult> {
  const { company, connector, invoices, trigger, batch, limits } = options;
  const startedAt = new Date().toISOString();
  const budget = new RunBudget(limits, options.now);
  const byNumber = new Map(invoices.map((invoice) => [invoice.invoiceNumber, invoice]));
  const remainingMs = () => budget.remainingMs;
  let records: OrderRecords | undefined;
  const verdicts = new VerdictBook([...byNumber.keys()], (invoiceNumber) => {
    const invoice = byNumber.get(invoiceNumber);
    return invoice && records ? whyNotMatch(records, invoice) : "the program has no records to check it against";
  });
  const trace = new RunTrace({ "lsiw.company": company, "lsiw.trigger": trigger, "lsiw.batch": batch, "lsiw.invoices": invoices.length, "lsiw.prices.version": PRICES.version });

  // First the program's own copy of the orders and deliveries. Read before the model starts, so every verdict
  // the model reaches can still be checked if the connector goes down in the middle of the run.
  let loop: LoopResult | undefined;
  const callsBefore = connector.calls;
  const reads = trace.programReads();
  try {
    records = await readOrderRecords(connector, invoices, remainingMs);
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    failSpan(reads, `connector_${error.kind}`);
    loop = { ...connectorStop(error), answer: "", messages: [], attempts: [], toolCalls: [] };
  }
  const programCalls = connector.calls - callsBefore;
  reads.setAttribute("lsiw.tool.calls", programCalls);
  reads.end();

  loop ??= await runLoop({
    callModel: options.callModel,
    tools: toolDefinitions(connector.tools),
    runTool: (name, rawArguments) => runTool({ connector, verdicts, remainingMs }, name, rawArguments),
    system: SYSTEM_PROMPT,
    task: taskFor([...byNumber.keys()]),
    budget,
    retry: options.retry,
    trace,
    ...(options.sleep && { sleep: options.sleep }),
    ...(options.onAttempt && { onAttempt: options.onAttempt }),
  });

  const lines = verdicts.lines(loop.stopReason === "finished" ? "the worker recorded no verdict" : loop.detail);
  const spans = await trace.finish(
    { "lsiw.stop_reason": loop.stopReason, "lsiw.turns": budget.turns, "lsiw.cost.usd": budget.dollars, "lsiw.verdicts_reached": lines.filter((line) => line.reached).length, "lsiw.matches_refused": verdicts.refusedMatches.length },
    loop.stopReason === "finished" ? undefined : loop.stopReason,
  );
  return {
    ...loop,
    company,
    trigger,
    batch,
    startedAt,
    milliseconds: budget.elapsedMs,
    dollars: budget.dollars,
    neurons: loop.attempts.reduce((sum, attempt) => sum + neurons(attempt), 0),
    limits,
    lines,
    refusedMatches: verdicts.refusedMatches,
    programCalls,
    traceId: trace.traceId,
    traceJson: toOtlpJson(spans),
  };
}

const sum = (attempts: Attempt[], key: "inputTokens" | "outputTokens" | "cachedTokens") => attempts.reduce((total, attempt) => total + attempt[key], 0);

export function formatLines(lines: TriageLine[]): string {
  const width = Math.max(0, ...lines.map((line) => line.invoiceNumber.length));
  return lines.map((line) => `${line.invoiceNumber.padEnd(width)}  ${line.verdict.padEnd(14)}  ${line.reason}`.trimEnd()).join("\n");
}

// The run on one page, for a person.
export function runRecord(run: RunResult): string {
  const failed = run.attempts.filter((attempt) => attempt.failed).length;
  const tools = new Map<string, { ranOn: string; calls: number; errors: number }>();
  for (const { name, ranOn, isError } of run.toolCalls) {
    const count = tools.get(name) ?? { ranOn, calls: 0, errors: 0 };
    tools.set(name, { ranOn, calls: count.calls + 1, errors: count.errors + (isError ? 1 : 0) });
  }
  const reached = run.lines.filter((line) => line.reached).length;
  return `- **Trigger:** ${run.trigger}
- **Company:** ${run.company}, batch ${run.batch}, ${run.lines.length} invoices
- **Started:** ${run.startedAt}, took ${(run.milliseconds / 1000).toFixed(1)} seconds
- **Model:** \`${MODEL}\`
- **Stop reason:** \`${run.stopReason}\` (${run.detail})
- **Verdicts reached:** ${reached} of ${run.lines.length}${reached < run.lines.length ? "; the rest went to a person" : ""}
- **Matches the program refused:** ${run.refusedMatches.join(", ") || "none"}
- **The program's own lookups:** ${run.programCalls} calls to the connector before the model started, to check every match
- **Cost:** $${run.dollars.toFixed(5)} at list price (${Math.round(run.neurons)} neurons), limit $${run.limits.dollars.toFixed(5)}, prices checked ${PRICES.checkedOn}${failed ? `. ${failed} failed attempts are not in it, because they reported no usage` : ""}
- **Tokens:** ${sum(run.attempts, "inputTokens")} in, of which ${sum(run.attempts, "cachedTokens")} read from the cache, and ${sum(run.attempts, "outputTokens")} out
- **Trace id:** \`${run.traceId}\`

| Turn | Attempt | Request id | Outcome | Tokens in | From cache | Tokens out |
| --- | --- | --- | --- | --- | --- | --- |
${run.attempts.map((a) => `| ${a.turn} | ${a.attempt} | \`${a.requestId ?? "none"}\` | ${a.outcome} | ${a.inputTokens} | ${a.cachedTokens} | ${a.outputTokens} |`).join("\n")}

| Tool the model asked for | Ran on | Calls | Errors |
| --- | --- | --- | --- |
${[...tools].map(([name, count]) => `| \`${name}\` | ${count.ranOn} | ${count.calls} | ${count.errors} |`).join("\n")}

\`\`\`text
${formatLines(run.lines)}
\`\`\`
`;
}
