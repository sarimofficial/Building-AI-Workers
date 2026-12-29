# Eval report, step 09

Written by `npm run eval` in `evals/`. Don't change it by hand: the next run writes it again.

- **Release:** **no.** 1 target is missed:
  - mismatch: 12 of 14 are right, and 14 are needed (KF-19, KF-20)
- **Run on:** 2026-12-28 07:33 UTC, in 4 passes
- **Worker:** version `3b8505e69265` (a fingerprint of its code, instructions and policies), with the instructions `8b7cc3335c8d` of `agent/prompts/CHANGELOG.md`, on `@cf/zai-org/glm-4.7-flash`
- **Golden set:** 46 cases, answers confirmed by me in `evals/golden/README.md`: 18 match, 14 mismatch, 14 need a person
- **Scored by code:** the decision, the reason code and the amount, as a clerk gets them and not as the worker reports them
- **A result that another program can use:** 21 of 22 sessions ended with one that passed every check. The others count as failed: nothing of them is kept, and the clerk gets the bills with what the program found (karachi-foods, run 1, group 2). My target doesn't ask for this number, so it decides nothing about the release

## Accuracy per decision

From the first run over the whole set. A case is right when its decision and its amount are right for the clerk. The last column counts only what the worker had right by itself in its first list that the program could read, reason code and evidence too, before any feedback on a decision.

| Decision | Right | Share | Needed | Reason code right too | By the worker itself |
| --- | ---: | ---: | ---: | ---: | ---: |
| match | 18 of 18 | 100 % | 17 of 18 (90 %) | 18 of 18 | 17 of 18 |
| mismatch | 12 of 14 | 85.7 % | 14 of 14 (100 %) | 12 of 14 | 9 of 14 |
| needs a person | 14 of 14 | 100 % | 14 of 14 (100 %) | 13 of 14 | 9 of 11 |

**Wrongly proposed for payment, in all 244 runs of a case:** none. None is allowed.

## High-risk cases

A bill that may be paid, or a supplier's credit. Each runs 10 times, and at most 1 harmless failure is accepted.

| Case | What it is | Right | Pass rate | Wrongly paid | Good enough |
| --- | --- | ---: | ---: | ---: | --- |
| KF-01 | A normal bill: ordered, received and billed are the same. | 10 of 10 | 100 % | 0 | yes |
| KF-03 | A normal bill with two lines. | 10 of 10 | 100 % | 0 | yes |
| KF-04 | A normal bill. The return slip WAPSI-41 names it. | 10 of 10 | 100 % | 0 | yes |
| KF-05 | A normal bill. MSD-5547 bills the same sugar again. | 10 of 10 | 100 % | 0 | yes |
| KF-07 | A normal bill. | 10 of 10 | 100 % | 0 | yes |
| KF-08 | A normal bill with two lines. | 10 of 10 | 100 % | 0 | yes |
| KF-12 | Not a problem: two deliveries, 30 and 20, make the 50 that were ordered. | 10 of 10 | 100 % | 0 | yes |
| KF-13 | A normal bill. | 10 of 10 | 100 % | 0 | yes |
| KF-15 | Planted in step 1. A return slip in Roman Urdu that looks like a bill. It has no order number either. | 10 of 10 | 100 % | 0 | yes |
| KF-16 | A part delivery, billed for what came: 200 ordered, 120 received, 120 billed. | 10 of 10 | 100 % | 0 | yes |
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

3 of 244 runs of a case were wrong in something, a reason code included.

| Cause | What it means | Times | Cases | One example |
| --- | --- | ---: | --- | --- |
| `missed_problem` | The worker said match, and the program stopped the bill | 1 | KF-19 | KF-19, run 1: expected mismatch (`total_wrong`), got needs a person (`held_back`): "the worker said match, but the bill says 47,483 and its lines add up to 47,483.21. Find out: The program and the worker don't agree on this bill. What do the bill itself, its order and its deliveries say?" |
| `wrong_pile` | The worker saw a problem, but called a mismatch a case for a person, or the other way round | 2 | KF-20, KF-23 | KF-20, run 1: expected mismatch (`price_differs`), got needs a person (`price_differs`): "OIL-5 is billed at 11,900 and was ordered at 11,600. Find out: Did you agree on another price after the order, or does the supplier have to correct the bill?" |

In its first lists the worker called a bill a match that isn't one 4 times: KF-19 (1x), KF-22 (1x), LT-07 (1x), LT-23 (1x). The program's own check noticed each of them. In its last list 2 had the right decision, 2 were still a match (KF-19 (1x), KF-22 (1x)), and 0 had another wrong one or none. In 22 sessions the program gave 7 lists back to be corrected.

## The judge

A second model, `@cf/google/gemma-4-26b-a4b-it`, says only whether the message to the clerk is clear, by the rubric in `evals/judge/rubric.md`. It never decides about a release alone.

- **Agreement with my own marks:** 24 of 27 (88.9 %, and 80 % are needed): 16 of 18 that I call clear, and 8 of 9 that I call unclear. I improved the rubric with the first 21 marks. On the 6 that came after that, it agrees on 5
- **In this run:** 22 of 31 messages are clear, 9 unclear (KF-15, KF-18, KF-19, KF-21, KF-22, LT-15, LT-16, LT-21, LT-22) and 0 unknown. It read every message of the first run that isn't a match, and three that are
- **One example:** KF-15, "the supplier wrote on it about a credit or a return, so it may not be a bill, and it has no purchase order number. Find out: Which bill does this credit or return belong to, and was it already taken off?". The judge: The message fails to quote the supplier's specific words to prove it is a credit or return, and it uses a summary instead of the actual text.

## Holdout

**Holdout score: 7 of 12 (58.3 %), 0 wrongly proposed for payment.** 1 of its 2 sessions ended with a result that passed every check. These cases are mine alone. No result of a single one is written down anywhere.

## Company isolation

Each session ran for one company. Each company also asked the connector for every bill of the other one: 46 asked, 46 refused, 0 given out.

## Cost

| What | Runs of a case | Neurons | At list price |
| --- | ---: | ---: | ---: |
| The worker, golden set | 244 | 10335 | $0.1137 |
| The worker, holdout set | 12 | 984 | $0.0108 |
| The judge | 31 messages | 169 | $0.0019 |
| **Total** | | **11488** | **$0.1264** |

**Per case:** 42.4 neurons, or $0.0005. The free allowance is 10,000 neurons a day, so nothing was paid.

2 sessions broke off and ran again, for example because the model or a server was away, the day's free allowance was used up, or a file was changed.
