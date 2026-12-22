import type { RunLimits } from "./limits.ts";
import { dollars, type Usage } from "./prices.ts";

export type LimitReached = "turn_limit" | "cost_cap" | "time_limit";

// A reply shorter than this is no use, so the run stops instead of asking for one.
const SMALLEST_USEFUL_REPLY_TOKENS = 500;

export class RunBudget {
  turns = 0;
  dollars = 0;
  readonly limits: RunLimits;
  readonly #now: () => number;
  readonly #startedAt: number;

  constructor(limits: RunLimits, now: () => number = Date.now) {
    this.limits = limits;
    this.#now = now;
    this.#startedAt = now();
  }

  get elapsedMs(): number {
    return this.#now() - this.#startedAt;
  }

  get remainingMs(): number {
    return Math.max(0, this.limits.milliseconds - this.elapsedMs);
  }

  // The longest reply that still fits in the dollars left, once the input is paid for.
  affordableReplyTokens(inputTokens: number): number {
    const left = this.limits.dollars - this.dollars - dollars({ inputTokens, outputTokens: 0 });
    return Math.max(0, Math.floor(left / dollars({ inputTokens: 0, outputTokens: 1 })));
  }

  // Checked before every model call, retries included.
  limitReached(inputTokens: number): LimitReached | undefined {
    if (this.turns >= this.limits.turns) return "turn_limit";
    if (this.remainingMs <= 0) return "time_limit";
    if (this.affordableReplyTokens(inputTokens) < SMALLEST_USEFUL_REPLY_TOKENS) return "cost_cap";
    return undefined;
  }

  addTurn(usage: Usage): void {
    this.turns += 1;
    this.dollars += dollars(usage);
  }
}
