// The learner's design call in step-02-stops-failures-and-traces/NOTES.md, as changed on 22 December 2026. Change it there first, then here.

export interface RunLimits {
  turns: number;
  dollars: number;
  milliseconds: number;
}

export const RUN_LIMITS: RunLimits = { turns: 10, dollars: 0.005, milliseconds: 5 * 60_000 };

// A big job is split into runs of at most this many invoices, each with its own RUN_LIMITS.
export const BATCH_SIZE = 15;

// All of one company's runs in a day, together. The day is UTC.
export const COMPANY_DAILY_DOLLARS = 0.15;

// How long a run waits for a person's answer to one proposal. After that nothing is proposed, and the run goes on.
export const APPROVAL_WAIT_MS = 15 * 60_000;

export interface RetryPolicy {
  // The first attempt counts.
  attempts: number;
  // The wait before the first retry. It doubles before each one after that.
  firstWaitMs: number;
}

// For the model's calls and the connector's. The SDK takes only the number of attempts for the model's, and times its own waits.
export const RETRY: RetryPolicy = { attempts: 3, firstWaitMs: 1000 };
