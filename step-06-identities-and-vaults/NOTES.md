# Step 06 notes: Three Identities and a Vault per Person, on the free route

Route: On my own

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| How long a stored credential lives, 1: how it is renewed (design call), 23 Dec 2026: **the vault renews it by itself, but only while that person's run is open.** After the run the long-lived token is wiped | The vault renews it always; the clerk signs in again every time, and no long-lived token is stored; the vault renews it only during a run | Me | Chori par nuqsan kam: chabi leak ho to thori der baad bekaar ho, aur run ke baad kuch pada na rahe | Raat ko khud chalna: step 7, when runs start on a schedule and no clerk is there |
| 2: how long the access token lives, the one the connector accepts (design call), 23 Dec 2026: **15 minutes** | 5 minutes; 15 minutes; 1 hour | Me | The same as above. A run works for 1 to 2 minutes, so one token is mostly enough | The same as above |
| 3: how long the refresh token can live at most, when a run stays open (design call), 23 Dec 2026: **24 hours** | 8 hours; 24 hours; 7 days | Me | The same as above. In step 5 I decided that a session waits 24 hours for an answer, so both end together | The same as above |
| 4: what a run does when its credential runs out halfway and can't be renewed (design call), 23 Dec 2026: **it ends.** Verdicts already written down stay, and the other bills go to a person | Pause and ask the clerk to sign in again; end, and the rest goes to a person; end, and throw everything away | Me | The same as above | The same as above |
| The portal's `runs` table is in Neon, and my rule 1 says only the connector touches Neon. 23 Dec 2026: **my rule stays; the portal asks the connector** to write and read runs | The portal asks the connector; change the rule and give the portal its own login that sees only `runs`; keep the runs in the portal's own D1 | Me | My rule 1 in `ARCHITECTURE.md` | The connector becomes a bottleneck, or the portal must work while it is down |
| One session, one person, one company; the server, never the browser or the model, chooses the vault; `runs` is under forced row-level security | None | Rail | A mistake here shows one company's bills to another | Nothing |

The four rows marked "design call" were made on 23 December 2026, before any of this step's code was built. The choices are mine. Claude asked about each one and gave the options and what each costs, without recommending any. I picked the main reason and "what would change it" from short lists Claude wrote, so the choice is mine but the wording is mostly Claude's. The second sentences under "Why" in rows 2 and 3 are facts Claude gave me with the question.
