# Step 09 notes: prompts and structured output

Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| How fine the list of reason codes is (design call), 24 Dec 2026: **the 13 codes of step 8 stay,** one name for each cause | The same 13 codes; 5 or 6 wider codes, such as one for every difference in the figures; finer codes, such as "price higher" and "price lower" apart | Me | Clerk ko seedha pata chale: the code alone tells the clerk what to check on the bill | Clerk do codes mein uljhe: clerks keep taking one code for another |
| A bill with two mistakes (design call), 24 Dec 2026: **one main code, and the others beside it** | Only the first mistake; a list of all mistakes; a person looks at it; one main code with the others in a field of their own | Me | The same as above | The same as above |
| Which of them is the main code (design call), 24 Dec 2026: **a fixed order, the same for every bill.** The order itself is still to be settled | The mistake with the most money in it; one fixed order; the worker chooses | Me | The same as above | The same as above |
| When the worker says "needs a person", with a question, and doesn't pick a code (design call), 24 Dec 2026: **in all four of these cases.** No code fits; two codes seem to fit; something isn't in the records; the program's figures say something else | One or more of the four | Me | The same as above | The same as above |

I made these four choices on 24 December 2026, before any code of this step was written. Claude gave the options and what each costs, without recommending any. I picked the reason and "what would change it" from short lists that Claude wrote, so the choice is mine but the wording is mostly Claude's.
