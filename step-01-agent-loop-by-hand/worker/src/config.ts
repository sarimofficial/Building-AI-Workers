// The one place that says which model runs the worker. Change it here, nowhere else.
export const MODEL = "@cf/zai-org/glm-4.7-flash";

// The most tokens one reply may use, thinking included.
export const MAX_REPLY_TOKENS = 8000;

// A loop that never ends would use up the free daily allowance. Step 2 adds real cost and time limits.
export const MAX_TURNS = 20;

// Workers AI speaks the OpenAI Chat Completions format at this address.
export function baseUrl(accountId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
}
