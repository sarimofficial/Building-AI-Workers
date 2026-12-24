// The parts of the host that are mine to set in code. What the learner decided is in ../policies.yaml.

// The most tokens one reply may use, thinking included. The session lowers it when it has little money left.
export const MAX_REPLY_TOKENS = 8000;
// A reply shorter than this is no use, so the session stops instead of asking for one.
export const SMALLEST_USEFUL_REPLY_TOKENS = 500;
export const MODEL_TIMEOUT_MS = 120_000;

// The deadline for one try at one connector call. They usually take a second or two.
export const CONNECTOR_TIMEOUT_MS = 20_000;
export const CONNECTOR_CALLS_AT_ONCE = 5;

// Cloudflare's free plan lets one invocation make 50 requests to outside hosts. A session therefore works in steps, each an
// alarm of its own with a fresh 50. Signing in to the connector takes about three, and a call can be tried three times.
export const CALLS_PER_STEP = 15;

// How long a session waits for the outer loop's check of its list, with the vault open. After that the list goes to the person as it is.
export const CHECK_WITHIN_MS = 5 * 60_000;

export interface RetryPolicy {
  // The first attempt counts.
  attempts: number;
  // The wait before the first retry. It doubles before each one after that.
  firstWaitMs: number;
}
export const RETRY: RetryPolicy = { attempts: 3, firstWaitMs: 1000 };
