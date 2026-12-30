import { problemsOf, TriageResult } from "../../shared/triage-result.ts";
import type { SessionView } from "./host.ts";

// The outer loop's check: code, never a model. The session's own loop ends when the model thinks it is done. This one looks
// at the list itself: is every open bill in it exactly once, does every mismatch have its reason, and does the result have
// the form that the worker's tool asked for (step 09)? The host has looked up every line that the worker cites in the
// company's own records, with the person's permission. What it found wrong goes back to the worker from here.
// It never says what the right answer is, only which bill to look at again and which line is wrong.

/** How often the same session gets feedback before its run has failed (my design call in ../../NOTES.md). */
export const MOST_FEEDBACK = 2;
const MOST_PROBLEMS = 60;
const LONGEST_PROBLEM = 300;

// A supplier writes its own invoice numbers, and what comes out of here goes to the model as the program's own words.
const shown = (invoice: string) => (/^[\w./-]{1,40}$/.test(invoice) ? invoice : "with a number that can't be shown");

/** What is wrong with this run's work. Nothing: an empty list. `bills`: every bill that was open when the run began, as the connector wrote it down. */
export function checkWork({ work, batch, job }: Pick<SessionView, "work" | "batch" | "job">, bills: string[]): string[] {
  if (!work) return ["The worker stopped before it had read every open bill, so there is no list."];
  const problems: string[] = [];
  const inOpen = countOf(work.open.map((one) => one.invoice));
  for (const [invoice, times] of countOf(bills)) {
    if ((inOpen.get(invoice) ?? 0) < times) problems.push(`Invoice ${shown(invoice)} was open when the run began, but the worker never read it.`);
  }
  for (const one of work.open) if (one.batch < 1) problems.push(`Invoice ${shown(one.invoice)} is in no group of bills.`);

  const expected = countOf(work.open.filter((one) => one.batch === batch).map((one) => one.invoice));
  // The program's own lines, for example for a duplicate. The first group has them, and a later one has those of its own
  // bills that turned out to be copies of closed ones when their orders were read. A month-end job counts them all in the
  // first group: its later ones also name new bills there, and one of those can have the number of a bill in this group.
  const settled = countOf(job && batch > 1 ? [] : work.settled.map((one) => one.invoice));
  const listed = countOf(work.listed.map((one) => one.invoice));
  for (const [invoice, times] of expected) {
    const found = (settled.get(invoice) ?? 0) + (listed.get(invoice) ?? 0);
    if (found < times) problems.push(`Invoice ${shown(invoice)} is missing from your list.`);
    if (found > times) problems.push(`Invoice ${shown(invoice)} is in your list ${found} times. Give it once.`);
  }
  for (const invoice of listed.keys()) if (!expected.has(invoice)) problems.push(`Invoice ${shown(invoice)} is not in your task. Leave it out.`);
  if (work.listed.length > 0) {
    // The same schema as the tool's. The host has parsed it too, but this program believes only what it has seen itself.
    const result = TriageResult.safeParse(work.result);
    if (!result.success) problems.push(...problemsOf(result.error).map((problem) => `Your result is not in the right form: ${problem}.`));
    else {
      const given = countOf(result.data.invoices.map((one) => one.invoice_number));
      for (const invoice of listed.keys()) if (given.get(invoice) !== listed.get(invoice)) problems.push(`Invoice ${shown(invoice)} is not in your result the way it is in your list.`);
    }
  }
  for (const line of work.listed) {
    if (listed.get(line.invoice) !== 1) continue;
    if (line.problems.length > 0) problems.push(...line.problems.map((problem) => `Invoice ${shown(line.invoice)}: ${problem}.`));
    // The same check says twice what is wrong when the verdict itself doesn't agree with the records.
    else if (line.held_back) {
      problems.push(
        line.worker_says === "needs a person"
          ? `Invoice ${shown(line.invoice)}: you said "needs a person" without a reason that can be used. Say in words, without any figure, what is wrong, or read the invoice with its notes, its order and its deliveries again.`
          : `Invoice ${shown(line.invoice)}: the records don't agree with your verdict "${shown(line.worker_says)}". Read the whole invoice again, with its notes, then its order and its deliveries, and compare every line.`,
      );
    } else if (line.list_will_say !== "match" && !line.reason.trim()) problems.push(`Invoice ${shown(line.invoice)} is a "${line.list_will_say}" without a reason.`);
  }
  return problems.slice(0, MOST_PROBLEMS).map((problem) => problem.slice(0, LONGEST_PROBLEM));
}

/** The worker's result, to be kept with the run. Only for work without a problem. None when the program settled every bill. */
export const acceptedResult = ({ work }: Pick<SessionView, "work">): TriageResult | undefined => (work && work.listed.length > 0 ? TriageResult.parse(work.result) : undefined);

/** The bills this run answers for, when nothing was wrong. */
export const coveredBy = ({ work, batch }: Pick<SessionView, "work" | "batch">) => [...new Set((work?.open ?? []).filter((one) => one.batch === batch).map((one) => one.invoice))];

function countOf(numbers: string[]): Map<string, number> {
  const count = new Map<string, number>();
  for (const number of numbers) count.set(number, (count.get(number) ?? 0) + 1);
  return count;
}
