import { DurableObject } from "cloudflare:workers";
import { random, type Who } from "./connector.ts";
import type { Answer } from "./host.ts";

// One signed-in browser. The browser itself has only a random number in a cookie; everything else is here.
//
// What is never here: the permission a person lends to a run. That one goes from the sign-in server straight into their
// vault, in one request (src/index.ts). The one token kept here lists the person's own runs, opens no bill, and ends
// after 15 minutes.

export const VISIT_HOURS = 8;
const TRIP_MINUTES = 10;
const MOST_TRIPS = 5;

/** What the person wanted when they were sent to the sign-in server, so that it can be done when they come back. */
// `job`: a month-end job, and how often somebody had taken it when the person looked. The batch then comes from the job.
export type Errand = { kind: "open"; path: string } | { kind: "start"; batch: number; key: string; job?: { id: string; holder: number } } | { kind: "standing" } | { kind: "answer"; run: string; answers: Answer[] };
/** One trip to the sign-in server. `who`: to know who is there. `lend`: to get the permission for a run. */
export interface Trip {
  purpose: "who" | "lend";
  verifier: string;
  quiet: boolean;
  errand: Errand;
  until: number;
}
export interface SignedIn {
  who: Who;
  token: string;
  tokenUntil: number;
  // Every form carries it. Another website can make this browser send a form, but can't know this.
  formToken: string;
}

export class Visit extends DurableObject<Env> {
  read(): SignedIn | null {
    return this.ctx.storage.kv.get<SignedIn>("signedIn") ?? null;
  }

  /** Remembers a trip and gives the random number that must come back with the browser. */
  async leave(trip: Omit<Trip, "until">): Promise<string> {
    const now = Date.now();
    const trips = Object.entries(this.#trips).filter(([, one]) => one.until > now);
    const state = random();
    this.ctx.storage.kv.put("trips", Object.fromEntries([...trips.slice(1 - MOST_TRIPS), [state, { ...trip, until: now + TRIP_MINUTES * 60_000 }]]));
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + VISIT_HOURS * 3_600_000);
    return state;
  }

  /** The trip that belongs to this number. Once: a second try finds nothing. */
  comeBack(state: string): Trip | null {
    const { [state]: trip, ...others } = this.#trips;
    if (!trip) return null;
    this.ctx.storage.kv.put("trips", others);
    return trip.until > Date.now() ? trip : null;
  }

  async signIn(who: Who, token: string, tokenUntil: number): Promise<void> {
    this.ctx.storage.kv.put("signedIn", { who, token, tokenUntil, formToken: this.read()?.formToken ?? random() } satisfies SignedIn);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + VISIT_HOURS * 3_600_000);
  }

  async end(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  get #trips(): Record<string, Trip> {
    return this.ctx.storage.kv.get<Record<string, Trip>>("trips") ?? {};
  }
}
