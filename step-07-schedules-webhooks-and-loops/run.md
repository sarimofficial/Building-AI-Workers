# Step 07 run: started by a supplier's webhook, with nobody there

One session on 24 December 2026 at `https://lsiw-step-07-portal.jhonehelton11.workers.dev`, with the bills from my Neon branch `step-07`. The program wrote the record below from the session's events (`agent/cli/record.ts`). Claude added the headings and the text around it, from the same events and from the live databases.

**This is not Claude Managed Agents.** It is a substitute on Cloudflare's free plan with Cloudflare's free model. `NOTES.md` says what is the same and what isn't.

## How it started

I am a clerk of Karachi Foods, and had "Run by itself" on (Claude pressed that button for me, after I said so). Claude then played a supplier's system, "Indus Packaging", with `npm run webhook:send`: bill `IRM-1219` is there.

| What was sent | What the portal answered | What came of it |
| --- | --- | --- |
| The message, signed | 202 | One event, one run |
| The same message twice more, at the same moment | 202, 202 | Nothing new |
| Another message about the same bill | 202 | Nothing new: the bill's hash was the same |
| Before this: the same sender, for Lahore Traders | 403 | Nothing |
| Before this: an invented signature, and none at all | 401, 401 | Nothing |

After the four messages the live database had one event and one run for Karachi Foods. The sender always gets the same 202, so it can't learn what we already know.

| Time (UTC) | What happened |
| --- | --- |
| 10:21:05.950 | The event is written down |
| 10:21:12.050 | The queue has brought it to the portal, the connector has checked it again, and the run is in the runs table |
| 10:21:14.383 | The session starts, with my permission from my own vault |
| 10:21:37.639 | The worker gives its list, and waits for the program's check |
| 10:21:53.371 | **The outer loop: passed.** Only now am I asked |
| 10:23:16.579 | I say yes to the list |
| 10:25:17.500 | I say yes to the payment proposal. The program reads the bill, the order and the delivery once more before it counts |
| 10:25:22.662 | The session ends |

`trace.png` shows the same as a picture, and `portal.png` is the page after the run, with the company and "Started by a supplier's bill".

## The record

- **Trigger:** invoice
- **Person and company:** `62coNvYptbCiN9wDnVNihE1zTTzaGOo4` in `NeW8AxNBv676HnHCOkuLfCJsXWWBcRq6`, as the person's vault says
- **Vault:** opened 3 times and closed 3 times: this session could use it only while it worked
- **Session:** `sess_c7d446cb7df94fd28fe465aed80b2430`, batch 1 of 1
- **Agent:** `lsiw-step-07-ap-desk`, `agent_3251a41cfc9b4d93b6f3`, version 1
- **Environment:** `lsiw-step-07-environment`, `env_55207eee315f48a7a99c`, version 1
- **Model:** `@cf/zai-org/glm-4.7-flash`
- **Started:** 2026-12-24T10:21:14.383Z, and ended 248.5 seconds later, 29.1 of them working
- **Stop reason:** `end_turn`, after 5 of at most 10 turns
- **Cost:** $0.00092 of a budget of $0.00750, at list price; on the free allowance nothing is paid
- **Tokens:** 9249 in, of which 0 read from the cache, and 905 out
- **The outer loop's check:** look 1: passed
- **Waited for a person:** 2 times, and got 2 answers
- **Bills:** 1 open, 1 given to the model, 0 settled by the program. Verdicts reached: 1 of 1. Held back: none
- **Proposals:** 1 approved, 0 rejected, 0 stopped because the records had changed, 0 stopped because the records couldn't be read again, 0 without an answer, 0 refused by the program
- **The program's own lookups:** 21 calls to the connector
- **Hosts refused by the allow list:** none
- **Trace id:** `4e999dc9ec2eecd4a4f914cfffdc1b64`

| Turn | Attempt | Request id | Outcome | Tokens in | From cache | Tokens out | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 | `d3c562c4-ecdd-4f22-8832-e1d18b284ed8` | tool_calls | 1594 | 0 | 135 | $0.00015 |
| 2 | 1 | `96c27b3e-c5ce-4794-909e-56ddc1adecc5` | tool_calls | 1716 | 0 | 139 | $0.00016 |
| 3 | 1 | `388c1521-eeb9-4f80-ad57-502f4bcf9822` | tool_calls | 1936 | 0 | 474 | $0.00031 |
| 4 | 1 | `85da7d4b-31af-482a-93ee-de4dde9f553d` | tool_calls | 1984 | 0 | 37 | $0.00014 |
| 5 | 1 | `63aae45a-4a3d-4b9c-8abc-62f33debd9e0` | stop | 2019 | 0 | 120 | $0.00017 |

| Tool the model asked for | Ran on | The policy said | Calls | Errors |
| --- | --- | --- | --- | --- |
| `get_invoice` | connector | allow | 1 | 0 |
| `get_purchase_order` | connector | allow | 1 | 0 |
| `get_goods_receipt` | connector | allow | 1 | 0 |
| `record_verdicts` | host | ask | 1 | 0 |
| `propose_ready_to_pay` | host | ask | 1 | 0 |

| Bill | Verdict | Held back | Proposal |
| --- | --- | --- | --- |
| IRM-1219 | match |  | approved |

## The vault

This session could use my permission only while it worked. These are all its `host.vault` events:

| Opened (UTC) | Closed (UTC) | Open for |
| --- | --- | --- |
| 10:21:14.383 | 10:21:53.603 | 39.2 s, the program's check included |
| 10:23:16.579 | 10:23:17.936 | 1.4 s |
| 10:25:17.500 | 10:25:22.897 | 5.4 s |

The permission itself stays in the vault between runs, because "Run by itself" is on. That is my own change from step 6. After both runs of this day Claude counted at the live connector: ten permissions had been given, and two were still good, one in each company. Those are the two I turned on.

Claude searched the session's 46 events and its trace for tokens, keys and vault IDs. There are none.

## The other company, the same day

"Ravi Textiles", a sender of Lahore Traders, sent bill `RFM-8801` twice with the same ID: one run, `sess_4b890a8a48264f31850a9f5038a78de0`, from 10:28:10 to 10:35:24, with Lahore's own bills and Lahore's own vault. The outer loop passed it at the first look, and I said yes to its list and its proposal. The same sender for Karachi Foods got a 403.
