# Step 01 notes: The Agent Loop by Hand

Resources: none deployed in this step
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| What counts as a match (design call): my rule is in the table below | Har farq ko mismatch rakhna (chuna); chhote amount differences ko automatically accept karna (nahi chuna) | Me | Paisa company ka hai, is liye 50 rupay ka farq bhi ignore nahi karna chahiye. Har payment ka record bilkul sahi hona zaroori hai. | Agar company ki official tolerance policy aa jaye aur finance manager written approval de de. |
| Which AI model runs the worker | Claude API with paid credits; a free AI API | Me |  |  |

### My match rule, 22 Dec 2026 (first version, before Claude's challenge)

I chose match, mismatch or ask a person for each case. The choices are mine; Claude wrote them down and made the `step-01: design call` commit because I asked it to.

| Case | My choice |
| --- | --- |
| Price above the order, small (12,500 ordered, 12,550 billed) | Mismatch |
| Price above the order, larger (11,600 ordered, 12,200 billed) | Mismatch |
| Price below the order (2,750 ordered, 2,700 billed) | Mismatch |
| One bag fewer received than billed (60 billed, 59 received) | Mismatch |
| The invoice total doesn't equal its lines | Mismatch |
| A second invoice for the same order, same goods and amount, new number | Match |
| No goods receipt yet | Ask a person |
| No order number, or a credit on the supplier's own form | Ask a person |

## Where my loop makes its three decisions

- Which tools run:
- What is kept:
- When to stop:

## Practice

Practice:
Missed:

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
