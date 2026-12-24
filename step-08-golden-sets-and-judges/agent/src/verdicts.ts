import { z } from "zod";
import { checkVerdict } from "./acceptance.ts";
import type { Finding } from "./checks.ts";
import type { ReasonCode, WorkerReason } from "./reasons.ts";
import type { Invoice } from "./records.ts";

export const VERDICTS = ["match", "mismatch", "needs a person"] as const;
export const Verdict = z.enum(VERDICTS);
export type Verdict = z.infer<typeof Verdict>;

export interface TriageLine {
  invoiceNumber: string;
  verdict: Verdict;
  reason: string;
  code: ReasonCode;
  // False when the worker reached no verdict of its own and the program sent the invoice to a person.
  reached: boolean;
  // True when the line failed the acceptance check, so a person gets the bill and not the worker's verdict.
  heldBack: boolean;
}

// What the worker said about one invoice. `conflict`: it said two different things.
export interface Said {
  verdict: Verdict;
  note: string | undefined;
  reason?: WorkerReason | undefined;
  conflict: boolean;
}

// The verdicts of one run, written down as the model reaches them, so a run that hits a limit keeps the work it did.
export class VerdictBook {
  readonly #invoices: ReadonlyMap<string, Invoice>;
  readonly #findProblem: (invoice: Invoice) => Finding | undefined;
  readonly #said: Map<string, Said>;

  // `said` is what earlier steps of the session wrote down.
  constructor(invoices: ReadonlyMap<string, Invoice>, findProblem: (invoice: Invoice) => Finding | undefined, said: Iterable<[string, Said]> = []) {
    this.#invoices = invoices;
    this.#findProblem = findProblem;
    this.#said = new Map(said);
  }

  record(invoiceNumber: string, verdict: Verdict, note?: string, reason?: WorkerReason): void {
    if (!this.#invoices.has(invoiceNumber)) {
      throw new Error(`There is no open invoice ${invoiceNumber} in this run. Use a number from your task.`);
    }
    // The same verdict a second time changes nothing: a model sends a whole list again when one entry of it was refused.
    const earlier = this.#said.get(invoiceNumber);
    const conflict = earlier !== undefined && (earlier.conflict || earlier.verdict !== verdict);
    this.#said.set(invoiceNumber, { verdict, note: note?.trim(), reason, conflict });
  }

  // What the model wrote down for this invoice. Two different verdicts are no verdict.
  verdictOf(invoiceNumber: string): string | undefined {
    const said = this.#said.get(invoiceNumber);
    return said?.conflict ? "two different things" : said?.verdict;
  }

  get said(): [string, Said][] {
    return [...this.#said];
  }

  get stillToDo(): string[] {
    return [...this.#invoices.keys()].filter((invoiceNumber) => !this.#said.has(invoiceNumber));
  }

  // One line per invoice, always, and each through the acceptance check. The answers leave the run only here.
  lines(whyNotReached: string): TriageLine[] {
    return [...this.#invoices.values()].map((invoice) => checkVerdict(invoice, this.#said.get(invoice.invoiceNumber), this.#findProblem(invoice), whyNotReached));
  }
}
