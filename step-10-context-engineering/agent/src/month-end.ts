import type { TriageEntry } from "../../shared/triage-result.ts";
import { questionFor } from "./acceptance.ts";
import { settledByProgram, type SessionPlan, sortBills, toPerson } from "./bills.ts";
import type { NewBill, PileRow, TakenRow } from "./company-desk.ts";
import type { Invoice, InvoiceName, OrderRecords } from "./records.ts";
import { type AgentConfig, hashOf, isJobTool } from "./resources.ts";
import type { TriageLine } from "./verdicts.ts";

// A month-end job: one pile of a company's bills, in groups, with a session for each group. The desk has the rows and says
// what counts. What is here has no storage and asks nobody.

/** The agent as this session gets it. An ordinary run never hears of jobs, and a job has limits and instructions of its own. */
export function agentFor(agent: AgentConfig, isJob: boolean): AgentConfig {
  const { month_end: limits, session } = agent.policies;
  if (!isJob) return { ...agent, tools: agent.tools.filter(({ name }) => !isJobTool(name)) };
  if (!limits) throw new Error("This agent has no month_end limits.");
  const { budget_usd, turns, active_minutes, invoices } = limits;
  return { ...agent, system: `${agent.system}\n\n${agent.month_end_system}`, policies: { ...agent.policies, session: { ...session, budget_usd, turns, active_minutes, invoices } } };
}

/** What a run outside the job says about a bill that a job has. `seen`: the bill as it is now. */
export function lineOfJob({ job, invoice, state, line, seen: before }: TakenRow, seen: string | undefined): TriageLine {
  if (seen !== undefined && seen !== before) return settledByProgram(invoice, `the month-end job ${job} has this bill, and it has changed since that job read it`);
  if (state === "open" || state === "handed_in" || !line) return settledByProgram(invoice, `the month-end job ${job} has this bill, and it is not decided there yet`);
  const decided = { ...line, reached: true, heldBack: false };
  const isDecided = state === "yes" || state === "asked" || state === "proposed" || state === "refused";
  return isDecided ? { ...decided, reason: `${line.reason}. Decided in the month-end job ${job}${state === "proposed" ? ", and proposed for payment there" : ""}` } : { ...decided, verdict: "needs a person", reason: `${line.reason}. The month-end job ${job} gave this bill to a person` };
}

/** Sorts the bills that no group has yet. They come after `before`, so a copy among them never makes the first one a copy. */
export async function newBills(named: InvoiceName[], open: Invoice[], before: Invoice[], size: number, hold: InvoiceName[] | undefined, keyOf: (bill: InvoiceName) => string): Promise<NewBill[]> {
  const { settled, batches, repeatOf } = sortBills(named, open, size, { hold }, { before });
  const lines = new Map(settled);
  const groupOf = new Map(batches.flatMap((batch, i) => batch.map((invoice): [string, number] => [keyOf(invoice), i + 1])));
  const read = new Map(open.map((invoice) => [keyOf(invoice), invoice]));
  return Promise.all(
    named.map(async (name): Promise<NewBill> => {
      const key = keyOf(name);
      const invoice = read.get(key);
      const { invoiceNumber, supplierId, invoiceDate } = name;
      // The note is for a reader, and nothing here compares it. So the desk doesn't keep it.
      return { key, invoiceNumber, supplierId, invoiceDate, group: groupOf.get(key) ?? 0, line: lines.get(key) ?? null, seen: invoice ? await hashOf(invoice) : "", frozen: invoice ? { invoice: { ...invoice, notes: "" }, repeat: repeatOf(invoice) } : null };
    }),
  );
}

/** An entry for a session that begins with the progress file: what was decided, the cited lines that the records have, and no sentence of the worker's. A supplier's words can be in one. */
export function withoutWords(entry: TriageEntry, { purchaseOrders, goodsReceipts }: OrderRecords): TriageEntry {
  const compared = {
    order_lines: entry.compared.order_lines.filter(({ po_number, sku }) => purchaseOrders.some((order) => order.poNumber === po_number && order.lines.some((line) => line.sku === sku))),
    receipt_lines: entry.compared.receipt_lines.filter(({ receipt_number, sku }) => goodsReceipts.some((receipt) => receipt.receiptNumber === receipt_number && receipt.lines.some((line) => line.sku === sku))),
  };
  const message_to_clerk = "An earlier session handed this in.";
  return entry.decision === "needs_person" ? { ...entry, compared, message_to_clerk, question: questionFor(entry.reason) } : { ...entry, compared, message_to_clerk };
}

export interface PlanInput {
  group: number;
  named: InvoiceName[];
  // This group's bills, as they were read a moment ago.
  open: Invoice[];
  pile: PileRow[];
  taken: [key: string, line: TriageLine][];
  // Settled by the program in this very session, so nobody has seen their lines yet.
  isNew: (key: string) => boolean;
  keyOf: (bill: InvoiceName) => string;
}
/** One group of the job, in the form of an ordinary session's plan. So the outer loop's check of the whole list is the same. */
export function planGroup({ group, named, open, pile, taken, isNew, keyOf }: PlanInput): SessionPlan {
  const rowOf = new Map(pile.map((row) => [row.key, row]));
  const read = new Map(open.map((invoice) => [keyOf(invoice), invoice]));
  const own = pile.filter((row) => row.group === group);
  const mine = own.flatMap((row) => (row.state === "person" ? [] : (read.get(row.key) ?? [])));
  const isMine = new Set(mine.map(keyOf));
  const byProgram = pile.filter((row) => row.group === 0 && (group === 1 || isNew(row.key)));
  const settled = [
    ...[...byProgram, ...own.filter((row) => !isMine.has(row.key))].map((row): [string, TriageLine] => [row.key, row.line ?? toPerson(row.invoiceNumber, "it was not open any more, or could not be read")]),
    ...(group === 1 ? taken : []),
  ];
  const isTaken = new Set(taken.map(([key]) => key));
  // The first group has what the program settled, as in an ordinary run.
  const placeOf = (key: string) => (isTaken.has(key) ? 1 : !rowOf.has(key) ? 0 : isMine.has(key) ? group : rowOf.get(key)!.group === group ? 1 : rowOf.get(key)!.group || 1);
  const nameOf = new Map([...pile, ...named].map((one) => [keyOf(one), one]));
  return {
    mine,
    answersFor: [...settled.flatMap(([key]) => nameOf.get(key) ?? []), ...mine],
    settled,
    batches: Math.max(1, ...pile.map((row) => row.group)),
    repeats: own.flatMap((row): [string, string][] => (row.frozen?.repeat ? [[row.key, row.frozen.repeat]] : [])),
    sessionOf: named.map((one) => ({ invoice: one.invoiceNumber, batch: placeOf(keyOf(one)) })),
  };
}
