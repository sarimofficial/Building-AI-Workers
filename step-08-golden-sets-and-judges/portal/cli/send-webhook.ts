import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { sign } from "../src/signature.ts";
import { main, settingFrom } from "./settings.ts";

// Plays a supplier's system: signs one message as a real sender would, and sends it.
//
//   npm run webhook:send -- snd_… karachi-foods INV-1001 [--supplier S-101] [--year 2026] [--id msg_1] [--portal https://…]
//
// The sender's ID comes from npm run sender:create in ../connector. The same --id again is a duplicate on purpose. Without
// --portal it goes to the portal on this computer.
const LOCAL = "http://localhost:8789";

await main(async () => {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { supplier: { type: "string" }, year: { type: "string" }, id: { type: "string" }, portal: { type: "string", default: LOCAL } } });
  const [sender, company, invoice] = positionals;
  if (!sender || !company || !invoice) throw new Error("Give the sender, the company and the invoice number: npm run webhook:send -- snd_… karachi-foods INV-1001");
  const portal = new URL(values.portal);
  const isLocal = portal.origin === LOCAL;
  if (!isLocal && portal.protocol !== "https:") throw new Error("A portal that is online has an https address.");
  const secret = settingFrom(isLocal ? ".dev.vars" : ".env.deploy", "WEBHOOK_SIGNING_SECRET", isLocal ? "npm run keys:local" : "npm run deploy:first");
  const body = JSON.stringify({ company, invoice_number: invoice, ...(values.supplier && { supplier_id: values.supplier }), ...(values.year && { year: Number(values.year) }) });
  const id = values.id ?? `msg_${randomUUID()}`;
  // The portal's clock, not this computer's: a clock that is some minutes wrong would make a good signature too old.
  const theirs = Date.parse((await fetch(portal, { method: "HEAD", redirect: "manual" })).headers.get("date") ?? "");
  const headers = await sign(secret, { sender, id, timestamp: Math.floor((theirs || Date.now()) / 1000), body });
  const response = await fetch(new URL("/webhooks/invoice", portal), { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
  console.log(`${id}: ${response.status} ${await response.text()}`);
  if (!response.ok) process.exitCode = 1;
});
