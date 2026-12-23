# Step 03 notes: The Connector as the Worker's Hands

Connector: https://lsiw-step-03-connector.jhonehelton11.workers.dev
Resources: Worker `lsiw-step-03-connector`, D1 `lsiw-step-03-connector-auth`, KV `lsiw-step-03-connector-cache`, Hyperdrive `lsiw-step-03-connector-sales` and `lsiw-step-03-connector-enterprise`, Neon branch `step-03`
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Hours: in class 0 · at home about 1 · total about 1

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| How the tables record a supplier's credit (design call): a separate credits table, where each credit names the invoice it belongs to | A negative invoice; a row in its own table; a line inside the invoice it reduces | Me | Asal bill na badle. Warna hisaab nahi milega: hamare paas 220,800, supplier ke paas 240,000, aur hum dikha nahi sakenge ke farq kahan se aaya. | Company ka accounting software credit ko minus wale bill ke taur par hi leta ho. |
| How the tables record a short shipment (design call): on the goods receipt, which holds both what arrived and what was short | Only the quantity received, on the receipt; received quantity on the purchase order line; received and short quantities on the receipt | Me | Har delivery ka alag record rahe. Warna supplier kahe ke maal poora bheja tha, to tareekh aur ginti dikhane ko kuch nahi hoga. | Kami zyada tar agli delivery mein poori ho jati ho. |
| How the tables handle a duplicate invoice (design call): the database refuses the same invoice number from the same supplier, and the worker catches the same goods under a new number | A unique key on supplier, order and amount; save both and leave it to the worker; a unique key on supplier and invoice number, with the worker catching the rest | Me | Sahi bill na ruke. Shak wale bill par faisla insaan ko karna chahiye, machine ko nahi. | Koi supplier har saal bill number dobara 1 se shuru karta ho, aur database sahi bill rok de. |
| Credits, final choice, 22 Dec 2026: still a separate credits table. A supplier's credit paper first arrives among the open invoices, the worker doubts it, a person approves it, and only then does a credits row exist | Write it straight into credits; let it arrive as an invoice first; a third table for new papers; one table for invoices and credits with a type column | Me, after Claude asked where WAPSI-41 lands on the day it arrives | WAPSI-41 looks exactly like a bill, so a person should decide what it is | The same as in my first row |
| "What do we owe this supplier after credits?", 22 Dec 2026: one view in the database answers it, with two amounts, approved and still to check | Add it up in every query; keep a balance on the invoice; a view. In the view: approved bills only; two amounts; all open bills | Me, after Claude showed that WAPSI-41 would make it 259,200 instead of 220,800 until it is approved | Nobody can forget the credits, and an unchecked bill never looks like money we owe for certain | |
| Short shipments, final choice, 22 Dec 2026: the receipt keeps both what arrived and what was short that day, but whether an order is short is worked out from the order and all its receipts | Compare with the order; correct the first receipt when the rest arrives; drop the short quantity; a separate table of shortages with a reason | Me, after Claude asked about KF-2011, where 30 bags came first and 20 later | The first receipt still says 20 short after all 50 have arrived | The same as in my first row |
| Duplicate invoices, changed 22 Dec 2026: the database refuses the same number from the same supplier in the same year, not in any year. The worker still catches the same goods under a new number | Supplier and number; supplier, number and year; supplier, number and date; save it and mark it as a duplicate | Me, after Claude asked about a supplier that starts again from 1 every year | A real bill from the next year must not be refused | An old bill comes back with a new year on it |
| The server the connector starts from | My Part I server at step 07, 16 or 20 | Claude's suggestion I accepted | Step 07 already has sign-in, companies and forced row-level security. Step 20 also brings a plan limit of 200 tool calls a month, queues and billing, which this step doesn't need | The worker needs a tool that only a later step has |
| The worker calls the connector itself, instead of the model's platform calling it | (none weighed) | Follows from my free model | Workers AI has no MCP connector like the Claude Messages API, which can call the server for you. The exam asks about Claude's way | I move the worker to a Claude model |
| How the worker proves who it is, 23 Dec 2026: each company has its own worker with its own ID and key. The company is fixed when the worker is made, and only the owner of the server can make one or switch it off | (none weighed) | Claude's plan I accepted, built on my rule that no tool takes a company | A key copied from one company's worker can only read that company's bills, and a switched-off worker is refused on its next call | One worker has to serve many companies in a single run |
| How long the worker's token lasts: 15 minutes | The library's default of 1 hour; 15 minutes | Claude's suggestion I accepted | A copied token is soon worth nothing, and the worker can ask for a new one with its key | Runs that take much longer than 15 minutes |
| Where the four-tool limit is held: the connector gives a worker only the four accounts payable tools, whatever its own list says | (none weighed) | Follows from my architecture rule | A trick inside a bill can't reach a tool that isn't there | The worker gets a new job that needs another tool |
| When the connector counts as down, 23 Dec 2026: after 3 tries, with 20 seconds for each try. Then the run stops. If the connector refuses the worker, it stops at once | (none weighed) | Claude's suggestion I accepted. Claude chose the numbers while building my rule that a run stops when the connector is down, and I accepted them the same day, after it was built | A short break shouldn't stop a run, and a long one shouldn't keep it waiting | Runs stop often for breaks that last a few seconds more |
| Two open bills with the same number, for example from two suppliers, 23 Dec 2026: both go to a person, and the model never sees them | (none weighed) | Claude's suggestion I accepted, after it was built | The model names a bill by its number, so nobody could tell which of the two its verdict is for | It happens often, so a person gets too many of them |
| How the connector is built and deployed, 23 Dec 2026: with Cloudflare's `cf` CLI, a typed `cloudflare.config.ts` and Cloudflare's Vite plugin. My Part I server used Wrangler | (none weighed) | Default I kept: the bootcamp's rule for this repo | One settings file that TypeScript checks | The bootcamp changes its rule |
| How the two companies were made on the deployed connector, 23 Dec 2026: by a script that only the owner of the Cloudflare account can run. They have no people in them yet | (none weighed) | Claude's suggestion I accepted, after it was built | The worker needs a company to belong to, not a person, and nobody had to make a password | A person of the company needs to sign in, from step 6 |

The first three choices were made on 22 December 2026, before any of this step's tables or tools were built, and they are mine. Claude asked about each one with the bills from step 1's data and listed the options without recommending any. I also picked the reasons and "what would change it" from short lists Claude wrote, so the choice is mine but the wording is mostly Claude's.

After my first choices were committed, Claude challenged them one question at a time, and the dated rows hold my answers. I picked each answer from options Claude listed; the reasons in the dated rows are Claude's summary of the question I was answering. Claude made the `step-03: design call` commit because I asked it to.

## What I built and how to run it

Claude wrote the code. The connector is deployed on Cloudflare's free plan, and the worker runs on my computer.

- `connector/` is my Part I server from step 07, now with the bills, orders and deliveries of both companies in Neon, four tools that read them, and an identity for each company's worker.
- `worker/` is my step 2 worker. It no longer has any bills of its own. It signs in to the connector with its company's key and reads everything there. The model's lookups and the program's own checks use the same four tools.

1. In `connector/`: `npm run dev` starts the connector on my computer, and `npm run deploy` puts a new version online.
2. In `connector/`, once for each company: `npm run company:create -- --name "Karachi Foods" --slug karachi-foods` makes the company, and `npm run worker:create -- --org <company id> --company karachi-foods` makes its worker and writes the key into `worker/.env`, which Git ignores. Both work on my computer's copy, or on the deployed one with `--remote`.
3. In `worker/`: `npm run triage -- --company karachi-foods` checks the open bills.
4. In `worker/`: `npm run trace -- <trace file>` shows a run's trace as a page.
5. `npm test` runs the tests, in each of the two folders.

Checked on 23 December 2026, against the deployed connector (`run.md` has the details, and `trace.png` shows the first run):

| Run | What happened |
| --- | --- |
| Karachi Foods | `finished`, 14 of 14 verdicts, 5 turns, 75 seconds, $0.00262 at list price. All 15 bills have the same verdict as in step 2 |
| Lahore Traders | `finished`, 14 of 14 verdicts, 4 turns, 95 seconds, $0.00265 at list price. All 15 bills have the same verdict as in step 2. The model called PDS-458 a match and the program refused it |

And against the connector on my computer, before it was deployed:

| Run | What happened |
| --- | --- |
| Karachi Foods | `finished`, 14 of 14 verdicts, 5 turns, 105 seconds, $0.00264 at list price. All 15 bills have the same verdict as in step 2 |
| Lahore Traders | `finished`, 14 of 14 verdicts, 5 turns, 97 seconds, $0.00285 at list price. All 15 bills have the same verdict as in step 2. The model again called PDS-458 a match and the program refused it |
| Karachi Foods, with the connector switched off after the first turn | `connector_down` after 3 tries. No more model calls, and every bill went to a person |
| Lahore Traders, with the connector already off | It stopped in 6 seconds without calling the model |

## Tenant isolation

- The worker's token names one company and one permission, and lasts 15 minutes. No tool takes a company.
- With the real keys, on the deployed connector: neither company's worker could read the other's bills or orders, and all 12 other tools of the server were refused. The table is in `run.md`.
- Tests: 156 in `connector/` (15 of them are Part I's cross-tenant tests, unchanged) and 118 in `worker/`, all passing on 23 December 2026.
- Part I's tests that changed: `server.test.ts` now expects 16 tools instead of 12, and checks that a database fault is marked as temporary. `data-matrix.test.ts` also covers the eight new tables, with one more planted bug, and counts all tables in one query. `context.test.ts` expects the caller to be marked as a person. None was loosened.
- Anyone can open the connector's address and make an account there, as in Part I. A new account belongs to no company, and one it makes for itself is empty, so it sees nobody's data.

## Who ran which command

Claude ran these with Cloudflare's `cf` CLI after I signed in with my own account and said yes to the deploy: `cf d1` (made the sign-in database and its tables), `cf kv` (made the cache), `cf hyperdrive` (made the two connections to Neon), and `cf deploy`.

Two of them carried a secret, and the bootcamp says I should run those myself:

- **The two Neon connections.** A script from my Part I server made new database passwords and gave them straight to Cloudflare. It printed neither.
- **`BETTER_AUTH_SECRET`.** `npm run deploy:first` makes a random value, deploys with it and deletes the file that carried it. It was meant for me, and I asked Claude to run it in my terminal. Nobody has seen the value.

## Practice

Practice: 13 of 13 (1 A, 2 D, 3 C, 4 B, 5 D, 6 C, 7 A, 8 B, 9 B C, 10 A, 11 D, 12 B, 13 A)
Missed: none

Taken on 23 December 2026 with the practice-questions skill: Claude asked one question at a time and explained each only after my answer. For some of the questions I asked another AI before I answered, so this score is not all my own work.

## Reflection

- What I learned: Maine seekha ke MCP server aur connector ke zariye AI workers ko secure database access diya ja sakta hai. Har company ki apni identity aur permissions honi chahiye, taake data secure rahe.
- What was hard, and how I got past it: Sab se mushkil deployment aur Neon database ki settings configure karna tha. Maine errors ko step by step debug kiya, settings dobara check ki aur deployment successfully complete ki.
- What I will learn next on my own: Main aage MCP security, authentication aur API integration ko mazeed seekhunga. Is ke liye khud ek chota MCP project banaunga, different tools test karunga aur documentation parh kar practical experience hasil karunga.
