# Step 10 notes: context engineering for long runs

Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Resources: Neon branch `step-10`, made from `step-09`. With it all 10 branches of the free plan are in use. Nothing of this step is online: it runs on my computer, and step 7's worker stays the live one
Hours: not counted yet

## Decisions

The decisions of the earlier steps still hold. They are in the `NOTES.md` of each step.

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| How many bills the real model checks, 28 Dec 2026: **the 60 golden bills in all three ways, and then all 600 in the way I choose** | That; fewer or more bills with the real model | Me | The free allowance is 10,000 neurons a day | |
| What context editing clears, 28 Dec 2026: **only what the tools gave back. The worker's own old lists stay** | That; the old lists go too, so 600 bills fit in one conversation | Me | The worker can still see its earlier verdicts (Claude's words) | |
| Who writes the progress file, 28 Dec 2026: **both.** The program writes what is decided, the worker writes only the open questions, and the program checks them | The program alone; the worker through a fixed form; both | Me | Faisle pakke rahein aur sawal bhi na khoyen: the worker can't change what is decided, and what only the worker saw reaches the next session | |
| The connector goes down in the middle of a month-end, 28 Dec 2026: **the job waits and goes on from where it was. After 24 hours the bills that are left go to a person** | Rule 4 as it is, so all the bills that are left go to a person at once; wait and go on; the same with a limit of 24 hours | Me | Kaam bache, aur koi bill latka bhi na rahe | |
| Who may go on with a job that stopped, 28 Dec 2026: **any clerk of that company,** and both names are kept. The second clerk gets the progress file and not the first one's conversation | Only the clerk who started it; any clerk of the company | Me | Kaam company ka hai: the bills belong to the company, not to one clerk | |
| How long the conversation of a job is kept, 28 Dec 2026: **7 days** | Until the job ends; 7 days; 30 days | Me | Jaanch ka waqt bhi mile, aur data lamba arsa bhi na rahe | |
| Limits of the month-end job on 60 bills, 28 Dec 2026: **for each 15 bills 12 turns, 15 minutes and $0.035; $0.10 for the whole job.** Ordinary runs keep theirs | These; lower ones, with which one of the ways may stop halfway | Claude's suggestion I accepted | Keeping everything needs the room: about $0.05 to $0.08 | The limits for all 600 come after the numbers |
| A copy of a bill that is closed already, 30 Dec 2026: **the connector tells which earlier bills an order has, also the closed ones, whoever approved them** | The host remembers what it proposed itself; the connector tells; write it down and correct it in step 12 | Me | Dono wajah se: a bill that is paid already must not be paid a second time, and the connector has the full record of the old bills, whoever approved them | |

The reasons of rows 3 to 6 I picked on 29 December from short lists that Claude wrote, a day after I had decided. The reason of the last row I picked in the same way on 30 December, later on the day I decided it.

## The plan for the three ways

Claude made this plan on 28 December 2026. I approved it the same day, before anything of it was built. All costs here are calculated and not measured.

A session stays as it is now: 15 bills, one check, one yes. New is a job that carries the conversation on from one group of 15 to the next. To the model it is one long conversation.

| | A: everything stays | B: context editing | C: B, the progress file and a forced restart |
| --- | --- | --- | --- |
| Old tool results | stay | go once a call has more than 12,000 tokens. The group that is worked on always stays whole | as in B |
| The worker's old lists | stay | stay | stay until the restart |
| Restart | no | no | in the third group, after it has read its bills |
| Neurons for the 60 bills | 5,400 to 7,100 | 4,600 to 6,100 | 3,900 to 5,200 |

The usual trigger of Anthropic's context editing is 100,000 tokens. Our 60 bills only reach about 40,000, so with that number A and B would be the same. The worker as it is now, with a new session for each 15 bills, runs on the 60 too (instruction 2): about 2,800 to 3,700 neurons.

**What each change costs**

- **Small results, detail on demand.** Mostly there since step 3: the list gives short lines in pages, and `get_invoice` gives the detail. It takes more calls, and what a summary leaves out is missed by a worker that doesn't open the bill. New is only a test with 600 bills.
- **Context editing.** What was cleared is gone for the worker. It may write down something from memory, and the program's check of the evidence catches that.
- **Progress file.** A wrong decision that is written down is carried on. After a restart the worker no longer knows why it decided something. The file itself never stops a second decision: the program's own record does.

**Context editing and compaction.** Editing takes old tool results out by a fixed rule, without a model. Compaction has a model write a summary in place of the conversation. That costs a call, and a decision can be changed or lost in it. My host does none. Claude Managed Agents always does, so my host is not the same there.

**No bill decided twice.** The company's store at the host keeps one row for each bill: decided, by whom, asked, proposed, or refused. A row only moves forward. A new session takes the job over, and the store refuses whatever the old one still tries to write.

**What the numbers will not show**

- 57 of the 60 bills reach the model, because the program settles the 3 duplicates. That is 19 for each third, so a difference of one to four bills proves nothing.
- C changes two things at once, the file and the restart.
- 60 bills don't show what happens in a full window.

**All 600.** With the old lists kept, one conversation is full after about 285 bills, and after about 180 when everything stays. So only C can finish the 600, with several restarts, or the way it works now.

## The long golden set

`evals/long/README.md` lists the 60 golden bills of the month-end, with their figures and answers. A program (`evals/src/long.ts`) made all 600 bills, always the same ones, and put one known mistake in some of them. Claude wrote that program.

I confirmed the 60 answers on 28 December 2026, before any worker had seen these bills. Claude showed me the list with the figures and a table of the 11 kinds of bill, and I said that all of them are right.

## What I built and how to run it

Claude built it in this folder, after I had approved the plan. Nothing of it is online, and the real model has not worked with it yet.

- **A month-end job.** One session for each group of 15 bills. The company's store at the host keeps a row for each bill. When a session takes the job over, the store refuses everything that an older one still tries to write.
- **Context editing.** Only the copy that goes to the model is shortened. What is stored stays whole.
- **Progress file.** The program writes it from its own record. The worker adds only bill numbers and reason codes, so no supplier's words get in.
- **The way is a setting,** `month_end.way` in `agent/policies.yaml`. Until I choose, it says `everything`.

| In | Command | What it does |
| --- | --- | --- |
| `agent/`, `connector/`, `portal/`, `evals/`, `shared/` | `npm test` | The tests. No model, no neurons |
| `portal/` | `npm run test:matrix` | Two companies and their clerks, against each other |
| `evals/` | `npm run test:600` | Kills the host after 300 of 600 bills, and a colleague goes on. 1 hour 40 minutes to 2 hours 15 minutes |
| `evals/` | `npm run eval:long -- --way A --rehearse` | One way on the 60 bills, with a program in the model's place |
| `evals/` | `npm run eval:long -- --way A` | The same with the real model. It uses the day's free allowance |

## Checks

All without a real model, on 29 and 30 December 2026.

The last run of each, on the final code, 30 December 2026:

| Check | Result |
| --- | --- |
| Agent | 207 of 207 |
| Connector, on Neon | 199 of 199, at the second run |
| Portal | 85 of 85 |
| Evals | 89 of 89 |
| Shared | 6 of 6 |
| TypeScript, all five | no errors |
| Two companies against each other (`test:matrix`) | 17 of 17, at the second try |
| 600 bills with the host killed (`test:600`) | passed, at the second try, 1 hour 42 minutes |
| Rehearsals: today's way, A, B and C | 57 of 57 right in each, 0 wrong payments proposed |

**The test with 600 bills.** The host was killed with 311 bills decided, in the middle of group 21. A colleague went on from the progress file. In the end each of the 600 bills had one decision, each of the bills the worker judged was in one accepted result, and none was proposed twice or with a known mistake in it. The decisions from before the kill had not changed. It passed three times: before the corrections below, after them, and on the final code. With list prices the 41 sessions would cost $0.825, with a program in the model's place.

**It did not pass each time.** After the corrections it failed twice before it passed, and on the final code once. Two of these three times Node itself crashed (exit code 3221226505), which happens on this computer now and then. It also happened in two of the four rehearsals, which started new servers by themselves and went on. Once the connector answered HTTP 500 at the sign-in, before the kill, and the cause is not found. The session matrix failed twice at the start too: once the connector didn't answer, and once the local runtime timed out. All of them passed when they ran again with the same code. The 600 test now prints the servers' last words, so the next time there is something to look at.

**What the review found.** Three separate reviews by Claude read the code, and all they reported was corrected, with tests. The most important:

- a copy of a bill that belongs to another month's job was not noticed, so it could have been paid twice;
- a session that had been replaced was still told that its list is fine;
- a list that was accepted could be counted as lost;
- the second clerk's session got the first worker's own sentences, and not only the progress file;
- after 7 days, some of what the worker had read was still there;
- in ways A and B the kept conversation could hold a tool call without its result.

**A copy of a bill that is closed already.** The review also asked what happens when the first bill was paid or closed long ago. The connector now gives the program the closed bills of an order, and a copy of one goes to a person. What the model reads didn't change. `ARCHITECTURE.md` doesn't mention it: Claude asked, and I left that page as it is. Two mistakes in that change were corrected, each with a test that fails without the correction:

- a new bill could be missed when a bill in a later group of the same job had the same number;
- the line that says "there are more closed bills" left out the warning about the supplier's message.

**Two connector tests were wrong, and not the connector.** One put in 101 bills one by one, which is too slow with Neon far away. One about the 7 days failed each day between 05:00 and 12:00 in Pakistan. Both are corrected here. The second mistake is still in the copies of steps 7 to 9.

**The real runs.** The numbers are in `eval-report.md`. Way A ran on 31 December 2026, ways B and C on 1 January 2027, each once. Today's way was broken off on 1 January after groups 1 and 2, because the day's free allowance was used up. Their replies are saved, and groups 3 and 4 still have to run.

- In way B, groups 2 and 4 stopped early. The model got the program's feedback, went round in circles over one or two bills, and its reply was cut off at 8,000 tokens twice in the same group. The worker's verdicts were kept, but 15 right bills got no payment proposal. The clerk has to do those.
- Way B never takes out results of the group that is worked on, so the bills in question were still there. Whether the way itself or chance caused this, one run can't say.
- After way B Claude found a mistake in the report: a payment that was never proposed also counted against the reason and evidence of the first list. Corrected, with a test (evals: 90 of 90). The runs themselves were not changed or repeated.
- In way C the eval stopped the first session of group 3 on purpose, after it had read its bills. A second session went on from the progress file and finished the group. All four groups ended by themselves.

**Still open**

- A closed bill is found only through its order number. A copy without an order number is not compared with closed bills.
- The connector gives the newest 50 closed bills of an order. When there are more, it says so.
- The connector must go online before the host, if this step is ever deployed.

- After 7 days a reason that the worker wrote in its own words stays with the decision.
- If Neon fails at the moment a list is accepted, and another session takes over before the next try, that list can be missing in Neon. The decisions are safe at the host.
- The rehearsals got 57 of 57 right in all four ways. That says only that the eval works, because a program that knows the rules answered in the model's place.

## This is not Claude

The step is written for Claude Managed Agents and Claude's own context editing. My worker runs on my own host with a free open model, so context editing, the progress file and the restart are written by hand here. The numbers will be about this model and this host, and not about Claude.

## Practice

Practice: 12 of 13 (1 A, 2 B, 3 D, 4 D, 5 C, 6 D, 7 A, 8 B C, 9 B, 10 D, 11 A, 12 D, 13 B)
Missed: 3 (the right answer is C). Domain 6, Context Management for Long-Running Sessions. I read book section 26.3, Tool-output pruning and context editing, again on 28 December 2026

Taken on 28 December 2026: Claude asked the questions in groups of four, in Roman Urdu, and explained each only after my answers. I answered all of them myself, without asking another AI.
