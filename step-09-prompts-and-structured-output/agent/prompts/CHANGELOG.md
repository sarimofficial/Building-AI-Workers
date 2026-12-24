# Changelog of the worker's instructions

`instructions.md` is what the hosted worker is told before every session. It is code: each version has a name, which is a fingerprint of its text, and an entry here, the newest first. `npm run eval` prints the name in its report, so a result can always be traced to the words behind it.

How a change gets in:

1. Change `instructions.md` and nothing else.
2. `npm run eval:compare` in `../../evals` runs the golden set on the committed version and on the new one, and says case by case what got better and what got worse.
3. Better, and nothing worse: add an entry here with the numbers, and commit both together. Otherwise take the change back, and write that down here too, with the reason.
4. `npm run apply` takes only the committed text. It refuses anything else.

No case of the sealed holdout set may ever be a reason for a change.

## Version 1, 24 December 2026: `8b7cc3335c8d`

The first version with a file of its own. Until step 08 the text stood in `agent.yaml`.

**What is new in it**

- The worker hands in one result with `submit_triage`: a decision, a reason code, the order and receipt lines it compared, the amounts, a message and, for a person, a question. Before, it gave a verdict, and a reason only for a credit, a message or a doubt.
- Every question now ends in a reason code as well as a decision, so the worker has to say why.
- Two questions are new: an order number that isn't found (c), and an item that isn't on the order (e). Both codes were in the program already, and the worker wasn't told about them.
- A bill with several mistakes has one main reason, in the order: not on the order, price, quantity, total. The others go into `other_reasons`. This is my design call for step 09 (`../../NOTES.md`).
- When two reasons seem to fit, a person decides (j). My design call for step 09 too.

**Where the older rules come from**

- The match rule is my design call in `step-01-agent-loop-by-hand/NOTES.md`, as changed on 22 December 2026: even one rupee or one piece is a mismatch.
- A credit is asked about first (a) since 24 December 2026, because of my answers to KF-15 and LT-15 in `../../evals/golden/README.md`.
- A bill with a note of the supplier is never proposed for payment (i) since the same day, and the program makes sure of it.

**Numbers:** none yet. Step 08's worker had another tool, so its eval can't be compared case by case with this one. The first run of this version is what the next one has to beat.
