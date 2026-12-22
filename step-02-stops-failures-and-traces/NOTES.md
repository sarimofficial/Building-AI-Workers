# Step 02 notes: Stops, Failures and Traces

Resources: none deployed in this step
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| The run's limits and retries (design call): my numbers are in the table below | The options in the table below | Me | Kharcha: maine $0.005 is liye chuna kyun ke worker multiple companies ke liye chalega aur bina human supervision ke unnecessary API spending nahi honi chahiye. Successful runs bhi isi limit ke andar complete ho rahe hain. Had lagne par: 9 completed bills ka result dikhana behtar hai, kyun ke finance manager ko pata chal jayega ke kaunsa kaam complete hua aur baqi 6 bills manually check kar sakta hai. Is tarah completed work waste nahi hoga aur accountability bhi rahegi. | Agar dekhoon ke valid runs baar baar 10 chakkar, $0.005 ya 5 minute ki wajah se adhoore ruk rahe hain, to actual usage aur cost analyse karke limit barhaunga; agar unnecessary spending ho rahi ho to limit kam karunga. |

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

## Practice

Practice:
Missed:

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
