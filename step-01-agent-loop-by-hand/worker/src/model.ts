import OpenAI from "openai";
import { baseUrl, MAX_REPLY_TOKENS, MODEL } from "./config.ts";
import type { CallModel } from "./loop.ts";

// The only file that talks to the model's API. To change provider, change this file and config.ts.
export function workersAi(accountId: string, apiToken: string): CallModel {
  const client = new OpenAI({ apiKey: apiToken, baseURL: baseUrl(accountId) });
  return async (messages, tools) => {
    const { data, response } = await client.chat.completions
      .create({ model: MODEL, messages, tools, max_completion_tokens: MAX_REPLY_TOKENS, temperature: 0 })
      .withResponse();
    const choice = data.choices[0];
    if (!choice) throw new Error("The model sent back no reply.");
    return {
      requestId: response.headers.get("cf-ray") ?? data.id,
      message: choice.message,
      finishReason: choice.finish_reason,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    };
  };
}
