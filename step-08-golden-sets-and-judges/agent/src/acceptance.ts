import { agreement, type Finding } from "./checks.ts";
import type { ReasonCode } from "./reasons.ts";
import type { Invoice } from "./records.ts";
import type { Said, TriageLine } from "./verdicts.ts";

// What counts as done: the learner's design call in NOTES.md. Nothing the worker says reaches a person before it has
// passed through here. A bill that fails is held back and goes to a person with the reason; the others go on.

// Checks one verdict against what the program found in the records itself (undefined: every figure agrees).
// The program writes the figures of every reason. A model that writes its own can write a wrong one.
export function checkVerdict(invoice: Invoice, said: Said | undefined, finding: Finding | undefined, whyNotReached: string): TriageLine {
  const { invoiceNumber } = invoice;
  const heldBack = (reason: string, reached = true): TriageLine => ({ invoiceNumber, verdict: "needs a person", reason, code: "held_back", reached, heldBack: true });
  if (!said) return heldBack(`not checked: ${whyNotReached}`, false);
  if (said.conflict) return heldBack(`the worker gave two different verdicts. The program finds: ${finding?.why ?? agreement(invoice)}`, false);
  const passed = (reason: string, code: ReasonCode): TriageLine => ({ invoiceNumber, verdict: said.verdict, reason, code, reached: true, heldBack: false });

  // The program is sure of this reason without the worker, because it only says that something was written (step 08).
  const aboutWords = finding?.code === "supplier_credit" || finding?.code === "supplier_message";
  if (said.verdict === "match") {
    if (!finding) return passed(agreement(invoice), "agrees");
    const held = heldBack(`the worker said match, but ${finding.why}`);
    return aboutWords ? { ...held, code: finding.code } : held;
  }
  if (said.verdict === "mismatch") {
    return finding?.isMismatch ? passed(finding.why, finding.code) : heldBack(`the worker said mismatch, but ${finding?.why ?? agreement(invoice)}`);
  }
  const hasFigures = said.note !== undefined && /\p{N}/u.test(said.note);
  const words = said.note && !hasFigures ? `. In the worker's words: ${said.note}` : "";
  // Only the worker can say what the words mean, so when it reads a credit in them, that is the reason.
  if (finding && aboutWords) return passed(`${finding.why}${words}`, said.reason === "supplier_credit" ? "supplier_credit" : finding.code);
  // A credit is not a bill, whatever its figures are.
  if (finding && said.reason === "supplier_credit") return passed(`a credit or a return from the supplier, not a bill${words}. The program finds: ${finding.why}`, "supplier_credit");
  if (finding) return passed(finding.why, finding.code);
  // Only the worker saw something wrong here, so its own words are the reason. They may hold no figures.
  if (!said.note) return heldBack("the worker said needs a person, and gave no reason");
  if (hasFigures) return heldBack("the worker said needs a person, and wrote figures of its own in the reason, which are not shown");
  return passed(`in the worker's words: ${said.note}`, said.reason ?? "other");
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
    return { invoiceNumber: bill.invoiceNumber, verdict: "needs a person", reason: `not checked: ${why}`, code: "held_back", reached: false, heldBack: true };
  });
  const heldBack = lines.filter((line) => line.heldBack);
  return {
    lines: [...heldBack, ...lines.filter((line) => !line.heldBack)],
    ...(heldBack.length * 2 > lines.length && { warning: `${heldBack.length} of ${lines.length} bills were held back. This run went badly: look at the other verdicts with care too.` }),
  };
}
