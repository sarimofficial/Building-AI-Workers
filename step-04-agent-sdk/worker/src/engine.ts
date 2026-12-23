import type { RunClock } from "./clock.ts";
import type { ConnectorError } from "./connector.ts";
import type { RetryPolicy, RunLimits } from "./limits.ts";
import type { OfferedTool, ToolOutcome } from "./tools.ts";
import type { RunTrace } from "./trace.ts";

// What a run needs from whatever goes round between the model and the tools. There are two of them:
// my own loop (loop.ts), which runs on a free model, and the Claude Agent SDK (agent.ts), which runs only on Claude.
// Both get the same tools, limits, permissions and trace, and hand back the same result.
export interface Engine {
  // For the run's record, for example "my own loop".
  name: string;
  model: string;
  run: (options: EngineOptions) => Promise<EngineResult>;
}

// Why a run ended. Every run ends with exactly one of these.
export type StopReason = "finished" | "turn_limit" | "cost_cap" | "time_limit" | "model_declined" | "connector_down" | "failed";

export interface Stop {
  stopReason: StopReason;
  // The same in words a person can read.
  detail: string;
}

export const LIMIT_REACHED = {
  turn_limit: "the run used all its turns",
  cost_cap: "the run's money was used up",
  time_limit: "the run's time was used up",
} as const;

// One attempt at one model call. A retried call leaves several.
export interface Attempt {
  turn: number;
  attempt: number;
  // Missing when the service or the SDK didn't give one, as on some failed attempts.
  requestId: string | undefined;
  // The model's own stop reason, or what went wrong.
  outcome: string;
  failed: boolean;
  // Everything the model read, what came from the cache included.
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export interface EngineResult extends Stop {
  answer: string;
  sessionId: string | undefined;
  dollars: number;
  // Where the dollars come from.
  costNote: string;
  attempts: Attempt[];
  toolCalls: Pick<ToolOutcome, "name" | "inputSummary" | "isError" | "ranOn">[];
}

export interface EngineOptions {
  // A name for the run's company, so that two companies never share a cached prompt.
  company: string;
  tools: OfferedTool[];
  // Throws a ConnectorError when the connector gives no answer. Every other failure is an outcome.
  runTool: (name: string, input: Record<string, unknown>) => Promise<ToolOutcome>;
  // Asked before every call of a tool that needs permission. The answer can take minutes, and the model is not called meanwhile.
  whyNotAllowed: (name: string, input: Record<string, unknown>) => Promise<ToolOutcome | undefined>;
  system: string;
  task: string;
  limits: RunLimits;
  clock: RunClock;
  retry: RetryPolicy;
  trace: RunTrace;
  onAttempt?: (attempt: Attempt) => void;
}

// The run's stop reason when the connector gave no answer.
export function connectorStop(error: ConnectorError): Stop {
  return { stopReason: error.kind === "out_of_time" ? "time_limit" : "connector_down", detail: error.message };
}

// The model's replies. A failed attempt is not a turn.
export const turnsOf = (attempts: Attempt[]) => attempts.filter((attempt) => !attempt.failed).length;
