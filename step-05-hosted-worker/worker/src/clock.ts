// How long a run has been going. It stands still while the run waits for a person, because their time is not the worker's.
export class RunClock {
  readonly #limitMs: number;
  readonly #now: () => number;
  readonly #startedAt: number;
  #waitedMs = 0;
  #waitingSince: number | undefined;
  #waiting = 0;

  constructor(limitMs: number, now: () => number = Date.now) {
    this.#limitMs = limitMs;
    this.#now = now;
    this.#startedAt = now();
  }

  get elapsedMs(): number {
    const waitingNow = this.#waitingSince === undefined ? 0 : this.#now() - this.#waitingSince;
    return this.#now() - this.#startedAt - this.#waitedMs - waitingNow;
  }

  get remainingMs(): number {
    return Math.max(0, this.#limitMs - this.elapsedMs);
  }

  // Two waits at the same time count once.
  async whileWaiting<T>(wait: () => Promise<T>): Promise<T> {
    if (this.#waiting++ === 0) this.#waitingSince = this.#now();
    try {
      return await wait();
    } finally {
      if (--this.#waiting === 0) {
        this.#waitedMs += this.#now() - this.#waitingSince!;
        this.#waitingSince = undefined;
      }
    }
  }
}
