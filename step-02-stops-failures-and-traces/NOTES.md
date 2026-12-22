# Step 02 notes: Stops, Failures and Traces

Resources: none deployed in this step
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Hours: in class 0 · at home about 1 · total about 1

## What I built and how to run it

Written by Claude:

Step 1's worker, now with limits, retries and a trace. Claude wrote the code after I made the design call below and approved the plan.

- **Limits** (`src/limits.ts`, `src/budget.ts`): turns, dollars and time are checked before every model call, retries included. Each reply may be only as long as the money left can pay for.
- **Six stop reasons** (`src/loop.ts`): finished, turn_limit, cost_cap, time_limit, model_declined and failed.
- **Verdicts are kept as they come** (`record_verdicts` in `src/tools.ts`, which takes many in one call): a run that hits a limit hands back what it reached, and every other invoice goes to a person.
- **Batches and the daily limit** (`src/batches.ts`, `src/spend.ts`): 15 invoices a run, with all invoices for one order in the same batch, and $0.15 a day for each company.
- **Duplicates** (`src/duplicates.ts`): code finds them before the model is called.
- **Every match is checked again** (`src/checks.ts`): code compares the price, the quantity and the total, and sends the invoice to a person when one doesn't agree.
- **Traces** (`src/trace.ts`, `src/view-trace.ts`): one OTLP JSON file for each run in `traces/`, which Git ignores, with a span for each model call and each tool call, and no key or invoice text in it.

1. Fill in `.env` in the repo root, as in step 1.
2. In `step-02-stops-failures-and-traces/worker`, run `npm install`.
3. Run `npm run triage -- --company karachi-foods` (or `lahore-traders`). Add `--no-cache` to leave out the cache key. In PowerShell, use `npm.cmd` instead of `npm`.
4. Run `npm run trace` to turn the newest trace into a page, and open the file it names in a browser.
5. Run `npm test` and `npm run typecheck`. The tests use a fake model, so they call no API.

Claude made this step's last commit, the `step-02-done` tag and the push, because I asked it to.

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| The run's limits and retries (design call): my numbers are in the table below | The options in the table below | Me | Kharcha: maine $0.005 is liye chuna kyun ke worker multiple companies ke liye chalega aur bina human supervision ke unnecessary API spending nahi honi chahiye. Successful runs bhi isi limit ke andar complete ho rahe hain. Had lagne par: 9 completed bills ka result dikhana behtar hai, kyun ke finance manager ko pata chal jayega ke kaunsa kaam complete hua aur baqi 6 bills manually check kar sakta hai. Is tarah completed work waste nahi hoga aur accountability bhi rahegi. | Agar dekhoon ke valid runs baar baar 10 chakkar, $0.005 ya 5 minute ki wajah se adhoore ruk rahe hain, to actual usage aur cost analyse karke limit barhaunga; agar unnecessary spending ho rahi ho to limit kam karunga. |
| The run's limits, changed 22 Dec 2026: the $0.005 limit stays, and big jobs are split into batches, with a daily limit for each company | One $0.005 limit for a run of any size (my first choice); a limit that grows with the number of invoices; batches of 10, 15 or 25; a daily company limit of $0.05, $0.15 or $0.50 | Me, after Claude asked what 600 invoices in one run would hand back | Sirf 25 bills check honge aur 575 bills insaan ke paas jayenge. Main $0.005 ki limit filhaal nahi badlunga. Lekin 600 bills ko chhote batches mein divide karunga, taake har batch independently process ho aur koi bill miss ya duplicate na ho. Batch processing ke saath daily company budget bhi rakhunga. Batch 15 bills ka, rozana had $0.15. | The same as in my first row |
| Code finds duplicate invoices before the model is called, 22 Dec 2026. My match rule from step 1 stays the same | Code finds them; leave it to the model | Claude's suggestion I accepted | Two of our three real runs called MSD-5547 a match, a second bill of Rs. 690,000 for the same goods | A real supplier sends two correct invoices for the same order, goods and amount |
| Code checks the price, quantity and total of every invoice the model calls a match, and sends it to a person when one doesn't agree, 22 Dec 2026 | Code checks it; leave it as it is | Claude's suggestion I accepted | A real run called PDS-458 a match, although the bill was Rs. 10,000 more than its lines add up to | My match rule changes |
| The model gives all its verdicts in one tool call, 22 Dec 2026 | One call for all; leave it at one call per invoice | Claude's suggestion I accepted | In two of our five real runs the model recorded one invoice per turn, and the $0.005 ran out half way | A model that puts many calls in one reply every time |
| Dollar limits count cached tokens at full price | (none weighed) | Claude's suggestion I accepted | Cloudflare's price page lists no cached price for this model, so a run can cost less than we count, never more | A listed cached price |

### My limits and retries, 22 Dec 2026 (first version, before Claude's challenge)

The choices are mine; Claude listed the options with their costs, wrote my choices down and made the `step-02: design call` commit because I asked it to.

| What | My choice | Options I turned down |
| --- | --- | --- |
| Most turns in a run | 10 | 6; 20 |
| Most dollars in a run, at Cloudflare's list price | $0.005 | $0.01; $0.05 |
| Longest time for a run | 5 minutes | 2 minutes; 10 minutes |
| What a run that hits a limit hands back | The verdicts it reached, and every other invoice goes to a person | No result, only the reason; every invoice to a person |
| Errors I retry | Rate limit from a busy model (429), server errors (5xx), a timeout, a lost connection. Not the used-up daily free allowance, which is also a 429 | Retrying only some of them |
| Attempts for one call, the first included | 3 | 2; 5 |
| Wait before each retry | Doubling from 1 second (1, 2, 4) | 2 seconds every time; doubling from 5 seconds |

What I based the numbers on, from my step 1 runs: the finished runs took 3 to 4 turns, $0.0018 to $0.0036 and from 37 seconds to about 2 minutes. One Lahore Traders run was still going after 6 turns, $0.0048 and 110 seconds, when it was stopped.

## Cost with and without caching

Written by Claude from runs 1, 2 and 3 in `run.md`, which used the same code:

- Without the cache key: $0.00430, stopped by the $0.005 limit after 9 turns. With it: $0.00294 and $0.00292, both finished.
- Caching didn't make that difference: every reply reported 0 cached tokens, so this model showed no saving. The first run cost more because the model recorded one invoice per turn, and each turn sends the whole conversation again.

## Practice

Practice: 11 of 13 (1 B, 2 D, 3 A C, 4 A, 5 D, 6 C, 7 B, 8 A, 9 D, 10 B, 11 B, 12 D, 13 D)
Missed: 11 (Domain 2, re-read 21.9), 13 (Domain 4, re-read 21.10)

Taken on 22 December 2026 with the practice-questions skill: Claude asked one question at a time and explained each only after my answer. For some of the questions I asked another AI before I answered, so this score is not all my own work.

## Reflection

- What I learned: Pehle main samajhta tha ke AI worker sirf prompt se control hota hai, ab pata chala ke sirf prompt par bharosa nahi karna chahiye, duplicate bills rokne ke liye code mein proper validation aur safety checks lagana zaroori hai.
- What was hard, and how I got past it: Mujhe cost aur time limits decide karna mushkil laga, phir maine apne actual runs ke results aur bills ka hisaab dekh kar faisla kiya.
- What I will learn next on my own: Main khud API cost tracking aur token usage ko gehrai se seekhunga, aur is ke liye ek chhota practical project bana kar different model calls ki cost measure karunga.
