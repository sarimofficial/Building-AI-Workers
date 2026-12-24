# Step 08 notes

Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| The release target, 1 (design call), 24 Dec 2026: **100 % of the mismatches, 100 % of the bills for a person, and 90 % of the matches.** Of my 45 golden cases that is all 14, all 12, and at least 18 of 19 | 90 % for each of the three; mismatch and person 100 % and match 90 %; 100 % for all three; match 95 % and the other two 90 % | Me | Gaya paisa wapas nahi aata: a bill that is held can still be paid tomorrow, but money that was sent to the wrong place usually doesn't come back | Ghalat payment nikal jaye: the eval passes, and in real work a wrong bill is still put forward for payment |
| 2: the mistake that must never happen, not even once (design call), 24 Dec 2026: **a bill that should not be paid is proposed for payment** | Any of these four, one or more: a wrong bill proposed for payment; a right bill with a wrong amount; a right bill held for no reason; a wrong reason told to the clerk | Me | The same as above | The same as above |
| 3: how often each high-risk case runs (design call), 24 Dec 2026: **10 times.** High-risk is a bill that may be paid, or a supplier's credit: 23 of the 45 | 3 times; 5 times; 10 times | Me | Kabhi kabhi wali ghalti pakre: a mistake that happens once in 5 or 10 runs hides when there are only a few | The same as above |
| 4: how many of those runs may fail (design call), 24 Dec 2026: **one per case, and only when it does no harm.** A right bill that was held once is accepted. A wrong payment is not, not even once | None at all; up to one per case, of any kind; up to one per case, and only a harmless one | Me | The same as row 1 | The same as above |

I made these four choices on 24 December 2026, while the first run over all 45 cases was still going, so I had seen no score to aim at. Only a try with three cases had finished. The golden cases, the scoring by code and the program that runs the worker were there already; the targets, the repeated runs and the CI check were not. The choices are mine. Claude gave the options and what each costs, without recommending any. I picked the reasons and "what would change it" from short lists that Claude wrote, so the choice is mine but the wording is mostly Claude's.
