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

const GONE = "[Removed by the program. That group is finished.]";
const TOOLS = [{ function: { name: "add_open_questions" } }];
const taskFor = (cases: readonly Case[]): Message => ({ role: "user", content: `Check these open supplier invoices, and no others: ${JSON.stringify(cases.map(({ invoice }) => invoice.invoiceNumber))}` });
const ask = async (messages: Message[], tools?: typeof TOOLS) => {
  const response = await pretendModel(goldenCases())({ id: "", token: "" }, "@cf/zai-org/glm-4.7-flash", { messages, ...(tools && { tools }) });
  const { result } = (await response.json()) as { result: { choices: { message: Message }[] } };
  return result.choices[0]!.message;
};
const namesIn = ({ tool_calls = [] }: Message) => tool_calls.map((call) => call.function.name);
/** A reply and its results, with the same call IDs in every group, as a real model gives them. */
const step = ({ tool_calls = [] }: Message, content: (name: string, args: Record<string, string>) => unknown): Message[] => {
  const calls = tool_calls.map((call, i) => ({ ...call, id: `call_${i}` }));
  const said = calls.map(({ id, function: { name, arguments: given } }): Message => {
    const what = content(name, JSON.parse(given) as Record<string, string>);
    return { role: "tool", tool_call_id: id, content: typeof what === "string" ? what : JSON.stringify(what) };
  });
  return [{ role: "assistant", content: null, tool_calls: calls }, ...said];
};

test("in a long conversation it works on the newest group only, whatever was taken out of the groups before it", async () => {
  const karachi = goldenCases().filter(({ company, expect: e }) => company === "karachi-foods" && e.reason !== "duplicate");
  const [before, now] = [karachi.slice(0, 2), karachi.slice(2, 8)];
  const answer = toolsOf(karachi);
  const messages: Message[] = [{ role: "system", content: "The instructions" }, taskFor(before)];
  messages.push(...step(await ask(messages), () => GONE), { role: "assistant", content: "Done" }, taskFor(now));

  const reads = await ask(messages, TOOLS);
  expect(reads.tool_calls!.map((call) => (JSON.parse(call.function.arguments) as { invoice_number: string }).invoice_number)).toEqual(now.map(({ invoice }) => invoice.invoiceNumber));
  messages.push(...step(reads, answer));
  messages.push(...step(await ask(messages, TOOLS), answer));
  const list = await ask(messages, TOOLS);
  expect(TriageResult.parse(JSON.parse(list.tool_calls![0]!.function.arguments)).invoices.map(({ invoice_number }) => invoice_number)).toEqual(now.map(({ invoice }) => invoice.invoiceNumber));
  messages.push(...step(list, () => ({ recorded: now.length, still_to_do: [] })));
  // Its proposals and its open questions come in one reply, and then it is done.
  const last = await ask(messages, TOOLS);
  expect(new Set(namesIn(last))).toEqual(new Set(["propose_ready_to_pay", "add_open_questions"]));
  messages.push(...step(last, () => ({ ok: true })));
  expect((await ask(messages, TOOLS)).content).toBe("Done");
});

test("it goes on with a list from an earlier session, and stops the eval when something of its own group is gone", async () => {
  const own = goldenCases().filter(({ company }) => company === "karachi-foods").slice(0, 2);
  const list: Message = { role: "assistant", content: null, tool_calls: [{ id: "resumed_list", function: { name: "submit_triage", arguments: "{}" } }] };
  const recorded = (still_to_do: string[]): Message => ({ role: "tool", tool_call_id: "resumed_list", content: JSON.stringify({ recorded: 1, still_to_do }) });
  expect((await ask([taskFor(own), list, recorded([])])).content).toBe("Done");
  const left = own[1]!.invoice.invoiceNumber;
  expect((await ask([taskFor(own), list, recorded([left])])).tool_calls!.map((call) => call.function.arguments)).toEqual([JSON.stringify({ invoice_number: left })]);
  const reads = await ask([taskFor(own)]);
  await expect(ask([taskFor(own), ...step(reads, () => GONE)])).rejects.toThrow("was removed");
});
