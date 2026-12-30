import { z } from "zod";
import { kindOfStatus, ModelCallError } from "./errors.ts";
import type { Usage } from "./prices.ts";

// The only file that talks to the model. It goes through Cloudflare's AI binding and not over the network: so the host
// needs no key for it, and the allow list needs no second host.

const ToolCall = z.object({ id: z.string().min(1), function: z.object({ name: z.string(), arguments: z.string() }) });
export type ToolCall = z.infer<typeof ToolCall>;

export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: (ToolCall & { type: "function" })[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ModelTool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown>; strict?: true };
}

export interface ModelRequest {
  model: string;
  messages: Message[];
  tools: ModelTool[];
  maxReplyTokens: number;
  timeoutMs: number;
  // Requests with the same key go to the same model instance, which may still hold the start of the prompt.
  cacheKey: string;
}
export interface ModelReply extends Usage {
  requestId: string | null;
  message: Extract<Message, { role: "assistant" }>;
  finishReason: string;
}
// Everything a session needs from a model. The tests pass a fake one, so they call no API.
export type CallModel = (request: ModelRequest) => Promise<ModelReply>;

const Reply = z.object({
  choices: z.array(z.object({ finish_reason: z.string(), message: z.object({ content: z.string().nullish(), tool_calls: z.array(ToolCall).nullish() }) })).min(1),
  // Without it there is no cost, and without a cost there is no budget: such a reply is an error.
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number(), prompt_tokens_details: z.object({ cached_tokens: z.number().nullish() }).nullish() }),
});

/** The reply in Cloudflare's own envelope or without it. Undefined: it is not in the form this host knows. */
export const readReply = (text: string) => z.union([Reply, z.object({ result: Reply }).transform(({ result }) => result)]).safeParse(parsed(text)).data;

// The part of the binding that is used here.
export interface AiBinding {
  run: (model: string, input: Record<string, unknown>, options: { returnRawResponse: true; extraHeaders: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
}

// For the evals of step 08 only: the same model, asked through a door on this computer that adds the key (evals/src/workers-ai.ts).
// So a build machine needs no sign-in of mine, and this Worker still holds no key. Any other address is refused.
export function relayed(url: string): AiBinding {
  if (new URL(url).hostname !== "127.0.0.1") throw new Error("AI_RELAY can only be on this computer.");
  return { run: (model, input, { extraHeaders, signal }) => fetch(url, { method: "POST", headers: extraHeaders, body: JSON.stringify({ model, input }), signal }) };
}

export function workersAi(ai: AiBinding): CallModel {
  return async ({ model, messages, tools, maxReplyTokens, timeoutMs, cacheKey }) => {
    const late = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await ai.run(model, { messages, tools, max_completion_tokens: maxReplyTokens, temperature: 0 }, { returnRawResponse: true, extraHeaders: { "x-session-affinity": cacheKey }, signal: late });
      text = await response.text();
    } catch (error) {
      if (late.aborted) throw new ModelCallError("timeout", `No reply within ${Math.round(timeoutMs / 1000)} seconds.`);
      throw new ModelCallError("connection", `The connection to the model failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
    }
    const requestId = response.headers.get("cf-ai-req-id") ?? response.headers.get("cf-ray");
    if (!response.ok) throw new ModelCallError(kindOfStatus(response.status, text), `HTTP ${response.status} ${text}`.slice(0, 300), requestId ?? undefined);
    const read = readReply(text);
    if (!read) throw new ModelCallError("server_error", "The model's reply is not in the form this host knows.", requestId ?? undefined);
    const { choices, usage } = read;
    const { message, finish_reason } = choices[0]!;
    const calls = message.tool_calls ?? [];
    return {
      requestId,
      message: { role: "assistant", content: message.content ?? null, ...(calls.length > 0 && { tool_calls: calls.map(({ id, function: { name, arguments: input } }) => ({ id, type: "function" as const, function: { name, arguments: input } })) }) },
      finishReason: finish_reason,
      inputTokens: usage.prompt_tokens,
      outputTokens: usage.completion_tokens,
      cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
    };
  };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// A rough, high guess: this model's tokens average more than three characters of our JSON and English.
export const estimateTokens = (messages: Message[], tools: ModelTool[]) => Math.ceil((JSON.stringify(messages).length + JSON.stringify(tools).length) / 3);
