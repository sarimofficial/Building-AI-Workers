import { agreement, type Finding } from "./checks.ts";
import type { Invoice } from "./records.ts";
import type { Said, TriageLine } from "./verdicts.ts";

// What counts as done: the learner's design call in NOTES.md. Nothing the worker says reaches a person before it has
// passed through here. A bill that fails is held back and goes to a person with the reason; the others go on.

// Checks one verdict against what the program found in the records itself (undefined: every figure agrees).
// The program writes the figures of every reason. A model that writes its own can write a wrong one.
export function checkVerdict(invoice: Invoice, said: Said | undefined, finding: Finding | undefined, whyNotReached: string): TriageLine {
  const { invoiceNumber } = invoice;
  const heldBack = (reason: string, reached = true): TriageLine => ({ invoiceNumber, verdict: "needs a person", reason, reached, heldBack: true });
  if (!said) return heldBack(`not checked: ${whyNotReached}`, false);
  if (said.conflict) return heldBack(`the worker gave two different verdicts. The program finds: ${finding?.why ?? agreement(invoice)}`, false);
  const passed = (reason: string): TriageLine => ({ invoiceNumber, verdict: said.verdict, reason, reached: true, heldBack: false });

  if (said.verdict === "match") return finding ? heldBack(`the worker said match, but ${finding.why}`) : passed(agreement(invoice));
  if (said.verdict === "mismatch") {
    return finding?.isMismatch ? passed(finding.why) : heldBack(`the worker said mismatch, but ${finding?.why ?? agreement(invoice)}`);
  }
  if (finding) return passed(finding.why);
  // Only the worker saw something wrong here, so its own words are the reason. They may hold no figures.
  if (!said.note) return heldBack("the worker said needs a person, and gave no reason");
  if (/\p{N}/u.test(said.note)) return heldBack("the worker said needs a person, and wrote figures of its own in the reason, which are not shown");
  return passed(`in the worker's words: ${said.note}`);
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
    return { invoiceNumber: bill.invoiceNumber, verdict: "needs a person", reason: `not checked: ${why}`, reached: false, heldBack: true };
  });
  const heldBack = lines.filter((line) => line.heldBack);
  return {
    lines: [...heldBack, ...lines.filter((line) => !line.heldBack)],
    ...(heldBack.length * 2 > lines.length && { warning: `${heldBack.length} of ${lines.length} bills were held back. This run went badly: look at the other verdicts with care too.` }),
  };
}
