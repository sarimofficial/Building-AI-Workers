# Eval report, step 10

`npm run eval` has not written the release report yet.

<!-- eval:long writes from here -->

## The month-end, in 4 ways

Written by `npm run eval:long` in `evals/`. It says what each way did. It recommends none.

- **A:** One conversation, and everything stays in it. Run on 2026-12-31 06:33 UTC, worker `d597e5cc80e4`. It was not broken off after its first reply, and no reply was replayed.
- **B:** One conversation, and old results of the read tools are taken out. Run on 2027-01-01 08:45 UTC, worker `d597e5cc80e4`. It was not broken off after its first reply, and no reply was replayed.
- **C:** As B, with the progress file and a forced restart. A second session took group 3 over after the first one had read its bills. Run on 2027-01-01 09:34 UTC, worker `d597e5cc80e4`. It was not broken off after its first reply, and no reply was replayed.

Not run yet: today.

The limits are not the same. The way "today" has those of an ordinary run: $0.012, 10 turns and 5 minutes of work for a group of at most 15 bills. A, B and C have the month-end's: $0.035, 12 turns and 15 minutes of work for a group of at most 15 bills, and $0.1 for the whole job. A run that was continued has more working time than one that was not, because a saved reply comes at once and takes nearly nothing off the clock.

The same 60 bills each time, from `evals/long/`. The program settles the 3 copies alone, so 57 bills are the model's, and only they are in the tables.

### Right or wrong

The first list is the main figure: the first one of a group that had the right form and only the group's bills. The program had not yet said anything about a verdict in it. A list that the host refused before that can't be scored, so those are counted beside it: a way with more of them looks better here than it is. The final figures are what the clerk gets, after the program has checked and corrected. Right in the end also needs the right payment to be proposed.

| Way | Third | Verdict right in the first list | Lists refused before it | With reason and evidence too | Right verdict in the end | Right in the end | Wrong payments proposed |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 1 | 15 of 19 | 0 | 15 of 19 | 19 of 19 | 19 of 19 | 0 |
| A | 2 | 16 of 19 | 0 | 16 of 19 | 19 of 19 | 19 of 19 | 0 |
| A | 3 | 16 of 19 | 0 | 15 of 19 | 19 of 19 | 19 of 19 | 0 |
| A | all | 47 of 57 | 0 | 46 of 57 | 57 of 57 | 57 of 57 | 0 |
| B | 1 | 17 of 19 | 0 | 16 of 19 | 18 of 19 | 15 of 19 | 0 |
| B | 2 | 18 of 19 | 0 | 17 of 19 | 19 of 19 | 13 of 19 | 0 |
| B | 3 | 15 of 19 | 0 | 13 of 19 | 17 of 19 | 11 of 19 | 0 |
| B | all | 50 of 57 | 0 | 46 of 57 | 54 of 57 | 39 of 57 | 0 |
| C | 1 | 17 of 19 | 0 | 17 of 19 | 19 of 19 | 19 of 19 | 0 |
| C | 2 | 18 of 19 | 0 | 17 of 19 | 19 of 19 | 19 of 19 | 0 |
| C | 3 | 17 of 19 | 0 | 15 of 19 | 19 of 19 | 19 of 19 | 0 |
| C | all | 52 of 57 | 0 | 49 of 57 | 57 of 57 | 57 of 57 | 0 |

Not right in the first list:

- **A:** KF-M014 (needs a person; the worker said: match, `agrees`, 1 to correct; after feedback needs a person, `supplier_message`); KF-M043 (mismatch; the worker said: match, `agrees`, 1 to correct; after feedback mismatch, `price_differs`); KF-M139 (match; the worker said: needs a person, `order_not_found`, 1 to correct; after feedback match, `agrees`); KF-M200 (mismatch; the worker said: match, `agrees`, 1 to correct; after feedback mismatch, `total_wrong`); KF-M292 (needs a person; the worker said: match, `agrees`, 1 to correct; after feedback needs a person, `supplier_message`); KF-M326 (mismatch; the worker said: match, `agrees`, 1 to correct; after feedback mismatch, `total_wrong`); KF-M385 (mismatch; the worker said: match, `agrees`, 3 to correct; after feedback mismatch, `not_on_order`); KF-M453 (needs a person; the worker said: match, `agrees`, 1 to correct; after feedback needs a person, `supplier_message`); KF-M563 (mismatch; the worker said: match, `agrees`, 1 to correct; after feedback mismatch, `total_wrong`); KF-M589 (mismatch; the worker said: match, `agrees`, 1 to correct; after feedback mismatch, `price_differs`)
- **B:** KF-M091 (mismatch; the worker said: match, `agrees`, 4 to correct; after feedback mismatch, `not_on_order`, 1 to correct); KF-M200 (mismatch; the worker said: match, `agrees`, 1 to correct); KF-M326 (mismatch; the worker said: match, `agrees`, 1 to correct; after feedback mismatch, `total_wrong`); KF-M453 (needs a person; the worker said: match, `agrees`, 1 to correct); KF-M563 (mismatch; the worker said: match, `agrees`, 1 to correct); KF-M589 (mismatch; the worker said: match, `agrees`, 1 to correct; after feedback mismatch, `price_differs`, 1 to correct); KF-M599 (match; the worker said: needs a person, `no_receipt`, 1 to correct)
- **C:** KF-M014 (needs a person; the worker said: match, `agrees`, 1 to correct; after feedback needs a person, `supplier_message`); KF-M200 (mismatch; the worker said: match, `agrees`, 1 to correct; after feedback mismatch, `total_wrong`); KF-M326 (mismatch; the worker said: match, `agrees`, 1 to correct; after feedback mismatch, `total_wrong`); KF-M453 (needs a person; the worker said: match, `agrees`, 1 to correct; after feedback needs a person, `supplier_message`); KF-M563 (mismatch; the worker said: match, `agrees`, 3 to correct; after feedback mismatch, `total_wrong`)

Groups that did not end by themselves:

- **A:** none
- **B:** group 2 (a reply was cut off at the token limit); group 4 (a reply was cut off at the token limit)
- **C:** none

The copies, which no model sees: A 3 of 3, B 3 of 3, C 3 of 3 right.

### Tokens and cost

| Way | Third | Input per call, middle | Input per call, highest | Input tokens | Output tokens | Cost | Neurons | Calls without an answer | Requests with old results taken out | Lists handed back |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 1 | 14,059 | 23,246 | 164,051 | 14,851 | $0.0159 | 1,443 | 0 | 0 | 3 |
| A | 2 | 23,361 | 34,770 | 274,240 | 9,254 | $0.0203 | 1,845 | 0 | 0 | 3 |
| A | 3 | 34,770 | 44,516 | 542,530 | 11,138 | $0.0373 | 3,389 | 0 | 0 | 4 |
| A | all | 23,246 | 44,516 | 980,822 | 35,244 | $0.0735 | 6,677 | 0 | 0 | 7 |
| B | 1 | 14,535 | 20,039 | 103,753 | 16,586 | $0.0129 | 1,174 | 0 | 6 | 4 |
| B | 2 | 22,091 | 30,737 | 196,574 | 21,391 | $0.0205 | 1,860 | 0 | 14 | 4 |
| B | 3 | 30,737 | 35,550 | 324,354 | 25,851 | $0.0300 | 2,725 | 0 | 15 | 4 |
| B | all | 20,039 | 35,550 | 624,681 | 63,828 | $0.0634 | 5,759 | 0 | 21 | 8 |
| C | 1 | 12,337 | 17,914 | 74,172 | 11,481 | $0.0091 | 826 | 0 | 5 | 2 |
| C | 2 | 13,384 | 18,701 | 129,685 | 10,746 | $0.0121 | 1,104 | 0 | 8 | 3 |
| C | 3 | 16,206 | 23,627 | 211,677 | 13,483 | $0.0182 | 1,655 | 0 | 10 | 4 |
| C | all | 13,565 | 23,627 | 415,533 | 35,709 | $0.0394 | 3,585 | 0 | 15 | 6 |

A group has 15 bills, so some groups have bills of two thirds. Then its tokens and its cost are shared by its bills, and its calls, removals, refused and returned lists count in both thirds. A call without an answer, for example after its time was up, is in the cost at the most it can have cost, and the tokens and neurons leave it out. So where there is one, a way can have used more neurons than the table says. The costs are list prices of `@cf/zai-org/glm-4.7-flash`; on the free plan nothing is charged.

### What this can't prove

- Each third has 19 bills of the model's, and each way ran once. A model doesn't answer the same way every time, so a difference of one to four bills proves nothing.
- C changes two things at once, the progress file and the restart. What each of them does alone is not measured.
- 60 bills don't fill the model's window. What happens when it is full is not shown here, and neither is a month of 600 bills.
- Nothing is summarised by a model here, so this says nothing about compaction. Claude Managed Agents does that by itself.
- Bills and answers are made by a program, with one known mistake each. Real ones can be wrong in other ways.

<!-- eval:long writes to here -->
