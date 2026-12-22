# Step 03 notes: The Connector as the Worker's Hands

Resources: none yet
Model: `@cf/zai-org/glm-4.7-flash` on Cloudflare Workers AI (free)
Route: On my own
Hours: in class 0 · at home ___ · total ___

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| How the tables record a supplier's credit (design call): a separate credits table, where each credit names the invoice it belongs to | A negative invoice; a row in its own table; a line inside the invoice it reduces | Me | Asal bill na badle. Warna hisaab nahi milega: hamare paas 220,800, supplier ke paas 240,000, aur hum dikha nahi sakenge ke farq kahan se aaya. | Company ka accounting software credit ko minus wale bill ke taur par hi leta ho. |
| How the tables record a short shipment (design call): on the goods receipt, which holds both what arrived and what was short | Only the quantity received, on the receipt; received quantity on the purchase order line; received and short quantities on the receipt | Me | Har delivery ka alag record rahe. Warna supplier kahe ke maal poora bheja tha, to tareekh aur ginti dikhane ko kuch nahi hoga. | Kami zyada tar agli delivery mein poori ho jati ho. |
| How the tables handle a duplicate invoice (design call): the database refuses the same invoice number from the same supplier, and the worker catches the same goods under a new number | A unique key on supplier, order and amount; save both and leave it to the worker; a unique key on supplier and invoice number, with the worker catching the rest | Me | Sahi bill na ruke. Shak wale bill par faisla insaan ko karna chahiye, machine ko nahi. | Koi supplier har saal bill number dobara 1 se shuru karta ho, aur database sahi bill rok de. |

Made on 22 December 2026, before any of this step's tables or tools were built. The three choices are mine. Claude asked about each one with the bills from step 1's data and listed the options without recommending any. I also picked the reasons and "what would change it" from short lists Claude wrote, so the choice is mine but the wording is mostly Claude's.
