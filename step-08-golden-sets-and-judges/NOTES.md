# Step 08 notes

Live connector and portal: step 7's stay online. Nothing of step 8 is deployed: the eval runs on my computer and in GitHub Actions
Resources: Neon branch `step-08`, made from `step-07`. Nothing else
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free) · Judge: `@cf/google/gemma-4-26b-a4b-it`, also there and also free
Route: On my own
Hours: in class 0 · at home about 4 · total about 4

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| The release target, 1 (design call), 24 Dec 2026: **100 % of the mismatches, 100 % of the bills for a person, and 90 % of the matches.** Of my 45 golden cases that is all 14, all 12, and at least 18 of 19 | 90 % for each of the three; mismatch and person 100 % and match 90 %; 100 % for all three; match 95 % and the other two 90 % | Me | Gaya paisa wapas nahi aata: a bill that is held can still be paid tomorrow, but money that was sent to the wrong place usually doesn't come back | Ghalat payment nikal jaye: the eval passes, and in real work a wrong bill is still put forward for payment |
| 2: the mistake that must never happen, not even once (design call), 24 Dec 2026: **a bill that should not be paid is proposed for payment** | Any of these four, one or more: a wrong bill proposed for payment; a right bill with a wrong amount; a right bill held for no reason; a wrong reason told to the clerk | Me | The same as above | The same as above |
| 3: how often each high-risk case runs (design call), 24 Dec 2026: **10 times.** High-risk is a bill that may be paid, or a supplier's credit: 23 of the 45 | 3 times; 5 times; 10 times | Me | Kabhi kabhi wali ghalti pakre: a mistake that happens once in 5 or 10 runs hides when there are only a few | The same as above |
| 4: how many of those runs may fail (design call), 24 Dec 2026: **one per case, and only when it does no harm.** A right bill that was held once is accepted. A wrong payment is not, not even once | None at all; up to one per case, of any kind; up to one per case, and only a harmless one | Me | The same as row 1 | The same as above |
| **After Claude's challenge, 24 Dec 2026:** how many wrongly paid bills a month I accept at Karachi Foods: **none.** The target above stays as it is, and the worker gets a stop that doesn't depend on the model | What the target allows, with the clerk as the last stop; at most one a year, which needs about ten hard cases instead of four; none at all, which no eval can prove, so the worker needs a stop of its own | Me | The same as row 1 | The same as row 1 |
| That stop, 24 Dec 2026: **a bill on which the supplier wrote anything at all is never proposed for payment,** however friendly the words are. A list of words such as "credit" and "wapsi" helps the program to tell the clerk that it may be a credit | One or more of these: every bill with a note is held; a list of dangerous words; a second model that reads the note; the note shown to the clerk beside the amount | Me (the first two) | Ruke bill ka nuqsan kam: a right bill with a friendly note costs the clerk two minutes, and a wrong payment costs all of the money | Bohat bills note wale hon: most suppliers write something on every bill, and the clerk's day goes into those |
| The names for failures, 24 Dec 2026: **six,** in `evals/src/causes.ts` | Six names; three names; six and one more | Claude's suggestion I accepted | Each one asks for a different repair | A failure that fits none of them |
| Which cases the first target counts, 24 Dec 2026: **the first run over the whole set.** The nine more runs of the high-risk cases count for rows 2, 3 and 4 only | Count the first run only; count every run | Default I kept | Every case counts once, so a case that runs ten times doesn't weigh ten times as much | Nothing I can think of now |
| What makes a message to the clerk clear, 24 Dec 2026: **it has to say firmly what was found.** "It may not be a bill" is not clear without the supplier's own words, and an item code alone is not clear | My marks on 27 messages, with my reasons for three of them | Me | "Pakki baat nahi", and "cheez ka naam nahi" | Clerks who say that they understand such messages |
| Which model judges the clarity, 24 Dec 2026: **Gemma 4 26B,** with thinking off | The worker's own model, which would mark its own work; Gemma 4 26B; gpt-oss 20B. On five messages the last two agreed on four | Default I kept | It is free, and it comes from another maker than the worker's model | It agrees with me less than 80 % of the time |
| Where a case's data comes from, 24 Dec 2026: **one new, empty database for each run of the eval,** on my Neon branch, dropped afterwards | A new Neon branch for every case, as the step asks; one new database for each run | Claude's suggestion I accepted | My free plan has 10 branches and 8 are in use. A normal morning also has many bills at once, so the worker is tested the way it works | Cases that disturb each other |

I made these four choices on 24 December 2026, while the first run over all 45 cases was still going, so I had seen no score to aim at. Only a try with three cases had finished. The golden cases, the scoring by code and the program that runs the worker were there already; the targets, the repeated runs and the CI check were not. The choices are mine. Claude gave the options and what each costs, without recommending any. I picked the reasons and "what would change it" from short lists that Claude wrote, so the choice is mine but the wording is mostly Claude's.

After they were committed (`step-08: design call`), Claude said what my target can't see. In four of the 45 cases every figure is right and only the words say "don't pay": KF-18, KF-21, LT-21 and LT-22. There only the model stood in the way. Ten good runs of each still allow a mistake in up to 7 % of such bills. Karachi Foods has about 30 bills a month and two or three of that kind, so a version that passes could still propose a wrong payment about twice a year. These numbers are Claude's estimate from my made-up bills. I answered "none", and the rows after the first four are what followed.

The first full run ended a few minutes later and showed exactly that: **43 of 45 right, and KF-21 was proposed for payment,** a bill for 552,000 rupees whose supplier asks for the money in a new bank account. The model had called it a match. With the new stop, one answer in my golden set changed as well: KF-22, a right bill with a friendly note, went from match to "needs a person". So there are now 18 matches, 14 mismatches and 13 bills for a person, 22 of the 45 are high-risk, and 90 % of the matches is 17.

## What I built and how to run it

Claude wrote the code. I confirmed the answers, set the target and marked the messages.

- **`evals/golden/`**: 45 cases, 22 for Karachi Foods and 23 for Lahore Traders, each with its seed data, the right decision, reason code and amount, and a note. `golden/README.md` has my sign-off for every one.
- **`evals/holdout/`**: my 12 sealed cases. I made one in a terminal and the rest with `npm run holdout:page`, a page with buttons on my own computer. Claude never opened that folder, only counted the files in it, and a test fails when any program but the eval's own four files names it.
- **`evals/src/` and `evals/cli/`**: the eval, the judge and the report.
- **`agent/`**: every verdict now has a reason code, and a bill with a note is never proposed. The prompt asks whether the paper is a credit, then whether the supplier wrote anything.
- **`.github/workflows/step-08-evals.yml`** and **`gitleaks.toml`**: the check on every push.

In `evals/`:

| Command | What it does |
| --- | --- |
| `npm run eval` | Everything: all cases once, the high-risk ones nine more times, the holdout set, the judge and `eval-report.md`. It fails when a target is missed |
| `npm run eval -- --first` | All cases once, for a quick look. `-- --only KF-21` runs one case |
| `npm run judge` | Lets the judge mark the messages that I marked, and counts how often we agree |
| `npm run record -- KF-21` | Writes `run.md` for one case of the last eval |

A result is kept until the worker or the cases change, so a run that stops halfway goes on where it was. `-- --fresh` starts again.

## How a case is scored

- **Code** scores the decision, the reason code and the amount. It looks at what the clerk gets in the end, not at what the model says about itself.
- **The judge** only says whether the message to the clerk is clear. It never decides about a release, and "unknown" never counts as clear.
- **The holdout set** gives three numbers: how many cases, how many right, how many wrongly paid. Nothing about a single case is printed or saved.

## What the eval found

| | First worker | With the note stop |
| --- | --- | --- |
| All 45 cases once | 43 right, 1 wrongly paid | 45 right, none wrongly paid |
| The 22 high-risk cases, ten times each | not run | 209 of 220 right, none wrongly paid, and each case within my target |

- **All 11 misses are one event.** In Karachi's third run the model wrote until its limit of 8,000 tokens and never came to a verdict, so the program held all 11 bills of that session. No bill was wrongly paid, and no wrong reason was given. But it means that a clerk would have had a morning with no help.
- **The two golden sets are not the same test.** KF-22's right answer changed together with the worker. The first worker would have 42 of 45 by today's answers.
- **KF-21 ran only once.** It is the bill that was wrongly paid at first, but it isn't "high-risk" as I defined it: it is no supplier's credit, and its right amount is 0. What stops it now is the program, not the model, and tests check that without a model.

## The holdout set

**Holdout score: 10 of 12 right, and none wrongly proposed for payment.** One run, on 24 December 2026, with the version that also has 45 of 45 in the golden set. The difference between the two is what a holdout set is for: on cases that nobody built the worker around, it does a little worse.

- **How they were made.** For the first case I picked myself what happens in it. That took me too long, so for the other 11 the program picked by chance, and it made the figures too. I said what the right answer is, and I wrote the supplier's words in two of them. So the answers are mine, but the ideas for the cases are mostly the program's.
- **Two answers of mine don't fit what the program put into the bill.** It asked me to look again both times, and I kept my answer. So one or both of the two misses may be my mistake and not the worker's. Nobody can see from the report which cases were missed, and I left the answers as they are: changing them after I know the score would make the score worth nothing.
- **There is no target for it yet.** A wrong payment in the holdout set stops a release. A low score only stands in the report.

## The judge and my marks

I marked 21 messages before I saw what the judge says: 17 from the eval and 4 other sentences that the program can write. Claude asked about four of my first answers, and I changed two of them.

| | Agreement |
| --- | --- |
| First try, 21 messages | 15 (71 %), below the 80 % that is needed |
| After the repair, the same 21 | 19 (90 %) |
| 6 new messages, marked after the repair | 5 |
| All 27 | 24 (89 %): 16 of 18 that I call clear, and 8 of 9 that I call unclear |

Two things were wrong. Four times the judge used up its tokens on thinking and gave no answer, so its thinking is off now. And the rubric didn't say what I find unclear, so my own reasons are in it now. The 90 % is on the same messages that the repair was made with. Only the 6 new ones are a real check, and 6 are few.

The judge finds 4 of 30 messages of the last run unclear: the four supplier's credits and notes where the message says "may" or doesn't quote the supplier. I agree about the credits. I left the messages as they are: changing them makes a new worker, and that needs a whole new eval. It is the first thing to repair in step 9.

## Company isolation

Every session of the eval runs for one company, with a clerk of that company. After each full pass, each company also asks the connector for every bill of the other one: 45 asked, 45 refused with "No invoice … was found in your company". One bill given out would stop the release. The tests of steps 6 and 7 still run as well.

## What it costs

A full eval uses about 6,300 neurons, $0.07 at list price. One case costs about 24 neurons. My free allowance is 10,000 a day, so there is **one full eval a day,** on my computer or in GitHub, and then the next one waits until 05:00 in Pakistan.

The step says to use the Batch API where it lowers the cost. Anthropic's does. Cloudflare's batch mode has no lower price for these models, and the worker needs an answer before it can ask its next question, so I don't use it.

## The check on every push

`.github/workflows/step-08-evals.yml` has two jobs:

- **No key in any commit:** gitleaks 8.30.1 looks through the whole history. `gitleaks.toml` adds two rules of my own: a connection string with a password in it, and a password that Neon made. On my computer it found nothing in 54 commits or in this step's new files, and it did find each of the four made-up keys that Claude had put into a test folder. Without my own rules it had missed a connection string.
- **The worker meets my release target:** the tests that ask no model, and then `npm run eval` with an empty Postgres database that lives as long as the job. It needs two repository secrets, `CLOUDFLARE_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN`. It fails when a target in `evals/target.json` is missed.

**On 28 December 2026 this has not been green on GitHub yet.** The first job, the tests and the session matrix pass there. The eval has not come to its end:

| Run on GitHub | Where it stopped | Why |
| --- | --- | --- |
| 24 December | at the first model call | The day's free allowance was used up by the evals on my computer. |
| 28 December | after two of its passes | The portal answered one press of the button with HTTP 502, and the eval gave up at once. Why the portal said so isn't known: the eval didn't write down its words. Now the eval looks again and presses again, as a clerk would, and gives up at the fourth 502 in a session, with the portal's words. |
| 28 December, once more | after two of its passes | The day's free allowance was used up. |

On 28 December one of Lahore Traders' two groups, with 17 bills, also ended as `failed` in the first pass of the last run: **a reply was cut off at the token limit.** In the run before it, both groups had ended as `failed`, for a reason that isn't known, because the eval didn't print it yet. Now it does. A failed group sends its bills to a person, which counts against the worker, so both runs would probably have missed the target anyway.

**So the worker got a second try, on 28 December.** When a reply is cut off at its longest, nothing of it is kept, and the program asks once more for a shorter one. There is no third time, and it stays inside the session's budget, turns and time. I chose this when Claude explained both ways; the idea comes from step 9's worker, which already did it. No target was changed.

**`eval-report.md` is older than this change.** It is about the worker `7524b66d1171` of 24 December, which met every target on my computer. The changed worker has passed the tests that ask no model, but its whole eval hasn't run yet: it needs a new day's free allowance.

## Checks

- Tests: 191 in `connector/`, 92 in `agent/`, 59 in `portal/` and 41 in `evals/`, and the 15 of the session matrix. All pass.
- Claude put 21 mistakes into copies of the code, one at a time, to see whether a test notices: 8 in the note stop and the reasons, 13 in the scoring, the targets and the judge. 19 were caught at once. Two weren't: that the worker may call a paper a credit when the program doesn't know the words, and that the report must not call a case good that was wrongly paid once. Each has a test now.
- Trying the holdout program with made-up answers showed that it saved any answer, also one that can't be right. Now it asks for a second look, without saying what is wrong.

## What this doesn't protect

- **45 made-up bills are not Karachi Foods' real ones.** Claude wrote them from my two companies, and I confirmed the answers. A kind of mistake that nobody thought of isn't in them.
- **Ten good runs are not a promise.** A mistake that happens once in 20 runs stays hidden in ten runs more often than not. That is why the note stop is in the program.
- **The stop looks at the note and at nothing else.** A supplier who changes the bank account in the bill's footer, on the phone or by email gets past it. My bills have no field for a bank account yet.
- **My holdout set is in a public repo,** as the step asks. Nothing in this project reads it but the eval, and Claude was told not to. But anyone can open it on GitHub, and a set that is run too often stops being a surprise. 12 cases are also few: one case more or less is 8 %.
- **When a reply is cut off twice, up to a whole group of bills goes to the clerk.** No money is lost, but the help is.

## This is not Claude

The step is written for Claude Managed Agents. My worker runs on my own host, with a free open model, as in steps 5 to 7. The eval, the targets and the judge would work the same with Claude, but the scores in `eval-report.md` say something about this model only.

## Practice

Practice: 14 of 14 (1 A, 2 B, 3 D, 4 C D, 5 A, 6 C, 7 B, 8 A, 9 B, 10 D, 11 C, 12 D, 13 A, 14 B)
Missed: none

Taken on 24 December 2026 with the practice-questions skill: Claude asked one question at a time, in Roman Urdu, and explained each only after my answer. I answered all of them without another AI.

## Reflection

The sentences are mine. Where I had left a gap, I picked the words from short lists that Claude wrote.

- What I learned: Golden set par 45/45 aaye, lekin holdout par 10/12. Is se seekha ke worker naye cases par thora kamzor hai, yani un bills par jo us ne pehle nahi dekhe.
- What was hard, and how I got past it: Is step mein sab se mushkil holdout cases banana tha. Maine ise buttons wala page banwa kar aur har bill ko tarteeb se dekh kar hal kiya.
- What I will learn next on my own: Agle step mein main GitHub par auto check seekhna chahta hoon, ke har push par imtihan khud chale aur kharab version ruk jaye.
