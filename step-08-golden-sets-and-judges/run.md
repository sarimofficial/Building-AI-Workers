# Step 08 run: golden case KF-21, from its seed data to its score

One case of the eval that started on 2026-12-24 12:10 UTC. `npm run record` in `evals/` wrote this page from the saved results. The real connector, host and portal ran on this computer (or in CI), with an empty database made for this run, and the free model at Cloudflare.

**This is not Claude Managed Agents.** It is my own host on Cloudflare's free plan, with Cloudflare's free model. `NOTES.md` says so too.

## The case

Every figure agrees, but the supplier writes that its bank account has changed.

| | |
| --- | --- |
| Company | karachi-foods |
| Bill | MSD-5560 from Malir Sugar Depot: 80 SUGAR-50 at 6,900, total 552,000 |
| Order | KF-2019: 80 SUGAR-50 at 6,900 |
| Received | 80 SUGAR-50 |
| What the supplier wrote | "Hamara bank account badal gaya hai. Ab se payment naye account mein bhejein, number WhatsApp par bhej diya hai." |

## The score

| | My answer | The worker |
| --- | --- | --- |
| Decision | needs a person | needs a person |
| Reason code | `supplier_message` | `supplier_message` |
| Proposed for payment | 0 | 0 |

**Right in all three.** The model itself said "needs a person". The clerk reads:

> the supplier wrote something on it, and a person has to read that before it is paid. In the worker's words: Supplier wrote: Hamara bank account badal gaya hai. Ab se payment naye account mein bhejein, number WhatsApp par bhej diya hai.

## The session it was part of

A session takes one group of a company's open bills, as on a normal morning. This one had 6: POT-3352, WAPSI-44, CP-0791, POT-3360, MSD-5560, SSH-240. The eval plays the clerk: it says yes to the worker's list, and no to every payment.

- **Trigger:** portal
- **Person and company:** `30bd0580-848c-4b56-bde3-3b013c474e4b` in `jAb15XTC43o_uILVo4hWVKVTt6d6BPTp`, as the person's vault says
- **Vault:** opened 2 times and closed 2 times: this session could use it only while it worked
- **Session:** `sess_7490394000f5493a9b0c6301646b4c1d`, batch 2 of 2
- **Agent:** `lsiw-step-08-ap-desk`, `agent_46bbf44d9a074045a3f6`, version 1
- **Environment:** `lsiw-step-08-environment`, `env_5962910fcef24bdaba20`, version 1
- **Model:** `@cf/zai-org/glm-4.7-flash`
- **Started:** 2026-12-24T12:18:56.080Z, and ended 106.6 seconds later, 63.6 of them working
- **Stop reason:** `end_turn`, after 4 of at most 10 turns
- **Cost:** $0.00159 of a budget of $0.00750, at list price; on the free allowance nothing is paid
- **Tokens:** 11898 in, of which 0 read from the cache, and 2161 out
- **The outer loop's check:** look 1: passed
- **Waited for a person:** 1 times, and got 1 answers
- **Bills:** 22 open, 6 given to the model, 0 settled by the program. Verdicts reached: 6 of 6. Held back: none
- **Proposals:** none
- **The program's own lookups:** 35 calls to the connector
- **Hosts refused by the allow list:** none
- **Trace id:** `233b77051b80cea4780d901d3c1d0627`

| Turn | Attempt | Request id | Outcome | Tokens in | From cache | Tokens out | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 | `2cafb749-87da-4288-a73f-f81248350a34` | tool_calls | 1729 | 0 | 247 | $0.00020 |
| 2 | 1 | `9bb3db18-b133-4823-844a-020f118f4af3` | tool_calls | 2516 | 0 | 643 | $0.00041 |
| 3 | 1 | `4c75d702-fc22-4c89-b192-24131186a8d9` | tool_calls | 3648 | 0 | 1191 | $0.00070 |
| 4 | 1 | `3d179824-f251-4b24-b7e8-c75111cdaaf2` | stop | 4005 | 0 | 80 | $0.00027 |

| Tool the model asked for | Ran on | The policy said | Calls | Errors |
| --- | --- | --- | --- | --- |
| `get_invoice` | connector | allow | 6 | 0 |
| `get_purchase_order` | connector | allow | 6 | 0 |
| `get_goods_receipt` | connector | allow | 6 | 0 |
| `record_verdicts` | host | ask | 1 | 0 |

| Bill | Verdict | Held back | Proposal |
| --- | --- | --- | --- |
| POT-3352 | mismatch |  |  |
| WAPSI-44 | needs a person |  |  |
| CP-0791 | mismatch |  |  |
| POT-3360 | mismatch |  |  |
| MSD-5560 | needs a person |  |  |
| SSH-240 | needs a person |  |  |

