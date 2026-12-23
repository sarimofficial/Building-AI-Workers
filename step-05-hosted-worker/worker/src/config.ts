// The one place that says which models run the worker. Change them here, nowhere else.
// My own loop runs on Cloudflare's free allowance. The Agent SDK runs only on Claude, which costs money or needs a plan.
export const FREE_MODEL = "@cf/zai-org/glm-4.7-flash";
export const CLAUDE_MODEL = "claude-haiku-5-5";
export const CLAUDE_EFFORT = "medium";

// The most tokens one reply may use, thinking included. My loop lowers it when the run has little money left. The SDK
// can't, and it checks the money only after a reply, so there this is what keeps the last reply cheap.
export const MAX_REPLY_TOKENS = 8000;

// The deadline for one request of my own loop. Our step 1 calls took up to about a minute.
export const REQUEST_TIMEOUT_MS = 120_000;

// The deadline for one try at one connector call. They usually take a second or two.
export const CONNECTOR_TIMEOUT_MS = 20_000;

// How many connector calls may be on their way at the same moment.
export const CONNECTOR_CALLS_AT_ONCE = 5;

// Workers AI speaks the OpenAI Chat Completions format at this address.
export function baseUrl(accountId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
}
