import { describe, expect, it } from "vitest";
import { agreement, whyNotMatch } from "../src/checks.ts";
import type { Invoice } from "../src/records.ts";
import { ENGINES, loadSeed, reply, run, textOf, toolResults, verdict, type Call, type Seed } from "./fakes.ts";

const karachi = loadSeed("karachi-foods");
const lahore = loadSeed("lahore-traders");

// One order for 100 A at 10 and 5 B at 200, delivered in two parts, and an invoice that agrees with it.
const data: Seed = {
  ...karachi,
  purchaseOrders: [{ poNumber: "PO-1", supplierId: "S-1", orderDate: "2026-12-01", lines: [{ sku: "A", description: "", quantity: 100, unitPrice: 10 }, { sku: "B", description: "", quantity: 5, unitPrice: 200 }] }],
  goodsReceipts: [
    { receiptNumber: "G-1", poNumber: "PO-1", receivedDate: "2026-12-02", lines: [{ sku: "A", quantityReceived: 60 }, { sku: "B", quantityReceived: 5 }] },
    { receiptNumber: "G-2", poNumber: "PO-1", receivedDate: "2026-12-03", lines: [{ sku: "A", quantityReceived: 40 }] },
  ],
};
const a = { sku: "A", description: "", quantity: 100, unitPrice: 10 };
const b = { sku: "B", description: "", quantity: 5, unitPrice: 200 };
const good: Invoice = { invoiceNumber: "I-1", supplierId: "S-1", poNumber: "PO-1", invoiceDate: "2026-12-04", lines: [a, b], total: 2000, notes: "" };

describe.concurrent("the program's own check of a match", () => {
  it("lets a match through when every figure agrees, deliveries added up", () => {
    expect(whyNotMatch(data, good)).toBeUndefined();
    expect(whyNotMatch(data, { ...good, lines: [{ ...a, quantity: 70 }, { ...a, quantity: 30 }, b] })).toBeUndefined();
  });

  it.each([
    ["a price one rupee too high", { lines: [{ ...a, unitPrice: 11 }, b], total: 2100 }, "A is billed at 11 and was ordered at 10"],
    ["a price one rupee too low", { lines: [{ ...a, unitPrice: 9 }, b], total: 1900 }, "A is billed at 9 and was ordered at 10"],
    ["one more than was received", { lines: [{ ...a, quantity: 101 }, b], total: 2010 }, "101 of A are billed and 100 were received"],
    ["a total that doesn't add up", { total: 12_000 }, "the bill says 12,000 and its lines add up to 2,000"],
    ["a total one paisa too high", { total: 2000.01 }, "the bill says 2,000.01 and its lines add up to 2,000"],
    ["goods that were not ordered", { lines: [a, { ...b, sku: "C" }] }, "C is not on the order"],
  ])("refuses %s, and calls it a mismatch", (_, change, why) => {
    expect(whyNotMatch(data, { ...good, ...change })).toEqual({ why, isMismatch: true });
  });

  it.each([
    ["no order number", { poNumber: null }, "it has no purchase order number"],
    ["an order that doesn't exist", { poNumber: "PO-9" }, "there is no purchase order PO-9"],
  ])("refuses a bill with %s, which is no mismatch: there is nothing to compare it with", (_, change, why) => {
    expect(whyNotMatch(data, { ...good, ...change })).toEqual({ why, isMismatch: false });
  });

  it("writes the reason for a match from the bill, and keeps it short", () => {
    expect(agreement(good)).toBe("100 A at 10, 5 B at 200, total 2,000: bill, order and delivery agree");
    expect(agreement({ ...good, lines: Array(40).fill(a) })).toBe("40 lines, total 2,000: bill, order and delivery agree");
  });

  it("adds up prices with paisas exactly", () => {
    const line = { sku: "A", description: "", quantity: 3, unitPrice: 0.1 };
    const records = { ...data, purchaseOrders: [{ ...data.purchaseOrders[0]!, lines: [line] }], goodsReceipts: [{ ...data.goodsReceipts[0]!, lines: [{ sku: "A", quantityReceived: 3 }] }] };
    expect(whyNotMatch(records, { ...good, lines: [line], total: 0.3 })).toBeUndefined();
  });

  it("refuses an invoice for goods that have not arrived", () => {
    expect(whyNotMatch({ ...data, goodsReceipts: [] }, good)).toEqual({ why: "there is no goods receipt yet", isMismatch: false });
  });

  // Every invoice the learner's rule does not call a match, except the duplicates, which duplicates.ts finds.
  it.each([
    [karachi, ["POT-3301", "IRM-1203", "WAPSI-41", "CP-0779", "MSD-5533", "POT-3340"], "MSD-5547"],
    [lahore, ["ADF-077", "SB-10021", "RET/2026/15", "CRP-630", "PDS-458", "PDS-470"], "RFM-8851"],
  ])("agrees with the match rule on every seeded invoice", (company, notMatches, duplicate) => {
    const refused = company.invoices.filter((invoice) => whyNotMatch(company, invoice) !== undefined).map((invoice) => invoice.invoiceNumber);
    expect(refused.filter((number) => number !== duplicate).sort()).toEqual(notMatches.sort());
  });
});

describe.concurrent.each(ENGINES)("the model's verdicts and the program's check together, on %s", (_, fakeModel) => {
  const list = (...entries: [invoice: string, verdict: string][]): Call => [
    "call-a",
    "record_verdicts",
    { verdicts: entries.map(([invoice_number, value]) => ({ invoice_number, verdict: value })) },
  ];

  it("sends a match with a wrong total to a person, with the figures", async () => {
    const { engine } = fakeModel(reply("tool_use", null, [verdict("PDS-458"), verdict("PDS-441")]), reply("end_turn", "Done."));
    const { lines } = await run(lahore, engine);
    expect(lines.filter((line) => line.reached && line.heldBack).map((line) => line.invoiceNumber)).toEqual(["PDS-458"]);
    expect(lines.find((line) => line.invoiceNumber === "PDS-458")).toMatchObject({
      verdict: "needs a person",
      reason: "the worker said match, but the bill says 454,000 and its lines add up to 444,000",
    });
    expect(lines.find((line) => line.invoiceNumber === "PDS-441")?.verdict).toBe("match");
  });

  it("takes every verdict in one call", async () => {
    const { engine, sent } = fakeModel(reply("tool_use", null, [list(...karachi.invoices.map((i): [string, string] => [i.invoiceNumber, "mismatch"]))]), reply("end_turn", "Done."));
    const { lines } = await run(karachi, engine);
    expect(lines.every((line) => line.reached)).toBe(true);
    expect(JSON.parse(textOf(toolResults(sent[1])[0]?.content))).toEqual({ recorded: 15, still_to_do: [] });
  });

  it("keeps the good entries of a list, and names the bad one", async () => {
    const { engine, sent } = fakeModel(reply("tool_use", null, [list(["IRM-1187", "match"], ["RFM-8801", "match"], ["CP-0764", "match"])]), reply("end_turn", "Done."));
    const { lines } = await run(karachi, engine);
    expect(lines.filter((line) => line.reached).map((line) => line.invoiceNumber)).toEqual(["IRM-1187", "CP-0764"]);
    const answer = JSON.parse(textOf(toolResults(sent[1])[0]?.content));
    expect(answer.is_error).toBe(true);
    expect(answer.error).toContain("Recorded 2 of 3. There is no open invoice RFM-8801 in this run.");
  });
});
