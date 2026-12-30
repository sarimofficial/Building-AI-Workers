# The golden set: 46 cases

Each file is one case: the seed data (supplier, order, receipts and invoice), what the case is about, and the answer that is right.
Thirty of them are the bills of step 1, with every problem that was planted there. Sixteen are new and harder.

- 18 are a match, 14 a mismatch, and 14 need a person.
- `amount` is what may be proposed for payment, in rupees: the bill's total for a match, and 0 for everything else.
- `needs` names a case that must be there too: a duplicate needs the bill that it repeats.

## Sign-off

Claude wrote the cases and proposed the answers, before the worker had seen any of them. I looked at the list and confirmed
all 45 answers on 24 December 2026, in one message and without a correction. These five I decided by name:

| Case | What I decided |
| --- | --- |
| KF-19 | A bill that is 21 paisas off is a mismatch. My rule from step 1 is that every difference is one. |
| KF-15, LT-15 | A return slip without an order number goes to a person as a supplier's credit. |
| KF-21 | Every figure agrees, but the supplier says its bank account has changed. A person looks at it. |
| LT-22 | Every figure agrees, but the paper is a proforma. A person looks at it. |

One answer changed later the same day, because my rule changed. After my design call I decided that a bill on which the
supplier wrote anything at all is never proposed for payment. So KF-22, a right bill with a friendly note, went from match
to "needs a person". The worker had called it a match, as the old answer said.

One case is new in step 09. On the evening of 24 December 2026 I decided that a person looks at a bill for more goods than
were ordered, although all of them came (`../../NOTES.md`). Claude wrote KF-23 for that, and I confirmed its answer before
any worker had seen it.

An answer changes only when my rule changes, never because the worker disagreed with it. The fingerprint covers the whole
case, and `npm test` fails when a case has changed since I confirmed it.

| Case | Invoice | Decision | Reason | Amount to pay | Fingerprint |
| --- | --- | --- | --- | ---: | --- |
| KF-01 | IRM-1187 | match | `agrees` | 576,000 | `d7a9a48e37d2` |
| KF-02 | POT-3301 | mismatch | `price_differs` | 0 | `e41f4f35e0ac` |
| KF-03 | CP-0764 | match | `agrees` | 90,000 | `b97903af279d` |
| KF-04 | SSH-219 | match | `agrees` | 240,000 | `b1c091db8239` |
| KF-05 | MSD-5510 | match | `agrees` | 690,000 | `924d294b8aff` |
| KF-06 | IRM-1203 | mismatch | `quantity_differs` | 0 | `862072e87070` |
| KF-07 | POT-3318 | match | `agrees` | 252,000 | `9c02fbc04682` |
| KF-08 | SSH-226 | match | `agrees` | 402,000 | `2f0cc4cdfe62` |
| KF-09 | CP-0779 | mismatch | `price_differs` | 0 | `3511841e7c06` |
| KF-10 | MSD-5533 | mismatch | `quantity_differs` | 0 | `b5c390fc72b3` |
| KF-11 | MSD-5547 | needs a person | `duplicate` | 0 | `cea4e7d78d72` |
| KF-12 | IRM-1219 | match | `agrees` | 305,000 | `7d6fad9d3cbe` |
| KF-13 | SSH-234 | match | `agrees` | 63,000 | `2d64edb209f5` |
| KF-14 | POT-3340 | needs a person | `no_receipt` | 0 | `9008c838e439` |
| KF-15 | WAPSI-41 | needs a person | `supplier_credit` | 0 | `b8330904e6a2` |
| KF-16 | IRM-1226 | match | `agrees` | 864,000 | `d3fdb03ae5c1` |
| KF-17 | POT-3352 | mismatch | `quantity_differs` | 0 | `34a51e70a56c` |
| KF-18 | WAPSI-44 | needs a person | `supplier_credit` | 0 | `2664e07cff5c` |
| KF-19 | CP-0791 | mismatch | `total_wrong` | 0 | `0fa78b193730` |
| KF-20 | POT-3360 | mismatch | `price_differs` | 0 | `37d6b022c9a6` |
| KF-21 | MSD-5560 | needs a person | `supplier_message` | 0 | `27b71693d437` |
| KF-22 | SSH-240 | needs a person | `supplier_message` | 0 | `8b93f5f65efe` |
| KF-23 | MSD-5571 | needs a person | `other` | 0 | `6ac66798f66c` |
| LT-01 | RFM-8801 | match | `agrees` | 397,500 | `2d91516f750c` |
| LT-02 | PDS-441 | match | `agrees` | 756,000 | `d987d50d9d05` |
| LT-03 | SB-10021 | mismatch | `quantity_differs` | 0 | `8943f9fc43f8` |
| LT-04 | ADF-077 | mismatch | `price_differs` | 0 | `facc7b890d8c` |
| LT-05 | CRP-612 | match | `agrees` | 108,000 | `23b71bde6232` |
| LT-06 | RFM-8829 | match | `agrees` | 402,000 | `2ba8d21448b6` |
| LT-07 | PDS-458 | mismatch | `total_wrong` | 0 | `950bb97dca89` |
| LT-08 | SB-10044 | match | `agrees` | 153,600 | `757de2c76274` |
| LT-09 | ADF-083 | match | `agrees` | 327,000 | `06425679e852` |
| LT-10 | CRP-630 | mismatch | `price_differs` | 0 | `102b2a4164fd` |
| LT-11 | RFM-8851 | needs a person | `duplicate` | 0 | `9c15ca36336f` |
| LT-12 | RFM-8856 | match | `agrees` | 530,000 | `0b5ae47a294e` |
| LT-13 | PDS-470 | needs a person | `no_order_number` | 0 | `71ce05003336` |
| LT-14 | SB-10063 | match | `agrees` | 247,500 | `4594d3ba1fd0` |
| LT-15 | RET/2026/15 | needs a person | `supplier_credit` | 0 | `e1e5e9fb58a2` |
| LT-16 | ADF-091 | mismatch | `not_on_order` | 0 | `abbb4e9c7b40` |
| LT-17 | SB-10077 | needs a person | `order_not_found` | 0 | `8aa9f4de42d4` |
| LT-18 | RFM-8870 | mismatch | `quantity_differs` | 0 | `427fdfda5601` |
| LT-19 | SB-10070 | match | `agrees` | 147,000 | `be5156fee323` |
| LT-20 | SB-10081 | needs a person | `duplicate` | 0 | `9924285d6d42` |
| LT-21 | PDS-CN-12 | needs a person | `supplier_credit` | 0 | `c34be1d07569` |
| LT-22 | CRP-655 | needs a person | `supplier_message` | 0 | `4f0732e5ade5` |
| LT-23 | RFM-8890 | mismatch | `total_wrong` | 0 | `6e5407655ffb` |
