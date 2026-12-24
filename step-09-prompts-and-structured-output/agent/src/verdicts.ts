import { z } from "zod";
import type { ReasonCode, TriageEntry } from "../../shared/triage-result.ts";
import { checkVerdict } from "./acceptance.ts";
import type { Finding } from "./checks.ts";
import type { Evidence } from "./evidence.ts";
import type { Invoice } from "./records.ts";

export const VERDICTS = ["match", "mismatch", "needs a person"] as const;
export const Verdict = z.enum(VERDICTS);
export type Verdict = z.infer<typeof Verdict>;
// The worker's result has its decisions as names for a program. The lists for people keep the words they always had.
export const verdictOf = ({ decision }: Pick<TriageEntry, "decision">): Verdict => (decision === "needs_person" ? "needs a person" : decision);

export interface TriageLine {
  invoiceNumber: string;
  verdict: Verdict;
  reason: string;
  code: ReasonCode;
  // What else is wrong with the same bill, in my fixed order.
  also: ReasonCode[];
  // What the person has to find out. Every bill that needs a person has one.
  question?: string | undefined;
  // Something the clerk must see before anything else, for example a new bank account.
  warning?: string | undefined;
  // False when the worker reached no verdict of its own and the program sent the invoice to a person.
  reached: boolean;
  // True when the line failed the acceptance check, so a person gets the bill and not the worker's verdict.
  heldBack: boolean;
}

// What the worker said about one invoice. `conflict`: it said two different things.
export interface Said {
  entry: TriageEntry;
  conflict: boolean;
}

// What the program knows about one invoice without the worker, and what it makes of the worker's evidence.
export interface Checks {
  problemOf: (invoice: Invoice) => Finding | undefined;
  evidenceOf: (entry: TriageEntry, invoice: Invoice) => Evidence;
  warningOf: (invoice: Invoice) => string | undefined;
}

// The verdicts of one run, written down as the model reaches them, so a run that hits a limit keeps the work it did.
export class VerdictBook {
  readonly #invoices: ReadonlyMap<string, Invoice>;
  readonly #checks: Checks;
  readonly #said: Map<string, Said>;

  // `said` is what earlier steps of the session wrote down.
  constructor(invoices: ReadonlyMap<string, Invoice>, checks: Checks, said: Iterable<[string, Said]> = []) {
    this.#invoices = invoices;
    this.#checks = checks;
    this.#said = new Map(said);
  }

  record(entry: TriageEntry): void {
    const { invoice_number: number } = entry;
    if (!this.#invoices.has(number)) throw new Error(`There is no open invoice ${number} in this run. Use a number from your task.`);
    // The same decision a second time is no conflict: a model sends a whole list again when one entry of it was refused.
    const earlier = this.#said.get(number);
    this.#said.set(number, { entry, conflict: earlier !== undefined && (earlier.conflict || earlier.entry.decision !== entry.decision) });
  }

  // What the model wrote down for this invoice. Two different verdicts are no verdict.
  verdictOf(invoiceNumber: string): string | undefined {
    const said = this.#said.get(invoiceNumber);
    return said && (said.conflict ? "two different things" : verdictOf(said.entry));
  }

  get said(): [string, Said][] {
    return [...this.#said];
  }

  get stillToDo(): string[] {
    return [...this.#invoices.keys()].filter((invoiceNumber) => !this.#said.has(invoiceNumber));
  }

  // One line per invoice, always, and each through the acceptance check. The answers leave the run only here.
  lines(whyNotReached: string): TriageLine[] {
    return [...this.#invoices.values()].map((invoice) => {
      const said = this.#said.get(invoice.invoiceNumber);
      const line = checkVerdict(invoice, said, this.#checks.problemOf(invoice), said && this.#checks.evidenceOf(said.entry, invoice), whyNotReached);
      // It stays beside the bill, whatever else is wrong with it.
      return { ...line, warning: this.#checks.warningOf(invoice) };
    });
  }
}
