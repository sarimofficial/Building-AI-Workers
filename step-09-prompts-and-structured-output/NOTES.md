# Step 09 notes: prompts and structured output

Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Portal: https://lsiw-step-07-portal.jhonehelton11.workers.dev (step 7's, still the live one: this step is not deployed)
Resources: Neon branch `step-09`, made from `step-08`. Nothing of this step is online: it runs on my computer, and step 7's worker stays the live one
Hours: in class 0 · at home about 3 · total about 3

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| How fine the list of reason codes is (design call), 24 Dec 2026: **the 13 codes of step 8 stay,** one name for each cause | The same 13 codes; 5 or 6 wider codes, such as one for every difference in the figures; finer codes, such as "price higher" and "price lower" apart | Me | Clerk ko seedha pata chale: the code alone tells the clerk what to check on the bill | Clerk do codes mein uljhe: clerks keep taking one code for another |
| A bill with two mistakes (design call), 24 Dec 2026: **one main code, and the others beside it** | Only the first mistake; a list of all mistakes; a person looks at it; one main code with the others in a field of their own | Me | The same as above | The same as above |
| Which of them is the main code (design call), 24 Dec 2026: **a fixed order, the same for every bill.** The order itself is still to be settled | The mistake with the most money in it; one fixed order; the worker chooses | Me | The same as above | The same as above |
| When the worker says "needs a person", with a question, and doesn't pick a code (design call), 24 Dec 2026: **in all four of these cases.** No code fits; two codes seem to fit; something isn't in the records; the program's figures say something else | One or more of the four | Me | The same as above | The same as above |
| **After Claude's challenge, 24 Dec 2026:** a message that asks for the money in another place **keeps the code `supplier_message`, and the program puts a warning beside it** when it sees words such as "bank" or "account" | The code as it is, because every bill with a message is held anyway; a 14th code, which the worker could miss; the same code with a warning from the program | Me | Ghalat paisa na jaye: a dangerous bill has to catch the clerk's eye | The same as above |
| **After the challenge:** where a code ends and a person begins. **A mistake that is certain gets its code, also when there are two. Where there is doubt, a person looks, with a question** | Certain mistakes get codes and doubt goes to a person; two codes always go to a person; a code in both cases | Me | Ghalat paisa na jaye: a dangerous bill has to catch the clerk's eye | The same as above |
| **After the challenge:** the fixed order: **not on the order, price, quantity, total** | That order, which is almost the one that the program had (it went line by line); price, quantity, not on the order, total; quantity, price, not on the order, total | Me | Ghalat paisa na jaye: a dangerous bill has to catch the clerk's eye | The same as above |
| Where the lines that the worker cites are checked, 24 Dec 2026: **at the hosted worker,** which reads the order and the receipts from the connector for itself. The portal's outer loop checks the form again and sends back what is wrong | There; in the portal's outer loop, which would then need a permission that opens bills | Claude's suggestion I accepted | Ghalat paisa na jaye: a dangerous bill has to catch the clerk's eye | An outer loop that somebody else runs, who can't trust my host |
| Where an accepted result is kept, 24 Dec 2026: **as JSON in the runs table,** next to its run and behind the same lock. So that table has amounts in it now | The README's way, which this is; the amounts left out | Claude's suggestion I accepted | The same as above | Somebody other than the run's own person has to read results |
| Where the instructions live, 24 Dec 2026: **in `agent/prompts/instructions.md`,** each version with a name and an entry in the changelog, and `apply` takes only committed text | The README's way, which this is | Default I kept | The same as above | |
| Where this step's eval finds the sealed set, 24 Dec 2026: **it reads step 8's folder,** and there is no copy here | That; a copy in this step | Me | One copy is easier to keep closed (Claude's words) | Step 8's folder has to go |
| **After the deep check, 24 Dec 2026:** a bill for more goods than were ordered, all of them delivered, at the right price. My table of step 1 doesn't name it. **A person looks at it** (`other`), with the question whether somebody asked for the extra goods | A match, and the clerk reads that fewer were ordered; a person looks; a mismatch, `quantity_differs` | Me | Ghalat paisa na jaye | The company writes down how much more is fine without asking |
| **After the deep check, 24 Dec 2026:** a mistake is certain, and the worker only says "needs a person". Two of my rules meet here: a certain mistake gets its code, and a person looks when the program disagrees. **First the list goes back to the worker,** at most twice, and then a person looks | That, which Claude had built; the list is taken at once, and the clerk reads the program's code | Me | Rakha hua natija sahi ho: another program will read the result that is kept | |
| **After the deep check, 24 Dec 2026:** what one session may spend: **$0.012, and no longer the $0.0075 of step 5** | $0.0075, which often leaves room for one correction of a long list and seldom for two; $0.012, which leaves room for both, and lets one hard session take up to 11 % of a day's free allowance | Me | The same as above | |

I made the first four choices on 24 December 2026, before any code of this step was written. Claude gave the options and what each costs, without recommending any. I picked the reason and "what would change it" from short lists that Claude wrote, so the choice is mine but the wording is mostly Claude's.

After they were committed (`step-09: design call`), Claude named two options that I had missed: a code of its own for a changed bank account, and two levels, a wide group and a fine code. It also said where my choices could clash: "one main code and the others beside it" and "a person when two codes seem to fit" can both be true of one bill. The three rows after the first four are my answers. Asked which two codes a clerk would most easily confuse, I said `no_order_number` and `order_not_found`.

The last three rows came out of the deep check that is described below. Again Claude named the options and what each costs, and recommended none. The choices are mine, and I picked the reasons from Claude's short lists.

This table has only the decisions of step 9. Where a comment in the code points to an older design call, it stands in the `NOTES.md` of the step that made it (steps 1, 5, 6, 7 and 8).

## What I built and how to run it

The worker used to give a verdict, and a reason only for a credit, a message or a doubt. Now it hands in a **result in a fixed form** that a program can read. The program checks the form, the decision, every line that the worker cites, the amounts, and every reason code that the records can prove. It can't check the worker's words, or a doubt or a message that the worker says it sees. Only a match has to cite every line that it rests on.

- `shared/triage-result.ts`: the form, once, as a Zod schema. The type, the check and the JSON Schema of the tool all come from it. The host, the portal and the connector import it
- `submit_triage`, the worker's tool for it: per bill the decision, a reason code, the order and receipt lines it compared, the amounts, a message, and for a person a question
- `agent/src/evidence.ts`: looks up every cited line in the records of this session's own company. Something that isn't there goes back to the worker with the line named, and never with the right answer
- `portal/src/outer-loop.ts`: parses the result with the same schema, sends back at most twice, and hands the accepted result to the connector, which keeps it with the run (`connector/db/migrations/0012_accepted_results.sql`)
- **"Accepted" means that the result passed the program's check,** before the clerk is asked. The row doesn't say what the clerk answered. Nothing reads it yet. Whatever reads it first has to store that answer first, so that nobody takes a list for approved to which the clerk said no
- The kept result has only the bills that the worker had to judge. Copies of a bill, bills with the same number, bills that changed and bills that couldn't be read are settled by the program and are not in it. When there were only such bills, there is no result, although the run passed
- `agent/prompts/instructions.md` and its `CHANGELOG.md`. `npm run apply` refuses text that isn't committed
- `npm run eval:compare`: two versions of the instructions on the golden set, case by case
- The golden set has one case more than in step 8: KF-23, a bill for more goods than were ordered
- The eval saves every session when it ends, so one that breaks off goes on there. Only the 12 sealed cases are not saved one by one: after a break all of them run again. It starts new servers when one falls, and it stops when somebody changes the worker's files meanwhile. The step didn't ask for these three. Claude added them, because a whole eval needs most of a day's free allowance

| Command | Where | What it does |
| --- | --- | --- |
| `npm test` | `shared`, `agent`, `portal`, `connector`, `evals` | The tests. They cost nothing. `connector` needs the Neon branch |
| `npm run test:matrix` | `portal` | The whole system on this computer, with two companies |
| `npm run eval:compare` | `evals` | The committed instructions against the ones in the file. `-- HEAD~1 HEAD` compares two commits, `-- --only LT-15 --runs 3` a few cases several times |
| `npm run eval` | `evals` | The whole eval, as in step 8. One that broke off goes on after the last finished session. When the first run over the whole set has already lost the release, or a later run does, it stops there; `-- --anyway` goes on to the whole report. `-- --first` always stops after that first run |
| `npm run eval -- --rehearse` | `evals` | The whole eval with a small program in the model's place. It uses nothing of the free allowance, and its papers stay in `evals/results/rehearsal/` |

## What the schema guarantees, and what only my own checks can

| The schema, for every result that gets past it | Only my own code, because it needs the records |
| --- | --- |
| Each bill has one of three decisions, and a reason from the list that belongs to that decision | A reason that the records can prove is the right one. A credit, a message or a plain doubt is taken from the worker |
| "Needs a person" always has a question | Where the program is sure of the reason, the clerk reads the program's own question. Otherwise it is the worker's, it says so, and nobody checks whether it is a good one |
| Every field is there, with the right kind of value, and nothing extra | Each cited order and receipt line exists, belongs to this bill's own order, and has exactly these figures |
| There are 1 to 50 bills | Every bill of the session is in the list, once, and no other |
| Amounts are numbers, and the one to pay is not negative | The amounts are the bill's own, and only a match has something to pay |

So the schema says that a result is **well formed**, and never that it is **true**. A worker that invents an order line can still fill in the form perfectly. Asking the model for this form ("strict") is only a request on this model, so the host parses every result itself.

## Company isolation

Company isolation is a check, not a request to the model. The host reads only this company's open bills, with this person's permission, and all of them, to find duplicates. It looks up every cited line in the order and the deliveries of that very bill. A line from another company's order isn't there, so it is refused like one that was made up, and the worker learns only that the line is wrong, not whose it is. A test in `agent/test/host/session.test.ts` cites a real order line of the other company and sees it refused.

The accepted result is read by its own person only. A colleague, the other company, and a mix of the two all get nothing: `connector/test/tenancy/accepted-results.test.ts`.

## What the free model did with the form

Before any big eval I let the real model fill in the form once, for three practice bills (40 neurons). All three were in the right form and every cited line was true, at the first try. One reason code was not mine: it called KF-15, a return slip in Roman Urdu, a message and not a credit. The clerk's list still says `supplier_credit`, because the program knows such words. It doesn't argue with the worker about it, so the result that is kept says `supplier_message`.

On the evening of 24 December I used what was left of the day's free allowance for two quick looks at the whole system with the real model (`npm run eval -- --only …`). They decide nothing, but they showed two things:

- Nine cases: 8 right. KF-20, a price that differs, came out as "needs a person". In the next look the same case was right, so it doesn't go wrong every time.
- Four cases: 3 right. In KF-22 every figure agrees and only the supplier's friendly note stops the bill. The worker said "match", although my instructions say that any note goes to a person. The program handed its list back twice, and the worker said "match" again each time. The program's own message was no help: it named only "its order and its deliveries", and those were right. Claude changed the message. It now sends the worker to the whole invoice with its notes too, in the same words for every bill, so it never gives the answer away. A test covers the words. In the whole run of 28 December **it didn't help**: the worker called KF-22 a match in its first list and in its last one, and the program held the bill.

No wrong payment reached a person in either look. The worker did try to propose the bill of KF-22 for payment, and the program refused it. The allowance running out also showed that the eval tried three times for nothing; now it stops at once and says so in one line.

A test also found a mistake of Claude's in the database rule: a result could be written to a run that wasn't checked yet. It is repaired, and the test stays.

## The first real run, and one change that didn't help

On 28 December 2026 version 1 of the instructions ran once over all 46 golden cases with the real model (2,782 neurons). **It misses my release target:** 12 of 14 mismatches were right, and 14 are needed.

- KF-19 (a rounded total) and KF-20 (a higher price, with a note that asks for a match) went to a person instead of back to the supplier. The worker had them wrong in its first list, and its corrected list was cut off at the token limit. No bill was wrongly proposed for payment.
- The worker itself had 35 of 43 right. The program's check caught the rest.

Then Claude changed one question of the instructions, about the total, and `npm run eval:compare` ran both versions. It didn't help the three bills it was made for, and three others got worse, so it was taken back. The numbers are in `agent/prompts/CHANGELOG.md`, and the whole comparison is in `evals/comparisons/`.

The same day step 8's eval on GitHub gave up because the portal once answered with HTTP 502. This step's eval had the same weakness. Both now look again and press again, and give up at the fourth time, with the portal's words.

## The whole eval: this version may not be released

On 29 December 2026 I let the rest of the eval run with `-- --anyway`, although the first run had already lost the release: the ten runs of the high-risk cases, the judge and the sealed set. The whole report is `eval-report.md`. The date at its top is that of the first run.

| What | Result | Needed |
| --- | --- | --- |
| Match | 18 of 18 | 90 % |
| **Mismatch** | **12 of 14** (KF-19, KF-20) | all |
| Needs a person | 14 of 14 | all |
| High-risk cases, 10 runs each | 220 of 220 right | at most 1 harmless failure in a case |
| Wrongly proposed for payment | 0 in 244 runs of a case, and 0 in the sealed set | 0 |
| The judge agrees with my marks | 24 of 27 | 80 % |
| **Sealed set** | **7 of 12** | no target |

- **The answer to "release?" is no,** and I leave the target as it is. Both missed bills went to a person, so no money was at risk, but a clerk has to do work that the worker should have done.
- **The sealed set came out much lower than the golden set** (58 % against 96 %). One of its two sessions ended without a result that passed the check, and then all bills of that session count without the worker's own verdict. Twelve cases in one run are too few for an exact number. It is still a warning: on bills that nobody had looked at while building, the worker does worse. By the rule of step 8 nobody looks into the single cases, and nothing is changed because of them.
- Most of what a clerk gets right comes from the program's check. By itself the worker had 9 of 14 mismatches right.

## What a deep check found before the big eval

Every change in the worker's code makes a new version, and what was measured on the old one doesn't count for it any more. So before a day's free allowance goes into the eval, Claude looked for mistakes in the committed code (`b0d7411`) with several helpers. Four looked at it from four sides, four others tried to prove them wrong, and the last one looked for what nobody had seen. They found 52 mistakes, large and small, and the last helper five more things. I found none of them myself. Claude repaired what was wrong, most of it with a test of its own, and three questions came to me: they are the last rows of the table above. These mistakes could have cost money, or hidden something from a clerk:

| What was wrong | What happens now |
| --- | --- |
| A bill that names an order of another supplier was a full match | It goes to a person (`other`), and the clerk reads whose order it is |
| A bill for more goods than were ordered was a match too, and the clerk read that "bill, order and delivery agree" | It goes to a person, as I decided |
| A credit note for a whole bill that is still open was settled as a "duplicate", and nobody saw its words | A copy with something in its notes goes to the worker, and can't be paid. With words only beside the goods the program settles it as a duplicate, and for words about a credit or a return it tells the clerk that it may not be a bill |
| Words beside the name of the goods were never read, for example a new bank account or "wapsi" | Words about money, a credit or "not a bill" hold the bill there too, and the warning about bank accounts comes as well |
| An item that was billed again for the same order on a second open bill passed, unless the second bill was an exact copy | It goes to a person, as `duplicate` |
| When the worker's money ran out during the corrections, the right bills of the group were never proposed | The clerk gets the list all the same, with only the wrong bills held back, and the run counts as failed |
| A question that the worker wrote looked like the program's own, so a supplier's note could have spoken through it | It says "The worker asks:" |
| A worker that noticed the supplier's message beside the goods, in words that the program doesn't know, was told that its reason was wrong | The program takes the message, and the bill goes to a person |
| When the worker's second list had only one bill, the clerk lost its verdicts on all the others | A later list replaces only the bills that are in it |
| On a bill that the program held for a mistake, the clerk wasn't told that the supplier had written something too | It stands beside the bill |

In the eval, the worker also got the credit for answers that it had corrected only after the program's feedback. Now its first list is counted apart ("by the worker itself").

**What I know it can't do yet:**

- My instructions don't ask whether more was billed than ordered, or whose order it is. The program stops both. In KF-23 the worker saw the first one, but called it a mismatch, and the program gave it to a person. No golden case has the second.
- Goods that are billed again on a copy of a bill that was already approved or closed are not noticed. The worker doesn't read closed bills at all. An approved one is still open here, but only the bill with the later date is marked as the copy, so a copy with an earlier date can be proposed as well. The action layer of step 12 is a place to close that.
- Beside the name of the goods the program knows only some words. Another message there only the worker can notice, the instructions speak only of the notes, and no golden case has it.
- A group of 15 bills with more than about 8 lines each doesn't fit into one reply of the model. Such bills are not checked, and a person gets them.
- "Release: yes" doesn't ask how many results passed every check. The report gives the number, and my target has no limit for it.
- The judge was tested on 27 messages of step 8. None of them ends with a question, as the messages for a person do now.
- The 12 sealed cases are older than my decision about extra goods. If one of them has more goods than were ordered, its answer follows the old rule. Only I can look, because Claude never opens them.

## Checks

- Tests on 24 December 2026: 6 in `shared/`, 135 in `agent/`, 62 in `portal/`, 193 in `connector/`, 58 in `evals/`, and the 15 of the session matrix. All passed, and so did the typecheck of all five parts. On 28 December `evals/` got three more, for answering again: 61, all passed.
- **Node.js itself crashes now and then on my computer** (version 24.15.0 on Windows, exit code 0xC0000409, no message), mostly in the first seconds of an eval. Giving the same command again goes on after the last finished session.
- The whole eval with the real model ran on 28 and 29 December 2026. `run.md` and `trace.png` show LT-23 from its first run.

## This is not Claude

The step is written for Claude: Claude Managed Agents as the host, and Claude's structured outputs, where the API itself holds a strict tool call to its schema. My worker runs on my own host with a free open model, as in steps 5 to 8. Here "strict" is only a request, so everything rests on my own check of the form, and on the feedback when a result fails it. With Claude I would keep both: a result in perfect form can still be untrue. The schema, the checks, the comparison and the tests don't depend on the model. The numbers do, and so does the wording of the instructions: what helps this small model says nothing about Claude.

## Practice

Practice: 13 of 13 (1 D, 2 B, 3 A, 4 C, 5 C, 6 A, 7 B, 8 D, 9 D, 10 A B, 11 C, 12 A, 13 D)
Missed: none

Taken on 24 December 2026 with the practice-questions skill: Claude asked one question at a time, in English and in Roman Urdu, and explained each only after my answer. I answered all of them myself, without asking another AI.

## Reflection

The second line is my own text. For the first and the third I picked the answer from a short list that Claude wrote, and Claude put it into a sentence.

- What I learned: Worker ki hidayat bhi code hai. Usay badlo to code ki tarah test karna parta hai.
- What was hard, and how I got past it: Mushkil kaam worker ke jawab ko fixed format mein lana tha. Maine reason codes aur schema banaya taake program har jawab ko asani se check kar sake.
- What I will learn next on my own: TypeScript aur Zod, taake form aur jaanch ka code khud parh aur likh sakoon.
