import OpenAI, { APIConnectionError, APIConnectionTimeoutError, APIError } from "openai";
import { baseUrl, MODEL } from "./config.ts";
import { kindOfStatus, ModelCallError } from "./errors.ts";
import type { CallModel } from "./loop.ts";

export interface WorkersAiOptions {
  accountId: string;
  apiToken: string;
  // Requests with the same key go to the same model instance, which may still hold the start of the prompt.
  // One key per company, so two companies never share one.
  cacheKey?: string;
  fetch?: typeof fetch;
}

// The only file that talks to the model's API. To change provider, change this file, config.ts and prices.ts.
export function workersAi(options: WorkersAiOptions): CallModel {
  const send = options.fetch ?? fetch;
  return async ({ messages, tools, maxReplyTokens, timeoutMs }) => {
    // The SDK drops the body of Cloudflare's errors, and with it the code that says which kind of 429 this is.
    let errorBody = "";
    const client = new OpenAI({
      apiKey: options.apiToken,
      baseURL: baseUrl(options.accountId),
      // Our own retry policy decides, so the SDK must not retry behind its back.
      maxRetries: 0,
      timeout: timeoutMs,
      ...(options.cacheKey && { defaultHeaders: { "x-session-affinity": options.cacheKey } }),
      fetch: async (url, init) => {
        const response = await send(url, init);
        if (!response.ok) errorBody = (await response.clone().text()).slice(0, 1000);
        return response;
      },
    });
    try {
      const { data, response } = await client.chat.completions
        .create({ model: MODEL, messages, tools, max_completion_tokens: maxReplyTokens, temperature: 0 })
        .withResponse();
      const requestId = response.headers.get("cf-ray") ?? data.id;
      const choice = data.choices[0];
      if (!choice) throw new ModelCallError("server_error", "The model sent back no reply.", requestId);
      return {
        requestId,
        message: choice.message,
        finishReason: choice.finish_reason,
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
        cachedTokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      };
    } catch (error) {
      if (error instanceof APIConnectionTimeoutError) throw new ModelCallError("timeout", `No reply within ${Math.round(timeoutMs / 1000)} seconds.`);
      if (error instanceof APIConnectionError) throw new ModelCallError("connection", "The connection to the model failed.");
      if (error instanceof APIError && error.status) {
        const requestId = error.headers?.get("cf-ray") ?? undefined;
        throw new ModelCallError(kindOfStatus(error.status, errorBody), `HTTP ${error.status} ${errorBody || error.message}`.slice(0, 300), requestId);
      }
      throw error;
    }
  };
}
