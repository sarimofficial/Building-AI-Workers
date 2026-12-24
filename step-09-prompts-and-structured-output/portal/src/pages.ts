import type { Run, Schedule, Who } from "./connector.ts";
import type { Question, Reading, SessionView } from "./host.ts";
import { Html, html } from "./html.ts";

// The portal's pages. They have no script at all: a page that waits simply loads itself again.

const STYLE = `
  :root { color-scheme: light dark; --bg: #f6f7f9; --card: #fff; --text: #16181d; --muted: #5b6270; --line: #d9dde3; --accent: #1f6feb; --good: #1a7f37; --bad: #b42318; --wait: #9a6700; }
  @media (prefers-color-scheme: dark) { :root { --bg: #111317; --card: #1a1d23; --text: #e8eaee; --muted: #9aa2b1; --line: #2d323b; --accent: #4c8df6; --good: #4ac26b; --bad: #f97066; --wait: #d4a72c; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
  header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between; padding: 12px 24px; background: var(--card); border-bottom: 1px solid var(--line); }
  header p { margin: 0; } header form { margin: 0; }
  main { max-width: 960px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 24px; margin: 0 0 8px; } h2 { font-size: 18px; margin: 24px 0 8px; }
  section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px 20px; margin: 16px 0; }
  section h2 { margin-top: 0; }
  .muted { color: var(--muted); } .good { color: var(--good); } .bad { color: var(--bad); } .wait { color: var(--wait); }
  .scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; } th, td { text-align: left; vertical-align: top; padding: 8px 12px 8px 0; border-top: 1px solid var(--line); } th { font-size: 14px; color: var(--muted); border-top: 0; }
  td.nowrap { white-space: nowrap; }
  fieldset { border: 1px solid var(--line); border-radius: 8px; margin: 16px 0; padding: 12px 16px; } legend { font-weight: 600; padding: 0 6px; }
  .choices { display: flex; flex-wrap: wrap; gap: 8px 24px; margin-top: 12px; } label { cursor: pointer; }
  button, .button { display: inline-block; padding: 10px 18px; border: 0; border-radius: 8px; background: var(--accent); color: #fff; font: inherit; text-decoration: none; cursor: pointer; }
  button.quiet { background: transparent; color: var(--accent); border: 1px solid var(--line); padding: 6px 12px; }
  a { color: var(--accent); }
  code { font-size: 13px; word-break: break-all; }
`;

const HOUR = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" });
const when = (at: string) => {
  const time = Date.parse(at);
  return Number.isNaN(time) ? at : `${HOUR.format(time)} (Pakistan time)`;
};
const rupees = (amount: number) => `Rs ${amount.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface PageOptions {
  status?: number;
  signedIn?: { who: Who; formToken: string };
  // Load the page again after so many seconds.
  again?: number;
  cookie?: string;
}

export function page(title: string, body: Html, { status = 200, signedIn, again, cookie }: PageOptions, connector: string): Response {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const text = html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${again !== undefined && html`<meta http-equiv="refresh" content="${again}">`}<title>${title} · Stockroom</title><style nonce="${nonce}">${new Html(STYLE)}</style></head>
<body>${
    signedIn &&
    html`<header><p><a href="/">Stockroom AP desk</a></p><p><strong>${signedIn.who.company.name}</strong> · ${signedIn.who.person.name} (${signedIn.who.role === "admin" ? "manager" : "clerk"})</p>
<form method="post" action="/sign-out"><input type="hidden" name="form_token" value="${signedIn.formToken}"><button class="quiet">Sign out</button></form></header>`
  }<main>${body}</main></body></html>`.text;
  return new Response(text, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // No script runs here, whatever ends up in the page. A form may go only to the portal, and on to the sign-in server.
      "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self' ${connector}; frame-ancestors 'none'; base-uri 'none'`,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "same-origin",
      "cache-control": "no-store",
      ...(cookie && { "set-cookie": cookie }),
    },
  });
}

export const landing = (message?: string) => html`<h1>Stockroom AP desk</h1>
${message && html`<p class="wait" role="status">${message}</p>`}
<p>The worker checks your company's open supplier invoices against orders and deliveries. You say yes or no to its list, and to each bill that it wants to propose for payment. It never pays.</p>
<p><a class="button" href="/sign-in">Sign in</a></p>`;

export const problem = (title: string, message: string) => html`<h1>${title}</h1><p role="alert">${message}</p><p><a href="/">Back to your runs</a></p>`;

// Each button has a key of its own, so pressing it twice starts one run.
const startForm = (formToken: string, batch: number, label: string) =>
  html`<form method="post" action="/runs"><input type="hidden" name="form_token" value="${formToken}"><input type="hidden" name="start_key" value="${crypto.randomUUID()}"><input type="hidden" name="batch" value="${batch}"><button>${label}</button></form>`;
const button = (formToken: string, action: string, label: string) => html`<form method="post" action="${action}"><input type="hidden" name="form_token" value="${formToken}"><button>${label}</button></form>`;

/** The clock of the company, not of the reader. */
const at = (time: string, timeZone: string) => `${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone }).format(Date.parse(time))} (${timeZone})`;

function byItself(who: Who, { schedule, time_zone }: Schedule, formToken: string): Html {
  const morning = html`every morning at ${schedule?.local_time ?? "07:00"} (${time_zone}), and when a supplier's system says that a new bill is there`;
  const explain = html`<p>The worker then starts ${morning}. It uses your permission to read ${who.company.name}'s bills, which stays in your vault for 7 days at most. It still proposes nothing for payment until you have said yes.</p>`;
  if (!schedule) return html`${explain}${button(formToken, "/schedule/on", "Turn it on")}`;
  if (schedule.is_on && schedule.is_mine) {
    return html`<p class="good" role="status">On, with your permission, until ${at(schedule.until, time_zone)}.</p><p>The worker starts ${morning}. Turning it off takes your permission away at once, also from a run that is working now.</p>${button(formToken, "/schedule/off", "Turn it off")}`;
  }
  if (schedule.is_on) return html`<p class="good" role="status">On, with ${schedule.clerk}'s permission, until ${at(schedule.until, time_zone)}.</p><p>Those runs are in ${schedule.clerk}'s list. Only they can turn it off.</p>`;
  return html`<p class="wait" role="status">Sign in again to go on: ${schedule.is_mine ? "your" : `${schedule.clerk}'s`} permission has ended, so nothing starts by itself.${schedule.reason && ` ${schedule.reason.replace(/\.$/, "")}.`}</p>${explain}${button(formToken, "/schedule/on", "Sign in again and turn it on")}`;
}

const heldBills = ({ held, time_zone }: Schedule, formToken: string) =>
  held.length > 0 &&
  html`<section><h2>${held.length === 1 ? "A bill has changed" : "Bills have changed"}</h2>
<p>The worker checked ${held.length === 1 ? "this bill" : "these bills"} before, and since then the supplier has changed something. Nothing happens until you say so.</p>${held.map(
    (one) => html`<form method="post" action="/held/${one.id}"><fieldset><legend>${one.invoice_number}, from supplier ${one.supplier_id}</legend><p class="muted">Changed ${at(one.since, time_zone)}</p>
<input type="hidden" name="form_token" value="${formToken}"><div class="choices"><button name="answer" value="run">Check it again</button><button class="quiet" name="answer" value="mine">I look at it myself</button></div></fieldset></form>`,
  )}</section>`;

const STARTED_BY = { person: "you", morning: "the morning timer", invoice: "a supplier's bill" };
const result = (run: Run) =>
  run.failure ? html`<span class="bad">did not start</span>` : run.status ? html`<span class="${run.status === "passed" ? "good" : "bad"}">${run.status}</span>` : startedLate(run) && !run.session_id ? html`<span class="bad">did not start</span>` : html`<span class="muted">not checked yet</span>`;

const TWO_MINUTES = 120_000;
const startedLate = (run: Run) => Date.now() - Date.parse(run.created_at) > TWO_MINUTES;

export const home = (who: Who, runs: Run[], schedule: Schedule, formToken: string) => html`<h1>Your runs</h1>
<p class="muted">Only you see these. A colleague has their own, also in ${who.company.name}.</p>
<section><h2>Check the open invoices</h2>
<p>The worker reads ${who.company.name}'s invoices, orders and deliveries in your name, and only while it works. When it waits for you or is done, that permission is taken away again${schedule.schedule?.is_mine && schedule.schedule.is_on && ", except for the one you gave for runs that start by themselves"}.</p>
${startForm(formToken, 1, "Start a run")}</section>
${heldBills(schedule, formToken)}
<section><h2>Run by itself</h2>${byItself(who, schedule, formToken)}</section>
<section><h2>Newest first</h2>
${
  runs.length === 0
    ? html`<p class="muted">You have no runs yet.</p>`
    : html`<div class="scroll"><table><tr><th>Started</th><th>By</th><th>Bills</th><th>The program's check</th><th>Run</th></tr>${runs.map(
        (run) => html`<tr><td>${when(run.created_at)}</td><td>${STARTED_BY[run.trigger]}</td><td>group ${run.batch}</td><td>${result(run)}</td><td><a href="/runs/${run.id}">Open</a></td></tr>`,
      )}</table></div>`
}</section>`;

const HELD_BACK = " (held back: a person looks at it)";
// The codes beside the main one, in words.
const ALSO: Record<string, string> = {
  price_differs: "a price is wrong too",
  quantity_differs: "a quantity is wrong too",
  total_wrong: "the total is wrong too",
  no_order_number: "it has no order number either",
  order_not_found: "its order was not found either",
  no_receipt: "nothing was received yet either",
  supplier_message: "the supplier wrote something on it",
  supplier_credit: "the supplier wrote about a credit or a return",
};
// The warning first: a clerk who reads nothing else must still see that one.
const why = ({ reason, also, question, warning }: Reading) => {
  const more = also.flatMap((code) => ALSO[code] ?? []);
  return html`${warning && html`<strong class="bad">${warning}</strong><br>`}${reason}${more.length > 0 && html`<br>Also: ${more.join(", ")}.`}${question && html`<br><strong>Find out:</strong> ${question}`}`;
};
const choice = (question: Question, yes: string, no: string) => html`<div class="choices">
<label><input type="radio" name="answer:${question.tool_use_id}" value="allow" required> ${yes}</label>
<label><input type="radio" name="answer:${question.tool_use_id}" value="deny" required> ${no}</label></div>`;

const ask = (question: Question) =>
  question.tool === "submit_triage"
    ? html`<fieldset><legend>Go on with this list?</legend><div class="scroll"><table><tr><th>Invoice</th><th>The worker says</th><th>The list will say</th><th>Why</th></tr>${question.bills.map(
        (bill) => html`<tr><td class="nowrap">${bill.invoice}</td><td>${bill.worker_says}</td><td>${bill.list_will_say}${bill.held_back && HELD_BACK}</td><td>${why(bill)}</td></tr>`,
      )}</table></div>${choice(question, "Yes, go on with this list", "No, I check these bills myself")}</fieldset>`
    : html`<fieldset><legend>Propose ${question.invoice} for payment?</legend>
<p><strong>${rupees(question.total)}</strong> to supplier ${question.supplier}, order ${question.order}, dated ${question.invoice_date}</p><p>${question.reason}</p>
${choice(question, "Yes, propose it", "No, leave it")}</fieldset>`;

// What ended a run, in words for the person who started it. A type that isn't here is shown with the host's own message.
const ENDED: Record<string, { text: string; good: boolean }> = {
  end_turn: { text: "The worker has finished.", good: true },
  budget_reached: { text: "It stopped because the money for one run was used up.", good: false },
  turn_limit: { text: "It stopped because it used all its steps.", good: false },
  time_limit: { text: "It stopped because its time was used up.", good: false },
  approval_expired: { text: "It ended because nobody answered in time.", good: false },
  permission_ended: { text: "It ended because your permission could not be renewed. You may have been signed out, or you are no longer in this company.", good: false },
  connector_down: { text: "It ended because the company's records could not be reached.", good: false },
};
const OUTCOMES: Record<string, string> = { approved: "proposed for payment, not paid", rejected: "not proposed: you said no", nobody: "not proposed: nobody answered" };

function ended(view: SessionView, formToken: string): Html {
  const reason = ENDED[view.stop_reason?.type ?? ""] ?? { text: `It stopped early: ${view.stop_reason?.message ?? "the reason is not known"}.`, good: false };
  const left = view.bills.filter((bill) => bill.verdict === "needs a person");
  // A right bill that nobody was asked about, or that couldn't be proposed after the yes, must not go under.
  const decided = new Set(view.proposals.filter(({ outcome }) => outcome === "approved" || outcome === "rejected").map(({ invoice }) => invoice));
  const agreeOnly = view.bills.filter((bill) => bill.verdict === "match" && !decided.has(bill.invoice));
  return html`<p class="${reason.good ? "good" : "bad"}" role="status">${reason.text}</p>
${view.warning && html`<p class="wait">${view.warning}</p>`}
<section><h2>What is written down</h2>${
    view.bills.length === 0
      ? html`<p>Nothing was written down in this run.</p>`
      : html`<div class="scroll"><table><tr><th>Invoice</th><th>Verdict</th><th>Why</th></tr>${view.bills.map(
          (bill) => html`<tr><td class="nowrap">${bill.invoice}</td><td class="${bill.verdict === "match" ? "good" : bill.verdict === "mismatch" ? "bad" : "wait"}">${bill.verdict}</td><td>${why(bill)}</td></tr>`,
        )}</table></div>`
  }</section>
${
  view.proposals.length > 0 &&
  html`<section><h2>Proposed for payment</h2><div class="scroll"><table><tr><th>Invoice</th><th>Result</th></tr>${view.proposals.map((one) => html`<tr><td class="nowrap">${one.invoice}</td><td>${OUTCOMES[one.outcome] ?? `not proposed: ${one.why}`}</td></tr>`)}</table></div></section>`
}
<section><h2>What is left</h2>
<p>${view.bills.length === 0 && !reason.good ? "Everything: the bills were not read." : left.length === 0 ? "No bill of this run needs a person." : `${left.length} ${left.length === 1 ? "bill needs" : "bills need"} a person: ${left.map((bill) => bill.invoice).join(", ")}.`}
${agreeOnly.length > 0 && ` ${agreeOnly.length} ${agreeOnly.length === 1 ? "bill agrees and was" : "bills agree and were"} not proposed for payment in this run: ${agreeOnly.map((bill) => bill.invoice).join(", ")}.`}
${view.batches > view.batch && ` This run was group ${view.batch} of ${view.batches}.`}</p>
${view.batches > view.batch && startForm(formToken, view.batch + 1, `Check group ${view.batch + 1}`)}
${!reason.good && startForm(formToken, view.batch, "Start a new run for these bills")}</section>`;
}

// What the outer loop wrote down about this run (src/outer-loop.ts).
const checked = ({ status, status_reason, rounds }: Run) =>
  status === null ? html`<p class="muted">The program has not finished its own check of this run.</p>` : html`<p class="${status === "passed" ? "good" : "bad"}">The program's own check: <strong>${status}</strong>${status_reason && `, ${status_reason.replace(/\.$/, "")}`}. It looked ${rounds === 1 ? "once" : `${rounds} times`}.</p>`;

export function runPage(run: Run, view: SessionView | null, formToken: string): { body: Html; again?: number } {
  const title = html`<h1>Run of ${when(run.created_at)}</h1><p class="muted">Started by ${STARTED_BY[run.trigger]}.</p>`;
  if (!view) {
    if (run.failure) return { body: html`${title}<p class="bad" role="status">It did not start: ${run.failure}.</p>${startForm(formToken, run.batch, "Try again")}` };
    if (startedLate(run)) return { body: html`${title}<p class="bad" role="status">It did not start.</p>${startForm(formToken, run.batch, "Try again")}` };
    return { body: html`${title}<p role="status">It is starting.</p>`, again: 3 };
  }
  const foot = html`<p class="muted">Session <code>${view.id}</code>${view.records_read_at && html`, records read ${when(view.records_read_at)}`}</p>`;
  if (view.status === "running") return { body: html`${title}<p role="status">The worker is working. This page looks again by itself.</p>${foot}`, again: 5 };
  if (view.stop_reason?.type === "requires_check") return { body: html`${title}<p role="status">The worker has given its list, and the program is checking it. This page looks again by itself.</p>${foot}`, again: 5 };
  if (view.status === "idle") {
    return {
      body: html`${title}${checked(run)}<p class="wait" role="status">The worker waits for you${view.stop_reason?.answer_before && html` until ${when(view.stop_reason.answer_before)}`}. It can read nothing until you answer.</p>
<form method="post" action="/runs/${run.id}/answers"><input type="hidden" name="form_token" value="${formToken}">${view.questions.map(ask)}<button>Send ${view.questions.length === 1 ? "my answer" : "my answers"}</button></form>${foot}`,
    };
  }
  return { body: html`${title}${checked(run)}${ended(view, formToken)}${foot}` };
}
