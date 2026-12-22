# Step 01 notes: The Agent Loop by Hand

Resources: none deployed in this step
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Hours: in class 0 · at home about 2 · total about 2

## What I built and how to run it

Written by Claude:

A worker that checks one company's open supplier invoices against its purchase orders and goods receipts, and marks each one match, mismatch or needs a person, by my match rule below. The agent loop is plain code in `worker/src/loop.ts`, with no agent framework; Claude wrote it after I approved the plan. It has three read-only tools (`worker/src/tools.ts`), and it calls the model through the OpenAI SDK, because Workers AI uses that format.

1. Copy `.env.example` in the repo root to `.env` and fill in `CLOUDFLARE_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN`.
2. In `step-01-agent-loop-by-hand/worker`, run `npm install`.
3. Run `npm run triage -- --company karachi-foods` (or `lahore-traders`). In PowerShell, use `npm.cmd` instead of `npm`.
4. Run `npm test` and `npm run typecheck`. The tests use a fake model, so they call no API.

Claude made this step's last commit, the `step-01-done` tag and the push, because I asked it to.

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| What counts as a match (design call): my rule is in the table below | Har farq ko mismatch rakhna (chuna); chhote amount differences ko automatically accept karna (nahi chuna) | Me | Paisa company ka hai, is liye 50 rupay ka farq bhi ignore nahi karna chahiye. Har payment ka record bilkul sahi hona zaroori hai. | Agar company ki official tolerance policy aa jaye aur finance manager written approval de de. |
| What counts as a match, changed 22 Dec 2026: a second invoice for the same order is no longer a match | Match (my first choice); mark it as a duplicate and ask a person (now) | Me, after Claude asked what the company would pay for KF-2005 | Company ko total Rs. 1,380,000 dene parte aur badle mein sirf 100 boriyan milti. Same purchase order ke against duplicate invoice hai, is liye isay duplicate mark karke finance manager se approval lena chahiye. | |
| Which AI model runs the worker | Claude API with paid credits; a free AI API | Me | Seekhne ke liye free model kaafi hai | Asal company ka kaam ho to Claude ka paid model |
| A run stops after 20 turns | (none weighed) | Claude's suggestion I accepted | A loop that never ends would use up the free daily allowance | Step 2, which adds real limits |
| An invoice the model forgets or judges unclearly goes to a person | (none weighed) | Claude's suggestion I accepted | The worker must never guess | Never |
| No tool takes a company name | (none) | Rail | The worker reads only one company's data | Never |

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

Changed on 22 Dec 2026: a second invoice for the same order, same goods and amount, is now **ask a person**, with the reason "duplicate". The other seven stay the same.

### What the free model did worse

Written by Claude from the runs in `run.md`:

- It doesn't give the same answer every time. With the final prompt, Karachi Foods scored 14, 15, 15, 15 and 12 of 15; Lahore Traders scored 12 and 14 of 15, and two more Lahore runs were stopped by a time limit.
- The most serious misses were invoices called a match that are not: PDS-458 (total 10,000 rupees too high) and PDS-470 (no order number), each in one run.

## Where my loop makes its three decisions

- Which tools run: Agar model `get_purchase_order` KF-2005 ke liye, `get_purchase_order` LT-7001 ke liye aur `pay_invoice` maange, to sirf `get_purchase_order` with KF-2005 execute hoga, kyun ke yeh Karachi Foods ka valid order hai. LT-7001 reject hoga kyun ke yeh Lahore Traders ka order hai. `pay_invoice` bhi reject hoga kyun ke yeh tool available nahi hai. Yeh faisla hamara TypeScript program karega, model nahi. Program company access aur available tools check karega. (Code: `runTool` in `worker/src/tools.ts`)
- What is kept: Call 2 mein model ko pichli conversation, customer ki request, order details aur pehle execute hone wale tools ke results dobara dene chahiye. Agar sirf KF-2005: 100 boriyan batayenge, toh model ko invoice amount, received quantity aur previous checking ka pata nahi chalega. Is wajah se woh ghalat decision le sakta hai. (Code: `messages` in `worker/src/loop.ts`)
- When to stop: Agar model ne tamam 15 bills check karke final jawab diya aur kaam complete kiya, to us par bharosa karunga. Agar jawab adhoora hai (beech mein kat gaya), to usay complete nahi samajhna chahiye. Agar model khatam hi na kare, to maximum turns limit laga kar loop stop karna chahiye, taake unnecessary API calls na hon. Sirf loop ruk jana kaafi nahi, final result complete aur reliable bhi hona chahiye. (Code: the `finishReason` check and `maxTurns` in `worker/src/loop.ts`)

## Practice

Practice: 13 of 13 (1 C, 2 B, 3 A D, 4 D, 5 A, 6 B, 7 C, 8 D, 9 C, 10 A, 11 B, 12 D, 13 A)
Missed: none

Taken on 22 December 2026 with the practice-questions skill: Claude asked one question at a time and explained each only after my answer.

## Reflection

- What I learned: Step 1 se pehle mujhe lagta tha AI worker sirf jawab deta hai, lekin ab samajh aaya ke agent tools use karke, results verify karke aur conversation history maintain karke tasks complete karta hai.
- What was hard, and how I got past it: Sab se zyada mushkil mujhe tool calls aur invoice matching ke rules samajhne mein hui. Maine examples practice kiye aur AI ki help se concepts samjhe, phir apne decisions ko improve kiya.
- What I will learn next on my own: Main khud se TypeScript mein AI agent loops aur tool integration seekhna chahta hoon. Is hafte apna ek simple AI worker bana kar us mein tool calling implement karne ki practice karunga.
