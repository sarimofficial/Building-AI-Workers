# Step 05 notes: A Hosted Worker, on the free route

Resources: Neon branch `step-05`, made from `step-04`
Route: On my own

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| Where the hosted worker runs, 23 Dec 2026: on my own free Cloudflare account, with the free model. It stands in for Claude Managed Agents | My own hosted worker on Cloudflare; the same worker on my computer only; the real Claude Managed Agents, with credit I buy | Claude's suggestion I accepted | I don't want to spend money, and the bootcamp's zero-cost guide allows a substitute: "build the same thing yourself: the agent loop on your free model inside your Worker, with the same identities, limits and records" | I get Claude credit of my own, or I book the CCDV-F exam, which asks about the real Managed Agents |
| What the hosted worker may do alone (design call), 23 Dec 2026: **allow** `get_invoice`, `get_purchase_order`, `get_goods_receipt` and `record_verdicts`; **deny** `list_open_invoices` to the model; **ask** a person for every `propose_ready_to_pay` | For the three reading tools: allow; ask every time; ask once a session. For the list: allow; ask; deny, so that only the program asks for it. For the verdicts: allow; ask. For the proposal: ask; deny it to the hosted worker altogether | Me | Paise par insaan ka haath: jo qadam payment ki taraf jata hai, us par hamesha insaan faisla kare | Ghalat faisla nikal jaye: aik ghalat verdict acceptance check se guzar jaye, tab `record_verdicts` ko ask karna sochunga |
| The budget of one session (design call), 23 Dec 2026: **$0.0075** | $0.004; $0.005, as in step 4; $0.0075; $0.01 | Me | Beech ka raasta: na itna kam ke theek runs rukein, na itna zyada ke bigra hua session bohat kharch kare. In step 4 Karachi took $0.0033, and two Lahore runs stopped at the $0.005 limit after $0.0039 | The same as above |
| `propose_ready_to_pay` never runs without a person; my connector is the only one the worker is joined to; the only host it may reach is my connector's; every session has a budget | None | Rail | A mistake here pays the wrong bill or lets data out | Nothing |

The rows marked "design call" were made on 23 December 2026, before any of this step's hosted worker was built. The choices are mine. Claude asked about each one and gave the options and what each costs, without recommending any. I also picked the reasons and "what would change it" from short lists Claude wrote, so the choice is mine but the wording is mostly Claude's.
