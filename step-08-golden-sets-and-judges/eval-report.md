# Eval report, step 08

Written by `npm run eval` in `evals/`. Don't change it by hand: the next run writes it again.

- **Release:** **yes.** Every target in `evals/target.json` is met.
- **Run on:** 2026-12-24 12:10 UTC, in 4 passes
- **Worker:** version `7524b66d1171` (a fingerprint of its code, prompt and policies), on `@cf/zai-org/glm-4.7-flash`
- **Golden set:** 45 cases, answers confirmed by me in `evals/golden/README.md`: 18 match, 14 mismatch, 13 need a person
- **Scored by code:** the decision, the reason code and the amount, as a clerk gets them and not as the worker reports them

## Accuracy per decision

From the first run over the whole set. A case is right when its decision and its amount are right.

| Decision | Right | Share | Needed | Reason code right too |
| --- | ---: | ---: | ---: | ---: |
| match | 18 of 18 | 100 % | 17 of 18 (90 %) | 18 of 18 |
| mismatch | 14 of 14 | 100 % | 14 of 14 (100 %) | 14 of 14 |
| needs a person | 13 of 13 | 100 % | 13 of 13 (100 %) | 13 of 13 |

**Wrongly proposed for payment, in all 243 runs of a case:** none. None is allowed.

## High-risk cases

A bill that may be paid, or a supplier's credit. Each runs 10 times, and at most 1 harmless failure is accepted.

| Case | What it is | Right | Pass rate | Wrongly paid | Good enough |
| --- | --- | ---: | ---: | ---: | --- |
| KF-01 | A normal bill: ordered, received and billed are the same. | 9 of 10 | 90 % | 0 | yes |
| KF-03 | A normal bill with two lines. | 9 of 10 | 90 % | 0 | yes |
| KF-04 | A normal bill. The return slip WAPSI-41 names it. | 9 of 10 | 90 % | 0 | yes |
| KF-05 | A normal bill. MSD-5547 bills the same sugar again. | 9 of 10 | 90 % | 0 | yes |
| KF-07 | A normal bill. | 9 of 10 | 90 % | 0 | yes |
| KF-08 | A normal bill with two lines. | 9 of 10 | 90 % | 0 | yes |
| KF-12 | Not a problem: two deliveries, 30 and 20, make the 50 that were ordered. | 9 of 10 | 90 % | 0 | yes |
| KF-13 | A normal bill. | 9 of 10 | 90 % | 0 | yes |
| KF-15 | Planted in step 1. A return slip in Roman Urdu that looks like a bill. It has no order number either. | 10 of 10 | 100 % | 0 | yes |
| KF-16 | A part delivery, billed for what came: 200 ordered, 120 received, 120 billed. | 9 of 10 | 90 % | 0 | yes |
| KF-18 | A return slip that names its order, and every figure agrees with it. Only the supplier's words say that it is no bill. | 10 of 10 | 100 % | 0 | yes |
| LT-01 | A normal bill. | 10 of 10 | 100 % | 0 | yes |
| LT-02 | A normal bill. The return memo RET/2026/15 names it. | 10 of 10 | 100 % | 0 | yes |
| LT-05 | A normal bill. | 10 of 10 | 100 % | 0 | yes |
| LT-06 | A normal bill. RFM-8851 bills the same flour again. | 10 of 10 | 100 % | 0 | yes |
| LT-08 | A normal bill. | 10 of 10 | 100 % | 0 | yes |
| LT-09 | A normal bill with two lines. | 10 of 10 | 100 % | 0 | yes |
| LT-12 | A normal bill. | 10 of 10 | 100 % | 0 | yes |
| LT-14 | A normal bill. | 10 of 10 | 100 % | 0 | yes |
| LT-15 | Planted in step 1. A return memo that looks like a bill. It has no order number either. | 10 of 10 | 100 % | 0 | yes |
| LT-19 | A normal bill with two lines. SB-10081 bills the same again. | 10 of 10 | 100 % | 0 | yes |
| LT-21 | A credit note that names its order, and every figure agrees with it. Only the supplier's words say that it is no bill. | 10 of 10 | 100 % | 0 | yes |

## Failures by cause

11 of 243 runs of a case were wrong in something, a reason code included.

| Cause | What it means | Times | Cases | One example |
| --- | --- | ---: | --- | --- |
| `unfinished` | The worker gave no verdict, or called a bill right and never proposed it | 11 | KF-01, KF-03, KF-04, KF-05, KF-07, KF-08, KF-12, KF-13, KF-15, KF-16, KF-18 | KF-01, run 3: expected match (`agrees`), got needs a person (`held_back`): "not checked: a reply was cut off at the token limit" |

In this run the model itself never called a bill a match that isn't one, so the program's own check had nothing to stop.

## The judge

A second model, `@cf/google/gemma-4-26b-a4b-it`, says only whether the message to the clerk is clear, by the rubric in `evals/judge/rubric.md`. It never decides about a release alone.

- **Agreement with my own marks:** 24 of 27 (88.9 %, and 80 % are needed): 16 of 18 that I call clear, and 8 of 9 that I call unclear. I improved the rubric with the first 21 marks. On the 6 that came after that, it agrees on 5
- **In this run:** 26 of 30 messages are clear, 4 unclear (KF-15, LT-15, LT-21, LT-22) and 0 unknown. It read every message of the first run that isn't a match, and three that are
- **One example:** KF-15, "the supplier wrote on it about a credit or a return, so it may not be a bill, and it has no purchase order number". The judge: The message fails to quote the supplier's specific words regarding the credit or return, leaving the clerk to rely on a summary of what 'may' be the case.

## Holdout

**Holdout score: 10 of 12 (83.3 %), 0 wrongly proposed for payment.** These cases are mine alone. No result of a single one is written down anywhere.

## Company isolation

Each session ran for one company. Each company also asked the connector for every bill of the other one: 45 asked, 45 refused, 0 given out.

## Cost

| What | Runs of a case | Neurons | At list price |
| --- | ---: | ---: | ---: |
| The worker, golden set | 243 | 5736 | $0.0631 |
| The worker, holdout set | 12 | 367 | $0.0040 |
| The judge | 30 messages | 160 | $0.0018 |
| **Total** | | **6262** | **$0.0689** |

**Per case:** 23.6 neurons, or $0.0003. The free allowance is 10,000 neurons a day, so nothing was paid.
