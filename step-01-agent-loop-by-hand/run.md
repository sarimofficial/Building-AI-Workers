# Step 01 run: one real triage

- **When:** 22 December 2026
- **Command:** `npm run triage -- --company karachi-foods`, in `worker/`
- **Model:** `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free plan)
- **Result:** all 15 invoices judged by the match rule in `NOTES.md`, including the changed price (POT-3301), the short shipment (IRM-1203), the duplicate (MSD-5547) and the credit slip (WAPSI-41)

The request ids are Cloudflare's `cf-ray` ids, printed on each turn.

```text
Company: karachi-foods
Model: @cf/zai-org/glm-4.7-flash

turn 1  request a6de633a0dbe4929-KHI  stopped: tool_calls  tokens 842 in, 126 out
    list_open_invoices {}
turn 2  request a6de6345ceb54929-KHI  stopped: tool_calls  tokens 2302 in, 875 out
    get_purchase_order {"purchase_order_number": "KF-2001"}
    get_purchase_order {"purchase_order_number": "KF-2002"}
    get_purchase_order {"purchase_order_number": "KF-2003"}
    get_purchase_order {"purchase_order_number": "KF-2004"}
    get_purchase_order {"purchase_order_number": "KF-2005"}
    get_purchase_order {"purchase_order_number": "KF-2006"}
    get_purchase_order {"purchase_order_number": "KF-2007"}
    get_purchase_order {"purchase_order_number": "KF-2008"}
    get_purchase_order {"purchase_order_number": "KF-2009"}
    get_purchase_order {"purchase_order_number": "KF-2010"}
    get_purchase_order {"purchase_order_number": "KF-2011"}
    get_purchase_order {"purchase_order_number": "KF-2012"}
    get_purchase_order {"purchase_order_number": "KF-2013"}
turn 3  request a6de63a59fb74929-KHI  stopped: tool_calls  tokens 4054 in, 230 out
    get_goods_receipt {"purchase_order_number": "KF-2001"}
    get_goods_receipt {"purchase_order_number": "KF-2002"}
    get_goods_receipt {"purchase_order_number": "KF-2003"}
    get_goods_receipt {"purchase_order_number": "KF-2004"}
    get_goods_receipt {"purchase_order_number": "KF-2005"}
    get_goods_receipt {"purchase_order_number": "KF-2006"}
    get_goods_receipt {"purchase_order_number": "KF-2007"}
    get_goods_receipt {"purchase_order_number": "KF-2008"}
    get_goods_receipt {"purchase_order_number": "KF-2009"}
    get_goods_receipt {"purchase_order_number": "KF-2010"}
    get_goods_receipt {"purchase_order_number": "KF-2011"}
    get_goods_receipt {"purchase_order_number": "KF-2012"}
    get_goods_receipt {"purchase_order_number": "KF-2013"}
turn 4  request a6de63b55a794929-KHI  stopped: stop  tokens 5040 in, 3449 out

The loop ended: the model finished. 4 turns, 12238 tokens in, 4680 out.

IRM-1187  match           unit price 7200, ordered at 7200
POT-3301  mismatch        billed 12200, ordered at 11600
CP-0764   match           unit price 2400, ordered at 2400; unit price 1800, ordered at 1800
SSH-219   match           unit price 9600, ordered at 9600
MSD-5510  match           unit price 6900, ordered at 6900
IRM-1203  mismatch        billed 120, received 104
POT-3318  match           unit price 6300, ordered at 6300
SSH-226   match           unit price 8400, ordered at 8400; unit price 15600, ordered at 15600
CP-0779   mismatch        billed 12550, ordered at 12500
MSD-5533  mismatch        billed 60, received 59
MSD-5547  needs a person  duplicate of MSD-5510
IRM-1219  match           unit price 6100, ordered at 6100
SSH-234   match           unit price 900, ordered at 900
POT-3340  needs a person  no goods receipt yet
WAPSI-41  needs a person  no purchase order number
```

## Every run that day, compared with the match rule

The same data and rule don't give the same answer every time, so one good run proves little.

| Run | Company | Right | What went wrong |
| --- | --- | --- | --- |
| 1, first prompt | Karachi Foods | 13 of 15 | Called the duplicate MSD-5547 a match, and POT-3340 (no receipt yet) a mismatch |
| 2, clearer prompt | Karachi Foods | 14 of 15 | Marked the original invoice MSD-5510 as a duplicate too |
| 3 | Karachi Foods | 15 of 15 | |
| 4 | Lahore Traders | none | Stopped by a 100-second limit before it finished |
| 5 | Lahore Traders | 12 of 15 | Called PDS-470 (no order number) a match; gave no single clear verdict for RFM-8801 and SB-10063, so the program sent both to a person |
| 6 | Lahore Traders | none | Stopped by a 110-second limit, on its sixth turn |
| 7, the run above | Karachi Foods | 15 of 15 | |
| 8 | Lahore Traders | 14 of 15 | Called PDS-458 a match, though its total is 10,000 rupees too high |
| 9, in the app's terminal (shown in `trace.png`, first request `a6de673eff4352a1-KHI`) | Karachi Foods | 15 of 15 | Gave no reason for the matches or for WAPSI-41 |
| 10, in the app's terminal (first request `a6dea7437ee00241-KHI`) | Karachi Foods | 12 of 15 | Called MSD-5547, POT-3340 and WAPSI-41 a mismatch instead of needs a person, though the reasons it gave were right |

After run 1 the prompt changed: the rule became a list of questions in a fixed order. Runs 2 to 10 use that prompt. Before run 7 the program also began to print the model's raw answer when it can't read part of it.
