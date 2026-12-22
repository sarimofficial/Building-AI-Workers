import { RunBudget } from "./budget.ts";
import { MODEL } from "./config.ts";
import type { CompanyData, Invoice } from "./data.ts";
import type { RetryPolicy, RunLimits } from "./limits.ts";
import { whyNotMatch } from "./checks.ts";
import { runLoop, type Attempt, type CallModel, type LoopResult } from "./loop.ts";
import { neurons, PRICES } from "./prices.ts";
import { SYSTEM_PROMPT } from "./prompt.ts";
import { runTool, TOOL_DEFINITIONS } from "./tools.ts";
import { RunTrace, toOtlpJson } from "./trace.ts";
import { VerdictBook, type TriageLine } from "./verdicts.ts";

export interface RunOptions {
  data: CompanyData;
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
  traceId: string;
  traceJson: string;
}

// One run: one batch of one company's invoices, inside one budget, with one trace.
export async function runBatch(options: RunOptions): Promise<RunResult> {
  const { data, invoices, trigger, batch, limits } = options;
  const startedAt = new Date().toISOString();
  const budget = new RunBudget(limits, options.now);
  const byNumber = new Map(invoices.map((invoice) => [invoice.invoiceNumber, invoice]));
  const verdicts = new VerdictBook([...byNumber.keys()], (invoiceNumber) => {
    const invoice = byNumber.get(invoiceNumber);
    return invoice ? whyNotMatch(data, invoice) : "it is not in this run";
  });
  const state = { data: { ...data, invoices }, verdicts };
  const trace = new RunTrace({ "lsiw.company": data.company, "lsiw.trigger": trigger, "lsiw.batch": batch, "lsiw.invoices": invoices.length, "lsiw.prices.version": PRICES.version });

  const loop = await runLoop({
    callModel: options.callModel,
    tools: TOOL_DEFINITIONS,
    runTool: (name, rawArguments) => runTool(state, name, rawArguments),
    system: SYSTEM_PROMPT,
    task: "Check the open supplier invoices.",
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
    company: data.company,
    trigger,
    batch,
    startedAt,
    milliseconds: budget.elapsedMs,
    dollars: budget.dollars,
    neurons: loop.attempts.reduce((sum, attempt) => sum + neurons(attempt), 0),
    limits,
    lines,
    refusedMatches: verdicts.refusedMatches,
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
  const tools = new Map<string, { calls: number; errors: number }>();
  for (const call of run.toolCalls) {
    const count = tools.get(call.name) ?? { calls: 0, errors: 0 };
    tools.set(call.name, { calls: count.calls + 1, errors: count.errors + (call.isError ? 1 : 0) });
  }
  const reached = run.lines.filter((line) => line.reached).length;
  return `- **Trigger:** ${run.trigger}
- **Company:** ${run.company}, batch ${run.batch}, ${run.lines.length} invoices
- **Started:** ${run.startedAt}, took ${(run.milliseconds / 1000).toFixed(1)} seconds
- **Model:** \`${MODEL}\`
- **Stop reason:** \`${run.stopReason}\` (${run.detail})
- **Verdicts reached:** ${reached} of ${run.lines.length}${reached < run.lines.length ? "; the rest went to a person" : ""}
- **Matches the program refused:** ${run.refusedMatches.join(", ") || "none"}
- **Cost:** $${run.dollars.toFixed(5)} at list price (${Math.round(run.neurons)} neurons), limit $${run.limits.dollars.toFixed(5)}, prices checked ${PRICES.checkedOn}${failed ? `. ${failed} failed attempts are not in it, because they reported no usage` : ""}
- **Tokens:** ${sum(run.attempts, "inputTokens")} in, of which ${sum(run.attempts, "cachedTokens")} read from the cache, and ${sum(run.attempts, "outputTokens")} out
- **Trace id:** \`${run.traceId}\`

| Turn | Attempt | Request id | Outcome | Tokens in | From cache | Tokens out |
| --- | --- | --- | --- | --- | --- | --- |
${run.attempts.map((a) => `| ${a.turn} | ${a.attempt} | \`${a.requestId ?? "none"}\` | ${a.outcome} | ${a.inputTokens} | ${a.cachedTokens} | ${a.outputTokens} |`).join("\n")}

| Tool | Calls | Errors |
| --- | --- | --- |
${[...tools].map(([name, count]) => `| \`${name}\` | ${count.calls} | ${count.errors} |`).join("\n")}

\`\`\`text
${formatLines(run.lines)}
\`\`\`
`;
}
