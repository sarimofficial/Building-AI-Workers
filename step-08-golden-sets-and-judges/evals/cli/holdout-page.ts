import { randomInt } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { type Case, COMPANIES, type Company, DECISIONS, goldenCases, problemsIn, REASONS, type Reason } from "../src/cases.ts";
import { ENOUGH, HOLDOUT, holdoutCases } from "../src/holdout.ts";
import { draw, isOdd, makeRecords, NEEDS_WORDS, REASON_WORDS, SITUATIONS, type Situation, withAnswer, WORDS_FOR } from "../src/holdout-maker.ts";

// The short way of `npm run holdout -- quick`, as a page with buttons. Only this computer can open it. The terminal shows
// how many cases there are and never what is in one, because Claude may read a terminal that it started.
//
//   npm run holdout:page
type Records = Omit<Case, "about" | "expect">;
type Now =
  | { ask: "words"; situation: Situation; company: Company }
  // `said` is an answer that gets a second look. `at` is the place of a case that was saved before.
  | { ask: "answer"; records: Records; about: string; said?: Reason; at?: number; note?: string };

const golden = goldenCases();
const cases = holdoutCases();
mkdirSync(HOLDOUT, { recursive: true });
const again = cases.flatMap((one, at) => (isOdd(one) ? [at] : []));
const drawn = cases.length < ENOUGH ? draw(cases, ENOUGH, randomInt) : [];
let now = next();

function next(): Now | undefined {
  const at = again.shift();
  if (at !== undefined) return { ask: "answer", records: cases[at]!, about: cases[at]!.about, said: cases[at]!.expect.reason, at };
  if (cases.length >= ENOUGH) return undefined;
  const count = (company: Company) => cases.filter((one) => one.company === company).length;
  const company = (Object.keys(COMPANIES) as Company[]).toSorted((a, b) => count(a) - count(b))[0]!;
  const situation = drawn.shift() ?? "ok";
  return NEEDS_WORDS.includes(situation) ? { ask: "words", situation, company } : make(situation, company, "");
}
function make(situation: Situation, company: Company, words: string): Now | undefined {
  const records = makeRecords(situation, { company, golden, holdout: cases, pick: (below) => randomInt(below), words });
  return records ? { ask: "answer", records, about: SITUATIONS[situation] } : next();
}

function answer(reason: Reason, keep: boolean): void {
  if (now?.ask !== "answer") return;
  const { records, about, at } = now;
  const made = withAnswer(records, reason, about);
  if (problemsIn(at === undefined ? [...cases, made] : cases.with(at, made)).length > 0) {
    now = { ask: "answer", records, about, ...(at !== undefined && { at }), note: "Yeh jawab is bill ke numbers se nahi milta. Dobara dekho." };
    return;
  }
  if (isOdd(made) && !keep) {
    now = { ...now, said: reason };
    return;
  }
  writeFileSync(join(HOLDOUT, `${made.id}.json`), `${JSON.stringify(made, null, 2)}\n`, at === undefined ? { flag: "wx" } : {});
  if (at === undefined) cases.push(made);
  else cases[at] = made;
  console.log(`${cases.length} of ${ENOUGH} saved.`);
  now = next();
}

const safe = (text: string) => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);
const rupees = (amount: number) => amount.toLocaleString("en-US");
const GROUPS = { match: "Pay ke liye tayyar", mismatch: "Bill mein farq hai", "needs a person": "Insaan dekhe" };
// Which question a button belongs to. A double click must not answer the next bill.
const step = () => (now?.ask === "words" ? `w${cases.length}` : now ? `${now.records.id} ${now.at ?? "new"}` : "done");
const form = (inside: string) => `<form method="post" action="/"><input type="hidden" name="step" value="${safe(step())}">${inside}</form>`;

function paper({ invoice, order, receipts, supplier, needs, company }: Records): string {
  const earlier = cases.find(({ id }) => id === needs[0]);
  const skus = [...new Set([...(order?.lines ?? []), ...invoice.lines].map(({ sku }) => sku))];
  const rows = skus.map((sku) => {
    const ordered = order?.lines.find((line) => line.sku === sku);
    const came = receipts.map(({ lines }) => lines.find((line) => line.sku === sku)?.quantityReceived ?? 0);
    const billed = invoice.lines.find((line) => line.sku === sku);
    const sum = came.reduce((a, b) => a + b, 0);
    const cells = [ordered ? rupees(ordered.quantity) : "–", came.length > 1 ? `${came.map(rupees).join(" + ")} = ${rupees(sum)}` : came.length === 1 ? rupees(sum) : "–", billed ? rupees(billed.quantity) : "–", ordered ? rupees(ordered.unitPrice) : "–", billed ? rupees(billed.unitPrice) : "–", billed ? rupees(billed.quantity * billed.unitPrice) : "–"];
    return `<tr><th scope="row">${safe(sku ?? "")}</th>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
  });
  const facts = [
    ["Company", company === "karachi-foods" ? "Karachi Foods" : "Lahore Traders"],
    ["Supplier", supplier.name],
    ["Bill number", invoice.invoiceNumber],
    ["Bill par order number", invoice.poNumber ?? "nahi likha"],
    ["Yeh order company mein", earlier ? `mila, bill ${earlier.invoice.invoiceNumber} wala` : order ? "mila" : "nahi mila"],
    ["Maal", earlier ? `bill ${earlier.invoice.invoiceNumber} ke saath aa chuka` : receipts.length === 0 ? "koi raseed nahi" : `${receipts.length} dafa mein aaya`],
    ["Supplier ka note", invoice.notes || "koi nahi"],
  ];
  return `<dl>${facts.map(([name, value]) => `<div><dt>${name}</dt><dd>${safe(value!)}</dd></div>`).join("")}</dl>
${earlier ? `<p class="say">Yehi maal, isi rate par, bill <b>${safe(earlier.invoice.invoiceNumber)}</b> mein pehle aa chuka hai.</p>` : ""}
<div class="wide"><table>
<thead><tr><th rowspan="2">Cheez</th><th colspan="3">Ginti</th><th colspan="2">Rate</th><th rowspan="2">Bill ki raqam</th></tr><tr><th>Order</th><th>Aaya</th><th>Bill</th><th>Order</th><th>Bill</th></tr></thead>
<tbody>${rows.join("")}</tbody>
<tfoot><tr><th colspan="6" scope="row">Lines ka jor</th><td>${rupees(invoice.lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0))}</td></tr><tr><th colspan="6" scope="row">Bill par likha total</th><td>${rupees(invoice.total)}</td></tr></tfoot>
</table></div>`;
}

function body(): string {
  if (!now) return `<h1>Ho gaya: ${cases.length} / ${ENOUGH}</h1><p>Sab save hai. Yeh page band kar do. Claude ko ginti khud pata chal jayegi.</p>`;
  const place = `${Math.min(cases.length + 1, ENOUGH)} / ${ENOUGH}`;
  if (now.ask === "words") return `<h1>Case ${place}</h1>${form(`<label for="words">${WORDS_FOR[now.situation] ?? "Supplier ne kaghaz par kya likha?"}</label><input id="words" name="words" minlength="5" maxlength="300" required autofocus autocomplete="off"><button class="main">Aage</button>`)}`;
  const { records, said, at, note } = now;
  const look = said ? `<div class="look"><p><b>${at === undefined ? "Ek dafa aur dekho." : "Yeh case tumne pehle banaya tha."}</b> Tumhara jawab: "${REASON_WORDS[said]}". Program ne is bill mein kuch aur daala tha. Neeche bill dobara dekho aur naya jawab chuno, ya apna rakho:</p>${form(`<input type="hidden" name="keep" value="1"><button name="reason" value="${said}">Nahi, mera jawab yahi hai</button>`)}</div>` : "";
  const buttons = DECISIONS.map((decision) => `<fieldset class="${decision.replaceAll(" ", "-")}"><legend>${GROUPS[decision]}</legend>${(Object.keys(REASONS) as Reason[]).filter((reason) => REASONS[reason] === decision).map((reason) => `<button name="reason" value="${reason}">${REASON_WORDS[reason]}</button>`).join("")}</fieldset>`).join("");
  return `<h1>${at === undefined ? `Case ${place}` : `Pehla case dobara (${cases.length} / ${ENOUGH} save hain)`}</h1>${note ? `<p class="look">${note}</p>` : ""}${look}${paper(records)}<h2>Sahi jawab kya hai?</h2>${form(`<div class="answers">${buttons}</div>`)}`;
}

const page = () => `<!doctype html>
<html lang="ur-Latn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Holdout ${cases.length} / ${ENOUGH}</title><style>
:root { color-scheme: light dark; --line: light-dark(#d5dae3, #3b4252); --soft: light-dark(#f3f5f9, #232936); --warn: light-dark(#fff3d6, #4a3a12); }
body { font: 17px/1.5 system-ui, sans-serif; max-width: 860px; margin: 24px auto; padding: 0 16px; }
h1 { font-size: 24px; margin: 0 0 12px; } h2 { font-size: 19px; margin: 24px 0 8px; }
dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 8px 20px; margin: 0 0 16px; } dt { font-size: 14px; opacity: .75; } dd { margin: 0; font-weight: 600; }
.wide { overflow-x: auto; } table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; } th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: right; } thead th, tfoot th { background: var(--soft); } tbody th { text-align: left; }
.answers { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; } fieldset { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px 12px; } legend { font-weight: 600; }
button { font: inherit; display: block; width: 100%; margin-top: 8px; padding: 10px 12px; text-align: left; border: 1px solid var(--line); border-radius: 6px; background: var(--soft); color: inherit; cursor: pointer; } button:hover, button:focus-visible { outline: 2px solid #2f6fde; }
.look { background: var(--warn); border-radius: 8px; padding: 10px 14px; margin: 0 0 16px; } .look p { margin: 0; } label { display: block; } #words { font: inherit; width: 100%; box-sizing: border-box; padding: 10px; margin-top: 8px; }
</style></head><body>${body()}</body></html>`;

const server = createServer((request, response) => {
  const own = `127.0.0.1:${(server.address() as { port: number }).port}`;
  // Another website that is open in the same browser can't read or answer this page.
  if (request.headers.host !== own || (request.method === "POST" && request.headers.origin !== `http://${own}`)) return void response.writeHead(403).end();
  if (request.method !== "POST") return void response.writeHead(request.url === "/" ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(request.url === "/" ? page() : "");
  let text = "";
  request.on("data", (part) => (text.length < 10_000 ? (text += part) : request.destroy()));
  request.on("end", () => {
    const sent = new URLSearchParams(text);
    const words = sent.get("words")?.trim() ?? "";
    const reason = sent.get("reason") ?? "";
    if (sent.get("step") === step()) {
      if (now?.ask === "words" && words.length >= 5 && words.length <= 300) now = make(now.situation, now.company, words);
      else if (Object.hasOwn(REASONS, reason)) answer(reason as Reason, sent.get("keep") === "1");
    }
    response.writeHead(303, { location: "/" }).end();
    // Long enough for the browser to fetch the last page.
    if (!now) setTimeout(() => process.exit(), 5000);
  });
});
server.listen(Number(process.env.HOLDOUT_PORT ?? 8795), "127.0.0.1", () => console.log(`Open http://127.0.0.1:${(server.address() as { port: number }).port}/ in your browser. ${cases.length} of ${ENOUGH} saved.`));
