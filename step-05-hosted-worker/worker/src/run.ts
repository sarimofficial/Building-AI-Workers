import { whyNotMatch, type Finding } from "./checks.ts";
import { RunClock } from "./clock.ts";
import { ConnectorError, type Connector } from "./connector.ts";
import { connectorStop, turnsOf, type Attempt, type Engine, type EngineResult } from "./engine.ts";
import type { RetryPolicy, RunLimits } from "./limits.ts";
import { SYSTEM_PROMPT, taskFor } from "./prompt.ts";
import { ProposalDesk, type AskPerson, type Decision } from "./proposals.ts";
import { readOrderRecords, type Invoice, type OrderRecords } from "./records.ts";
import { offeredTools, runTool, whyNotAllowed, type RunState } from "./tools.ts";
import { failSpan, RunTrace, toOtlpJson } from "./trace.ts";
import { VerdictBook, type TriageLine } from "./verdicts.ts";
import { visible } from "./visible.ts";

export interface RunOptions {
  company: string;
  connector: Connector;
  invoices: Invoice[];
  // What started the run, for the record.
  trigger: string;
  batch: string;
  limits: RunLimits;
  retry: RetryPolicy;
  engine: Engine;
  // Who answers a proposal, and the file that approved ones go to.
  askPerson: AskPerson;
  approvalsFile: string;
  now?: () => number;
  onAttempt?: (attempt: Attempt) => void;
}

export interface RunResult extends EngineResult {
  engine: string;
  model: string;
  company: string;
  trigger: string;
  batch: string;
  startedAt: string;
  milliseconds: number;
  limits: RunLimits;
  lines: TriageLine[];
  // What became of each payment the worker proposed.
  proposals: Decision[];
  // The program's own calls to the connector, for its check of every verdict.
  programCalls: number;
  traceId: string;
  traceJson: string;
}

// One run: one batch of one company's invoices, inside one budget, with one trace.
export async function runBatch(options: RunOptions): Promise<RunResult> {
  const { company, connector, engine, invoices, trigger, batch, limits } = options;
  const startedAt = new Date().toISOString();
  const clock = new RunClock(limits.milliseconds, options.now);
  const byNumber = new Map(invoices.map((invoice) => [invoice.invoiceNumber, invoice]));
  const remainingMs = () => clock.remainingMs;
  let records: OrderRecords | undefined;
  const findProblem = (invoice: Invoice): Finding | undefined =>
    records ? whyNotMatch(records, invoice) : { why: "the program has no records to check it against", isMismatch: false };
  const verdicts = new VerdictBook(byNumber, findProblem);
  const trace = new RunTrace({ "lsiw.company": company, "lsiw.engine": engine.name, "lsiw.trigger": trigger, "lsiw.batch": batch, "lsiw.invoices": invoices.length });

  const proposals = new ProposalDesk({
    company,
    runId: trace.traceId,
    invoices: byNumber,
    findProblem,
    verdictOf: (invoiceNumber) => verdicts.verdictOf(invoiceNumber),
    askPerson: options.askPerson,
    file: options.approvalsFile,
    clock,
    trace,
  });

  // First the program's own copy of the orders and deliveries. Read before the model starts, so every verdict
  // the model reaches can still be checked if the connector goes down in the middle of the run.
  let result: EngineResult | undefined;
  const callsBefore = connector.calls;
  const reads = trace.programReads();
  try {
    records = await readOrderRecords(connector, invoices, remainingMs);
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    failSpan(reads, `connector_${error.kind}`);
    result = { ...connectorStop(error), answer: "", sessionId: undefined, dollars: 0, costNote: "the model was never called", attempts: [], toolCalls: [] };
  }
  const programCalls = connector.calls - callsBefore;
  reads.setAttribute("lsiw.tool.calls", programCalls);
  reads.end();

  const state: RunState = { connector, verdicts, proposals, remainingMs };
  result ??= await engine.run({
    company,
    tools: offeredTools(connector.tools),
    runTool: (name, input) => runTool(state, name, input),
    whyNotAllowed: (name, input) => whyNotAllowed(state, name, input),
    system: SYSTEM_PROMPT,
    task: taskFor([...byNumber.keys()]),
    limits,
    clock,
    retry: options.retry,
    trace,
    ...(options.onAttempt && { onAttempt: options.onAttempt }),
  });

  const lines = verdicts.lines(result.stopReason === "finished" ? "the worker recorded no verdict" : result.detail);
  const spans = await trace.finish(
    {
      ...(result.sessionId && { "gen_ai.conversation.id": result.sessionId }),
      "lsiw.stop_reason": result.stopReason,
      "lsiw.turns": turnsOf(result.attempts),
      "lsiw.cost.usd": result.dollars,
      "lsiw.verdicts_reached": lines.filter((line) => line.reached).length,
      "lsiw.held_back": lines.filter((line) => line.heldBack).length,
      "lsiw.proposals_approved": proposals.decisions.filter((made) => made.outcome === "approved").length,
    },
    result.stopReason === "finished" ? undefined : result.stopReason,
  );
  return {
    ...result,
    engine: engine.name,
    model: engine.model,
    company,
    trigger,
    batch,
    startedAt,
    milliseconds: clock.elapsedMs,
    limits,
    lines,
    proposals: proposals.decisions,
    programCalls,
    traceId: trace.traceId,
    traceJson: toOtlpJson(spans),
  };
}

const sum = (attempts: Attempt[], key: "inputTokens" | "outputTokens" | "cachedTokens") => attempts.reduce((total, attempt) => total + attempt[key], 0);

export function formatLines(lines: TriageLine[]): string {
  const width = Math.max(0, ...lines.map((line) => line.invoiceNumber.length));
  return lines.map((line) => `${line.invoiceNumber.padEnd(width)}  ${line.verdict.padEnd(14)}  ${visible(line.reason)}`.trimEnd()).join("\n");
}

// The run on one page, for a person.
export function runRecord(run: RunResult): string {
  const failed = run.attempts.filter((attempt) => attempt.failed).length;
  const tools = new Map<string, { ranOn: string; calls: number; errors: number }>();
  for (const { name, ranOn, isError } of run.toolCalls) {
    const count = tools.get(name) ?? { ranOn, calls: 0, errors: 0 };
    tools.set(name, { ranOn, calls: count.calls + 1, errors: count.errors + (isError ? 1 : 0) });
  }
  const count = (outcome: Decision["outcome"]) => run.proposals.filter((made) => made.outcome === outcome).length;
  const reached = run.lines.filter((line) => line.reached).length;
  return `- **Trigger:** ${run.trigger}
- **Company:** ${run.company}, batch ${run.batch}, ${run.lines.length} invoices
- **Started:** ${run.startedAt}, took ${(run.milliseconds / 1000).toFixed(1)} seconds, the time a person took to answer not counted
- **Model:** \`${run.model}\`, on ${run.engine}
- **Session id:** \`${run.sessionId ?? "none"}\`
- **Stop reason:** \`${run.stopReason}\` (${run.detail}), after ${turnsOf(run.attempts)} of at most ${run.limits.turns} turns
- **Verdicts reached:** ${reached} of ${run.lines.length}${reached < run.lines.length ? "; the rest went to a person" : ""}
- **Held back by the acceptance check:** ${run.lines.filter((line) => line.heldBack).map((line) => line.invoiceNumber).join(", ") || "none"}
- **Proposals:** ${run.proposals.length === 0 ? "none" : `${count("approved")} approved, ${count("rejected")} rejected, ${count("nobody")} without an answer, ${count("refused")} refused by the program`}
- **The program's own lookups:** ${run.programCalls} calls to the connector before the model started, to check every verdict
- **Cost:** $${run.dollars.toFixed(5)}, ${run.costNote}. Limit $${run.limits.dollars.toFixed(5)}${failed ? `. ${failed} failed attempts are not in it, because they reported no usage` : ""}
- **Tokens:** ${sum(run.attempts, "inputTokens")} in, of which ${sum(run.attempts, "cachedTokens")} read from the cache, and ${sum(run.attempts, "outputTokens")} out
- **Trace id:** \`${run.traceId}\`

| Turn | Attempt | Request id | Outcome | Tokens in | From cache | Tokens out |
| --- | --- | --- | --- | --- | --- | --- |
${run.attempts.map((a) => `| ${a.turn} | ${a.attempt} | \`${a.requestId ?? "none"}\` | ${a.outcome} | ${a.inputTokens} | ${a.cachedTokens} | ${a.outputTokens} |`).join("\n")}

| Tool the model asked for | Ran on | Calls | Errors |
| --- | --- | --- | --- |
${[...tools].map(([name, count]) => `| \`${name}\` | ${count.ranOn} | ${count.calls} | ${count.errors} |`).join("\n")}

| Proposal | What became of it | Why |
| --- | --- | --- |
${run.proposals.map((made) => `| ${made.invoiceNumber} | ${made.outcome} | ${made.why} |`).join("\n") || "| none | | |"}

\`\`\`text
${formatLines(run.lines)}
\`\`\`
`;
}
