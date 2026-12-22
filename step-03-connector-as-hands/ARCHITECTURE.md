# Architecture: the AP desk worker

The arrows, where the company comes from and the rules are my decisions, made on 22 December 2026 before any of this step's code was built. Claude asked me about each one, listed options without recommending any, and typed my answers here. D1, where rule 3 is enforced, and rule 5 came from Claude's questions about gaps in my first version; the answers are mine.

## Who calls whom

```mermaid
flowchart LR
  W["Worker<br/>loop, limits, verdicts"] --> M["Model<br/>Cloudflare Workers AI"]
  W --> C["Connector<br/>my Part I MCP server"]
  C --> N[("Neon<br/>both companies' bills")]
  C --> D[("D1<br/>sign-in: users, companies, tokens")]
```

| Part | May call |
| --- | --- |
| Worker | Model, Connector |
| Model | Nobody. It only answers, and an answer can ask for a tool |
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
