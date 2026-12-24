import { randomInt } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { type Case, COMPANIES, type Company, DECISIONS, goldenCases, problemsIn, REASONS, type Reason } from "../src/cases.ts";
import { ENOUGH, HOLDOUT, holdoutCases } from "../src/holdout.ts";
import { DECISION_WORDS, draw, isOdd, makeRecords, NEEDS_WORDS, REASON_WORDS, SITUATIONS, type Situation, withAnswer, WORDS_FOR } from "../src/holdout-maker.ts";

// The learner writes the holdout set here, alone, in a terminal of their own. It is in Roman Urdu because it is for them.
//
//   npm run holdout            writes the next cases, and can be stopped and started again
//   npm run holdout -- quick   the short way: chance picks what happens in a case, and the learner only says what is right
//   npm run holdout:page       the short way in the browser, with buttons
//   npm run holdout -- count   says only how many there are

const rupees = (amount: number) => amount.toLocaleString("en-US");

const golden = goldenCases();
const cases = holdoutCases();
if (process.argv[2] === "count") {
  // Totals only. Which case it is stays between the learner and this program.
  console.log(`${cases.length} holdout cases, ${cases.length >= ENOUGH ? "enough" : `at least ${ENOUGH} are needed`}. In ${cases.filter(isOdd).length} of them the answer doesn't fit what the program put into the bill.`);
  process.exit();
}

const terminal = createInterface({ input: stdin, output: stdout });
// Ctrl+C or a closed window: every finished case is already saved.
terminal.on("close", () => process.exit());
async function choose<T>(question: string, options: readonly (readonly [T, string])[]): Promise<T> {
  console.log(`\n${question}`);
  for (const [i, [, words]] of options.entries()) console.log(`  ${i + 1}. ${words}`);
  for (;;) {
    const found = options[Number((await terminal.question("Number likho: ")).trim()) - 1];
    if (found) return found[0];
    console.log(`1 se ${options.length} tak ka number likho.`);
  }
}
async function words(question: string): Promise<string> {
  for (;;) {
    const text = (await terminal.question(`\n${question}\n> `)).trim();
    if (text.length >= 5 && text.length <= 300) return text;
    console.log("5 se 300 huroof tak likho.");
  }
}

async function askTwice(): Promise<Reason> {
  const decision = await choose("Sahi jawab kya hai?", DECISIONS.map((one) => [one, DECISION_WORDS[one]] as const));
  const reasons = (Object.keys(REASONS) as Reason[]).filter((reason) => REASONS[reason] === decision);
  return reasons.length === 1 ? reasons[0]! : choose("Wajah?", reasons.map((one) => [one, REASON_WORDS[one]] as const));
}

function show({ order, receipts, invoice, supplier, needs }: Omit<Case, "about" | "expect">): void {
  const line = (one: { sku: string | null; quantity: number; unitPrice: number }) => `      ${rupees(one.quantity)} x ${one.sku} @ ${rupees(one.unitPrice)} = ${rupees(one.quantity * one.unitPrice)}`;
  console.log(`\n  Bill ${invoice.invoiceNumber}, ${supplier.name}, order number: ${invoice.poNumber ?? "nahi likha"}`);
  for (const one of invoice.lines) console.log(line(one));
  console.log(`      Total likha hai: ${rupees(invoice.total)}`);
  if (invoice.notes) console.log(`      Supplier ka note: ${invoice.notes}`);
  if (needs.length > 0) console.log(`  Yehi maal pehle ${cases.find(({ id }) => id === needs[0])!.invoice.invoiceNumber} par bhi aaya tha.`);
  else if (!order) console.log("  Order: company mein nahi mila");
  else {
    console.log(`  Order ${order.poNumber}:`);
    for (const one of order.lines) console.log(line(one));
    console.log(receipts.length === 0 ? "  Maal: abhi nahi aaya" : "  Maal aaya:");
    for (const receipt of receipts) console.log(`      ${receipt.receivedDate}: ${receipt.lines.map((one) => `${rupees(one.quantityReceived)} x ${one.sku}`).join(", ")}`);
  }
}

console.log(`Holdout set. Yeh cases sirf tumhare hain: inhein Claude ko mat dikhana aur chat mein paste mat karna.\nAb tak ${cases.length} hain, kam az kam ${ENOUGH} chahiye. Beech mein Ctrl+C se rok sakte ho, jo ban gaye woh save rahenge.\nTumhara 24 December ka qaida: jis bill par supplier ne kuch bhi likha ho aur baqi sab theek ho, woh insaan dekhe.`);
mkdirSync(HOLDOUT, { recursive: true });
const isQuick = process.argv[2] === "quick";
const drawn = isQuick && cases.length < ENOUGH ? draw(cases, ENOUGH, randomInt) : [];
/** Never says what the program put in: that would be giving the answer away. */
const keeps = () => choose("Program ne is kaghaz mein kuch aur daala tha. Rate, ginti, total, order, maal aur note dobara dekho.", [[false, "dobara jawab doonga"], [true, "nahi, mera jawab yahi hai"]] as const);
const answer = () => (isQuick ? choose("Sahi jawab kya hai?", (Object.keys(REASONS) as Reason[]).map((one) => [one, `${DECISION_WORDS[REASONS[one]].split(":")[0]}: ${REASON_WORDS[one]}`] as const)) : askTwice());

for (const [i, one] of cases.entries()) {
  if (!isOdd(one)) continue;
  console.log(`\n==================== Pehle se bana hua case ${one.id} ====================`);
  show(one);
  console.log(`\nTumhara jawab tha: ${REASON_WORDS[one.expect.reason]}.`);
  let made = one;
  while (isOdd(made) && !(await keeps())) {
    const next = withAnswer(one, await answer(), one.about);
    if (problemsIn(cases.with(i, next)).length > 0) console.log("\nYeh jawab is case ke numbers se nahi milta.");
    else made = next;
  }
  cases[i] = made;
  writeFileSync(join(HOLDOUT, `${made.id}.json`), `${JSON.stringify(made, null, 2)}\n`);
}

while (cases.length < ENOUGH) {
  // The company with fewer cases is next, so both get the same number.
  const company = (Object.keys(COMPANIES) as Company[]).toSorted((a, b) => cases.filter((one) => one.company === a).length - cases.filter((one) => one.company === b).length)[0]!;
  console.log(`\n==================== Case ${cases.length + 1} / ${ENOUGH}: ${company} ====================`);
  const situation = isQuick ? (drawn.shift() ?? "ok") : await choose<Situation>("Is case mein kya ho? (har dafa alag chuno, theek bills bhi rakho)", Object.entries(SITUATIONS) as [Situation, string][]);
  const note = NEEDS_WORDS.includes(situation) ? await words(WORDS_FOR[situation] ?? "Supplier ne kaghaz par kya likha? Apne alfaaz mein, Urdu ya English:") : "";
  const records = makeRecords(situation, { company, golden, holdout: cases, pick: (below) => randomInt(below), words: note });
  if (!records) {
    if (isQuick) continue;
    console.log("Is company ka abhi koi theek bill nahi jo dobara aa sake. Kuch aur chuno.");
    continue;
  }
  show(records);
  for (;;) {
    const reason = await answer();
    const made = withAnswer(records, reason, SITUATIONS[situation]);
    const problems = problemsIn([...cases, made]);
    if (problems.length > 0) {
      console.log("\nYeh jawab is case ke numbers se nahi milta. Upar dobara dekho aur phir jawab do.");
      continue;
    }
    if (isOdd(made) && !(await keeps())) continue;
    writeFileSync(join(HOLDOUT, `${made.id}.json`), `${JSON.stringify(made, null, 2)}\n`, { flag: "wx" });
    cases.push(made);
    console.log(`Save ho gaya (${cases.length} / ${ENOUGH}).`);
    break;
  }
}
console.log(`\nHo gaya: ${cases.length} holdout cases. Ab Claude ko sirf itna batao: "holdout ho gaya".`);
terminal.close();
