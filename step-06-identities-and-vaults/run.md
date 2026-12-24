# Step 06 run: a triage I started in the portal

One session on 24 December 2026, started at `https://lsiw-step-06-portal.jhonehelton11.workers.dev`, with the bills from my Neon branch `step-06`. The program wrote the record below from the session's events (`agent/cli/record.ts`); only the headings and the text around it were added.

**This is not Claude Managed Agents.** It is a substitute on Cloudflare's free plan with Cloudflare's free model. `NOTES.md` says what is the same and what isn't.

I signed in with my own account, a clerk of Karachi Foods, and pressed "Start a run". The worker stopped twice and waited for me: once for the list of verdicts and once for its 8 payment proposals. I gave all 9 answers on the portal's page. `portal.png` shows that page after the run, with the company and "clerk" at the top, and `trace.png` shows the trace of the same session.

## The record

- **Trigger:** portal
- **Person and company:** `ec1m0e8l6gYUdQHafJMWf7bEJ7Tc1G6h` in `vBrlHieitJ003CYOIdRx_28EO18OLuxS`, as the person's vault says
- **Vault:** opened 3 times and closed 3 times: open only while the session worked
- **Session:** `sess_5cc4ae0914d44027815c503e46318dd6`, batch 1 of 1
- **Agent:** `lsiw-step-06-ap-desk`, `agent_8b4a2a2f425d4a54a513`, version 1
- **Environment:** `lsiw-step-06-environment`, `env_9e5ba10d762548fdacd0`, version 1
- **Model:** `@cf/zai-org/glm-4.7-flash`
- **Started:** 2026-12-24T06:14:05.513Z, and ended 273.9 seconds later, 65 of them working
- **Stop reason:** `end_turn`, after 5 of at most 10 turns
- **Cost:** $0.00280 of a budget of $0.00750, at list price; on the free allowance nothing is paid
- **Tokens:** 23856 in, of which 0 read from the cache, and 3382 out
- **Waited for a person:** 2 times, and got 9 answers
- **Bills:** 15 open, 14 given to the model, 1 settled by the program. Verdicts reached: 15 of 15. Held back: none
- **Proposals:** 8 approved, 0 rejected, 0 stopped because the records had changed, 0 stopped because the records couldn't be read again, 0 without an answer, 0 refused by the program
- **The program's own lookups:** 66 calls to the connector
- **Hosts refused by the allow list:** none
- **Trace id:** `ed2c61253d8245790efc4c5b69878f96`

| Turn | Attempt | Request id | Outcome | Tokens in | From cache | Tokens out | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 | `c2cb9032-1a91-434f-a7d0-061a118a935c` | tool_calls | 1671 | 0 | 311 | $0.00023 |
| 2 | 1 | `7d0276f1-53b9-477f-b584-b75f3538d9ef` | tool_calls | 3264 | 0 | 635 | $0.00045 |
| 3 | 1 | `b24d5a9a-b882-4b99-a7cc-f291f9d7c4cd` | tool_calls | 5784 | 0 | 2153 | $0.00121 |
| 4 | 1 | `08cdb588-7b82-4b32-a0c6-8b60f5c71b56` | tool_calls | 6434 | 0 | 235 | $0.00048 |
| 5 | 1 | `536fa4e7-e79f-419c-bee1-f6f3b8cb09a7` | stop | 6703 | 0 | 48 | $0.00042 |

| Tool the model asked for | Ran on | The policy said | Calls | Errors |
| --- | --- | --- | --- | --- |
| `get_invoice` | connector | allow | 14 | 0 |
| `get_purchase_order` | connector | allow | 13 | 0 |
| `get_goods_receipt` | connector | allow | 13 | 0 |
| `record_verdicts` | host | ask | 1 | 0 |
| `propose_ready_to_pay` | host | ask | 8 | 0 |

| Bill | Verdict | Held back | Proposal |
| --- | --- | --- | --- |
| IRM-1187 | match |  | approved |
| POT-3301 | mismatch |  |  |
| CP-0764 | match |  | approved |
| SSH-219 | match |  | approved |
| MSD-5510 | match |  | approved |
| IRM-1203 | mismatch |  |  |
| POT-3318 | match |  | approved |
| SSH-226 | match |  | approved |
| CP-0779 | mismatch |  |  |
| MSD-5533 | mismatch |  |  |
| MSD-5547 | needs a person |  |  |
| IRM-1219 | match |  | approved |
| SSH-234 | match |  | approved |
| POT-3340 | needs a person |  |  |
| WAPSI-41 | needs a person |  |  |

## The vault opened and closed with the work

These are all the `host.vault` events of the session. The two long gaps are the worker waiting for me, and in both the vault was empty.

| Opened (UTC) | Closed (UTC) | Open for | What happened after it closed |
| --- | --- | --- | --- |
| 06:14:05.513 | 06:14:56.999 | 51.5 s | The worker waited 97.6 s for my answer to the list |
| 06:16:34.567 | 06:16:37.849 | 3.3 s | The worker waited 111.2 s for my answers to the proposals |
| 06:18:28.993 | 06:18:39.405 | 10.4 s | The session had ended |

During the first gap, at about 06:15:07, Claude asked the host about this vault: no credential, no session working, and nothing left to revoke. After the end the answer was the same.

## The model never saw my token

- The session's 140 events and its trace were searched for tokens, keys and vault IDs. There are none. Every random string of 24 or more characters in them is one of these: the trace, the session, the agent, the environment, a request to the model, the company or the person.
- The events hold short summaries, not the full text that went to the model. So they show what the host recorded, and the code shows why there is nothing else: the host adds the token to its own request to the connector, outside the model's messages (`agent/src/connector.ts`).
- S7 in the session matrix does the same search for every session, and for every page and address that a browser saw.
