# Step 07 notes

Live connector `/mcp` URL: not online yet
Hosted worker: not online yet
Portal: not online yet
Resources: none yet
Agent id: none yet · Environment id: none yet
Model: GLM-4.7-Flash on Cloudflare Workers AI · Route: zero-cost
Hours: in class 0 · at home not counted yet · total not counted yet

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| What makes two events the same, 1 (design call), 24 Dec 2026: **the hash of the bill.** The connector reads the real bill, and its number, lines and amounts give the hash. The same hash again is a duplicate, whatever its ID | The sender's event ID; the hash of the bill; either one seen before is enough; both must be the same | Me | Koi bill na chhoote: ek bill reh jana, do dafa check hone se bura hai | Asli bill chhoot jaye: koi nayi, asli khabar ghalti se duplicate samajh li jaye |
| 2: where a seen event is remembered (design call), 24 Dec 2026: **in Neon, through the connector** | Neon; a store of the portal's own (a Durable Object); Cloudflare KV | Me | The same as above | The same as above |
| 3: for how long (design call), 24 Dec 2026: **30 days** | 24 hours; 30 days; for good | Me | The same as above | The same as above |
| 4: how many feedback rounds the outer loop gives before the run is failed and goes to a person (design call), 24 Dec 2026: **2** | 1; 2; 3 | Me | The same as above | The same as above |
| **Changed from step 6,** 24 Dec 2026: whose permission a run uses when nobody is there: **a clerk's own.** The clerk turns "run by itself" on in the portal, and from then on their permission stays in their vault, also between runs | A clerk's own permission; the company's own service identity from step 3, with no person behind the run | Me | In step 6 I wrote that a permission lives only while its run is open, and that "raat ko khud chalna" would change that. This is that case. Runs that a person starts keep step 6's rule | Not asked yet |
| How long that permission lasts before the clerk has to turn it on again, 24 Dec 2026: **7 days** | 7 days; 30 days; until the clerk turns it off | Me | Not asked yet | Not asked yet |

The four rows marked "design call" were made on 24 December 2026, before any of this step's code was built. Claude had only copied step 6's code and changed its names. The choices are mine. Claude asked about each one and gave the options and what each costs, without recommending any. I picked the reason and "what would change it" from short lists that Claude wrote, so the choice is mine but the wording is mostly Claude's.
