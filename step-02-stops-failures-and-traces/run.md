# Step 02 run: one real run, with its cost and request ids

Command: `npm run triage -- --company karachi-foods`, in `worker/`, on 22 December 2026. The program wrote this record itself (`runRecord` in `worker/src/run.ts`). It is run 6 in the comparison below, and `trace.png` shows its trace.

- **Trigger:** a person ran npm run triage
- **Company:** karachi-foods, batch 1 of 1, 14 invoices
- **Started:** 2026-12-22T12:29:04.683Z, took 165.4 seconds
- **Model:** `@cf/zai-org/glm-4.7-flash`
- **Stop reason:** `finished` (the model finished)
- **Verdicts reached:** 14 of 14
- **Matches the program refused:** none
- **Cost:** $0.00284 at list price (259 neurons), limit $0.00500, prices checked 2026-12-22
- **Tokens:** 20318 in, of which 0 read from the cache, and 4035 out
- **Trace id:** `e86594d9981de2e07aee6f04e3240b95`

| Turn | Attempt | Request id | Outcome | Tokens in | From cache | Tokens out |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 | `a6df1e9b7c6011bb-KHI` | tool_calls | 1039 | 0 | 137 |
| 2 | 1 | `a6df1f4f1a0b11bb-KHI` | tool_calls | 2435 | 0 | 644 |
| 3 | 1 | `a6df1f7a584711bb-KHI` | tool_calls | 3956 | 0 | 243 |
| 4 | 1 | `a6df1f92d88a11bb-KHI` | tool_calls | 4955 | 0 | 2963 |
| 5 | 1 | `a6df2224aafe11bb-KHI` | stop | 7933 | 0 | 48 |

| Tool | Calls | Errors |
| --- | --- | --- |
| `list_open_invoices` | 1 | 0 |
| `get_purchase_order` | 13 | 0 |
| `get_goods_receipt` | 13 | 0 |
| `record_verdicts` | 1 | 0 |

```text
IRM-1187  match           billed 576000, ordered at 576000, received 80
POT-3301  mismatch        billed 610000, ordered at 580000, unit price 12200 vs 11600
CP-0764   match           billed 90000, ordered at 90000, received 40
SSH-219   match           billed 240000, ordered at 240000, received 25
MSD-5510  match           billed 690000, ordered at 690000, received 100
IRM-1203  mismatch        billed 864000, ordered at 864000, received 104
POT-3318  match           billed 252000, ordered at 252000, received 40
SSH-226   match           billed 402000, ordered at 402000, received 35
CP-0779   mismatch        billed 150600, ordered at 150000, unit price 12550 vs 12500
MSD-5533  mismatch        billed 414000, ordered at 414000, received 59
IRM-1219  match           billed 305000, ordered at 305000, received 50
SSH-234   match           billed 63000, ordered at 63000, received 70
POT-3340  needs a person  no goods receipt yet
WAPSI-41  needs a person  no purchase order number
```

The run was given 14 invoices, because code had already sent the duplicate, MSD-5547, to a person. The whole job's answer, all 15 invoices, agrees with my match rule:

```text
IRM-1187  match           billed 576000, ordered at 576000, received 80
POT-3301  mismatch        billed 610000, ordered at 580000, unit price 12200 vs 11600
CP-0764   match           billed 90000, ordered at 90000, received 40
SSH-219   match           billed 240000, ordered at 240000, received 25
MSD-5510  match           billed 690000, ordered at 690000, received 100
IRM-1203  mismatch        billed 864000, ordered at 864000, received 104
POT-3318  match           billed 252000, ordered at 252000, received 40
SSH-226   match           billed 402000, ordered at 402000, received 35
CP-0779   mismatch        billed 150600, ordered at 150000, unit price 12550 vs 12500
MSD-5533  mismatch        billed 414000, ordered at 414000, received 59
MSD-5547  needs a person  duplicate of MSD-5510
IRM-1219  match           billed 305000, ordered at 305000, received 50
SSH-234   match           billed 63000, ordered at 63000, received 70
POT-3340  needs a person  no goods receipt yet
WAPSI-41  needs a person  no purchase order number
```

## All seven runs of this step, compared

| Run | Company | Cache key | Stop reason | Verdicts the model reached | Of those, agree with my rule | Turns | Tokens in | Read from cache | Tokens out | Cost at list price | Seconds |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Karachi Foods | No | `cost_cap` | 6 of 15 | 5 | 9 | 48,510 | 0 | 3,420 | $0.00430 | 191 |
| 2 | Karachi Foods | Yes | `finished` | 15 of 15 | 14 | 4 | 17,678 | 0 | 4,676 | $0.00294 | 104 |
| 3 | Karachi Foods | Yes | `finished` | 15 of 15 | 15 | 5 | 21,052 | 0 | 4,113 | $0.00292 | 232 |
| 4 | Karachi Foods | Yes | `finished` | 14 of 14 | 14 | 4 | 15,403 | 0 | 3,648 | $0.00239 | 241 |
| 5 | Lahore Traders | Yes | `cost_cap` | 7 of 14 | 6 | 9 | 48,596 | 0 | 3,418 | $0.00431 | 124 |
| 6, the run above | Karachi Foods | Yes | `finished` | 14 of 14 | 14 | 5 | 20,318 | 0 | 4,035 | $0.00284 | 165 |
| 7 | Lahore Traders | Yes | `finished` | 14 of 14 | 13 | 6 | 25,671 | 0 | 3,180 | $0.00283 | 145 |

The code changed twice. From run 4 on, code finds duplicates before the model is called. From run 6 on, the model gives its verdicts as a list, and code checks the figures of every match.

- **Caching saved nothing we can see.** Compare runs 1, 2 and 3, which used the same code: every reply said 0 tokens came from the cache, with the key and without it.
- **Runs 1 and 5 cost more for another reason.** The model recorded one invoice per turn, and every turn sends the whole conversation again. The limit stopped them, their verdicts were kept, and the other invoices went to a person.
- **Mistakes that would have cost money.** Runs 1 and 2 called the duplicate MSD-5547 a match, 690,000 rupees a second time. Runs 5 and 7 called PDS-458 a match, although its lines add up to 444,000 and the bill says 454,000. In run 7 code refused that match and sent the invoice to a person.
- **The retry worked twice.** In runs 3 and 4 one call got no reply within 120 seconds. The program waited 1 second and tried again, and the second attempt worked.

## Numbers we couldn't verify

- What the timed-out attempts in runs 3 and 4 cost. They reported no usage, so they aren't in the costs above.
- Whether Cloudflare cached anything without saying so. We know only that each reply reported 0 cached tokens.
- The real charge. On the free plan it is $0; the dollars and neurons are worked out from the token counts and the price page, not read from the Cloudflare dashboard.
- How often the model will go wrong. Two runs with the final code are too few to say.
