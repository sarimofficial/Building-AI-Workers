# Architecture: the AP desk worker

The arrows, where the company comes from and the rules are my decisions, made on 22 December 2026 before any of this step's code was built. Claude asked me about each one, listed options without recommending any, and typed my answers here. D1, where rule 3 is enforced, and rule 5 came from Claude's questions about gaps in my first version; the answers are mine.

Changed on 23 December 2026, with my yes: real runs use Cloudflare's free model through my own loop, as in step 3. The same worker can also run on the Claude Agent SDK with Claude Haiku 5.5, but so far only its tests do. New is that the worker asks a person before it proposes a payment, and writes the approved ones to `approvals.csv`. No rule changed.

## Who calls whom

```mermaid
flowchart LR
  W["Worker<br/>my loop (or the Agent SDK), limits, verdicts"] --> M["Model<br/>GLM-4.7-Flash on Cloudflare Workers AI"]
  W -- "asks and waits" --> P(["Person<br/>yes or no"])
  W -- "only after a yes" --> A["approvals.csv<br/>proposals, no payments"]
  W --> C["Connector<br/>my Part I MCP server"]
  C --> N[("Neon<br/>both companies' bills")]
  C --> D[("D1<br/>sign-in: users, companies, tokens")]
```

| Part | May call |
| --- | --- |
| Worker | Model, Connector, and a person before every proposal. Only the worker writes `approvals.csv` |
| Model | Nobody. It only answers, and an answer can ask for a tool |
| Person | Nobody. They answer yes or no |
| `approvals.csv` | Nobody. It is a file, and nothing in this step reads it to pay |
| Connector | Neon, D1 |
| Neon | Nobody. It only answers |
| D1 | Nobody. It only answers |

## Where a run's company comes from

Company run shuru karte waqt chuni jati hai. Worker ko sirf us company ka token milta hai, aur connector company token se parhta hai.

## My rules

1. **Neon aur D1 sirf connector ke.** Dono databases ko connector ke siwa koi nahi chhuega, na parhne ke liye na likhne ke liye.
2. **Tool company le hi nahi.** Kisi tool mein company ka khana nahi hoga, is liye model doosri company maang hi nahi sakta.
3. **Sirf 4 bills wale tools.** Worker ko khule bills, ek bill, order aur raseed ke tools milenge. Baqi tools worker ko nazar hi nahi aayenge. Yeh rok dono jagah lagegi: connector worker ke token ko baqi har tool se mana karega, aur worker bhi sirf 4 ki list rakhega.
4. **Connector band ho to run ruk jaye.** Jo faisle ho chuke woh rahenge, baqi bills insaan ko jayenge. Purani files istemal nahi hongi.
5. **Program apna data khud connector se le.** Duplicate aur "match" ka hisaab check karne ke liye program wahi 4 tools khud call karega, taake check model par munhasir na ho.
