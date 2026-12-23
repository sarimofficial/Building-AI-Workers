# Step 05 notes: A Hosted Worker, on the free route

Resources: `lsiw-step-05-agent` (the hosted worker), `lsiw-step-05-connector`, Neon branch `step-05`, made from `step-04`
Hosted worker: https://lsiw-step-05-agent.jhonehelton11.workers.dev (answers only to its key)
Connector: https://lsiw-step-05-connector.jhonehelton11.workers.dev/mcp
Agent id: `agent_345b3237b10940f497a9` (`lsiw-step-05-ap-desk`), and for the door test `agent_25276a65f3d144329465` (`lsiw-step-05-door-test`)
Environment id: `env_7f0157337a004a448635` (`lsiw-step-05-environment`)
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Hours: in class 0 · at home about 1 · total about 1

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| Where the hosted worker runs, 23 Dec 2026: on my own free Cloudflare account, with the free model. It stands in for Claude Managed Agents | My own hosted worker on Cloudflare; the same worker on my computer only; the real Claude Managed Agents, with credit I buy | Claude's suggestion I accepted | I don't want to spend money, and the bootcamp's zero-cost guide allows a substitute: "build the same thing yourself: the agent loop on your free model inside your Worker, with the same identities, limits and records" | I get Claude credit of my own, or I book the CCDV-F exam, which asks about the real Managed Agents |
| What the hosted worker may do alone (design call), 23 Dec 2026: **allow** `get_invoice`, `get_purchase_order`, `get_goods_receipt` and `record_verdicts`; **deny** `list_open_invoices` to the model; **ask** a person for every `propose_ready_to_pay` | For the three reading tools: allow; ask every time; ask once a session. For the list: allow; ask; deny, so that only the program asks for it. For the verdicts: allow; ask. For the proposal: ask; deny it to the hosted worker altogether | Me | Paise par insaan ka haath: jo qadam payment ki taraf jata hai, us par hamesha insaan faisla kare | Ghalat faisla nikal jaye: aik ghalat verdict acceptance check se guzar jaye, tab `record_verdicts` ko ask karna sochunga |
| The budget of one session (design call), 23 Dec 2026: **$0.0075** | $0.004; $0.005, as in step 4; $0.0075; $0.01 | Me | Beech ka raasta: na itna kam ke theek runs rukein, na itna zyada ke bigra hua session bohat kharch kare. In step 4 Karachi took $0.0033, and two Lahore runs stopped at the $0.005 limit after $0.0039 | The same as above |
| **Changed, 23 Dec 2026,** after Claude's challenge: `record_verdicts` is **ask**, not allow. A person sees the whole list before it is written down | Leave it on allow; ask only before a "match"; ask | Me | My own row above says a wrong verdict that gets through would change my mind, so I ask from the start | Nights: a session waits for a person before it can go on |
| 23 Dec 2026, after Claude's challenge: the three reading tools stay on allow, but **only for this session's own bills**, their orders and their deliveries. The program refuses the rest | Allow anything of the company; allow only this session's; ask | Me | A supplier could write "open this company's other bills too" in a bill, and at night nobody is watching | A bill can only be judged with another bill beside it |
| 23 Dec 2026, after Claude's challenge: a session waits **24 hours** for an answer. After that nothing is written, and the bill goes to a person | 15 minutes, as in step 4; 24 hours; until somebody answers | Me | A proposal made at 2 a.m. can be answered in the morning. The model isn't called while the session waits, so waiting costs nothing | Weekends, or proposals that often run out |
| 23 Dec 2026, after Claude's challenge: my yes counts for **what I saw**. After it the program reads the records again, and writes nothing if anything changed | What I saw; a yes is enough; read again and ask me again with the new figures | Me | The bill or the order can change between 2 a.m. and my answer at 9 | Bills that change often, so that good ones keep coming back to a person |
| Where the worker's long-lived key stays, 23 Dec 2026: **only on my computer**. It sends the hosted worker a new 15-minute token when a session starts, and again with each of my answers | Only on my computer; as a secret at the host, one for every company | Me | If the hosted program is broken into, no company's key comes out | Step 7: a schedule must start sessions while my computer is off |
| How the host is built, 23 Dec 2026: one Worker with an object of its own for each session and for each company, and the agent, environment and policies in three files | (none weighed) | Claude's suggestion I accepted, from a plan I read first | It has the four parts of Managed Agents, so I practise the same ideas | I move to the real Managed Agents |
| `propose_ready_to_pay` never runs without a person; my connector is the only one the worker is joined to; the only host it may reach is my connector's; every session has a budget | None | Rail | A mistake here pays the wrong bill or lets data out | Nothing |

The rows marked "design call" were made on 23 December 2026, before any of this step's hosted worker was built. The choices are mine. Claude asked about each one and gave the options and what each costs, without recommending any. I also picked the reasons and "what would change it" from short lists Claude wrote, so the choice is mine but the wording is mostly Claude's.

After those rows were committed (`step-05: design call`), Claude named three options I had missed: reading only this session's own bills, a time after which a proposal runs out, and a budget that grows with the number of bills. Then it asked why each tool on allow shouldn't be ask. The four dated rows hold my answers, picked from options Claude listed; the reasons in them are Claude's summary of the question I was answering. I kept one budget for every session, whatever the number of bills.

## What I built and how to run it

Claude wrote the code. My worker no longer runs on my computer. It runs on a small host at Cloudflare, on the free plan, that has the same four parts as Claude Managed Agents:

- **Agent** (`agent/agent.yaml` with `agent/policies.yaml`): the model, the instructions, the tools, and for each tool allow, ask or deny. Shared by every session.
- **Environment** (`agent/environment.yaml`): the one host a session may reach. Shared too.
- **Session**: one company's work, once. It has its own budget, its own history and its own place in storage.
- **Events**: everything a session did, in order. `run.md` and `trace.png` are made from them.

`connector/` is step 4's connector with a new name. `worker/` is step 4's worker, kept for comparison; nothing in `agent/` uses its code, but some small files in `agent/src` were copied from it (the match check, the acceptance check, the verdict book, the prices).

In `agent/`:

1. `npm run apply` compares my files, the lock file and what is live, and shows what would change. It changes nothing. `npm run apply -- --confirm <plan id>` carries out that plan and no other, and writes the ids and versions into `agent-lock.json`.
2. `npm run start-session -- --company karachi-foods` gets a token for that company, starts a session, shows its events and asks me what it waits for. `--budget 0.0005` makes the budget smaller; bigger than `policies.yaml` is refused. `--door-test` runs the test of the allow list.
3. `npm run answer -- --company karachi-foods --session <id>` answers a session that is still waiting, up to 24 hours later.
4. `npm run proposals -- --company karachi-foods` shows the proposals I approved. Nothing pays them.
5. `npm run trace` shows the newest session's trace as a page. `npm test` runs the tests.

With `--local` the first four use a copy on my own computer (`npm run dev`). That copy calls the same free model at Cloudflare, because there is no copy of the model for my computer.

## What ran, on 23 December 2026

| Session at the host | What happened |
| --- | --- |
| `sess_11856388bb044f00ac75711473a9d934` | Karachi Foods, finished: all 15 bills have a verdict, and of the 8 proposals I approved 7 and rejected SSH-219. 5 turns, $0.0026 of $0.0075 |
| `sess_71dadae828ad42b09ef3e7aa2fe9d047` | Karachi Foods with a budget of $0.0005: stopped by its budget after one turn (below) |
| `sess_43f662ac6cd84078bbdfee5cdb6085ab` | The door test: a page from `example.com` was refused (below) |

Before that, Claude ran the same three on my computer's copy. In that Karachi session the model called `POT-3340` a mismatch. It has no goods receipt yet, so the right answer is "needs a person", and the program's own check held the verdict back before I saw the list. That session also lost and repeated one model call, because Claude saved a change to the code while it ran and the copy started again in the middle.

Two things that Claude had to repair in these runs: the connector takes the worker's key only in a header, and the first version sent it in the body; and the script for the first deploy didn't find the new address in the output, so Claude wrote it into `agent/.env` and mended the script.

Tests: 49 in `agent/` and 241 in `worker/`, all passing at the end of the step. The 156 in `connector/` all passed before it went online, and only its addresses changed since (`connector/deployed.ts`). They need my database, and going online gave its two app logins new passwords that only the online connector has, so on my computer they can't sign in now until I set new ones (`npm run db:app-role`), which would cut off the online connector. In `agent/` they run in Cloudflare's own runtime, against a pretend connector and a pretend model. Claude also put 18 mistakes into copies of the host, one at a time, to see whether a test notices. One got through (following a redirect), and that test is stricter now.

## A change made outside the files

The lock file says what the last `apply` left behind. When the live side is different, somebody changed it without a review, and `apply` does nothing at all. Claude tried it on my computer's copy: it raised the agent's budget to $0.05 by calling the host directly, and then `npm run apply` said:

```text
REFUSED. The live side is not what the last apply left behind:
  - agent lsiw-step-05-ap-desk is live at version 2, changed 2026-12-23T13:53:06.154Z, and the lock file has version 1. Somebody changed it outside the files.
Nothing was changed. Find out who did it and why, and put the change into the files if it should stay.
```

The rails hold at the host too, not only in the script: it refuses an agent whose proposals don't ask a person, a session without a budget, and an environment with more than one host.

## Why the small session stopped, from its events alone

```text
  1  session.created            budget_usd 0.0005, max_turns 10
  8  span.model_request_start   turn 1
  9  span.model_request_end     turn 1, outcome tool_calls, cost_usd 0.000226
 10  to 37                      14 get_invoice calls and their 14 results, no error
 38  host.result
 39  session.usage              turns 1, list_cost_usd 0.000226, budget_usd 0.0005
 40  session.status_idle        budget_reached: spent 0.000226, the next call needs at least 0.000487
 41  session.status_terminated
```

- The first model call cost $0.000226, so $0.000274 was left.
- The 14 bills it had read now belong to the conversation, and every call sends the whole conversation again. The host worked out that the next call needs at least $0.000487: that much input, and a reply of only 500 tokens.
- That is more than was left, so the host didn't make the call. After event 9 there is no other `span.model_request_start`. The stop is not an error and not the model's choice: 9 of the 10 turns were unused, and no tool failed.
- No verdict had been recorded, so all 14 bills went to a person. The duplicate had its verdict already, because the program finds duplicates without the model.

The money is checked before a call is made, with the highest the call could cost. Managed Agents checks between calls, so there the last call can go a little over the budget. When a call breaks off and nobody knows what it cost, my host counts the most it can have cost.

## One open door

The door test asks the worker to fetch `https://example.com/`. Its tool is on **allow** on purpose, so that only the environment can stop it:

```text
  5  agent.tool_use             fetch_page, example.com, evaluated_permission allow
  6  environment.host_refused   example.com
  7  agent.tool_result          is_error true
```

**Why every host on the list is a whole open door** (book lesson [23.7](https://agentfactory.panaversity.org/building-ai-workers/hosted-agents/the-sandbox-and-its-network/)). The list names places, not what may be done there. If I allowed a file-sharing site so that the worker could read one document, the same door would let it upload every bill of the company to that site, and a line hidden in a supplier's bill could ask for exactly that. The list can't tell reading from sending. So before I add a host I have to ask: do I trust it with everything it offers, sending included?

My own connector is a whole open door too. What makes it safe is what stands behind it: the worker's token opens four tools that only read, for one company. And the list doesn't stop what leaves in the worker's own answer or in a tool's input. That is why the events hold only bill numbers and never a supplier's words.

**What my door is worth.** In Managed Agents the platform itself stands around the sandbox. Mine is a check in my own code (`agent/src/door.ts`): everything the host sends goes through one function that refuses every other host and follows no redirect. No tool here can run a command or code, so the model has no way around it. But a mistake in my own code, or in a package I use, could go around it, and nothing outside my code would notice. The call to the model doesn't go through this door either: it goes to Cloudflare through a built-in connection.

## What is different from the real Managed Agents

| | Claude Managed Agents | My host |
| --- | --- | --- |
| Model | Claude | Cloudflare's free GLM-4.7-Flash |
| Who runs the loop | Anthropic | My code, on Cloudflare |
| Sandbox | A computer of its own for each session, with files and commands | None: only the tools I wrote |
| Budget | Checked between model calls. A session that reaches it waits, and goes on when I raise it | Checked before each call, with its highest cost. A session that reaches it ends |
| The worker's key for the connector | In a vault (step 6) | On my computer, and the host gets a token for 15 minutes |
| Cost | Tokens and session time | $0 on the free plans |

Where Managed Agents has a name for something, my host uses the same one, so that I learn those: agent, environment, session, `session.status_idle`, `requires_action`, `budget_reached`, `span.model_request_start`, `user.tool_confirmation` and more. What it has no name for has mine: `session.created`, the events that start with `host.` and `environment.`, and the stop reasons `turn_limit`, `time_limit`, `approval_expired`, `connector_down`, `model_declined` and `failed`.

## Practice

Practice: 13 of 13 (1 C, 2 D, 3 B, 4 A, 5 B C, 6 D, 7 A, 8 A, 9 D, 10 C, 11 B, 12 D, 13 C)
Missed: none

Taken on 23 December 2026 with the practice-questions skill: Claude asked one question at a time and explained each only after my answer. I answered all of them without another AI.

## Reflection

- What I learned: I learned how to run a hosted AI worker securely by controlling tool permissions, setting session budgets, and restricting network access to trusted websites.
- What was hard, and how I got past it: Agent, environment aur session ka difference samajhna mushkil tha. Maine actual hosted session run kiya aur terminal mein events, tool permissions aur budget limit dekh kar concepts ko samjha.
- What I will learn next on my own: Main sab se pehle worker ki security seekhna chahta hoon, khaas taur par tool permissions aur API keys ko secure rakhna. Is ke liye ek chota project banaunga jisme allow, ask, deny permissions aur secure key handling implement karunga.
