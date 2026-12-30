// The parts of the host that are mine to set in code. What the learner decided is in ../policies.yaml.

// The most tokens one reply may use, thinking included. The session lowers it when it has little money left.
export const MAX_REPLY_TOKENS = 8000;
// A reply shorter than this is no use, so the session stops instead of asking for one.
export const SMALLEST_USEFUL_REPLY_TOKENS = 500;
// The whole list for 15 bills is about 4,500 tokens, and on a slow day this model writes only 26 in a second. A call that is
// given up counts as the most it can have cost, so it gets the time it needs. The session's own clock can still end it earlier.
export const MODEL_TIMEOUT_MS = 240_000;

// What a session still needs after its last list, to propose the matches (session.ts, #canListAgain).
export const AFTER_THE_LIST_MS = 30_000;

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

// Everything that fits into this model at once: what it reads, and its reply.
export const WINDOW_TOKENS = 131_072;
