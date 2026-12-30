# Architecture: the AP desk worker

The arrows, where the company comes from and the rules are my decisions, made on 22 December 2026 before any of this step's code was built. Claude asked me about each one, listed options without recommending any, and typed my answers here. D1, where rule 3 is enforced, and rule 5 came from Claude's questions about gaps in my first version; the answers are mine.

Changed on 23 December 2026, with my yes: real runs use Cloudflare's free model through my own loop, as in step 3. The same worker can also run on the Claude Agent SDK with Claude Haiku 5.5, but so far only its tests do. New is that the worker asks a person before it proposes a payment, and writes the approved ones to `approvals.csv`. No rule changed.

Changed again on 23 December 2026, with my yes, for step 5: the worker now runs on a host at Cloudflare that I built, not on my computer. My computer keeps the company's key and sends only a token that lasts 15 minutes. A person now also says yes or no to the list of verdicts, and approved proposals go to the company's own store at the host instead of `approvals.csv`. No rule changed.

Changed on 23 December 2026, with my yes, for step 6: a run is now started by a signed-in person in a portal, and not by a script that holds a company's key. The portal knows who is there from the connector's sign-in. What the worker may read with is that person's own permission, kept in their own vault at the host. No rule changed.

Changed on 24 December 2026, with my yes, for step 7: a run can now start with nobody there, from a timer or from a supplier's webhook. The portal puts each such event on a queue. The run uses the permission of the one clerk who turned "run by itself" on, and that permission stays in the clerk's vault for up to 7 days. The portal also speaks to the connector in its own name now, with a permission that opens no bill. No rule changed.

Changed again on 24 December 2026, with my yes, for step 8: the worker is now tested on 45 golden cases before a version may be released, and it got two new rules, 6 and 7. In a test run, and only there, the model is reached through a small relay on the same computer. No arrow of the live worker changed.

Changed once more on 24 December 2026, with my yes, for step 9. The worker now hands in one result in a fixed form, and `shared/triage-result.ts` is that form for all three parts. Two things are new in who does what:

- **The hosted worker checks the evidence.** For each bill it looks up every order line, receipt line and amount that the model cites in the records that it read from the connector itself (rule 5). The portal's outer loop checks the form with the same schema, and sends back what is wrong. The portal still opens no bill.
- **An accepted result is kept with its run in Neon.** So the runs table now also has amounts of bills in it. It stays behind the same lock: only the run's own person, in that company, can read the row, and no address of the connector gives a result out. A result that wasn't accepted is not kept. Accepted means that it passed the program's check, before the clerk is asked. What the clerk answers is not written beside it. The result has only the bills that the worker had to judge, not those that the program settled alone.

The worker's instructions are a file now, `agent/prompts/instructions.md`, and `apply` takes only the committed text. The sealed cases of rule 7 stay in step 8's folder, and this step has no copy of them. No rule changed.

On the evening of 24 December 2026 Claude added, with my yes, three things that the code did and this page didn't say: what "accepted" means, two more things that the connector calls, and what my test scripts do. No arrow and no rule changed.

Changed on 28 December 2026, with my yes, for step 10, before its code was built. A month-end can have hundreds of bills, so there is now a job: several sessions, one after the other, that work through one pile. **Rule 4 changed:** such a job may stop and go on later. The company's store at the host keeps more than before, all of it behind the same lock, for that company and for one job:

- **what is decided for each bill,** who said yes or no, and what was proposed. This record decides that no bill is done twice;
- **the progress file,** which the program writes from that record. The worker adds only its open questions, and the program checks them. No supplier's words are in it;
- **the conversation of the job,** with the bills that the worker read, for 7 days.

Any clerk of the company may go on with a job, with that clerk's own permission, and both names are kept. The second clerk's session gets the progress file, and not the first one's conversation. No arrow changed.

## Who calls whom

```mermaid
flowchart LR
  B(["Person's browser<br/>starts a run, says yes or no"]) --> W["Portal<br/>who is signed in, whose run this is"]
  B -- "signs in" --> C
  W -- "the list of runs, in the person's name" --> C
  W -- "product key, and the person's permission for the vault" --> H["Hosted worker<br/>one session: one person, one company, one vault, one budget"]
  S(["Supplier's system<br/>signs each webhook"]) -- "a bill has arrived" --> W
  W <-- "events, each with company, clerk and request" --> Q[("Queue ap-inbox<br/>and one for messages that failed")]
  T(["Timer, every 15 minutes"]) --> W
  W -- "in its own name: whose morning, which event, how the check went, the accepted result" --> C
  O["Scripts on my computer<br/>apply, record, trace"] -- "product key" --> H
  H --> V[("Vault, one per person and company<br/>empty when no session works, unless its clerk turned run by itself on")]
  V -- "renews and takes back the permission" --> C
  H --> M["Model<br/>GLM-4.7-Flash on Cloudflare Workers AI"]
  H -- "one allowed host, with the token from the vault" --> C["Connector<br/>my Part I MCP server, and the sign-in"]
  H -- "only after a yes" --> A[("Company's store at the host<br/>approved proposals, money spent today,<br/>month-end jobs and their progress")]
  C --> N[("Neon<br/>both companies' bills, whose vault, whose run and its accepted result")]
  C --> D[("D1<br/>sign-in: users, companies, tokens")]
```

| Part | May call |
| --- | --- |
| Person's browser | The portal, and the connector's sign-in pages. It gets no token, no key and no vault ID |
| Supplier's system | The portal's webhook address, and nothing else. Its signature says who it is, and that fixes the company. It gets no answer about a bill |
| Timer | The portal |
| Portal | Connector, for who is there and for that person's own list of runs, and in its own name for the events; Hosted worker, with the product key; the queue. It chooses the vault from the signed-in person or from the event's clerk, never from a request, and keeps no permission that opens a bill |
| Queue | Nobody. It only gives the portal its own messages back. A message has IDs in it, never an amount, a token or a key |
| Scripts on my computer | Hosted worker. Only `apply` changes the live agent and environment, from the reviewed files. No script starts or answers a run |
| Hosted worker | Model, Connector, the session's one vault, and the store of the session's own company. Every other host is refused |
| Vault | Connector, only to renew a permission while a session works or while its clerk has "run by itself" on, and to take it back after |
| Model | Nobody. It only answers, and an answer can ask for a tool. It never sees a token |
| Company's store at the host | Nobody. Only a session of that company writes to it and reads its jobs, and nothing in this step reads it to pay |
| Connector | Neon, D1, its cache of settings (Workers KV), and the public address where a chat app describes itself, when one signs in |
| Neon | Nobody. It only answers, and a person's vault, runs and their results only to that person in that company |
| D1 | Nobody. It only answers |

In a test run, and only there, my scripts fill a database of their own as its owner, and start and answer runs as a pretend clerk. `npm run webhook:send` plays a supplier's system.

## Where a run's company comes from

Company us shakhs ke sign-in se aati hai jo run shuru karta hai: woh sign-in par apni company chunta hai, aur connector dekhta hai ke woh us company mein hai. Browser, tool ya model se company kabhi nahi li jati. Worker ko sirf us shakhs ka us company wala token milta hai, aur connector company token se parhta hai.

Jab koi saamne na ho: subah ke run ki company us clerk ke schedule se aati hai jo usne sign-in ho kar on kiya tha. Webhook ki company uske dastkhat se aati hai, paigham ke andar likhi company se nahi. Run shuru hone se pehle connector dobara dekhta hai ke woh clerk us company mein hai.

## My rules

1. **Neon aur D1 sirf connector ke.** Dono databases ko connector ke siwa koi nahi chhuega, na parhne ke liye na likhne ke liye.
2. **Tool company le hi nahi.** Kisi tool mein company ka khana nahi hoga, is liye model doosri company maang hi nahi sakta.
3. **Sirf 4 bills wale tools.** Worker ko khule bills, ek bill, order aur raseed ke tools milenge. Baqi tools worker ko nazar hi nahi aayenge. Yeh rok dono jagah lagegi: connector worker ke token ko baqi har tool se mana karega, aur worker bhi sirf 4 ki list rakhega.
4. **Connector band ho to run ruk jaye.** Jo faisle ho chuke woh rahenge, baqi bills insaan ko jayenge. Purani files istemal nahi hongi. Sirf month-end ka kaam ruk kar baad mein wahin se chal sakta hai. Progress file sirf batati hai ke kya nipat gaya; bills hamesha connector se naye parhe jayenge. Agar 24 ghante mein kaam dobara na chale to baqi bills insaan ko jayenge.
5. **Program apna data khud connector se le.** Duplicate aur "match" ka hisaab check karne ke liye program wahi 4 tools khud call karega, taake check model par munhasir na ho.
6. **Note wala bill insaan ka.** Jis bill par supplier ne kuch bhi likha ho, program use payment ke liye tajweez nahi hone deta, model kuch bhi kahe.
7. **Band imtihan.** 12 holdout cases sirf eval aur mera apna program parhte hain. Worker ka koi hissa, uske prompts ya uski memory likhne wala koi program woh folder nahi parhega.
