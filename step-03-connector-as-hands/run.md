# Step 03 run: one real run through the deployed connector

Command: `npm run triage -- --company karachi-foods`, in `worker/`, on 23 December 2026. The program wrote this record itself (`runRecord` in `worker/src/run.ts`), and `trace.png` shows its trace. The connector was the deployed one, `https://lsiw-step-03-connector.jhonehelton11.workers.dev`, and the worker signed in as `ap-worker-86e04e89884398b97e87167c`, which belongs to Karachi Foods only.

"MCP connector" here means my own program calling my MCP server. The Claude Messages API can call the server for you, but this worker runs on a free Cloudflare model, which can't.

- **Trigger:** a person ran npm run triage
- **Company:** karachi-foods, batch 1 of 1, 14 invoices
- **Started:** 2026-12-23T09:46:48.995Z, took 75.1 seconds
- **Model:** `@cf/zai-org/glm-4.7-flash`
- **Stop reason:** `finished` (the model finished)
- **Verdicts reached:** 14 of 14
- **Matches the program refused:** none
- **The program's own lookups:** 26 calls to the connector before the model started, to check every match
- **Cost:** $0.00262 at list price (238 neurons), limit $0.00500, prices checked 2026-12-22
- **Tokens:** 24113 in, of which 0 read from the cache, and 2890 out
- **Trace id:** `dc33d0a0fe797f88a205daf9997f00bd`

| Turn | Attempt | Request id | Outcome | Tokens in | From cache | Tokens out |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 | `a6e66e75df5af2d3-KHI` | tool_calls | 1593 | 0 | 313 |
| 2 | 1 | `a6e66ec35b982361-KHI` | tool_calls | 3273 | 0 | 706 |
| 3 | 1 | `a6e66f0bbb012361-KHI` | tool_calls | 4948 | 0 | 216 |
| 4 | 1 | `a6e66f805da62361-KHI` | tool_calls | 6326 | 0 | 1632 |
| 5 | 1 | `a6e66ff9dbfa2361-KHI` | stop | 7973 | 0 | 23 |

| Tool the model asked for | Ran on | Calls | Errors |
| --- | --- | --- | --- |
| `get_invoice` | connector | 14 | 0 |
| `get_purchase_order` | connector | 13 | 0 |
| `get_goods_receipt` | connector | 13 | 0 |
| `record_verdicts` | worker | 1 | 0 |

```text
IRM-1187  match           billed 80, ordered 80, received 80, price 7200
POT-3301  mismatch        billed 12200, ordered at 11600
CP-0764   match           billed 30 boxes 2400, 10 tape 1800, ordered 30 boxes 2400, 10 tape 1800, received all
SSH-219   match           billed 25, ordered 25, received 25, price 9600
MSD-5510  match           billed 100, ordered 100, received 100, price 6900
IRM-1203  mismatch        billed 120, received 104, short 16
POT-3318  match           billed 40, ordered 40, received 40, price 6300
SSH-226   match           billed 20 turmeric 8400, 15 cumin 15600, ordered same, received all
CP-0779   mismatch        billed 12550, ordered at 12500
MSD-5533  mismatch        billed 60, received 59, short 1
IRM-1219  match           billed 50, ordered 50, received 30+20=50, price 6100
SSH-234   match           billed 70, ordered 70, received 70, price 900
POT-3340  needs a person  no goods receipt yet
WAPSI-41  needs a person  no purchase order number
```

The run was given 14 invoices, because code had already sent the duplicate, MSD-5547, to a person. The whole job's answer, all 15 invoices:

```text
IRM-1187  match           billed 80, ordered 80, received 80, price 7200
POT-3301  mismatch        billed 12200, ordered at 11600
CP-0764   match           billed 30 boxes 2400, 10 tape 1800, ordered 30 boxes 2400, 10 tape 1800, received all
SSH-219   match           billed 25, ordered 25, received 25, price 9600
MSD-5510  match           billed 100, ordered 100, received 100, price 6900
IRM-1203  mismatch        billed 120, received 104, short 16
POT-3318  match           billed 40, ordered 40, received 40, price 6300
SSH-226   match           billed 20 turmeric 8400, 15 cumin 15600, ordered same, received all
CP-0779   mismatch        billed 12550, ordered at 12500
MSD-5533  mismatch        billed 60, received 59, short 1
MSD-5547  needs a person  duplicate of MSD-5510
IRM-1219  match           billed 50, ordered 50, received 30+20=50, price 6100
SSH-234   match           billed 70, ordered 70, received 70, price 900
POT-3340  needs a person  no goods receipt yet
WAPSI-41  needs a person  no purchase order number
```

## Compared with step 2

| Run | Company | Where the bills came from | Stop reason | Verdicts the model reached | Turns | Tokens in | Tokens out | Cost at list price | Seconds |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Step 2, run 6 | Karachi Foods | Files in the worker | `finished` | 14 of 14 | 5 | 20,318 | 4,035 | $0.00284 | 165 |
| **The run above** | Karachi Foods | The deployed connector | `finished` | 14 of 14 | 5 | 24,113 | 2,890 | $0.00262 | 75 |
| Step 2, run 7 | Lahore Traders | Files in the worker | `finished` | 14 of 14 | 6 | 25,671 | 3,180 | $0.00283 | 145 |
| Step 3 | Lahore Traders | The deployed connector | `finished` | 14 of 14 | 4 | 19,754 | 3,627 | $0.00265 | 95 |

- **Same answers.** All 15 invoices of each company got the same verdict as in step 2.
- **PDS-458 again.** The model called this Lahore Traders bill a match, as it did in step 2, although its lines add up to 444,000 and the bill says 454,000. Code refused the match and sent the invoice to a person.
- **What the connector costs in time.** In the run above, the program's own 26 lookups took 7.1 seconds before the model started, and each of the model's lookups took between 1.1 and 1.7 seconds. Most of the 75 seconds is still the model.

## Who could read what, on the deployed connector

Tried on 23 December 2026 with the two workers' real keys:

| Attempt | Answer |
| --- | --- |
| No token, or a made-up token | 401 |
| Lahore's worker asks for Karachi's order KF-2006 or bill IRM-1187 | "No ... was found in your company" |
| Karachi's worker asks for Lahore's bill RFM-8801 | "No invoice RFM-8801 was found in your company" |
| A worker names a company in the call | Refused: `Unrecognized key: "org_id"` |
| Karachi's ID with Lahore's key | 401 `invalid_client` |
| The worker asks for a person's permissions | 400 `invalid_scope` |
| The worker calls each of the server's 12 other tools by name | All 12 refused |
| A stranger registers as a worker | 400, refused |

## Numbers we couldn't verify, and one weakness

- **The model's reasons can hold a wrong figure.** In the Lahore Traders run it wrote "ordered 292,000" for ADF-077 and "ordered 108,000" for CRP-630. The orders come to 272,000 and 110,000. Both verdicts, mismatch, are right, and so are the unit prices it gave. Code checks the figures of every match, but not the wording of a mismatch.
- **The speed.** These runs were faster than step 2's, but two runs are too few to say why. The free model's speed changes from hour to hour.
- **The real charge.** On the free plan it is $0. The dollars and neurons are worked out from the token counts and the price page, not read from the Cloudflare dashboard.
