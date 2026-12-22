import { z } from "zod";

export const VERDICTS = ["match", "mismatch", "needs a person"] as const;
export const Verdict = z.enum(VERDICTS);
export type Verdict = z.infer<typeof Verdict>;

export interface TriageLine {
  invoiceNumber: string;
  verdict: Verdict;
  reason: string;
  // False when the worker reached no verdict of its own and the program sent the invoice to a person.
  reached: boolean;
}

// The verdicts of one run, written down as the model reaches them, so a run that hits a limit keeps the work it did.
export class VerdictBook {
  readonly #invoiceNumbers: string[];
  readonly #whyNotMatch: (invoiceNumber: string) => string | undefined;
  readonly #recorded = new Map<string, { verdict: Verdict; reason: string; conflict: boolean }>();

  // `whyNotMatch` is the program's own check. It sits here, where the answers leave the run, so no match can go round it.
  constructor(invoiceNumbers: string[], whyNotMatch: (invoiceNumber: string) => string | undefined) {
    this.#invoiceNumbers = invoiceNumbers;
    this.#whyNotMatch = whyNotMatch;
  }

  record(invoiceNumber: string, verdict: Verdict, reason: string): void {
    if (!this.#invoiceNumbers.includes(invoiceNumber)) {
      throw new Error(`There is no open invoice ${invoiceNumber} in this run. Use a number from list_open_invoices.`);
    }
    const earlier = this.#recorded.get(invoiceNumber);
    const conflict = earlier !== undefined && (earlier.conflict || earlier.verdict !== verdict);
    this.#recorded.set(invoiceNumber, { verdict, reason, conflict });
  }

  get stillToDo(): string[] {
    return this.#invoiceNumbers.filter((invoiceNumber) => !this.#recorded.has(invoiceNumber));
  }

  // The invoices the worker called a match although their figures don't agree.
  get refusedMatches(): string[] {
    return this.#invoiceNumbers.filter((invoiceNumber) => {
      const found = this.#recorded.get(invoiceNumber);
      return found?.verdict === "match" && !found.conflict && this.#whyNotMatch(invoiceNumber) !== undefined;
    });
  }

  // One line per invoice, always. What the worker did not decide, or decided two ways, goes to a person.
  lines(whyNotReached: string): TriageLine[] {
    return this.#invoiceNumbers.map((invoiceNumber) => {
      const found = this.#recorded.get(invoiceNumber);
      if (!found) return { invoiceNumber, verdict: "needs a person", reason: `not checked: ${whyNotReached}`, reached: false };
      if (found.conflict) return { invoiceNumber, verdict: "needs a person", reason: "not checked: the worker gave two different verdicts", reached: false };
      const problem = found.verdict === "match" ? this.#whyNotMatch(invoiceNumber) : undefined;
      if (problem) return { invoiceNumber, verdict: "needs a person", reason: `the worker said match, but ${problem}`, reached: true };
      return { invoiceNumber, verdict: found.verdict, reason: found.reason, reached: true };
    });
  }
}
