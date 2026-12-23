// The one place that says which model runs the worker. Change it here, nowhere else.
export const MODEL = "@cf/zai-org/glm-4.7-flash";

// The most tokens one reply may use, thinking included. The run's budget can lower it for a call.
export const MAX_REPLY_TOKENS = 8000;

// The deadline for one request. Our step 1 calls took up to about a minute.
export const REQUEST_TIMEOUT_MS = 120_000;

// The deadline for one try at one connector call. They usually take a second or two.
export const CONNECTOR_TIMEOUT_MS = 20_000;

// How many connector calls may be on their way at the same moment.
export const CONNECTOR_CALLS_AT_ONCE = 5;

// Workers AI speaks the OpenAI Chat Completions format at this address.
export function baseUrl(accountId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
}
