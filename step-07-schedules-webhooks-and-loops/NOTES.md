# Step 07 notes

Live connector `/mcp` URL: https://lsiw-step-07-connector.jhonehelton11.workers.dev/mcp
Hosted worker: https://lsiw-step-07-agent.jhonehelton11.workers.dev (answers only to its key)
Portal: https://lsiw-step-07-portal.jhonehelton11.workers.dev
Defence video: https://youtu.be/5Yv-ap9PcTo (milestone 2)
Resources: these three Workers; D1 `lsiw-step-07-connector-auth`; KV `lsiw-step-07-connector-cache`; Hyperdrive `lsiw-step-07-connector-sales` and `-enterprise`; the queues `lsiw-step-07-ap-inbox` and `lsiw-step-07-ap-inbox-dead`; one timer, every 15 minutes; and Neon branch `step-07`, made from `step-06`
Agent id: `agent_3251a41cfc9b4d93b6f3` (`lsiw-step-07-ap-desk`), version 1 · Environment id: `env_55207eee315f48a7a99c` (`lsiw-step-07-environment`), version 1
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Hours: in class 0 · at home about 2 · total about 2

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| What makes two events the same, 1 (design call), 24 Dec 2026: **the hash of the bill.** The connector reads the real bill, and its number, lines and amounts give the hash. The same hash again is a duplicate, whatever its ID | The sender's event ID; the hash of the bill; either one seen before is enough; both must be the same | Me | Koi bill na chhoote: ek bill reh jana, do dafa check hone se bura hai | Asli bill chhoot jaye: koi nayi, asli khabar ghalti se duplicate samajh li jaye |
| 2: where a seen event is remembered (design call), 24 Dec 2026: **in Neon, through the connector** | Neon; a store of the portal's own (a Durable Object); Cloudflare KV | Me | The same as above | The same as above |
| 3: for how long (design call), 24 Dec 2026: **30 days** | 24 hours; 30 days; for good | Me | The same as above | The same as above |
| 4: how many feedback rounds the outer loop gives before the run is failed and goes to a person (design call), 24 Dec 2026: **2** | 1; 2; 3 | Me | The same as above | The same as above |
| **Changed from step 6,** 24 Dec 2026: whose permission a run uses when nobody is there: **a clerk's own.** The clerk turns "run by itself" on in the portal, and from then on their permission stays in their vault, also between runs | A clerk's own permission; the company's own service identity from step 3, with no person behind the run | Me | In step 6 I wrote that a permission lives only while its run is open, and that "raat ko khud chalna" would change that. This is that case. Runs that a person starts keep step 6's rule | Clerk ki ijazat chori ho: a clerk's permission in the vault is misused, even once |
| How long that permission lasts before the clerk has to turn it on again, 24 Dec 2026: **7 days** | 7 days; 30 days; until the clerk turns it off | Me | Chori par nuqsan kam: a stolen permission works for 7 days at most | Not a clerk's long holiday. Claude asked about 10 days away: then it is right that the runs stop, and a colleague can turn them on |
| 24 Dec 2026, after Claude's question: a supplier sends the same bill again with another amount. The hash is new, so it is not a duplicate. But **no run starts by itself: the clerk is asked first** | A run starts at once; it is dropped as a duplicate; the clerk is asked first | Me | Purana faisla badal raha hai: a decision already made about that bill must not change quietly | Clerk der se jawab de: bills lie there all day, and a payment comes too late |
| **Changed, 24 Dec 2026,** after Claude's challenge: an event whose run failed **doesn't count as seen.** When it comes again, it runs again | Drop it, because the morning run looks at every open bill; run it again | Me | Koi bill na chhoote, as in row 1 | A connector that is often down starts too many runs |
| **Changed, 24 Dec 2026,** after Claude's challenge: an amount goes 240,000, then 220,000, then 240,000 again. **The third one is news.** Only the last hash of that bill counts, not every hash of the last 30 days | Every hash of the last 30 days counts; only the bill's last hash counts | Me | Koi bill na chhoote, as in row 1 | Nothing I can think of now |
| 24 Dec 2026, after Claude's question: the morning run comes while a bill with a changed amount still waits for the clerk's answer. **It leaves that bill to a person** ("needs a person" in the list) | Check it like every other open bill, so none waits; leave it to a person, although a clerk who forgets it keeps it waiting | Me | The same as the row before the two changed ones: the clerk's answer comes first | Nothing I can think of now |

The four rows marked "design call" were made on 24 December 2026, before any of this step's code was built. Claude had only copied step 6's code and changed its names. The choices are mine. Claude asked about each one and gave the options and what each costs, without recommending any. I picked the reason and "what would change it" from short lists that Claude wrote, so the choice is mine but the wording is mostly Claude's.

After those rows were committed (`step-07: design call`), Claude named what I had missed: that only the last hash of a bill could count, and that an event can count as seen when it arrives or only when its run went well. Then it asked what my rule does with a corrected amount, with a failed run, and with an amount that changes back. Later it asked about the morning run and about a clerk on holiday. The last four dated rows hold my answers, picked from options that Claude listed. The holiday didn't change my 7 days.

On 24 December 2026 Claude showed me its plan for the three triggers and the changes to `ARCHITECTURE.md`, and I said yes to both. Two parts of that plan are defaults I kept: the morning run starts at 07:00 on all seven days, and only one clerk's permission is on in a company at a time.

## What I built and how to run it

Claude wrote the code. A run can now start with nobody there. `ARCHITECTURE.md` has the drawing.

- **`portal/`**: new are the timer and the webhook address, the queue, the outer loop (`src/background.ts`, `src/outer-loop.ts`), and "Run by itself" on the first page.
- **`agent/`**: a session can be given one bill instead of all, waits for the program's check before it asks a person anything, and takes feedback. A clerk's permission can stay in the vault for up to 7 days.
- **`connector/`**: it knows each company's time zone, who may send webhooks, which bill has been seen, and how each check went (`migrations/0003_…`, `db/migrations/0011_…`). The portal asks it through `/inbox-api/`, in its own name.

To run it on my computer: `npm run dev` in `connector/`, `agent/` and `portal/`, one terminal each, then open `http://localhost:8789`. `npm run sender:create -- karachi-foods "Indus Packaging"` in `connector/` makes a sender, and `npm run webhook:send -- snd_… karachi-foods IRM-1187` in `portal/` plays that supplier. Before the portal's first deploy both queues have to be there: `npx cf queues create --queue-name lsiw-step-07-ap-inbox`, and the same with `-dead`. In every folder `npm test` runs the tests, and `npm run test:matrix` in `portal/` runs the session matrix.

## The three triggers

| | Morning | A supplier's webhook | The outer loop |
| --- | --- | --- | --- |
| When | A timer looks every 15 minutes, and starts a company's run when it is 07:00 there, by that company's own time zone | A supplier's system says that a bill is there | 30 seconds after a run has started, and every 30 seconds until its list is checked. For a run that a person starts, first after 20 seconds |
| How it is checked | Only a company whose clerk turned it on, and whose 7 days aren't over | The signature, with a key that only this sender has, and not older than 5 minutes. The sender may speak for one company only. The bill itself is read from the connector: an amount in the message is never read | Code looks at the list: every open bill exactly once, and a reason for every mismatch |
| How a duplicate is dropped | One morning for each company and day, in the database itself | The bill's hash, as in my design call. A changed bill waits for the clerk's yes | Each round is written down once, so a message that comes twice uses up no round |
| What goes on the queue | Company, clerk, request, and the event's ID | The same | Company, clerk, request, and the run's ID |
| Whose permission the run uses | The clerk who turned it on, from their own vault | The same | None. It only looks at the list |

When a message comes back from the queue, the connector checks it again: this event, this clerk, this company, still a member, still turned on. A step that fails is tried again after 30 seconds, then 1, 2, 4 and 8 minutes. After that the message goes to a second queue, where the event is written down as failed. So the same news counts again when it comes back.

Two things in this step may surprise a clerk, so the page says the first one:

- Turning "Run by itself" off takes the permission away at once, so a run that works at that moment stops too.
- While it is on, a run that the clerk starts by hand uses the same permission from the vault.

## The session matrix

Tenant isolation: `npm run test:matrix` starts the real portal, host and connector on my computer, with a new database, the real queue and the real timer. The people are step 6's: Ayesha (clerk) and Bilal (manager) in Karachi Foods, Sana (clerk) in Lahore Traders, and Noor, who works for both.

| Row | What is tried | What must happen | Result |
| --- | --- | --- | --- |
| S1 to S8 | Step 6's rows: five runs, and everybody tries everybody else's | As in step 6 | Passed: step 6's rows still hold |
| S9 | Karachi's supplier sends one bill four times, Lahore's supplier sends it for Karachi, and somebody signs with a wrong key | One run, for Karachi's own clerk and with that clerk's vault. The other company's sender gets a 403, the wrong key a 401 | Passed: one run, 403 and 401 |
| S10 | The morning comes in both companies, and the timer goes off twice | One run in each company, each with its own clerk's vault and its own bills | Passed: one run in each company, and the second timer started none |
| S11 | Sana is removed from Lahore Traders, and then a supplier's bill comes that would start her next run | The refresh is refused, no session starts, the runs table has the reason, her page says "sign in again", and nothing more starts for that company | Passed: the reason in the runs table is "no longer a member", and there was no session, so no tool call |

All 15 tests of the matrix passed together on 24 December 2026, in 10 minutes, and once more after the two repairs that the real run led to. It needed several tries, and two of them taught me something:

- **It found a real gap.** When a removed clerk's permission was refused, nobody ended it at the connector: it was only refused. If that clerk had come back to the company within 24 hours, the old permission would have worked again. Now the host has it ended too, and two tests in `agent/` check that.
- **Three tries say nothing about the code.** Node.js 24.15.0 itself crashed on my Windows computer, each time another program: the portal's server, a test script, the connector's server. For the last one the code is 3221226505. The other two left no code behind, so there the cause is a guess. We found no fix for it in the notes of newer versions. The live Workers don't run on this Node.js. The matrix now says so when a server ends by itself, and doesn't try the rows after it.

## The real run

On 24 December 2026 I turned "Run by itself" on in both companies. Claude pressed the button, each time after I had said yes to it. Then Claude played the suppliers: four messages about Karachi's bill `IRM-1219`, three of them with the same ID, and two with one ID about Lahore's `RFM-8801`. The live database had one event and one run for each bill. In both runs the program's check passed at the first look, and only then was I asked. I answered the list and the payment proposal in both. `run.md` has Karachi's record, `portal.png` its page and `trace.png` its trace.

| | Karachi Foods, `IRM-1219` | Lahore Traders, `RFM-8801` |
| --- | --- | --- |
| Messages sent, events, runs | 4, 1, 1 | 2, 1, 1 |
| From the event to my first question | 47 seconds | 48 seconds |
| Verdict and proposal | match, approved | match, approved |
| Time at work | 29.1 seconds | 29.8 seconds |
| Cost at list price (nothing on the free allowance) | $0.00092 | $0.00084 |

Karachi's sender got a 403 for Lahore, and Lahore's sender a 403 for Karachi. An invented signature and a missing one got a 401.

**What the live portal found.** Two mistakes that no test had seen:

- **I pressed "Send my answer" twice.** The first press counted. The second one came when the worker had already asked its next question, and the portal showed me an error page. Nothing wrong was written down: the host refused the old answer, and the extra permission was taken back three seconds later. But a clerk would think that the answer was lost. Now the second press just shows the run.
- **"Confirm logout" stood still.** The session had ended, but the browser didn't go back to the portal. The logout page of Better Auth only lets its form lead to its own server, and a browser holds the trip after it to the same rule. Now the connector allows one more address on that page: the one that is registered for the portal. Step 6's live version has the same page and still has this mistake.

Each has a test that failed before the repair. Both repairs went online the same day, after the two runs, so `run.md` and `portal.png` are from the version before. Then Claude signed me out on the live portal, with my yes: the browser came back to the portal's first page, the session was gone, and both standing permissions were still there. For an invented address the page's rule stays as it was. Nobody has pressed "Send my answer" twice on the live portal since then, so for that one there is only the test.

The first one also showed something good. In step 6 I couldn't see the repair for a browser that leaves halfway at work on the live portal. Here my second click made the browser drop the first page, and the portal still finished that answer and took the permission back.

**Not done yet: a night of triggers.** The step asks for one, and I finished on the evening of 24 December 2026, before the first morning. The live timer is set to every 15 minutes, and both companies are turned on for 07:00 in Asia/Karachi, so their first morning runs are due on 25 December. Nobody has seen a morning run on the live portal. What there is: row S10 of the matrix, with the real timer and queue on my computer, where each company got one run with its own bills.

## Checks

- Tests: 191 in `connector/`, 81 in `agent/`, 59 in `portal/`, and the 15 of the matrix. All pass, also after the two repairs above. One time before that, 67 of the connector's tests failed and the matrix couldn't start, because my computer didn't find the address of Neon for some minutes. The same code passed when Claude ran everything again.
- Claude put mistakes into copies of the code, one at a time, to see whether a test notices: 33 in the portal and 21 in the host. All 54 are caught. Three weren't at first: that a colleague's permission can be ended, that a person can answer before the program has checked, and that the outer loop is never asked. Each of the three has a test now.
- One test in the host failed only sometimes. The reason was in the code: the vault read the clock before it wiped a permission, so ending it at the connector could slip to the next alarm. That is repaired.

## What this doesn't protect

- **A permission that stays is worth more to a thief.** Step 6 took it away after every run. While "Run by itself" is on, it lies in the vault for up to 7 days, locked with the host's own key. The 7 days are my design call: "chori par nuqsan kam".
- **All the senders' keys come from one secret.** Each sender has a key of its own, but the portal works it out from `WEBHOOK_SIGNING_SECRET`. Whoever steals that secret can speak for every sender. They can start checks of bills that are really open, and nothing more: no amount in a message is ever read, and no payment happens without a person.
- **The outer loop checks the form, not the judgement.** It sees that a bill is missing, comes twice or has no reason. It can't see that the worker called a wrong bill "match". Step 8 is about that.
- **A supplier can keep the worker busy.** A bill whose run failed counts as new when it comes again, by my own choice. What stops this is the company's money for one day, and then that company's other runs stop too.
- **Nobody is told.** A run that failed at night stands on the portal's page until somebody opens it. No email or message goes out.
- **The free plan keeps a message for 24 hours.** If the connector is down for longer than the retries, the event is written down as failed, and the next morning's run looks at every open bill again.

## Practice

Practice: 12 of 12 (1 C, 2 B, 3 A, 4 D, 5 D, 6 B, 7 C, 8 A, 9 C D, 10 A, 11 B, 12 C)
Missed: none

Taken on 24 December 2026 with the practice-questions skill: Claude asked one question at a time, in Roman Urdu, and explained each only after my answer. I answered all of them without another AI.

## Reflection

- What I learned: Agar portal webhook ki amount ko bina verify kiye maan leta, to koi attacker jhooti raqam bhej sakta tha aur worker usi ghalat amount ko payment ke liye propose kar deta. Isi liye webhook sirf notification hai. Asal amount hamesha source record se verify karni chahiye.
- What was hard, and how I got past it: Timer, queue, portal, host aur connector ka jor mushkil tha. Asli run mein jab maine dekha ke supplier ka message aaya, run khud shuru hua, program ne bills ki list jaanchi aur phir portal par mujh se approval manga, tab samajh aaya ke ye sab hisse mil kar kaise kaam karte hain.
- What I will learn next on my own: Main seekhna chahta hoon ke worker ka imtihan kaise liya jata hai aur kaise pata chalta hai ke uske faisle sahi hain ya ghalat.
