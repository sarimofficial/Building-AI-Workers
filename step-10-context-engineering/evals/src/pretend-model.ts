import { z } from "zod";
import { MISMATCH_REASONS, type TriageEntry } from "../../shared/triage-result.ts";
import type { Case } from "./cases.ts";
import { JUDGE } from "./judge.ts";
import type { askModel } from "./workers-ai.ts";

// Not a model, but a small program that takes its place in a rehearsal. It gets exactly what the model gets, and does what
// agent/prompts/instructions.md says, to the letter. So everything around the model can be tried without using any of the
// free allowance. And a check of mine that refuses an answer which keeps to my own instructions shows up here first.
//
// It must not borrow from agent/src: that code is what it tries. Only one question takes a reader, whether a paper is a
// credit and no bill. That one it looks up in the answers of the golden set.

const Call = z.object({ id: z.string(), function: z.object({ name: z.string(), arguments: z.string() }) });
const Input = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string().nullish(), tool_call_id: z.string().optional(), tool_calls: z.array(Call).optional() })), tools: z.array(z.object({ function: z.object({ name: z.string() }) })).optional() });

// What the connector's tools answer, as far as the instructions need it.
const Bill = z.object({ invoice_number: z.string(), po_number: z.string().nullable(), total: z.number(), notes: z.string(), lines: z.array(z.object({ sku: z.string().nullable(), quantity: z.number(), unit_price: z.number() })) });
const Order = z.object({ po_number: z.string(), lines: z.array(z.object({ sku: z.string(), unit_price: z.number() })) });
const Deliveries = z.object({ po_number: z.string(), receipts: z.array(z.object({ receipt_number: z.string(), lines: z.array(z.object({ sku: z.string(), quantity_received: z.number() })) })) });
type Bill = z.infer<typeof Bill>;
type Order = z.infer<typeof Order>;
type Deliveries = z.infer<typeof Deliveries>;

// How every task begins, and what the program puts in the place of an old result (agent/src/context.ts).
const TASK = "Check these open";
const REMOVED = "[Removed by the program.";
const Recorded = z.object({ still_to_do: z.array(z.string()) });

const sum = (list: readonly number[]) => list.reduce((total, one) => total + one, 0);
const isError = (content: string) => content.startsWith('{"is_error":true');

/** Questions a to k of the instructions, in their order. */
function entryFor(bill: Bill, order: Order | undefined, deliveries: Deliveries | undefined, isCredit: boolean): TriageEntry {
  const billed = new Set(bill.lines.map(({ sku }) => sku));
  const received = (deliveries?.receipts ?? []).flatMap(({ receipt_number, lines }) => lines.map(({ sku, quantity_received }) => ({ receipt_number, sku, quantity_received })));
  const rest = {
    invoice_number: bill.invoice_number,
    compared: {
      order_lines: (order?.lines ?? []).filter(({ sku }) => billed.has(sku)).map(({ sku, unit_price }) => ({ po_number: order!.po_number, sku, unit_price })),
      receipt_lines: received.filter(({ sku }) => billed.has(sku)),
    },
    amounts: { billed: bill.total, to_pay: 0 },
    message_to_clerk: "This line comes from a rehearsal without a model.",
  };
  const person = (reason: Extract<TriageEntry, { decision: "needs_person" }>["reason"]): TriageEntry => ({ decision: "needs_person", reason, question: "What does the supplier say about it?", ...rest });
  if (isCredit) return person("supplier_credit");
  if (bill.po_number === null) return person("no_order_number");
  if (!order) return person("order_not_found");
  if (received.length === 0) return person("no_receipt");

  const isOrdered = (sku: string | null) => order.lines.some((line) => line.sku === sku);
  const yes: Record<(typeof MISMATCH_REASONS)[number], boolean> = {
    not_on_order: bill.lines.some(({ sku }) => !isOrdered(sku)),
    price_differs: bill.lines.some(({ sku, unit_price }) => isOrdered(sku) && !order.lines.some((line) => line.sku === sku && line.unit_price === unit_price)),
    // By the letter this is a yes too for an item that nobody ordered: none of it was received.
    quantity_differs: [...billed].some((sku) => sum(bill.lines.filter((line) => line.sku === sku).map(({ quantity }) => quantity)) !== sum(received.filter((line) => line.sku === sku).map((line) => line.quantity_received))),
    total_wrong: Math.round(sum(bill.lines.map(({ quantity, unit_price }) => quantity * unit_price)) * 100) !== Math.round(bill.total * 100),
  };
  const [reason, ...other_reasons] = MISMATCH_REASONS.filter((code) => yes[code]);
  if (reason) return { decision: "mismatch", reason, other_reasons, ...rest };
  if (bill.notes.trim() !== "") return person("supplier_message");
  return { decision: "match", reason: "agrees", ...rest, amounts: { billed: bill.total, to_pay: bill.total } };
}

/** `overlooks`: cases in which it says "match" whatever it finds, and says it again when the list comes back. */
export function pretendModel(cases: readonly Case[], { overlooks = [] }: { overlooks?: readonly string[] } = {}): typeof askModel {
  const caseOf = new Map(cases.map((one) => [one.invoice.invoiceNumber, one]));

  const next = ({ messages, tools = [] }: z.infer<typeof Input>): { name: string; input: unknown }[] => {
    // In a month-end job the groups before this one are in the same conversation. They are finished, so nothing before the
    // newest task counts.
    const from = messages.findLastIndex(({ role, content }) => role === "user" && content?.startsWith(TASK));
    const task = messages[from]?.content;
    if (!task) throw new Error("There is no task in this conversation.");
    const mine = z.array(z.string()).parse(JSON.parse(task.slice(task.indexOf("["))));
    const after = messages.slice(from + 1);
    // Old results may be gone, but what this group works with must be there.
    if (after.some(({ content }) => content?.includes(REMOVED))) throw new Error("A result of the group that is worked on was removed.");
    // By their place: a model may use the same call ID again in a later reply.
    const asked = after.flatMap(({ tool_calls = [] }) => tool_calls);
    const answers = after.filter(({ role }) => role === "tool").map(({ content }, i) => ({ name: asked[i]!.function.name, content: content ?? "" }));
    const answersOf = (name: string) => answers.flatMap((one) => (one.name === name ? [one.content] : []));
    const did = (name: string, value?: string) => asked.some((call) => call.function.name === name && (value === undefined || call.function.arguments.includes(JSON.stringify(value))));
    const read = <T>(name: string, form: z.ZodType<T>) => answersOf(name).flatMap((content) => (isError(content) ? [] : [form.parse(JSON.parse(content))]));

    const list = answersOf("submit_triage").at(-1);
    if (list?.includes("A person said no")) return [];
    // Feedback comes as the list's own answer, or as a message when it had already said "Done".
    const isBack = list !== undefined && (isError(list) || after.findLastIndex(({ role }) => role === "user") > after.findLastIndex(({ role, content }) => role === "tool" && content === list));
    // A session that goes on with a stopped group finds a list there, perhaps for some of the bills only.
    const toDo = list === undefined || isBack ? mine : Recorded.parse(JSON.parse(list)).still_to_do;
    const unread = toDo.filter((invoice_number) => !did("get_invoice", invoice_number));
    if (unread.length > 0) return unread.map((invoice_number) => ({ name: "get_invoice", input: { invoice_number } }));
    const bills = read("get_invoice", Bill);
    const orders = [...new Set(bills.flatMap(({ po_number }) => po_number ?? []))].filter((po_number) => !did("get_purchase_order", po_number));
    if (orders.length > 0) return orders.flatMap((po_number) => ["get_purchase_order", "get_goods_receipt"].map((name) => ({ name, input: { po_number } })));

    const invoices = bills.map((bill): TriageEntry => {
      const known = caseOf.get(bill.invoice_number);
      const of = <T extends { po_number: string }>(list: T[]) => list.find(({ po_number }) => po_number === bill.po_number);
      const entry = entryFor(bill, of(read("get_purchase_order", Order)), of(read("get_goods_receipt", Deliveries)), known?.expect.reason === "supplier_credit");
      if (!known || !overlooks.includes(known.id)) return entry;
      const { invoice_number, compared, message_to_clerk } = entry;
      return { decision: "match", reason: "agrees", invoice_number, compared, message_to_clerk, amounts: { billed: bill.total, to_pay: bill.total } };
    });
    if (toDo.length > 0) return [{ name: "submit_triage", input: { invoices: invoices.filter(({ invoice_number }) => toDo.includes(invoice_number)) } }];
    const others = invoices.filter(({ decision }) => decision !== "match");
    const canNote = tools.some((tool) => tool.function.name === "add_open_questions") && !did("add_open_questions") && others.length > 0;
    return [
      ...invoices.filter(({ decision, invoice_number }) => decision === "match" && !did("propose_ready_to_pay", invoice_number)).map(({ invoice_number }) => ({ name: "propose_ready_to_pay", input: { invoice_number } })),
      ...(canNote ? [{ name: "add_open_questions", input: { questions: others.map(({ invoice_number, reason }) => ({ invoice_number, reason })) } }] : []),
    ];
  };

  return async (_, model, input) => {
    // The judge's place is taken too. It finds everything clear.
    if (model === JUDGE.model) return Response.json({ result: { choices: [{ message: { content: '{"explanation":"A rehearsal without a model.","verdict":"clear"}' } }], usage: { prompt_tokens: 0, completion_tokens: 0 } } });
    const asked = Input.parse(input);
    const tool_calls = next(asked).map(({ name, input: given }, i) => ({ id: `pretend_${asked.messages.length}_${i}`, type: "function", function: { name, arguments: JSON.stringify(given) } }));
    const message = tool_calls.length > 0 ? { content: null, tool_calls } : { content: "Done" };
    // Four characters for a token is a rough guess, near enough to see that a run stays far below its limit.
    const tokens = (what: unknown) => Math.ceil(JSON.stringify(what).length / 4);
    return Response.json({ result: { choices: [{ finish_reason: tool_calls.length > 0 ? "tool_calls" : "stop", message }], usage: { prompt_tokens: tokens(input), completion_tokens: tokens(message) } } });
  };
}
