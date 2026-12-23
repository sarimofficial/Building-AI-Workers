import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { RunClock } from "./clock.ts";
import { agreement, type Finding } from "./checks.ts";
import type { Invoice } from "./records.ts";
import type { RunTrace } from "./trace.ts";

export const PROPOSE = "propose_ready_to_pay";
export const PROPOSE_DESCRIPTION =
  "Proposes that one invoice can be paid. Only for an invoice you have recorded as a match. A person sees the proposal and " +
  "says yes or no, so this can take minutes. It pays nothing. If the answer is no, leave that invoice and go on.";
export const ProposalInput = z.strictObject({
  invoice_number: z.string().max(64).describe("The invoice number exactly as your task gives it"),
});

// What a person sees before they answer. All of it comes from the company's records and the program, none of it from the model.
export interface Proposal {
  company: string;
  invoice: Invoice;
  reason: string;
}

// "nobody" when no person was there, or none answered in time. Nothing is proposed then.
export type Answer = "approved" | "rejected" | "nobody";
export type AskPerson = (proposal: Proposal) => Promise<Answer>;

export interface Decision {
  invoiceNumber: string;
  // "refused" by the program's own check, before any person was asked.
  outcome: Answer | "refused";
  why: string;
}

export interface ProposalDeskOptions {
  company: string;
  runId: string;
  invoices: ReadonlyMap<string, Invoice>;
  // The program's own three-way match. Undefined when every figure agrees.
  findProblem: (invoice: Invoice) => Finding | undefined;
  // What the model wrote down for this invoice, if anything.
  verdictOf: (invoiceNumber: string) => string | undefined;
  askPerson: AskPerson;
  file: string;
  clock: RunClock;
  trace: RunTrace;
}

// One run's proposals. Two gates stand in front of the file: the program's check, which answers at once,
// and then a person, for whom the run waits. The file is the end of the line in this step: nothing here can pay.
export class ProposalDesk {
  readonly decisions: Decision[] = [];
  readonly #options: ProposalDeskOptions;
  readonly #approved = new Set<string>();
  // Questions wait for each other: a person answers one at a time.
  #lastQuestion: Promise<unknown> = Promise.resolve();

  constructor(options: ProposalDeskOptions) {
    this.#options = options;
  }

  // Both gates. Returns why the proposal may not be made, or undefined when a person said yes.
  async whyNot(number: string): Promise<string | undefined> {
    const refusal = this.#check(number);
    if (refusal) {
      // The model wrote the number, so one that isn't ours is not repeated in the record.
      this.decisions.push({ invoiceNumber: this.#options.invoices.has(number) ? number : "not in this run", outcome: "refused", why: refusal });
      return `${refusal} It was not proposed, and the program has noted why. Do nothing more about this invoice, and go on with the others.`;
    }
    const question = this.#lastQuestion.then(() => this.#ask(number));
    this.#lastQuestion = question.catch(() => {});
    const answer = await question;
    if (answer === "approved") return undefined;
    return answer === "rejected" ? "A person said no to this one. Leave it, and go on with the others." : "No person answered, so it was not proposed. Go on with the others.";
  }

  // Writes the row. It checks again for itself that a person said yes to this invoice, so a mistake in how an
  // engine is set up can't get a row into the file. Each yes is good for one row.
  write(number: string): void {
    const { file, company, runId, invoices } = this.#options;
    const invoice = invoices.get(number);
    if (!invoice || !this.#approved.delete(number)) throw new Error(`No person has approved ${number}.`);
    mkdirSync(dirname(file), { recursive: true });
    if (!existsSync(file)) appendFileSync(file, "invoice,company,reason,run_id,time\n");
    appendFileSync(file, `${[number, company, agreement(invoice), runId, new Date().toISOString()].map(csvCell).join(",")}\n`);
  }

  #check(number: string): string | undefined {
    const { invoices, findProblem, verdictOf, company, file } = this.#options;
    const invoice = invoices.get(number);
    if (!invoice) return "That invoice is not in this run.";
    const problem = findProblem(invoice);
    if (problem) return `${number} is not a full match: ${problem.why}.`;
    const verdict = verdictOf(number);
    if (verdict !== "match") return verdict ? `You recorded ${number} as ${verdict}, not as a match.` : `Record your verdict on ${number} first.`;
    if (this.decisions.some((made) => made.invoiceNumber === number && made.outcome !== "refused")) return `${number} was already put to a person in this run.`;
    if (alreadyProposed(file, company, number)) return `${number} was already proposed in an earlier run.`;
    return undefined;
  }

  async #ask(number: string): Promise<Answer> {
    const { company, invoices, askPerson, clock, trace } = this.#options;
    // Two calls for one invoice in the same reply both pass the check before the first is answered.
    if (this.decisions.some((made) => made.invoiceNumber === number && made.outcome !== "refused")) return "rejected";
    const invoice = invoices.get(number)!;
    const span = trace.waitForPerson(number);
    // The run's clock stands still while it waits.
    let answer: Answer = "nobody";
    try {
      answer = await clock.whileWaiting(() => askPerson({ company, invoice, reason: agreement(invoice) }));
    } finally {
      span.setAttribute("lsiw.approval", answer);
      span.end();
    }
    this.decisions.push({ invoiceNumber: number, outcome: answer, why: { approved: "a person said yes", rejected: "a person said no", nobody: "no person answered" }[answer] });
    if (answer === "approved") this.#approved.add(number);
    return answer;
  }
}

// Always in quotes. A cell that starts with one of these signs would run as a formula in a spreadsheet, and a supplier
// writes its own invoice numbers, so such a cell gets an apostrophe in front.
function csvCell(text: string): string {
  const oneLine = text.replaceAll(/[\r\n\t]+/g, " ");
  return `"${(/^\s*[=+\-@]/.test(oneLine) ? `'${oneLine}` : oneLine).replaceAll('"', '""')}"`;
}

function alreadyProposed(file: string, company: string, invoiceNumber: string): boolean {
  if (!existsSync(file)) return false;
  const start = `${csvCell(invoiceNumber)},${csvCell(company)},`;
  return readFileSync(file, "utf8").split("\n").some((row) => row.startsWith(start));
}
