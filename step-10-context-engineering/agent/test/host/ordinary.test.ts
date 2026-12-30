import { describe, expect, it } from "vitest";
import { hashOf } from "../../src/resources.ts";
import { karachi } from "../pretend.ts";
import { calls, MATCHES, propose, RIGHT, says, session, verdicts } from "./driver.ts";

// What an ordinary run sends to the model, as it was before there was a month-end job. The fingerprint was made with that
// code. A run that belongs to no job must not notice that jobs exist.
const BEFORE_THE_JOBS = "32c1fcfe2facb14dbfaff3b96901f3e54d4cece238a5b8f2bdc3cc3bc6558d8f";

describe("an ordinary run, now that there are month-end jobs", () => {
  it("sends the model exactly the same requests as before", async () => {
    const s = await session({
      company: "org-ordinary",
      outerLoop: true,
      model: [
        calls(...Object.keys(RIGHT).map((invoice_number): [string, unknown] => ["get_invoice", { invoice_number }])),
        calls(...karachi().purchaseOrders.flatMap(({ poNumber: po_number }): [string, unknown][] => [["get_purchase_order", { po_number }], ["get_goods_receipt", { po_number }]])),
        verdicts({ ...RIGHT, "POT-3301": "match" }),
        verdicts(RIGHT),
        propose(...MATCHES),
        says("Done."),
      ],
    });
    await s.run();
    expect(await s.stub.check({ result: "again", feedback: "Invoice POT-3301: look again." })).toEqual({ ok: true });
    await s.run();
    expect(await s.stub.check({ result: "passed" })).toEqual({ ok: true });
    await s.run();
    await s.answerAll();
    await s.run();
    await s.answerAll(["SSH-219"]);
    expect((await s.run()).stop_reason).toEqual({ type: "end_turn" });
    expect(s.sent).toHaveLength(6);
    // The time that is left is the only part that differs from one run to the next.
    expect(await hashOf(s.sent.map(({ timeoutMs: _, ...request }) => JSON.stringify(request)))).toBe(BEFORE_THE_JOBS);
  });
});
