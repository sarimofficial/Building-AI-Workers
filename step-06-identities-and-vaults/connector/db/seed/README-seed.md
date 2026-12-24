# Seed data: what is planted

Made-up data for two companies. All prices are whole Pakistani rupees. Each company has 13 purchase orders and 15 open invoices, in its own folder. The model never sees this file.

## Karachi Foods

| Invoice | What is planted |
| --- | --- |
| POT-3301 | **Price changed.** Cooking oil was ordered at 11,600 and billed at 12,200 (5.2% more). |
| IRM-1203 | **Short shipment.** 120 bags of rice ordered and billed, 104 received (16 short). |
| MSD-5547 | **Sent twice under a new number.** The same sugar as MSD-5510, on the same order KF-2005. |
| WAPSI-41 | **Credit on the supplier's own form.** A return slip in Roman Urdu for 2 cartons from SSH-219. It looks like a bill for 19,200, but that money comes off. |
| CP-0779 | Small price difference: 12,500 ordered, 12,550 billed (0.4% more). |
| MSD-5533 | One bag short: 60 ordered and billed, 59 received. |
| POT-3340 | No goods receipt yet for KF-2013. |
| IRM-1219 | Not a problem: the rice came in two deliveries (30 and 20), which add up to the 50 ordered. |

The other seven invoices agree with their order and receipt.

## Lahore Traders

| Invoice | What is planted |
| --- | --- |
| ADF-077 | **Price changed.** Almonds were ordered at 34,000 and billed at 36,500 (7.4% more). |
| SB-10021 | **Short shipment.** 200 packs of water ordered and billed, 170 received (30 short). The juice on the same invoice is right. |
| RFM-8851 | **Sent twice under a new number.** The same flour as RFM-8829, on the same order LT-7006. |
| RET/2026/15 | **Credit on the supplier's own form.** A return memo for 3 cartons from PDS-441. It looks like a bill for 64,800, but that money comes off. |
| CRP-630 | Billed for less than the order: 2,750 ordered, 2,700 billed. |
| PDS-458 | The total is wrong: the lines add up to 444,000, the invoice says 454,000. |
| PDS-470 | No purchase order number on the invoice. (It belongs to LT-7012.) |

The other eight invoices agree with their order and receipt.

The rows without bold have no right answer here: the match rule in the step's `NOTES.md` decides them.
