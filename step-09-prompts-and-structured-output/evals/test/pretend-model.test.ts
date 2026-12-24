import { expect, test } from "vitest";
import { whyNotMatch } from "../../agent/src/checks.ts";
import { problemsWith } from "../../agent/src/evidence.ts";
import { verdictOf } from "../../agent/src/verdicts.ts";
import { TriageResult } from "../../shared/triage-result.ts";
import { COMPANIES, type Case, goldenCases } from "../src/cases.ts";
import { pretendModel } from "../src/pretend-model.ts";
import { recordsOf } from "../src/seed.ts";

// Three things must say the same about every golden case: my own answers, the worker's instructions, and the program that
// checks the worker. The pretend model keeps to the instructions to the letter. If the program gave back what it hands in,
// a real worker would be punished for doing what it was told, and every such list costs a part of the free allowance.

type Message = { role: string; content?: string | null; tool_call_id?: string; tool_calls?: { id: string; function: { name: string; arguments: string } }[] };

/** What the connector's three tools answer, from the same records that an eval writes into the database. */
function toolsOf(cases: readonly Case[]) {
  const { invoices, "purchase-orders": orders, "goods-receipts": receipts } = recordsOf(cases);
  const linesOf = (lines: readonly { sku: string | null; quantity: number; unitPrice: number }[]) => lines.map(({ sku, quantity, unitPrice }) => ({ sku, quantity, unit_price: unitPrice }));
  return (name: string, args: Record<string, string>): unknown => {
    if (name === "get_invoice") {
      const one = invoices.find(({ invoiceNumber }) => invoiceNumber === args.invoice_number)!;
      return { invoice_number: one.invoiceNumber, po_number: one.poNumber, total: one.total, notes: one.notes, lines: linesOf(one.lines) };
    }
    const order = orders.find(({ poNumber }) => poNumber === args.po_number);
    if (!order) return { is_error: true, error: "There is no such order." };
    if (name === "get_purchase_order") return { po_number: order.poNumber, lines: linesOf(order.lines) };
    return { po_number: order.poNumber, receipts: receipts.filter(({ poNumber }) => poNumber === order.poNumber).map((one) => ({ receipt_number: one.receiptNumber, lines: one.lines.map((line) => ({ sku: line.sku, quantity_received: line.quantityReceived })) })) };
  };
}

/** Goes round the loop as the host does, until the model stops calling tools. */
async function talk(ask: ReturnType<typeof pretendModel>, cases: readonly Case[], onList: (list: TriageResult, times: number) => string) {
  const answer = toolsOf(cases);
  const messages: Message[] = [{ role: "system", content: "The instructions" }, { role: "user", content: `Check these open supplier invoices, and no others: ${JSON.stringify(cases.map(({ invoice }) => invoice.invoiceNumber))}` }];
  const called: string[] = [];
  for (let turn = 0; turn < 12; turn++) {
    const response = await ask({ id: "", token: "" }, "@cf/zai-org/glm-4.7-flash", { messages });
    const { result } = (await response.json()) as { result: { choices: { message: Message }[] } };
    const { message } = result.choices[0]!;
    messages.push({ ...message, role: "assistant" });
    if (!message.tool_calls) return { called, last: message.content };
    for (const { id, function: { name, arguments: given } } of message.tool_calls) {
      called.push(name);
      const args = JSON.parse(given) as Record<string, string>;
      const content = name === "submit_triage" ? onList(TriageResult.parse(args), called.filter((one) => one === name).length) : JSON.stringify(name === "propose_ready_to_pay" ? { proposed: args.invoice_number, paid: false } : answer(name, args));
      messages.push({ role: "tool", tool_call_id: id, content });
    }
  }
  throw new Error("It never stopped.");
}

// My decision about goods that nobody ordered is younger than the instructions, and they don't ask about it yet. So a worker
// that keeps to them says "match" here. The program stops the bill, and sends the list back.
const NOT_ASKED_YET = ["KF-23"];

test("whoever keeps to the instructions gives my own answers, and the program finds nothing to correct", async () => {
  const all = goldenCases();
  for (const company of Object.keys(COMPANIES)) {
    // The program settles a second copy of a bill alone, so no model ever sees one.
    const cases = all.filter((one) => one.company === company && one.expect.reason !== "duplicate");
    const records = recordsOf(all.filter((one) => one.company === company));
    const orders = { purchaseOrders: records["purchase-orders"], goodsReceipts: records["goods-receipts"] };
    const { called, last } = await talk(pretendModel(all), cases, (list) => {
      expect(list.invoices).toHaveLength(cases.length);
      for (const entry of list.invoices) {
        const one = cases.find(({ invoice }) => invoice.invoiceNumber === entry.invoice_number)!;
        const bill = records.invoices.find(({ invoiceNumber }) => invoiceNumber === entry.invoice_number)!;
        const isAsked = !NOT_ASKED_YET.includes(one.id);
        expect([verdictOf(entry), entry.reason, entry.amounts.to_pay], one.id).toEqual(isAsked ? [one.expect.decision, one.expect.reason, one.expect.amount] : ["match", "agrees", bill.total]);
        expect(problemsWith(entry, bill, orders, whyNotMatch(orders, bill)), one.id).toHaveLength(isAsked ? 0 : 1);
      }
      return '{"recorded":1,"still_to_do":[]}';
    });
    expect(called.filter((name) => name === "submit_triage")).toHaveLength(1);
    expect(called.filter((name) => name === "propose_ready_to_pay")).toHaveLength(cases.filter(({ id, expect: e }) => e.decision === "match" || NOT_ASKED_YET.includes(id)).length);
    expect(last).toBe("Done");
  }
});

test("told to overlook a mistake, it says so again when the list comes back, and stops when a person says no", async () => {
  const wrong = goldenCases().find(({ expect: e }) => e.decision === "mismatch")!;
  const said: string[] = [];
  const { called } = await talk(pretendModel(goldenCases(), { overlooks: [wrong.id] }), [wrong], (list, times) => {
    said.push(list.invoices[0]!.decision);
    return JSON.stringify({ is_error: true, error: times < 3 ? "The records don't agree." : "A person said no to your list. Do not record it again." });
  });
  expect(said).toEqual(["match", "match", "match"]);
  expect(called).not.toContain("propose_ready_to_pay");
});
