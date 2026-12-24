// What my loop's free model costs at Cloudflare's list price. On the free plan we pay nothing, but the limits still count these dollars.
export const PRICES = {
  version: "2026-12-22",
  checkedOn: "2026-12-22",
  source: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
  model: "@cf/zai-org/glm-4.7-flash",
  neuronsPerMillionInputTokens: 5500,
  neuronsPerMillionOutputTokens: 36400,
  dollarsPerThousandNeurons: 0.011,
} as const;

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  // Part of inputTokens, not extra. Cloudflare lists no lower price for this model's cached tokens, so they count in full.
  cachedTokens: number;
}

export function neurons(usage: Pick<Usage, "inputTokens" | "outputTokens">): number {
  return (usage.inputTokens * PRICES.neuronsPerMillionInputTokens + usage.outputTokens * PRICES.neuronsPerMillionOutputTokens) / 1e6;
}

export function dollars(usage: Pick<Usage, "inputTokens" | "outputTokens">): number {
  return (neurons(usage) * PRICES.dollarsPerThousandNeurons) / 1000;
}
