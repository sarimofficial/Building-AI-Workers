import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Span } from "@opentelemetry/api";
import { query, type Options, type SDKMessage, type SDKResultMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_EFFORT, CLAUDE_MODEL, CONNECTOR_CALLS_AT_ONCE, MAX_REPLY_TOKENS } from "./config.ts";
import { ConnectorError } from "./connector.ts";
import { connectorStop, LIMIT_REACHED, type Attempt, type Engine, type EngineOptions, type EngineResult, type Stop } from "./engine.ts";
import type { RetryPolicy } from "./limits.ts";
import { deskServer, onSdk, SERVER, shortName, type ToolOutcome } from "./tools.ts";
import { failSpan, type RunTrace } from "./trace.ts";

// The only file that uses the Claude Agent SDK. The SDK runs the loop; this file sets its limits,
// turns off everything this worker doesn't need, and writes down what happened.

// How the SDK's process reaches Claude, as environment variables: a plan's token, or a pretend model in the tests.
export type ModelAccess = Readonly<Record<string, string>>;

export function agentSdk(access: ModelAccess): Engine {
  return { name: "the Claude Agent SDK", model: CLAUDE_MODEL, run: (options) => runAgent(access, options) };
}

const OUT_OF_TIME: Stop = { stopReason: "time_limit", detail: LIMIT_REACHED.time_limit };

// The SDK's process gets these from my computer and nothing else. My other variables can hold keys, and an
// ANTHROPIC_API_KEY among them would win over the plan's token, so every run would then cost money.
const FROM_MY_COMPUTER = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "COMSPEC", "TEMP", "TMP", "TMPDIR"]);

export function sdkEnvironment(access: ModelAccess, configFolder: string, retry: RetryPolicy): Record<string, string> {
  const mine = Object.entries(process.env).filter((entry): entry is [string, string] => FROM_MY_COMPUTER.has(entry[0].toUpperCase()) && entry[1] !== undefined);
  return {
    ...Object.fromEntries(mine),
    // An empty folder in place of my own ~/.claude, so nothing of mine is read or changed.
    CLAUDE_CONFIG_DIR: configFolder,
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(MAX_REPLY_TOKENS),
    // The SDK counts the tries after the first one.
    CLAUDE_CODE_MAX_RETRIES: String(retry.attempts - 1),
    CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY: String(CONNECTOR_CALLS_AT_ONCE),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // The model sees its few tools at once, instead of having to search for them.
    ENABLE_TOOL_SEARCH: "false",
    ...access,
  };
}

async function runAgent(access: ModelAccess, options: EngineOptions): Promise<EngineResult> {
  const { clock, limits, trace } = options;
  const log = new RunLog(trace, options.onAttempt);
  // Set by the first thing that has to end the run before the model does.
  let ending: Stop | undefined;
  let crash: { error: unknown } | undefined;

  const server = deskServer(options.tools, async (name, input, callId) => {
    const startTime = Date.now();
    let outcome: ToolOutcome;
    let errorType = "tool_error";
    try {
      outcome = await options.runTool(name, input);
    } catch (error) {
      if (error instanceof ConnectorError) {
        ending ??= connectorStop(error);
        errorType = `connector_${error.kind}`;
      } else {
        // A fault in this program. The SDK would show it to the model and go on, so it is kept and thrown below.
        crash ??= { error };
        ending ??= { stopReason: "failed", detail: "this program had an error" };
      }
      outcome = { name, ranOn: "connector", inputSummary: "", isError: true, content: JSON.stringify({ is_error: true, error: "This run is ending." }) };
    }
    log.toolRan(outcome, callId, startTime, errorType);
    return outcome;
  });

  // Nothing of mine is in these two folders, and they are deleted after the run.
  const folder = await mkdtemp(join(tmpdir(), "ap-desk-"));
  const [workFolder, configFolder] = [join(folder, "work"), join(folder, "config")];
  await Promise.all([mkdir(workFolder), mkdir(configFolder)]);

  const sdkOptions: Options = {
    model: CLAUDE_MODEL,
    effort: CLAUDE_EFFORT,
    systemPrompt: options.system,
    // None of the SDK's own tools: no shell, no files, no web.
    tools: [],
    mcpServers: { [SERVER]: { type: "sdk", name: SERVER, instance: server } },
    strictMcpConfig: true,
    settingSources: [],
    permissionMode: "default",
    // These run without asking. Any other tool goes to canUseTool, and a tool in this list never does. The SDK warns
    // about that on every run; it is what this worker wants, so package.json switches that one warning off.
    allowedTools: options.tools.filter((tool) => !tool.needsPermission).map((tool) => onSdk(tool.name)),
    // The pause: the SDK doesn't call the model again until this has answered, however long that takes.
    canUseTool: async (sdkName, input, { toolUseID }) => {
      const startTime = Date.now();
      const refusal = await options.whyNotAllowed(shortName(sdkName) ?? sdkName, input);
      if (!refusal) return { behavior: "allow", updatedInput: input };
      log.toolRan(refusal, toolUseID, startTime, "refused");
      return { behavior: "deny", message: refusal.content };
    },
    maxTurns: limits.turns,
    maxBudgetUsd: limits.dollars,
    persistSession: false,
    includePartialMessages: true,
    cwd: workFolder,
    env: sdkEnvironment(access, configFolder, options.retry),
    hooks: {
      // After all the tools of one reply and before the next model call. The verdicts of that reply are safe by then.
      PostToolBatch: [
        {
          hooks: [
            async () => {
              if (clock.remainingMs <= 0) ending ??= OUT_OF_TIME;
              return ending ? { continue: false, stopReason: ending.detail } : {};
            },
          ],
        },
      ],
    },
  };

  // The input stays open until the run has ended, because interrupt() and the answers of my tools travel on it.
  let closeInput = () => {};
  const ended = new Promise<void>((resolve) => (closeInput = resolve));
  async function* input(): AsyncGenerator<SDKUserMessage> {
    yield { type: "user", message: { role: "user", content: options.task }, parent_tool_use_id: null };
    await ended;
  }

  let result: SDKResultMessage | undefined;
  let failure: string | undefined;
  const session = query({ prompt: input(), options: sdkOptions });
  let interrupted = false;
  // The SDK has no time limit of its own. interrupt() stops it at once and still reports the cost. abort() goes on for seconds.
  const watch = setInterval(() => {
    if (interrupted || clock.remainingMs > 0) return;
    interrupted = true;
    ending ??= OUT_OF_TIME;
    session.interrupt().catch(() => {});
    setTimeout(() => session.close(), 10_000).unref();
  }, 200);
  try {
    for await (const message of session) {
      log.read(message);
      if (message.type === "result") {
        result = message;
        break;
      }
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    clearInterval(watch);
    closeInput();
    session.close();
    log.close();
    // The SDK's process can hold its files for a moment after it was told to go.
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
  if (crash) throw crash.error;

  // A run that ended without saying what it cost counts as having cost all it was allowed to.
  const costKnown = result !== undefined && (result.total_cost_usd > 0 || log.replies === 0);
  return {
    ...whyStopped(result, ending, failure),
    answer: result?.subtype === "success" && completed(result) ? result.result : "",
    sessionId: log.sessionId,
    dollars: costKnown ? result!.total_cost_usd : limits.dollars,
    costNote: costKnown ? "the SDK's estimate at list price, not a bill" : "the most this run could cost, because the SDK reported nothing",
    attempts: log.attempts,
    toolCalls: log.toolCalls,
  };
}

const completed = (result: SDKResultMessage | undefined) => result?.subtype === "success" && result.stop_reason === "end_turn" && !result.is_error;

// The SDK's result types in this worker's own words.
function whyStopped(result: SDKResultMessage | undefined, ending: Stop | undefined, failure: string | undefined): Stop {
  if (completed(result)) return { stopReason: "finished", detail: "the model finished" };
  if (ending) return ending;
  if (!result) return { stopReason: "failed", detail: `the SDK ended without a result: ${failure ?? "no reason given"}`.slice(0, 300) };
  if (result.subtype === "error_max_turns") return { stopReason: "turn_limit", detail: LIMIT_REACHED.turn_limit };
  if (result.subtype === "error_max_budget_usd") return { stopReason: "cost_cap", detail: LIMIT_REACHED.cost_cap };
  if (result.stop_reason === "refusal") return { stopReason: "model_declined", detail: "the model declined" };
  // The SDK's words for its own errors. A model's words never go into a stop reason.
  const words = result.subtype !== "success" ? result.errors.join("; ") : result.is_error ? result.result : "";
  return { stopReason: "failed", detail: (words || `unexpected stop: ${result.stop_reason ?? result.subtype}`).slice(0, 300) };
}

// Reads the SDK's messages as they pass, and keeps what the trace and the run's record need. Never the words in them.
class RunLog {
  readonly attempts: Attempt[] = [];
  readonly toolCalls: EngineResult["toolCalls"] = [];
  sessionId: string | undefined;
  replies = 0;
  readonly #trace: RunTrace;
  readonly #onAttempt: ((attempt: Attempt) => void) | undefined;
  readonly #ran = new Set<string>();
  readonly #asked = new Map<string, string>();
  #attempt = 1;
  #requestedAt = Date.now();
  // True from a request until its reply starts or it has failed.
  #waiting = false;
  #reply: (Attempt & { span: Span }) | undefined;

  constructor(trace: RunTrace, onAttempt?: (attempt: Attempt) => void) {
    this.#trace = trace;
    this.#onAttempt = onAttempt;
  }

  read(message: SDKMessage): void {
    if (message.type === "system" && message.subtype === "init") {
      this.sessionId = message.session_id;
    } else if (message.type === "system" && message.subtype === "status") {
      if (message.status !== "requesting") return;
      this.#requestedAt = Date.now();
      this.#waiting = true;
    } else if (message.type === "system" && message.subtype === "api_retry") {
      this.#failedAttempt(message.error, undefined);
      this.#attempt++;
      this.#requestedAt = Date.now() + message.retry_delay_ms;
      this.#waiting = true;
    } else if (message.type === "stream_event") {
      const { event } = message;
      if (event.type === "message_start") this.#startReply(event.message.usage);
      if (event.type === "message_delta" && this.#reply) {
        this.#reply.outputTokens = event.usage.output_tokens;
        this.#reply.outcome = event.delta.stop_reason ?? "unknown";
      }
      if (event.type === "message_stop") this.#endReply(false);
    } else if (message.type === "assistant") {
      // The SDK also writes an error message of its own after a reply it did get. That is no further attempt.
      if (message.error && this.#waiting) this.#failedAttempt(message.error, message.request_id);
      if (this.#reply && message.request_id) this.#reply.requestId = message.request_id;
      for (const block of message.message.content) if (block.type === "tool_use") this.#asked.set(block.id, block.name);
    } else if (message.type === "user" && Array.isArray(message.message.content)) {
      for (const block of message.message.content) if (block.type === "tool_result" && block.is_error) this.#toolRefused(block.tool_use_id);
    }
  }

  toolRan(outcome: ToolOutcome, callId: string, startTime: number, errorType: string): void {
    this.#ran.add(callId);
    const { name, inputSummary, isError, ranOn } = outcome;
    this.toolCalls.push({ name, inputSummary, isError, ranOn });
    const span = this.#trace.toolCall({ name, inputSummary, ranOn, callId, startTime });
    if (isError) failSpan(span, errorType);
    span.end();
  }

  // The run can end in the middle of a reply.
  close(): void {
    if (this.#reply) this.#endReply(true);
  }

  // A call that never reached this program: there is no such tool, its input didn't fit, or it wasn't allowed.
  #toolRefused(callId: string): void {
    const asked = this.#asked.get(callId);
    if (asked === undefined || this.#ran.has(callId)) return;
    // The model wrote the name, so a trace shows it only when it is one of ours.
    this.toolRan({ name: shortName(asked) ?? "unknown_tool", inputSummary: "refused", isError: true, ranOn: "worker", content: "" }, callId, Date.now(), "refused");
  }

  #startReply(usage: { input_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): void {
    const cachedTokens = usage.cache_read_input_tokens ?? 0;
    this.#waiting = false;
    this.#reply = {
      turn: this.replies + 1,
      attempt: this.#attempt,
      requestId: undefined,
      outcome: "cut off",
      failed: false,
      inputTokens: usage.input_tokens + cachedTokens + (usage.cache_creation_input_tokens ?? 0),
      outputTokens: 0,
      cachedTokens,
      span: this.#startSpan(),
    };
  }

  #endReply(failed: boolean): void {
    if (!this.#reply) return;
    const { span, ...attempt } = this.#reply;
    this.#reply = undefined;
    span.setAttributes({
      "gen_ai.response.finish_reasons": [attempt.outcome],
      "gen_ai.usage.input_tokens": attempt.inputTokens,
      "gen_ai.usage.output_tokens": attempt.outputTokens,
      "gen_ai.usage.cache_read.input_tokens": attempt.cachedTokens,
      ...(attempt.requestId && { "lsiw.request_id": attempt.requestId }),
    });
    if (failed) failSpan(span, "cut_off");
    span.end();
    this.replies++;
    this.#attempt = 1;
    this.#note({ ...attempt, failed });
  }

  #failedAttempt(kind: string, requestId: string | undefined): void {
    this.#waiting = false;
    const span = this.#startSpan();
    failSpan(span, kind);
    if (requestId) span.setAttribute("lsiw.request_id", requestId);
    span.end();
    this.#note({ turn: this.replies + 1, attempt: this.#attempt, requestId, outcome: kind, failed: true, inputTokens: 0, outputTokens: 0, cachedTokens: 0 });
  }

  #startSpan(): Span {
    return this.#trace.modelCall({ provider: "anthropic", model: CLAUDE_MODEL, maxReplyTokens: MAX_REPLY_TOKENS, turn: this.replies + 1, attempt: this.#attempt, startTime: this.#requestedAt });
  }

  #note(attempt: Attempt): void {
    this.attempts.push(attempt);
    this.#onAttempt?.(attempt);
  }
}
