import type { ChatCompletionFunctionTool, ChatCompletionMessage, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { RunBudget } from "./budget.ts";
import { CONNECTOR_CALLS_AT_ONCE, MAX_REPLY_TOKENS, REQUEST_TIMEOUT_MS } from "./config.ts";
import { ConnectorError } from "./connector.ts";
import { ModelCallError } from "./errors.ts";
import type { RetryPolicy } from "./limits.ts";
import { inParallel } from "./parallel.ts";
import { dollars, type Usage } from "./prices.ts";
import type { ToolOutcome } from "./tools.ts";
import { failSpan, type RunTrace } from "./trace.ts";

export interface ModelRequest {
  messages: ChatCompletionMessageParam[];
  tools: ChatCompletionFunctionTool[];
  maxReplyTokens: number;
  timeoutMs: number;
}

export interface ModelReply extends Usage {
  requestId: string;
  message: ChatCompletionMessage;
  finishReason: string;
}

// Everything the loop needs from a model. The tests pass a fake one, so they call no API.
export type CallModel = (request: ModelRequest) => Promise<ModelReply>;

// Why a run ended. Every run ends with exactly one of these.
export type StopReason = "finished" | "turn_limit" | "cost_cap" | "time_limit" | "model_declined" | "connector_down" | "failed";

// One attempt at one model call. A retried call leaves several.
export interface Attempt extends Usage {
  turn: number;
  attempt: number;
  // Missing when the call failed before the service gave it one.
  requestId: string | undefined;
  // The model's own stop reason, or what went wrong.
  outcome: string;
  failed: boolean;
}

export interface LoopResult {
  stopReason: StopReason;
  // The same in words a person can read.
  detail: string;
  answer: string;
  messages: ChatCompletionMessageParam[];
  attempts: Attempt[];
  toolCalls: Pick<ToolOutcome, "name" | "inputSummary" | "isError" | "ranOn">[];
}

export interface LoopOptions {
  callModel: CallModel;
  tools: ChatCompletionFunctionTool[];
  // Throws a ConnectorError when the connector gives no answer. Every other failure is an outcome.
  runTool: (name: string, rawArguments: string) => Promise<ToolOutcome>;
  system: string;
  task: string;
  budget: RunBudget;
  retry: RetryPolicy;
  trace: RunTrace;
  // The tests pass one that doesn't really wait.
  sleep?: (milliseconds: number) => Promise<void>;
  onAttempt?: (attempt: Attempt) => void;
}

const realSleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

// The run's stop reason when the connector gave no answer.
export function connectorStop(error: ConnectorError): { stopReason: StopReason; detail: string } {
  return error.kind === "out_of_time" ? { stopReason: "time_limit", detail: error.message } : { stopReason: "connector_down", detail: error.message };
}

const LIMIT_DETAILS = {
  turn_limit: "the run used all its turns",
  cost_cap: "the run's money was used up",
  time_limit: "the run's time was used up",
} as const;

export async function runLoop(options: LoopOptions): Promise<LoopResult> {
  const { budget, retry, trace, sleep = realSleep } = options;
  // The API remembers nothing between calls. This array is the whole conversation, and this program owns it.
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: options.system },
    { role: "user", content: options.task },
  ];
  const attempts: Attempt[] = [];
  const toolCalls: LoopResult["toolCalls"] = [];
  const end = (stopReason: StopReason, detail: string, answer = ""): LoopResult => ({ stopReason, detail, answer, messages, attempts, toolCalls });
  const note = (attempt: Attempt) => {
    attempts.push(attempt);
    options.onAttempt?.(attempt);
  };

  for (;;) {
    const turn = budget.turns + 1;
    let reply: ModelReply | undefined;
    let maxReplyTokens = MAX_REPLY_TOKENS;

    for (let attempt = 1; reply === undefined; attempt++) {
      // The stops the model never adds for itself, checked before every call, retries included.
      const inputTokens = estimateTokens(messages, options.tools);
      const limit = budget.limitReached(inputTokens);
      if (limit) return end(limit, LIMIT_DETAILS[limit]);

      // A reply can't cost more than what is left, and can't take longer than what is left.
      maxReplyTokens = Math.min(MAX_REPLY_TOKENS, budget.affordableReplyTokens(inputTokens));
      const span = trace.modelCall(turn, attempt, maxReplyTokens);
      try {
        // 1. Call the model with the whole conversation. It gets a copy, so nothing outside can change ours.
        reply = await options.callModel({
          messages: [...messages],
          tools: options.tools,
          maxReplyTokens,
          timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.ceil(budget.remainingMs)),
        });
        span.setAttributes({
          "gen_ai.response.finish_reasons": [reply.finishReason],
          "gen_ai.usage.input_tokens": reply.inputTokens,
          "gen_ai.usage.output_tokens": reply.outputTokens,
          "gen_ai.usage.cache_read.input_tokens": reply.cachedTokens,
          "lsiw.request_id": reply.requestId,
          "lsiw.cost.usd": dollars(reply),
        });
        budget.addTurn(reply);
        const { requestId, inputTokens: input, outputTokens, cachedTokens, finishReason } = reply;
        note({ turn, attempt, requestId, outcome: finishReason, failed: false, inputTokens: input, outputTokens, cachedTokens });
      } catch (error) {
        const failure = error instanceof ModelCallError ? error : undefined;
        const kind = failure?.kind ?? "our_request";
        failSpan(span, kind);
        if (failure?.requestId) span.setAttribute("lsiw.request_id", failure.requestId);
        note({ turn, attempt, requestId: failure?.requestId, outcome: kind, failed: true, inputTokens: 0, outputTokens: 0, cachedTokens: 0 });

        const words = error instanceof Error ? error.message : String(error);
        if (!failure?.retryable) return end("failed", words);
        if (attempt >= retry.attempts) return end("failed", `${words} (tried ${attempt} times)`);
        const wait = retry.firstWaitMs * 2 ** (attempt - 1);
        if (wait >= budget.remainingMs) return end("time_limit", LIMIT_DETAILS.time_limit);
        await sleep(wait);
      } finally {
        span.end();
      }
    }

    // 2. Keep its reply, unchanged.
    messages.push(reply.message);

    // 3. Check why it stopped. Only "tool_calls" goes round again; every other reason ends the run.
    const calls = reply.message.tool_calls ?? [];
    if (reply.finishReason !== "tool_calls" || calls.length === 0) {
      if (reply.finishReason === "stop" && calls.length === 0) return end("finished", "the model finished", reply.message.content ?? "");
      if (reply.finishReason === "content_filter") return end("model_declined", "the model declined", reply.message.content ?? reply.message.refusal ?? "");
      if (reply.finishReason === "length") {
        return maxReplyTokens < MAX_REPLY_TOKENS
          ? end("cost_cap", "the run's money ran out in the middle of a reply")
          : end("failed", "a reply was cut off at the token limit");
      }
      return end("failed", `unexpected stop: ${reply.finishReason} with ${calls.length} tool calls`);
    }

    // 4. Run the tools. This program makes the calls, not the model: four tools run on the connector, one here.
    // When the connector stops answering, the calls that did work still count, and so does a verdict in the same reply.
    let stopped: ConnectorError | undefined;
    const outcomes = await inParallel(calls, CONNECTOR_CALLS_AT_ONCE, async (call) => {
      const name = call.type === "function" ? call.function.name : call.custom.name;
      const startTime = Date.now();
      let outcome: ToolOutcome;
      let errorType = "tool_error";
      try {
        outcome = await options.runTool(name, call.type === "function" ? call.function.arguments : call.custom.input);
      } catch (error) {
        if (!(error instanceof ConnectorError)) throw error;
        stopped ??= error;
        errorType = `connector_${error.kind}`;
        outcome = { name, ranOn: "connector", inputSummary: "", isError: true, content: JSON.stringify({ is_error: true, error: error.message }) };
      }
      const span = trace.toolCall({ ...outcome, callId: call.id, startTime });
      if (outcome.isError) failSpan(span, errorType);
      span.end();
      return outcome;
    });
    for (const [index, call] of calls.entries()) {
      const outcome = outcomes[index]!;
      toolCalls.push({ name: outcome.name, inputSummary: outcome.inputSummary, isError: outcome.isError, ranOn: outcome.ranOn });
      // 5. Return exactly one result per call, matched by the call's id.
      messages.push({ role: "tool", tool_call_id: call.id, content: outcome.content });
    }
    if (stopped) {
      const { stopReason, detail } = connectorStop(stopped);
      return end(stopReason, detail);
    }
  }
}

// A rough, high guess: this model's tokens average more than three characters of our JSON and English.
function estimateTokens(messages: ChatCompletionMessageParam[], tools: ChatCompletionFunctionTool[]): number {
  return Math.ceil((JSON.stringify(messages).length + JSON.stringify(tools).length) / 3);
}
