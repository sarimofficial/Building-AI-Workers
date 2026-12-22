// The one place that says which model runs the worker. Change it here, nowhere else.
export const MODEL = "@cf/zai-org/glm-4.7-flash";

// Workers AI speaks the OpenAI Chat Completions format at this address.
export function baseUrl(accountId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
}
