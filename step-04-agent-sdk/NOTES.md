# Step 04 notes: The Same Worker on the Claude Agent SDK

Resources: Neon branch `step-04`, made from `step-03`
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free), in my own loop. The Agent SDK only against a pretend model
Route: On my own
Hours: in class 0 · at home about 1 · total about 1

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| What pays for the model in this step, 23 Dec 2026: my own Claude plan, through the real Agent SDK | My Claude plan; a Claude API key with bought credit; my free Cloudflare model with a loop I build myself | Claude's suggestion I accepted | No new money, and it is the real SDK that the exam asks about. Steps 1 to 3 ran on a free model, which the SDK doesn't support | I sell the worker: a product for others needs an API key, not my own plan |
| Which model runs the worker, 23 Dec 2026: Claude Haiku 5.5 | Haiku 5.5; Sonnet 5.6; Opus 5.6 | Claude's suggestion I accepted | At step 3's size a run costs about $0.004 on Haiku, $0.08 on Sonnet and $0.15 on Opus. Only Haiku fits my $0.005 a run | Haiku misses verdicts that step 3's model got right |
| **Changed, 23 Dec 2026:** what pays for the model. Not a Claude plan after all: everything stays free | The plan, after asking the company; a Claude API key with bought credit; my free Cloudflare model with my own loop | Me | The Claude plan I can use belongs to a company, and I don't want to spend money. The bootcamp's zero-cost guide allows it: "build the same loop yourself on your free model, with the same limits and records" | I get a plan of my own or Claude credit. Then `--engine sdk` runs the same worker on the Agent SDK |
| Keep the Agent SDK worker beside my loop, 23 Dec 2026 | Delete it; keep it and test it against a pretend model | Claude's suggestion I accepted | The exam asks about the SDK, and the same tests now run on both, so I can see what the SDK does differently | The two drift apart, or keeping both costs more time than it teaches |
| What counts as done (design call): the check wants every open bill once, a written reason on every "mismatch" and "needs a person", numbers in that reason that are in the records, and every mismatch worked out again by the program | Only the minimum (nothing skipped, nothing twice); a reason on each; the reason's numbers checked; mismatches worked out again; failing a run that stopped at one of its limits | Me | Model ghalti kar sakta hai, is liye us ka likha hua number ya faisla bina jaanche sach na mana jaye. | Theek bills rukne lagein: check ki sakhti se achhe faislay bhi baar baar insaan ke paas jane lagein. |
| What happens to a triage that fails the check (design call): only the bills with a problem are held back and go to a person, the other verdicts go on | Hold back the whole triage; hold back only the bad bills; run it all once more; let the model correct it in the same run | Me | Insaan ka waqt bache: staff ko sirf woh bills dekhne parein jin mein waqai masla hai. | Aadhe se zyada bills fail hon: tab baqi faislon par bhi bharosa nahi rehta. |
| 23 Dec 2026, after Claude's challenge: what happens at 2 a.m. to the bills that were held back. They wait until the morning, in the file with their reason, at the top of the list | Wait until the morning; message somebody at once; a new run for only those bills | Me | Nobody is watching at night, and a held-back bill costs nothing until the morning. A new run could make the same mistake again | A bill that can't wait until the morning, or a way to reach somebody (step 7) |
| **Changed, 23 Dec 2026,** after Claude's challenge: the numbers in a reason. The program writes them from the records, and the model gives only its verdict | Only numbers that are in the records; also their sums and differences; the program writes them; let the bill go on with a mark | Me | In that day's real run the worker wrote "billed 120, received 104, short 16". The verdict was right, but 16 is in no record, so my first rule would have held back two good bills | The model's own reason turns out to show things the program doesn't see |
| 23 Dec 2026, after Claude's challenge: what happens when more than half of the bills are held back. The others still go on, with a warning at the top | They go on as always; hold back everything; go on with a warning | Me | The others did pass the check, but whoever reads them should know that this run went badly | Staff miss the warning, or a bill under a warning turns out to be wrong |

The two rows marked "design call" were made on 23 December 2026, before any of the acceptance check was built. The choices are mine. Claude asked about each one and listed the options without recommending any. I also picked the reasons and "what would change it" from short lists Claude wrote, so the choice is mine but the wording is mostly Claude's.

After those two rows were committed (`step-04: design call`), Claude named three options I had missed: a limit on how many bills may be held back, checking "needs a person" as well, and letting the program write the figures. Then it asked one question at a time. The dated rows hold my answers, picked from options Claude listed; the reasons in them are Claude's summary of the question I was answering.

## What I built and how to run it

Claude wrote the code. Nothing is deployed in this step: the connector and the worker both run on my computer.

- `connector/` is step 3's connector with a new name, on the Neon branch `step-04`. No tool changed.
- `worker/` is step 3's worker with three new things: a second engine on the Agent SDK, the tool `propose_ready_to_pay` with its two gates, and the acceptance check.

1. In `connector/`: `npm run dev` starts the connector.
2. In `worker/`: `npm run triage -- --company karachi-foods` checks the open bills, and asks me about each one it proposes to pay. It writes the ones I approve to `worker/approvals.csv`, which Git ignores.
3. In `worker/`: `npm run trace -- <trace file>` shows a run's trace as a page.
4. `npm test` runs the tests, in each of the two folders.

Checked on 23 December 2026, on my own loop (`run.md` has the details, and `trace.png` shows the first run):

| Run | What happened |
| --- | --- |
| Karachi Foods, with me at the keyboard | `finished`, 14 of 14 verdicts, 6 turns, 81.8 seconds without my answers, $0.00333 at list price. All 15 bills passed the check. I approved 7 proposals and rejected 1 |
| Lahore Traders, with nobody there | `cost_cap` after 6 turns, 108 seconds, $0.00389 at list price. 14 of 15 bills passed the check and PDS-458 was held back. No proposal was approved |

What the proposals cost: a run now needs at least one more turn, and every turn sends the whole conversation again. That is about $0.0007 more for Karachi. When the model repeats itself, as it did for Lahore, my limit of $0.005 a run is close.

Tests: 156 in `connector/` and 241 in `worker/`, all passing on 23 December 2026. The tests for verdicts, proposals, the acceptance check, outages and traces run on both engines, each against a pretend model.

## What ran where

This worker has two engines behind one shape (`worker/src/engine.ts`). They get the same tools, limits, permission check, approval and trace.

| | My own loop (`loop.ts`) | The Claude Agent SDK (`agent.ts`) |
| --- | --- | --- |
| Model | Cloudflare's free GLM-4.7-Flash, as in steps 1 to 3 | Claude Haiku 5.5 |
| Real runs in this step | Yes, for both companies | **None.** I have no Claude access that I may use here |
| How it is tested | Against a pretend model | The real SDK, installed from npm, against a pretend Messages API on my computer |
| Command | `npm run triage -- --company karachi-foods` | The same with `--engine sdk`, and a Claude plan's token in `.env` |

So the step's target "one real run per company on the Agent SDK" is **not met**. The free route replaces it with real runs on my own loop. Pointing the SDK at my free model isn't an answer: Anthropic says it "doesn't support routing Claude Code to non-Claude models through any gateway" ([docs](https://code.claude.com/docs/en/llm-gateway)), and Cloudflare's free models don't speak the SDK's format.

## The SDK's defaults, and what this worker sets

"Run" means Claude saw it on 23 December 2026 by running the installed SDK (0.3.357) against a pretend model on my computer, with no key and no cost. "Docs" means the SDK's documentation or its own type file says so.

| What | The SDK's default | What this worker sets | How I know |
| --- | --- | --- | --- |
| Built-in tools | On. 24 were ready and 14 were offered to the model at once, Bash, Edit and Write among them | `tools: []`. None is offered | Run |
| Permission mode | `default`: a tool that isn't on the allowed list goes to my callback, and with no callback it is refused | The same mode, by name. The four reading tools and `record_verdicts` are on the allowed list; `propose_ready_to_pay` never is, because a tool on that list never reaches the callback | Run |
| Settings files | My own, the project's and the folder's are all loaded, and also those of folders above. Started in an empty folder, it still loaded 74 skills and a helper agent of mine | `settingSources: []` and `strictMcpConfig: true` | Run |
| Where a session is saved | The whole conversation, as plain text, in `~/.claude/projects`, for 30 days | `persistSession: false`. The suppliers' text is not left on the disk; the trace and the run record stay | Run, and docs for the 30 days |
| Where traces are saved | Nowhere, until they are switched on | My own OpenTelemetry trace, as in step 3 | Docs |
| Turn limit | None | 10, my limit. It counts the model's replies, as mine did. The `num_turns` in the result counts something else (3 replies gave 4 and 6), so I count the replies myself | Run |
| Dollar cap | None | $0.005, my limit. The SDK checks it after a reply, not before a call, so a run can go over by one reply, and that reply's tools still run. The dollars are the SDK's own estimate at list price, not a bill | Run |
| Time limit | None | My own clock, 5 minutes, which then calls `interrupt()`. After that the SDK made no more model calls and still reported the cost. After `abort()` it went on calling the pretend model for 7 seconds and reported nothing | Run |
| Longest reply | 128,000 tokens | 8,000, as in step 3. With the cap checked only after a reply, one long reply could cost more than the whole run may | Run |
| Retries of a failed model call | 10 | 2, so 3 tries in all, as in step 3 | Run |
| When the model declines | It asks the model once more by itself | Nothing to set. Two calls, then the run stops | Run |
| When a reply is cut off at its longest | It lets the model go on, up to 3 times | Nothing to set. The turn limit and the dollar cap still count | Run |
| Model and effort | Whatever Claude Code would pick | Both named in `config.ts` | Docs |
| The program's environment | The SDK's process gets every variable of mine. An `ANTHROPIC_API_KEY` among them wins over the plan's token, and then a run costs money | Only the few it needs, and the plan's token | Docs |
| Other traffic | On: it tried to reach `api.anthropic.com` for more than the model | `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. It then tried nothing | Run |
| What it adds to my prompt | One line that says it is a Claude agent, the folder's path, the system's name and the date | The folder is an empty temporary one, so no path of mine is sent | Run |
| Tool search | On: the model has to search for a connector's tool before it sees it | Off. There are only six | Docs |
| Tools at the same time | One after another, unless a tool says it only reads | The four reading tools say so, and then ran side by side, at most 5 at a time as in step 3 | Run |

**Two MCP packages in the worker.** The bootcamp uses MCP's SDK version 2, and my client to the connector does too. The Agent SDK (0.3.357) asks for version 1 (`@modelcontextprotocol/sdk`) and takes only a version 1 server for tools that run inside the program, so `worker/src/tools.ts` uses that one. It can go when the Agent SDK moves to version 2.

## The map: where each part of my step 3 loop went

My own loop still does every part itself, for the real runs. This is where each part goes when the same worker runs on the SDK.

| Part of my loop | On the SDK | Who does it there |
| --- | --- | --- |
| The conversation array, sent again with every call | The SDK keeps it and sends it. I see each message as it passes, but I no longer own or change the array | SDK |
| Calling the model (`model.ts`) | Built in. That file and the `openai` package are only for my own loop | SDK |
| Going round again while the model asks for tools | Built in | SDK |
| Why the run stopped | The SDK gives one of its own result types. I turn it into my seven stop reasons | SDK, differently |
| Matching each tool result to its call | Built in | SDK |
| Retrying a failed model call | Built in. I only set how often | SDK |
| Caching the start of the prompt | Built in | SDK |
| Turn limit | `maxTurns`, the same count as mine | SDK |
| Dollar cap | `maxBudgetUsd`. Mine refused a call it couldn't pay for; this one stops after the reply that goes over | SDK, differently |
| The model's price | The SDK has its own price list, so `prices.ts` is only for my own loop. It gives one figure for the whole run, so my trace no longer shows what each call cost, only its tokens | SDK, differently |
| Time limit | Nothing like it | Me |
| The four connector tools | The SDK can call a connector itself. I keep my own connection and give the SDK four tools that pass each call on, because rule 4 (three tries, then the run stops) and rule 5 (the program reads for itself) live there, and the worker's key never leaves my program | Me |
| `record_verdicts` | Runs in my program as before. Every input is still checked with Zod | Me |
| The connector is down, so the run stops | Nothing like it: the SDK would show the model an error and go on. A hook after each reply's tools (`PostToolBatch`) ends the run there, so the verdicts of that reply are kept | Me |
| Duplicates, batches, the daily limit, my own check of every match | Nothing like them. They don't change | Me |
| The trace | The SDK can send spans of its own to a collector. I keep mine: one span for each reply and each tool call, with the session id and the request ids | Me |
| Asking a person before a tool runs | New. The SDK calls my callback (`canUseTool`), and the run waits for its answer without calling the model. My own loop asks the same function right before it runs the tool | SDK asks, I decide |

## How a proposal gets its yes

`propose_ready_to_pay` writes one row to `worker/approvals.csv` and pays nothing. Two gates stand in front of it, and both engines go through the same ones (`worker/src/proposals.ts`).

1. **The program's check, which answers at once.** It says no when the bill isn't in this run, isn't a full three-way match by the program's own arithmetic, wasn't recorded as a match by the model, or was already proposed. No person is bothered with these.
2. **A person.** The run stands still, shows the bill on the command line, with a reason the program wrote from the records, and waits. Its clock stands still too, so a slow answer doesn't use up the 5 minutes. Only "yes" is a yes. No keyboard, a closed window or 15 minutes without an answer mean nobody answered, and nothing is proposed.

The file asks once more for itself: without a recorded yes for that bill it takes no row, so a mistake in how an engine is set up can't get one in.

## The acceptance check, from my design call

Nothing the worker says reaches a person before `worker/src/acceptance.ts` has checked it.

| The check | When it fails |
| --- | --- |
| Every open bill is in the triage exactly once. It starts from the connector's list of open bills, not from the worker's answer | The bill goes to a person: "the triage skipped it", or "listed it 2 times" |
| A match agrees with the order and the deliveries, by the program's own arithmetic | Held back: "the worker said match, but ..." |
| A mismatch has a figure that differs, by the same arithmetic | Held back: "the worker said mismatch, but ..." |
| A "needs a person" has a reason: one the program found, or a note of the worker's in words | Held back |
| The figures in a reason come from the records. The program writes them, and a note with a number in it is not shown | Held back |

What is held back is at the top of the answer with its reason, and the other verdicts go on. When more than half of the bills are held back, a warning stands above everything.

Two things it does not do. A worker that sends a good bill to a person with a note in words still passes: staff lose time on it, but no money moves. And when the worker sends the same verdict twice, it counts once, because a model sends its whole list again when one entry was refused.

A pause that outlives the program: the SDK can also end a run at a tool call (`defer`) and go on with it later. With a tool that lives inside my program the later run said the tool "isn't available", in all the ways Claude tried, so this step waits for the answer inside the run.

## Practice

Practice: 12 of 13 (1 D, 2 C, 3 B, 4 A, 5 D, 6 D, 7 A, 8 B, 9 C D, 10 B, 11 A, 12 D, 13 B)
Missed: 5 (Domain 3, re-read 12.3)

Taken on 23 December 2026 with the practice-questions skill: Claude asked one question at a time and explained each only after my answer. I answered all of them without another AI.

## Reflection

- What I learned: Maine seekha ke Agent SDK se AI worker ko structured tareeqe se chalaya ja sakta hai, aur hooks, permissions aur turn limits se us par control rakha ja sakta hai.
- What was hard, and how I got past it: Sab se mushkil bills ki checking aur AI ke decisions ko verify karna tha. Maine connector ke data aur human approval ke zariye decisions check kiye.
- What I will learn next on my own: Main khud Agent SDK ke hooks aur tracing ko deeply samajhna chahta hoon. Is ke liye ek chota project banaunga jisme audit logging aur approval workflow implement karunga.

Defence video: https://youtu.be/NaxqHj1zayQ
