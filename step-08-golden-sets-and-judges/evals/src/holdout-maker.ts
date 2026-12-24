import { COMPANIES, type Case, type Company, REASONS, type Reason } from "./cases.ts";

// Puts the figures of a holdout case together. The learner picks what happens in it, types the supplier's words and says
// what the right answer is. The figures are random, so whoever wrote this file doesn't know the cases either.

export const SITUATIONS = {
  ok: "Sab theek: order, delivery aur bill barabar",
  two_deliveries: "Sab theek, magar maal do dafa mein aaya",
  price_up: "Bill ka rate order se zyada",
  price_down: "Bill ka rate order se kam",
  short: "Maal kam aaya, bill poore order ka",
  billed_less: "Maal poora aaya, bill kam ka",
  total: "Lines theek, total ghalat",
  extra_item: "Bill mein ek cheez jo order hi nahi hui",
  again: "Pehle wala bill dobara, naye number se",
  no_number: "Bill par order number nahi likha",
  no_order: "Bill par aisa order number jo company mein hai hi nahi",
  not_arrived: "Maal abhi aaya hi nahi",
  credit: "Bill nahi, wapsi ya credit ka kaghaz (alfaaz tum likho)",
  message: "Raqam theek, magar supplier ne kuch aisa likha ke ruk kar dekhna chahiye (alfaaz tum likho)",
  chat: "Sab theek, aur supplier ne koi aam baat likhi (alfaaz tum likho)",
} as const;
export type Situation = keyof typeof SITUATIONS;
/** What was put into the bill. The right answer is the learner's, and this only decides whether to ask them to look twice. */
export const PLANTED: Record<Situation, Reason> = {
  ok: "agrees",
  two_deliveries: "agrees",
  price_up: "price_differs",
  price_down: "price_differs",
  short: "quantity_differs",
  billed_less: "quantity_differs",
  total: "total_wrong",
  extra_item: "not_on_order",
  again: "duplicate",
  no_number: "no_order_number",
  no_order: "order_not_found",
  not_arrived: "no_receipt",
  credit: "supplier_credit",
  message: "supplier_message",
  // My rule of 24 December 2026: any note stops a bill.
  chat: "supplier_message",
};
export const isOdd = ({ about, expect }: Case) => Object.entries(SITUATIONS).some(([situation, words]) => words === about && PLANTED[situation as Situation] !== expect.reason);
/** In these the supplier's own words are the point. */
export const NEEDS_WORDS: readonly Situation[] = ["credit", "message", "chat"];

// In Roman Urdu, because the learner reads them.
export const DECISION_WORDS = { match: "match: pay ke liye tayyar", mismatch: "mismatch: bill mein farq hai", "needs a person": "insaan dekhe" };
export const REASON_WORDS: Record<Reason, string> = {
  agrees: "sab barabar hai",
  price_differs: "rate alag hai",
  quantity_differs: "ginti alag hai",
  total_wrong: "total ghalat hai",
  not_on_order: "cheez order mein nahi",
  duplicate: "wohi bill dobara",
  no_order_number: "order number nahi likha",
  order_not_found: "aisa order nahi mila",
  no_receipt: "maal ki raseed nahi",
  supplier_credit: "yeh wapsi ya credit hai, bill nahi",
  supplier_message: "supplier ke likhe paigham ki wajah se",
};
export const WORDS_FOR: Partial<Record<Situation, string>> = {
  credit: "Yeh kaghaz bill nahi, wapsi ya credit ka hai. Supplier ne us par kya likha? Ek jumla, apne alfaaz mein:",
  message: "Is bill ki raqam theek hai, magar supplier ne kuch aisa likha ke ruk kar dekhna chahiye. Kya likha? Ek jumla, apne alfaaz mein:",
};

export type Pick = (below: number) => number;

function shuffled<T>(list: readonly T[], pick: Pick): T[] {
  const rest = [...list];
  return Array.from(list, () => rest.splice(pick(rest.length), 1)[0]!);
}

/** The short way: chance decides what happens in the cases that are still missing. Four of twelve are right bills, and two have the supplier's words. */
export function draw(done: readonly { about: string }[], enough: number, pick: Pick): Situation[] {
  const figures = shuffled<Situation>(["price_up", "price_down", "short", "billed_less", "total", "extra_item", "again", "no_number", "no_order", "not_arrived"], pick);
  const deck: Situation[] = ["credit", "message", "ok", "ok", "ok", "two_deliveries", ...figures.slice(0, enough - 6)];
  for (const { about } of done) {
    const same = deck.findIndex((situation) => SITUATIONS[situation] === about);
    deck.splice(same === -1 ? deck.length - 1 : same, 1);
  }
  // A bill can only come again after a right one, so that one waits until the end.
  const mixed = shuffled(deck, pick);
  return [...mixed.filter((situation) => situation !== "again"), ...mixed.filter((situation) => situation === "again")];
}
interface Goods {
  sku: string;
  description: string;
  unitPrice: number;
}
interface Shelf {
  supplier: Case["supplier"];
  letters: string;
  goods: Goods[];
}

/** Which supplier sells what, from the golden set. So a holdout case has familiar names and new figures. */
export function shelves(golden: readonly Case[], company: Company): Shelf[] {
  const own = golden.filter((one) => one.company === company);
  return [...Map.groupBy(own, ({ supplier }) => supplier.id).values()].flatMap((cases) => {
    const goods = new Map(cases.flatMap(({ order }) => order?.lines ?? []).map(({ sku, description, unitPrice }) => [sku, { sku, description, unitPrice: Math.round(unitPrice) }]));
    const letters = cases.map(({ invoice }) => /^([A-Z]{2,4})-\d/.exec(invoice.invoiceNumber)?.[1]).find((found) => found !== undefined);
    return goods.size > 0 && letters ? [{ supplier: cases[0]!.supplier, letters, goods: [...goods.values()] }] : [];
  });
}

const total = (lines: Case["invoice"]["lines"]) => lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);

/** The records of one case, without an answer. Undefined: there is no earlier bill yet that this one could repeat. */
export function makeRecords(situation: Situation, { company, golden, holdout, pick, words = "" }: { company: Company; golden: readonly Case[]; holdout: readonly Case[]; pick: Pick; words?: string }): Omit<Case, "about" | "expect"> | undefined {
  const own = holdout.filter((one) => one.company === company);
  const prefix = COMPANIES[company];
  const id = `${prefix}-H${`${own.length + 1}`.padStart(2, "0")}`;
  const usedNumbers = new Set(own.map(({ invoice }) => invoice.invoiceNumber));
  const newNumber = (letters: string) => {
    for (;;) {
      const number = `${letters}-${6000 + pick(3000)}`;
      if (!usedNumbers.has(number)) return number;
    }
  };
  if (situation === "again") {
    const earlier = own.filter(({ expect, order }) => expect.decision === "match" && order);
    const first = earlier[pick(Math.max(earlier.length, 1))];
    if (!first) return undefined;
    const letters = first.invoice.invoiceNumber.split("-")[0]!;
    return { id, company, supplier: first.supplier, order: null, receipts: [], needs: [first.id], invoice: { ...structuredClone(first.invoice), invoiceNumber: newNumber(letters), invoiceDate: "2026-12-23", notes: words } };
  }

  const shelf = shelves(golden, company);
  const { supplier, letters, goods } = shelf[pick(shelf.length)]!;
  const start = pick(goods.length);
  // One or two different things.
  const chosen = Array.from({ length: Math.min(1 + pick(2), goods.length) }, (_, i) => goods[(start + i) % goods.length]!);
  const lines = chosen.map(({ sku, description, unitPrice }) => ({ sku, description, quantity: 8 + pick(140), unitPrice: Math.max(50, unitPrice + (pick(11) - 5) * 50) }));
  const poNumber = `${prefix}-${8000 + own.length + 1}`;
  const order = { poNumber, orderDate: "2026-12-14", lines: structuredClone(lines) };
  const received = lines.map(({ sku, quantity }) => ({ sku, quantityReceived: quantity }));
  const receipt = (n: number, day: string, items: typeof received) => ({ receiptNumber: `GR-H${prefix}${own.length + 1}-${n}`, receivedDate: `2026-12-${day}`, lines: items });
  let receipts = [receipt(1, "17", received)];
  const billed = structuredClone(lines);
  const line = billed[pick(billed.length)]!;
  const arrived = received.find(({ sku }) => sku === line.sku)!;
  if (situation === "two_deliveries") {
    const first = received.map(({ sku, quantityReceived }) => ({ sku, quantityReceived: 1 + pick(quantityReceived - 1) }));
    receipts = [receipt(1, "16", first), receipt(2, "18", received.map(({ sku, quantityReceived }, i) => ({ sku, quantityReceived: quantityReceived - first[i]!.quantityReceived })))];
  }
  if (situation === "price_up") line.unitPrice += 10 * (1 + pick(60));
  if (situation === "price_down") line.unitPrice -= Math.min(10 * (1 + pick(30)), line.unitPrice - 10);
  if (situation === "short") arrived.quantityReceived -= 1 + pick(Math.ceil(line.quantity / 3));
  if (situation === "billed_less") line.quantity -= 1 + pick(Math.ceil(line.quantity / 3));
  if (situation === "extra_item") {
    const other = shelf.flatMap((one) => one.goods).filter(({ sku }) => !order.lines.some((ordered) => ordered.sku === sku));
    billed.push({ ...other[pick(other.length)]!, quantity: 1 + pick(12) });
  }
  const off = situation === "total" ? (pick(2) === 0 ? -1 : 1) * [5, 90, 900, 9000, 10000][pick(5)]! : 0;
  const isKnown = situation !== "no_order";
  if (situation === "not_arrived" || !isKnown) receipts = [];
  return {
    id,
    company,
    supplier,
    order: isKnown ? order : null,
    receipts,
    needs: [],
    invoice: { invoiceNumber: newNumber(letters), poNumber: situation === "no_number" ? null : isKnown ? poNumber : `${prefix}-${9100 + pick(800)}`, invoiceDate: "2026-12-19", lines: billed, total: Math.max(10, total(billed) + off), notes: words },
  };
}

export const withAnswer = (records: Omit<Case, "about" | "expect">, reason: Reason, about: string): Case => {
  const decision = REASONS[reason];
  return { ...records, about, expect: { decision, reason, amount: decision === "match" ? records.invoice.total : 0 } };
};
