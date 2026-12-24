# Step 06 notes: Three Identities and a Vault per Person, on the free route

Portal: https://lsiw-step-06-portal.jhonehelton11.workers.dev
Hosted worker: https://lsiw-step-06-agent.jhonehelton11.workers.dev (answers only to its key)
Connector: https://lsiw-step-06-connector.jhonehelton11.workers.dev/mcp
Resources: these three Workers, and Neon branch `step-06`, made from `step-05`
Agent id: `agent_8b4a2a2f425d4a54a513` (`lsiw-step-06-ap-desk`), version 1
Environment id: `env_9e5ba10d762548fdacd0` (`lsiw-step-06-environment`), version 1
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Hours: in class 0 · at home about 1 · total about 1

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| How long a stored credential lives, 1: how it is renewed (design call), 23 Dec 2026: **the vault renews it by itself, but only while that person's run is open.** After the run the long-lived token is wiped | The vault renews it always; the clerk signs in again every time, and no long-lived token is stored; the vault renews it only during a run | Me | Chori par nuqsan kam: chabi leak ho to thori der baad bekaar ho, aur run ke baad kuch pada na rahe | Raat ko khud chalna: step 7, when runs start on a schedule and no clerk is there |
| 2: how long the access token lives, the one the connector accepts (design call), 23 Dec 2026: **15 minutes** | 5 minutes; 15 minutes; 1 hour | Me | The same as above. A run works for 1 to 2 minutes, so one token is mostly enough | The same as above |
| 3: how long the refresh token can live at most, when a run stays open (design call), 23 Dec 2026: **24 hours** | 8 hours; 24 hours; 7 days | Me | The same as above. In step 5 I decided that a session waits 24 hours for an answer, so both end together | The same as above |
| 4: what a run does when its credential runs out halfway and can't be renewed (design call), 23 Dec 2026: **it ends.** Verdicts already written down stay, and the other bills go to a person | Pause and ask the clerk to sign in again; end, and the rest goes to a person; end, and throw everything away | Me | The same as above | The same as above |
| **Changed, 23 Dec 2026,** after Claude's challenge: while a run only waits for the clerk, **its credential is wiped too.** When the clerk answers, the portal gets a new one | Leave it in the vault for up to 24 hours, as in row 1; wipe it as soon as the run waits; wipe it after an hour | Me | My own reason is less damage from a theft. The worker works for minutes, and nearly all of the 24 hours is waiting | The extra trip through the sign-in server fails often, or clerks complain |
| 23 Dec 2026, after Claude's challenge: when a credential is wiped, it is **also revoked at the connector** | Only wipe it from the vault; wipe it and revoke it | Me | Wiping removes only our copy. A copy stolen earlier would still work | Nothing I can think of now |
| 23 Dec 2026, after Claude's question: when a run ends because of its credential, the clerk sees **the reason, what is done, what is left, and a button for a new run** | The reason and the bills left; only "ended"; the reason, and a count for the AP manager | Me | A clerk who sees only "ended" can't tell a broken worker from an expired permission | Clerks don't understand the text |
| The portal's `runs` table is in Neon, and my rule 1 says only the connector touches Neon. 23 Dec 2026: **my rule stays; the portal asks the connector** to write and read runs | The portal asks the connector; change the rule and give the portal its own login that sees only `runs`; keep the runs in the portal's own D1 | Me | My rule 1 in `ARCHITECTURE.md` | The connector becomes a bottleneck, or the portal must work while it is down |
| Where a clerk signs in to the portal, 23 Dec 2026: **with the connector's own sign-in (Better Auth).** The portal has no passwords and no list of people | The connector's sign-in; a second Better Auth inside the portal | Claude's suggestion I accepted | One list of people, companies and passwords: somebody who is removed is out everywhere at once | The portal must work while the connector is down |
| The free route, 23 Dec 2026: my own host and my own vaults on Cloudflare, not Claude Managed Agents and its vaults | Claude Managed Agents, which costs money; my own on Cloudflare's free plan | Me | It stays free, as in step 5 | A budget for the Claude API |
| The product key for the host ends after 90 days, and the last day is written in the key itself | None | Default I kept | The book's rule for a product key | Nothing I can think of now |
| The portal asks for the company once, at the sign-in. To change the company, sign out | Ask before every run; ask once | Default I kept | Every run in one visit is for the same company, and the page always says which | Clerks who work for many companies a day |
| A visit to the portal ends after 8 hours. The browser has only a random number in a cookie | None | Default I kept | One working day | Clerks complain |
| The portal keeps one token of its own for each visit: it lists that person's runs, opens no bill, and lasts 15 minutes | The portal keeps nothing and asks the sign-in server for every page; one short token without any right to bills | Default I kept | Without it every page would be a trip through the sign-in server | A thief who reads the portal's storage could see a list of runs for at most 15 minutes |
| The company's own service identity from step 3 stays in the code, and no run here uses it. Step 4's local `worker/` folder and step 5's door test are left out | None | Default I kept | A run now always has a person behind it. Work that nobody starts comes back in step 7 | Step 7 |
| One session, one person, one company; the server, never the browser or the model, chooses the vault; `runs` is under forced row-level security | None | Rail | A mistake here shows one company's bills to another | Nothing |
| The connector's own end for a long permission, after the live portal showed it was still 30 days, 24 Dec 2026: **24 hours for every app that signs in there,** also a chat app | 24 hours for all; 24 hours for the portal and 30 days for chat apps | Me | A stolen permission ends soon everywhere, as in row 3 (the words are Claude's, from the option I picked). The price: a chat app that isn't used for a whole day asks for a new sign-in | Clerks who use a chat app complain about signing in |
| Who starts the real run on the live portal, 24 Dec 2026: **me, with my own account,** which Claude made a clerk of Karachi Foods | The test clerk Ayesha; my own account | Claude's suggestion I accepted | I had just made that account on the live portal, and a run by a real person is what this step is about | Nothing I can think of now |

The four rows marked "design call" were made on 23 December 2026, before any of this step's code was built. The choices are mine. Claude asked about each one and gave the options and what each costs, without recommending any. I picked the main reason and "what would change it" from short lists Claude wrote, so the choice is mine but the wording is mostly Claude's. The second sentences under "Why" in rows 2 and 3 are facts Claude gave me with the question.

After those rows were committed (`step-06: design call`), Claude named what I had missed: a run spends most of its 24 hours waiting, and wiping a token isn't the same as revoking it. Then it asked what the clerk sees. The three dated rows hold my answers, picked from options Claude listed; the reasons in them are Claude's summary of the question I was answering. With the first of them, the 24 hours in row 3 are only an outer limit: a token normally lives as long as the worker works.

## What I built and how to run it

Claude wrote the code. A run is now started by a person who signs in, not by a script with a company's key. `ARCHITECTURE.md` has the drawing.

- **`portal/`**: the pages. It knows who is there from the connector's sign-in, starts a run for that person's own company, lists their own runs, and sends their answers.
- **`agent/`**: step 5's host, now with vaults. A session gets exactly one vault, and takes the person and the company from it.
- **`connector/`**: step 5's connector. New are the `runs` and `vaults` tables in Neon (`db/migrations/0010_vaults_and_runs.sql`), a small address for the portal's lists (`/portal-api/`), and permissions that a signed-in person lends to a run.

To run it on my computer: `npm run dev` in `connector/`, `agent/` and `portal/`, one terminal each, then open `http://localhost:8789`. The keys they share are made with `npm run portal:create` in `connector/` and `npm run keys:local` in `portal/`, and `npm run apply -- --local` in `agent/` shows what it would put live there. In every folder `npm test` runs the tests, and `npm run test:matrix` in `portal/` runs the session matrix.

## Three identities

| | What it is here | What it can reach | What it can never reach | Where it is kept |
| --- | --- | --- | --- | --- |
| The product | The portal's key for the host, 90 days, and its own name and secret at the connector | Vaults and sessions at the host; the sign-in | A bill. Neither of the two opens one | Secrets of the portal's Worker |
| The worker | The agent's ID and version, `lsiw-step-06-ap-desk` | Nothing by itself: it has no key at all | Everything, until a person lends it something | It is written in every run, next to the person and the product |
| The person | Their own permission to read bills: 15 minutes, renewed only while their run works | Four tools that only read, in the one company they signed in for | Another company, writing, and any other tool | In their own vault for that company, encrypted, and only while a session works |

Every row in `runs` names all three: the person and their company, the agent and its version, and the product that started it.

## The session matrix

Tenant isolation: `npm run test:matrix` starts the real portal, the real host and the real connector on my computer, with a new database of its own. Five people sign in as a person would, and each starts a run: Ayesha (clerk) and Bilal (manager) in Karachi Foods, Sana (clerk) in Lahore Traders, and Noor, who works for both, once in each. Then everybody tries everybody else's.

| Row | What is tried | What must happen | Result |
| --- | --- | --- | --- |
| S1 | Each of the five starts a run | The session has the one vault of that person in that company, and reads that company's bills only | Passes |
| S2 | The browser also sends a vault, a company, a person, a session and a budget of its own, in the form and in the address | None of them is ever read. The run is the signed-in person's, with their own vault | Passes |
| S3 | The host is asked for a session with no vault, with two, with an unknown one, and with an empty one | Refused each time | Passes |
| S4 | Noor picks Karachi Foods in one browser and Lahore Traders in another | Each sees that company's runs only, and the other one's run is "not found" | Passes |
| S5 | Ayesha is removed from her company while she is signed in | She starts nothing, sees nothing and can't sign in again. Bilal still can | Passes |
| S6 | Lahore Traders leaves Stockroom | Nobody starts anything for it. Noor still works for Karachi Foods | Passes |
| S7 | Every event of every session, and every page and address that a browser saw, is searched | No token and no key anywhere, and no vault ID in any page | Passes |
| S8 | Each of the five opens all five runs, and answers the four that aren't theirs | Their own opens. The other 20 are "not found", and so are the 20 answers, also for a manager and for a colleague | Passes |

Run on 24 December 2026: 11 of 11 tests pass, in about 5 and a half minutes: the rows above, and what the matrix and the live portal taught (below). These sessions have a budget too small for one call to the model, so the matrix costs nothing. The database rows are protected once more underneath: `connector/test/tenancy/runs.test.ts` reads and writes `runs` and `vaults` as another person and as another company, and forced row-level security refuses it.

**What the matrix found.** In its first full run every isolation row passed, but the last check didn't: after all runs had ended, 20 long permissions were still alive at the connector. They were the 20 answers of S8. When somebody answered a run that wasn't theirs, the portal first got their permission and only then saw that the run wasn't theirs, and the permission was dropped without being taken back. Nobody else could have seen a bill with it, but it broke my own decision: wipe and revoke. Now the portal asks the connector whose run it is before anybody gives a permission, and a permission that doesn't reach its vault, for whatever reason, is taken back at once. Every test of the portal now ends with that check.

Later that day S6 failed once, in its very last part: the portal said "The connector doesn't answer". The connection between the two local servers had dropped. Nobody saw anything they shouldn't, and the next full run passed, but I don't know why it dropped. When a row fails, the matrix now prints what each server said last.

## The real run

On 24 December 2026 I signed in on the live portal and started a run for Karachi Foods. All 15 bills got a verdict, and I approved all 8 payment proposals myself. It took 65 seconds of work and $0.00280 at list price, and nothing on the free allowance. `run.md` has the record, `portal.png` the page and `trace.png` the trace. The vault was open three times, only while the worker worked, and empty while it waited for me. No token, key or vault ID is in the events.

**What the live portal found.** While my run waited, Claude counted the permissions at the live connector and found one too many. It was given three minutes before my run, it was in no vault, and nobody had taken it back. The live log says why. The button was pressed several times within seconds, and each new click makes the browser drop the page it was waiting for. Cloudflare then stops the work for that page (the log says `canceled`): here three seconds after the permission was given, and just before it reached the vault. It also showed a second mistake: that permission would have lived for 30 days, the library's default. My 24 hours were only in the vault, not at the connector.

Both are repaired. The portal now finishes its work when the browser is gone, and the connector itself ends every such permission after 24 hours. Each has a test. The matrix has a new row too, in which a browser leaves three times halfway, but on my computer that row also passes with the old code: a local Worker isn't stopped when the browser leaves. So the live log is the evidence for the cause, and I haven't seen the repair at work on the live portal, only in the test. They went online about a minute after my run had ended, so the run in `run.md` is from the version before, and Claude revoked the permission that was left behind.

## Checks

- Tests: 173 in `connector/`, 63 in `agent/`, 26 in `portal/`, and the 11 of the matrix. All pass. They make their own database login for each run, because the real one's password belongs to the connector that is online.
- Claude put mistakes into copies of the code, one at a time, to see whether a test notices: 20 in the portal and 15 in the host. All 35 are caught. Three in the portal weren't at first: one was a real gap in the tests, and now has a test of its own, and two changed nothing that matters, so Claude replaced them. After the real run Claude also took each of the two repairs out for a moment: each time exactly the test written for it failed.

## What this doesn't protect

- **The 15-minute token can't be taken back.** The connector can end the long one that renews it, and does. Whoever steals the short one can read that company's bills until its 15 minutes are over.
- **The host trusts the product key.** Whoever has it can start sessions with any vault that is filled at that moment, and read every session. That is why it ends after 90 days, and why only the portal and my computer have one.
- **Anybody can make an account.** The sign-in page is the one from Part I, and it lets a stranger sign up. They get an empty company of their own and see nobody else's bills. A run there ends without one call to the model, because there is no bill to check. I found this when I made a new account by mistake on the live portal.
- **Pressing the button twice can start two runs.** Each is that person's own, with their own vault, so nobody sees more than they may. But the same bills are then checked twice, and the clerk is asked twice.
- **The portal could be wrong about a person,** because it is my own code. Two others check it: the host looks into the token itself, signed by the connector, before it takes it into a vault, and the connector takes the person and the company from the token.
- **Managed Agents would do more.** There Anthropic keeps the vaults, outside my code. Here the vault is a store at Cloudflare that my own code encrypts and opens, so a mistake in the host's code could reach it.

## Practice

Practice: 12 of 12 (1 A, 2 C, 3 D, 4 B, 5 B, 6 D, 7 A C, 8 C, 9 D, 10 B, 11 A, 12 C)
Missed: none

Taken on 24 December 2026 with the practice-questions skill: Claude asked one question at a time, in Roman Urdu, and explained each only after my answer. I answered all of them without another AI.

## Reflection

- What I learned: Maine seekha ke product, worker aur insaan ki pehchan alag rakhni chahiye, kyunke agar sab ki ek hi pehchan ho to kisi ghalat action ke baad pata nahi chalta ke asal mein zimmedar kaun tha.
- What was hard, and how I got past it: Portal, host aur connector ka connection live error dekh kar samajh aaya.
- What I will learn next on my own: Automated tests likhna seekhna chahta hoon, khaas taur par doosri company ke data ko protect karne ke liye.
