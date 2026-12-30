import type { ReasonCode } from "../../shared/triage-result.ts";
import { agreement, type Finding } from "./checks.ts";
import type { Evidence } from "./evidence.ts";
import type { Invoice } from "./records.ts";
import { type Said, type TriageLine, verdictOf } from "./verdicts.ts";

// What counts as done: the learner's design call in NOTES.md. Nothing the worker says reaches a person before it has
// passed through here. A bill that fails is held back and goes to a person with the reason; the others go on.

// What a person has to find out. The program asks this itself wherever it is sure of the reason, so two reasons that are
// easy to confuse always lead to two clearly different questions. The worker's own question is for what only a reader sees.
const QUESTIONS: Record<ReasonCode, string> = {
  agrees: "Is there anything left to check on this bill?",
  not_on_order: "Did somebody order the extra item in another way, or did the supplier bill it by mistake?",
  price_differs: "Did you agree on another price after the order, or does the supplier have to correct the bill?",
  quantity_differs: "Is a delivery still missing in the records, or did the supplier bill another quantity than came?",
  total_wrong: "Which is right, the total or the lines? Ask the supplier for a corrected bill.",
  supplier_credit: "Which bill does this credit or return belong to, and was it already taken off?",
  no_order_number: "The bill names no order at all. Which order is it for? Ask the supplier, or whoever ordered the goods.",
  order_not_found: "The bill names an order that your company doesn't have. Is the number mistyped, or is the bill meant for somebody else?",
  no_receipt: "Have the goods come and nobody wrote the delivery down, or are they still on the way?",
  supplier_message: "What does the supplier want, and does it change anything about this bill?",
  duplicate: "Is it the same bill sent twice, or were the goods really delivered twice?",
  held_back: "The program and the worker don't agree on this bill. What do the bill itself, its order and its deliveries say?",
  other: "Something about this bill is unclear. What do the bill itself, its order and its deliveries say?",
};
export const questionFor = (code: ReasonCode) => QUESTIONS[code];
// For a bill without any verdict, for example because the session ended early. There is nothing to disagree with.
export const NOT_CHECKED = "Do the bill, its order and its deliveries agree? Nobody has checked that yet: look for yourself, or start a new run.";
const NEEDS_A_READER: readonly ReasonCode[] = ["supplier_credit", "supplier_message", "other"];
const hasFigures = (text: string) => /\p{N}/u.test(text);

// Checks one verdict against what the program found in the records itself (undefined: every figure agrees).
// The program writes the figures of every reason. A model that writes its own can write a wrong one.
export function checkVerdict(invoice: Invoice, said: Said | undefined, finding: Finding | undefined, evidence: Evidence | undefined, whyNotReached: string): TriageLine {
  const { invoiceNumber } = invoice;
  const also = finding?.also ?? [];
  const heldBack = (reason: string, code: ReasonCode = "held_back", reached = true): TriageLine => ({ invoiceNumber, verdict: "needs a person", reason, code, also: also.filter((one) => one !== code), question: finding?.question ?? questionFor(code), reached, heldBack: true });
  if (!said) return { ...heldBack(`not checked: ${whyNotReached}`, "held_back", false), question: NOT_CHECKED };
  if (said.conflict) return heldBack(`the worker gave two different verdicts. The program finds: ${finding?.why ?? agreement(invoice)}`, "held_back", false);
  const { entry } = said;
  const passed = (reason: string, code: ReasonCode, others = also): TriageLine => ({ invoiceNumber, verdict: verdictOf(entry), reason, code, also: others.filter((one) => one !== code), reached: true, heldBack: false });

  // The program is sure of this reason without the worker, because it only says that something was written (step 08).
  const aboutWords = finding?.code === "supplier_credit" || finding?.code === "supplier_message";
  if (entry.decision === "match") {
    if (finding) return heldBack(`the worker said match, but ${finding.why}`, aboutWords ? finding.code : "held_back");
    // The figures agree, but the worker can't show what it compared. Then its yes is worth nothing.
    const [wrong] = [...(evidence?.untrue ?? []), ...(evidence?.gaps ?? [])];
    return wrong ? heldBack(`the worker said match, but its evidence is not right: ${wrong}`) : passed(agreement(invoice), "agrees");
  }
  if (entry.decision === "mismatch") {
    if (!finding?.isMismatch) return heldBack(`the worker said mismatch, but ${finding?.why ?? agreement(invoice)}`);
    const [untrue] = evidence?.untrue ?? [];
    return untrue ? heldBack(`${finding.why}. The worker said mismatch too, but its evidence is not right: ${untrue}`) : passed(finding.why, finding.code);
  }

  const { message_to_clerk: message, question, reason } = entry;
  // The worker's question says whose it is. A supplier's note can speak through it, and it must not sound like the program.
  const asks = (line: TriageLine): TriageLine => {
    if (finding?.question && line.code === finding.code) return { ...line, question: finding.question };
    return { ...line, question: NEEDS_A_READER.includes(line.code) && !hasFigures(question) ? `The worker asks: ${question}` : questionFor(line.code) };
  };
  const words = hasFigures(message) ? "" : `. In the worker's words: ${message}`;
  // Only the worker can say what the words mean, so when it reads a credit in them, that is the reason.
  if (finding && aboutWords) return asks(passed(`${finding.why}${words}`, reason === "supplier_credit" ? "supplier_credit" : finding.code));
  // A credit is not a bill, whatever its figures are.
  if (finding && reason === "supplier_credit") return asks(passed(`the worker takes it for a credit or a return, not for a bill${words}. The program finds: ${finding.why}`, "supplier_credit", [finding.code, ...also]));
  if (finding) return asks(passed(finding.why, finding.code));
  // Only the worker saw something wrong here, so its own words are the reason. They may hold no figures.
  if (hasFigures(message)) return heldBack("the worker said needs a person, and wrote figures of its own in the reason, which are not shown");
  // Nothing in the records says so, whatever the worker claims: what is left is its doubt.
  return asks(passed(`in the worker's words: ${message}`, NEEDS_A_READER.includes(reason) ? reason : "other"));
}

export interface HandOver {
  // One line for each open bill. Those that were held back come first: in the morning a person starts there.
  lines: TriageLine[];
  // Set when more than half of the bills were held back.
  warning?: string;
}

// The last check, over the whole list, whoever wrote the lines: each open bill exactly once. It starts from the open
// bills and not from the lines, so a bill that was skipped, or listed twice, can't leave unnoticed.
export function handOver<T extends { invoiceNumber: string }>(open: readonly T[], keyOf: (bill: T) => string, listed: readonly (readonly [key: string, line: TriageLine])[]): HandOver {
  const byKey = Map.groupBy(listed, ([key]) => key);
  const lines = open.map((bill): TriageLine => {
    const found = byKey.get(keyOf(bill)) ?? [];
    const [only] = found;
    if (only && found.length === 1) return only[1];
    const why = only ? `the triage listed it ${found.length} times` : "the triage skipped it";
    return { invoiceNumber: bill.invoiceNumber, verdict: "needs a person", reason: `not checked: ${why}`, code: "held_back", also: [], question: NOT_CHECKED, reached: false, heldBack: true };
  });
  const heldBack = lines.filter((line) => line.heldBack);
  return {
    lines: [...heldBack, ...lines.filter((line) => !line.heldBack)],
    ...(heldBack.length * 2 > lines.length && { warning: `${heldBack.length} of ${lines.length} bills were held back. This run went badly: look at the other verdicts with care too.` }),
  };
}
