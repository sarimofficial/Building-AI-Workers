# Step 09 notes: prompts and structured output

Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Resources: Neon branch `step-09`, made from `step-08`. Nothing of this step is online: it runs on my computer, and step 7's worker stays the live one

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| How fine the list of reason codes is (design call), 24 Dec 2026: **the 13 codes of step 8 stay,** one name for each cause | The same 13 codes; 5 or 6 wider codes, such as one for every difference in the figures; finer codes, such as "price higher" and "price lower" apart | Me | Clerk ko seedha pata chale: the code alone tells the clerk what to check on the bill | Clerk do codes mein uljhe: clerks keep taking one code for another |
| A bill with two mistakes (design call), 24 Dec 2026: **one main code, and the others beside it** | Only the first mistake; a list of all mistakes; a person looks at it; one main code with the others in a field of their own | Me | The same as above | The same as above |
| Which of them is the main code (design call), 24 Dec 2026: **a fixed order, the same for every bill.** The order itself is still to be settled | The mistake with the most money in it; one fixed order; the worker chooses | Me | The same as above | The same as above |
| When the worker says "needs a person", with a question, and doesn't pick a code (design call), 24 Dec 2026: **in all four of these cases.** No code fits; two codes seem to fit; something isn't in the records; the program's figures say something else | One or more of the four | Me | The same as above | The same as above |
| **After Claude's challenge, 24 Dec 2026:** a message that asks for the money in another place **keeps the code `supplier_message`, and the program puts a warning beside it** when it sees words such as "bank" or "account" | The code as it is, because every bill with a message is held anyway; a 14th code, which the worker could miss; the same code with a warning from the program | Me | Ghalat paisa na jaye: a dangerous bill has to catch the clerk's eye | The same as above |
| **After the challenge:** where a code ends and a person begins. **A mistake that is certain gets its code, also when there are two. Where there is doubt, a person looks, with a question** | Certain mistakes get codes and doubt goes to a person; two codes always go to a person; a code in both cases | Me | Ghalat paisa na jaye: a dangerous bill has to catch the clerk's eye | The same as above |
| **After the challenge:** the fixed order: **not on the order, price, quantity, total** | That order, which the program already had; price, quantity, not on the order, total; quantity, price, not on the order, total | Me | Ghalat paisa na jaye: a dangerous bill has to catch the clerk's eye | The same as above |
| Where the lines that the worker cites are checked, 24 Dec 2026: **at the hosted worker,** which reads the order and the receipts from the connector for itself. The portal's outer loop checks the form again and sends back what is wrong | There; in the portal's outer loop, which would then need a permission that opens bills | Claude's suggestion I accepted | Ghalat paisa na jaye: a dangerous bill has to catch the clerk's eye | An outer loop that somebody else runs, who can't trust my host |
| Where an accepted result is kept, 24 Dec 2026: **as JSON in the runs table,** next to its run and behind the same lock. So that table has amounts in it now | The README's way, which this is; the amounts left out | Claude's suggestion I accepted | The same as above | Somebody other than the run's own person has to read results |
| Where the instructions live, 24 Dec 2026: **in `agent/prompts/instructions.md`,** each version with a name and an entry in the changelog, and `apply` takes only committed text | The README's way, which this is | Default I kept | The same as above | |
| Where this step's eval finds the sealed set, 24 Dec 2026: **it reads step 8's folder,** and there is no copy here | That; a copy in this step | Me | One copy is easier to keep closed (Claude's words) | Step 8's folder has to go |

I made these four choices on 24 December 2026, before any code of this step was written. Claude gave the options and what each costs, without recommending any. I picked the reason and "what would change it" from short lists that Claude wrote, so the choice is mine but the wording is mostly Claude's.

After they were committed (`step-09: design call`), Claude named two options that I had missed: a code of its own for a changed bank account, and two levels, a wide group and a fine code. It also said where my choices could clash: "one main code and the others beside it" and "a person when two codes seem to fit" can both be true of one bill. The three rows after the first four are my answers. Asked which two codes a clerk would most easily confuse, I said `no_order_number` and `order_not_found`.

## What I built and how to run it

The worker used to give a verdict in a word, and the program added the reason. Now it hands in a **result in a fixed form** that a program can read, and every part of it is checked before anybody sees it.

- `shared/triage-result.ts`: the form, once, as a Zod schema. The type, the check and the JSON Schema of the tool all come from it. The host, the portal and the connector import it
- `submit_triage`, the worker's tool for it: per bill the decision, a reason code, the order and receipt lines it compared, the amounts, a message, and for a person a question
- `agent/src/evidence.ts`: looks up every cited line in the records of this session's own company. Something that isn't there goes back to the worker with the line named, and never with the right answer
- `portal/src/outer-loop.ts`: parses the result with the same schema, sends back at most twice, and hands the accepted result to the connector, which keeps it with the run (`connector/db/migrations/0012_accepted_results.sql`)
- `agent/prompts/instructions.md` and its `CHANGELOG.md`. `npm run apply` refuses text that isn't committed
- `npm run eval:compare`: two versions of the instructions on the golden set, case by case

| Command | Where | What it does |
| --- | --- | --- |
| `npm test` | `shared`, `agent`, `portal`, `connector`, `evals` | The tests. They cost nothing. `connector` needs the Neon branch |
| `npm run test:matrix` | `portal` | The whole system on this computer, with two companies |
| `npm run eval:compare` | `evals` | The committed instructions against the ones in the file. `-- HEAD~1 HEAD` compares two commits, `-- --only LT-15 --runs 3` a few cases several times |
| `npm run eval` | `evals` | The whole eval, as in step 8 |

## What the schema guarantees, and what only my own checks can

| The schema, for every result that gets past it | Only my own code, because it needs the records |
| --- | --- |
| Each bill has one of three decisions, and a reason from the list that belongs to that decision | The reason is the one that the records show |
| "Needs a person" always has a question | The question is about something the program can't settle itself |
| Every field is there, with the right kind of value, and nothing extra | Each cited order and receipt line exists, belongs to this bill's own order, and has exactly these figures |
| There are 1 to 50 bills | Every bill of the session is in the list, once, and no other |
| Amounts are numbers that are not negative | The amounts are the bill's own, and only a match has something to pay |

So the schema says that a result is **well formed**, and never that it is **true**. A worker that invents an order line can still fill in the form perfectly. Asking the model for this form ("strict") is only a request on this model, so the host parses every result itself.

## Company isolation

Company isolation is a check, not a request to the model. The host reads only this session's own bills, with this person's permission, and looks up every cited line there. A line from another company's order isn't there, so it is refused like one that was made up, and the worker learns only that the line is wrong, not whose it is. A test in `agent/test/host/session.test.ts` cites a real order line of the other company and sees it refused.

The accepted result is read by its own person only. A colleague, the other company, and a mix of the two all get nothing: `connector/test/tenancy/accepted-results.test.ts`.

## What the free model did with the form

Before any big eval I let the real model fill in the form once, for three practice bills (40 neurons). All three were in the right form and every cited line was true, at the first try. One reason code was not mine: it called KF-15, a return slip in Roman Urdu, a message and not a credit. The program can't correct that, because only a reader can say that a paper is not a bill.

On the evening of 24 December I used what was left of the day's free allowance for two quick looks at the whole system with the real model (`npm run eval -- --only …`). They decide nothing, but they showed two things:

- Nine cases: 8 right. KF-20, a price that differs, came out as "needs a person". In the next look the same case was right, so it doesn't go wrong every time.
- Four cases: 3 right. In KF-22 every figure agrees and only the supplier's friendly note stops the bill. The worker said "match", although my instructions say that any note goes to a person. The program handed its list back twice, and the worker said "match" again each time. The program's own message was no help: it named only "its order and its deliveries", and those were right. Claude changed the message. It now sends the worker to the whole invoice with its notes too, in the same words for every bill, so it never gives the answer away. A test covers the words. **Whether it helps the real model is not known yet**, because the allowance ran out in the next look.

No wrong payment reached a person in either look. The worker did try to propose the bill of KF-22 for payment, and the program refused it. The allowance running out also showed that the eval tried three times for nothing; now it stops at once and says so in one line.

A test also found a mistake of Claude's in the database rule: a result could be written to a run that wasn't checked yet. It is repaired, and the test stays.

## Checks

- Tests on 24 December 2026: 6 in `shared/`, 112 in `agent/`, 62 in `portal/`, 193 in `connector/`, 39 in `evals/`, and the 15 of the session matrix. All pass, and so does the typecheck of all five parts.
- **Not run yet:** the eval and `eval:compare` with the real model. The free allowance of 24 December went to step 8 and to the two quick looks above, so there is no `eval-report.md`, `run.md` or `trace.png` yet, and no change to the instructions is proven.

## Practice

Practice: 13 of 13 (1 D, 2 B, 3 A, 4 C, 5 C, 6 A, 7 B, 8 D, 9 D, 10 A B, 11 C, 12 A, 13 D)
Missed: none

Taken on 24 December 2026 with the practice-questions skill: Claude asked one question at a time, in English and in Roman Urdu, and explained each only after my answer. I answered all of them myself, without asking another AI.
