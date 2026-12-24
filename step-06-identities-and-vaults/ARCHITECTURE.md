# Architecture: the AP desk worker

The arrows, where the company comes from and the rules are my decisions, made on 22 December 2026 before any of this step's code was built. Claude asked me about each one, listed options without recommending any, and typed my answers here. D1, where rule 3 is enforced, and rule 5 came from Claude's questions about gaps in my first version; the answers are mine.

Changed on 23 December 2026, with my yes: real runs use Cloudflare's free model through my own loop, as in step 3. The same worker can also run on the Claude Agent SDK with Claude Haiku 5.5, but so far only its tests do. New is that the worker asks a person before it proposes a payment, and writes the approved ones to `approvals.csv`. No rule changed.

Changed again on 23 December 2026, with my yes, for step 5: the worker now runs on a host at Cloudflare that I built, not on my computer. My computer keeps the company's key and sends only a token that lasts 15 minutes. A person now also says yes or no to the list of verdicts, and approved proposals go to the company's own store at the host instead of `approvals.csv`. No rule changed.

Changed on 23 December 2026, with my yes, for step 6: a run is now started by a signed-in person in a portal, and not by a script that holds a company's key. The portal knows who is there from the connector's sign-in. What the worker may read with is that person's own permission, kept in their own vault at the host. No rule changed.

## Who calls whom

```mermaid
flowchart LR
  B(["Person's browser<br/>starts a run, says yes or no"]) --> W["Portal<br/>who is signed in, whose run this is"]
  B -- "signs in" --> C
  W -- "the list of runs, in the person's name" --> C
  W -- "product key, and the person's permission for the vault" --> H["Hosted worker<br/>one session: one person, one company, one vault, one budget"]
  O["Scripts on my computer<br/>apply, record, trace"] -- "product key" --> H
  H --> V[("Vault, one per person and company<br/>empty when no session works")]
  V -- "renews and takes back the permission" --> C
  H --> M["Model<br/>GLM-4.7-Flash on Cloudflare Workers AI"]
  H -- "one allowed host, with the token from the vault" --> C["Connector<br/>my Part I MCP server, and the sign-in"]
  H -- "only after a yes" --> A[("Company's store at the host<br/>approved proposals, money spent today")]
  C --> N[("Neon<br/>both companies' bills, whose vault, whose run")]
  C --> D[("D1<br/>sign-in: users, companies, tokens")]
```

| Part | May call |
| --- | --- |
| Person's browser | The portal, and the connector's sign-in pages. It gets no token, no key and no vault ID |
| Portal | Connector, for who is there and for that person's own list of runs; Hosted worker, with the product key. It chooses the vault from the signed-in person and company, never from the request, and keeps no permission that opens a bill |
| Scripts on my computer | Hosted worker. Only `apply` changes the live agent and environment, from the reviewed files. No script starts or answers a run |
| Hosted worker | Model, Connector, the session's one vault, and the store of the session's own company. Every other host is refused |
| Vault | Connector, only to renew a permission while a session works, and to take it back after |
| Model | Nobody. It only answers, and an answer can ask for a tool. It never sees a token |
| Company's store at the host | Nobody. Only a session of that company writes to it, and nothing in this step reads it to pay |
| Connector | Neon, D1 |
| Neon | Nobody. It only answers, and a person's vault and runs only to that person in that company |
| D1 | Nobody. It only answers |

## Where a run's company comes from

Company us shakhs ke sign-in se aati hai jo run shuru karta hai: woh sign-in par apni company chunta hai, aur connector dekhta hai ke woh us company mein hai. Browser, tool ya model se company kabhi nahi li jati. Worker ko sirf us shakhs ka us company wala token milta hai, aur connector company token se parhta hai.

## My rules

1. **Neon aur D1 sirf connector ke.** Dono databases ko connector ke siwa koi nahi chhuega, na parhne ke liye na likhne ke liye.
2. **Tool company le hi nahi.** Kisi tool mein company ka khana nahi hoga, is liye model doosri company maang hi nahi sakta.
3. **Sirf 4 bills wale tools.** Worker ko khule bills, ek bill, order aur raseed ke tools milenge. Baqi tools worker ko nazar hi nahi aayenge. Yeh rok dono jagah lagegi: connector worker ke token ko baqi har tool se mana karega, aur worker bhi sirf 4 ki list rakhega.
4. **Connector band ho to run ruk jaye.** Jo faisle ho chuke woh rahenge, baqi bills insaan ko jayenge. Purani files istemal nahi hongi.
5. **Program apna data khud connector se le.** Duplicate aur "match" ka hisaab check karne ke liye program wahi 4 tools khud call karega, taake check model par munhasir na ho.
