import type { ReasonCode } from "../../shared/triage-result.ts";
import { questionFor } from "./acceptance.ts";
import type { BillState } from "./company-desk.ts";
import type { Verdict } from "./verdicts.ts";

// The progress file of a month-end job. It is made from the company desk's rows each time somebody asks for it, so the two
// can't say different things. It tells a session that goes on with the job what is done. It decides nothing: the rows do.
//
// A model reads it, so no word of a supplier is in it: only numbers, my own codes and my own sentences.

export interface ProgressRow {
  invoice: string;
  // Its place in the pile, from 1.
  place: number;
  // 0: the program settled it, and no group has it.
  group: number;
  state: BillState;
  verdict: Verdict | null;
  code: ReasonCode | null;
}
export interface Progress {
  job: string;
  company: string;
  groups: { group: number; done: boolean }[];
  rows: ProgressRow[];
  // The worker's own, through a form that has room for a bill and a code.
  questions: { place: number; code: ReasonCode }[];
}

// A supplier writes its own invoice numbers. One that could hold a sentence is named by its place.
const PLAIN = /^[A-Za-z]{0,8}[-/.]?\d{1,12}([-/.]\d{1,8}){0,3}$/;
const nameOf = ({ invoice, place }: Pick<ProgressRow, "invoice" | "place">) => (PLAIN.test(invoice) ? invoice : `bill ${place} of the pile`);

const DONE: Record<BillState, string> = {
  open: "",
  handed_in: "handed in, and a person has not answered yet",
  yes: "a person said yes to the verdict",
  no: "a person said no to the list, so a person has the bill",
  asked: "a person is asked about the payment",
  proposed: "proposed for payment",
  refused: "not proposed for payment",
  person: "a person has the bill",
};

export const progressFile = (job: string) => `progress/${job}.md`;

export function progressText({ job, company, groups, rows, questions }: Progress): string {
  const byPlace = new Map(rows.map((row) => [row.place, row]));
  const started = rows.filter((row) => row.state !== "open");
  const left = groups.filter((one) => !one.done);
  const next = left[0];
  const openIn = (group: number) => rows.filter((row) => row.group === group && row.state === "open").length;
  return [
    `# Progress of ${job}`,
    "",
    `Company: ${company}. Bills: ${rows.length}. Groups: ${groups.length}, and ${groups.length - left.length} of them are finished.`,
    "The program wrote this from its own record. Do not check, hand in or propose any of the decided bills again.",
    "",
    "## Decided",
    "",
    ...(started.length === 0 ? ["None yet."] : started.map((row) => `- ${nameOf(row)}: ${[row.verdict, row.code].filter(Boolean).join(", ")}${row.verdict || row.code ? "; " : ""}${DONE[row.state]}`)),
    "",
    "## Open questions for a person",
    "",
    ...(questions.length === 0 ? ["None written down."] : questions.map(({ place, code }) => `- ${nameOf(byPlace.get(place)!)}: ${code}. ${questionFor(code)}`)),
    "",
    "## Next",
    "",
    groups.length === 0 ? "The bills are not in groups yet." : next ? `Group ${next.group}, with ${openIn(next.group)} bills that nobody has decided. Groups left: ${left.length}.` : "Nothing. Every group is finished.",
    "",
  ].join("\n");
}
