import { randomUUID } from "node:crypto";
import type { ChatCompletionFunctionTool, ChatCompletionMessage, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { z } from "zod";
import { RunBudget } from "./budget.ts";
import { CONNECTOR_CALLS_AT_ONCE, FREE_MODEL, MAX_REPLY_TOKENS, REQUEST_TIMEOUT_MS } from "./config.ts";
import { ConnectorError } from "./connector.ts";
import { connectorStop, LIMIT_REACHED, type Attempt, type Engine, type EngineOptions, type EngineResult, type StopReason } from "./engine.ts";
import { ModelCallError } from "./errors.ts";
import { inParallel } from "./parallel.ts";
import { dollars, neurons, PRICES, type Usage } from "./prices.ts";
import { badInput, type OfferedTool, type ToolOutcome } from "./tools.ts";
import { failSpan } from "./trace.ts";

// My own loop, from steps 1 to 3. It does by hand what the Agent SDK does in agent.ts, on a model that costs nothing.

export interface ModelRequest {
  messages: ChatCompletionMessageParam[];
  tools: ChatCompletionFunctionTool[];
  maxReplyTokens: number;
  timeoutMs: number;
  // Requests with the same key go to the same model instance, which may still hold the start of the prompt.
  cacheKey: string;
}

export interface ModelReply extends Usage {
  requestId: string;
  message: ChatCompletionMessage;
  finishReason: string;
}

// Everything the loop needs from a model. The tests pass a fake one, so they call no API.
export type CallModel = (request: ModelRequest) => Promise<ModelReply>;

const realSleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

// The tests pass a sleep that doesn't really wait.
export function ownLoop(callModel: CallModel, sleep: (milliseconds: number) => Promise<void> = realSleep): Engine {
  return { name: "my own loop", model: FREE_MODEL, run: (options) => runLoop(callModel, sleep, options) };
}

async function runLoop(callModel: CallModel, sleep: (milliseconds: number) => Promise<void>, options: EngineOptions): Promise<EngineResult> {
  const { clock, retry, trace } = options;
  const budget = new RunBudget(options.limits, clock);
  const tools = options.tools.map(asFunction);
  const needPermission = new Set(options.tools.filter((tool) => tool.needsPermission).map((tool) => tool.name));
  // The API remembers nothing between calls. This array is the whole conversation, and this program owns it.
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: options.system },
    { role: "user", content: options.task },
  ];
  const attempts: Attempt[] = [];
  const toolCalls: EngineResult["toolCalls"] = [];
  // The API has no sessions, so the conversation gets a number here.
  const sessionId = randomUUID();
  const end = (stopReason: StopReason, detail: string, answer = ""): EngineResult => {
    const used = Math.round(attempts.reduce((sum, attempt) => sum + neurons(attempt), 0));
    return { stopReason, detail, answer, sessionId, dollars: budget.dollars, costNote: `at list price (${used} neurons, prices checked ${PRICES.checkedOn}); on the free allowance nothing is paid`, attempts, toolCalls };
  };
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
      const inputTokens = estimateTokens(messages, tools);
      const limit = budget.limitReached(inputTokens);
      if (limit) return end(limit, LIMIT_REACHED[limit]);

      // A reply can't cost more than what is left, and can't take longer than what is left.
      maxReplyTokens = Math.min(MAX_REPLY_TOKENS, budget.affordableReplyTokens(inputTokens));
      const span = trace.modelCall({ provider: "cloudflare.workers_ai", model: FREE_MODEL, maxReplyTokens, turn, attempt });
      try {
        // 1. Call the model with the whole conversation. It gets a copy, so nothing outside can change ours.
        reply = await callModel({
          messages: [...messages],
          tools,
          maxReplyTokens,
          timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.ceil(clock.remainingMs)),
          cacheKey: `ap-desk-${options.company}`,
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
        if (wait >= clock.remainingMs) return end("time_limit", LIMIT_REACHED.time_limit);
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
      if (reply.finishReason === "content_filter") return end("model_declined", "the model declined");
      if (reply.finishReason === "length") {
        return maxReplyTokens < MAX_REPLY_TOKENS
          ? end("cost_cap", "the run's money ran out in the middle of a reply")
          : end("failed", "a reply was cut off at the token limit");
      }
      return end("failed", `unexpected stop: ${reply.finishReason} with ${calls.length} tool calls`);
    }

    // 4. Run the tools. This program makes the calls, not the model: four tools run on the connector, the others here.
    // When the connector stops answering, the calls that did work still count, and so does a verdict in the same reply.
    let stopped: ConnectorError | undefined;
    const outcomes = await inParallel(calls, CONNECTOR_CALLS_AT_ONCE, async (call) => {
      const [name, rawInput] = call.type === "function" ? [call.function.name, call.function.arguments] : [call.custom.name, call.custom.input];
      const startTime = Date.now();
      let outcome: ToolOutcome;
      let errorType = "tool_error";
      try {
        const input = readArguments(rawInput);
        if (!input) outcome = badInput(name, "The arguments must be one JSON object.");
        // The pause: nothing goes back to the model until the permission check, and the person behind it, have answered.
        else outcome = (needPermission.has(name) ? await options.whyNotAllowed(name, input) : undefined) ?? (await options.runTool(name, input));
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
      const { name, inputSummary, isError, ranOn, content } = outcomes[index]!;
      toolCalls.push({ name, inputSummary, isError, ranOn });
      // 5. Return exactly one result per call, matched by the call's id.
      messages.push({ role: "tool", tool_call_id: call.id, content });
    }
    if (stopped) {
      const { stopReason, detail } = connectorStop(stopped);
      return end(stopReason, detail);
    }
  }
}

function asFunction({ name, description, parameters, onlyReads }: OfferedTool): ChatCompletionFunctionTool {
  // The connector gives its own tools' schemas, and they are not written for strict mode. Ours are.
  return { type: "function", function: { name, description, parameters, ...(!onlyReads && { strict: true }) } };
}

function readArguments(raw: string): Record<string, unknown> | undefined {
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(raw || "{}"));
  } catch {
    return undefined;
  }
}

// A rough, high guess: this model's tokens average more than three characters of our JSON and English.
function estimateTokens(messages: ChatCompletionMessageParam[], tools: ChatCompletionFunctionTool[]): number {
  return Math.ceil((JSON.stringify(messages).length + JSON.stringify(tools).length) / 3);
}
