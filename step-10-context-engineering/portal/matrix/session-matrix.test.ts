import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Browser, PORTAL, startWorld, thisMonthsJob, type World } from "./world.ts";

// The session matrix: five people in two companies, each with a run of their own, and every one of them trying every
// other one's. The rows S1 to S11 are in the notes of step 6, and S12 is about month-end jobs. Here nothing is pretend: real sign-ins, tokens, vaults and rows.

const COMPANIES = [{ slug: "karachi-foods", name: "Karachi Foods" }, { slug: "lahore-traders", name: "Lahore Traders" }] as const;
const PEOPLE = [
  { name: "Ayesha Khan", email: "ayesha@karachi-foods.example", company: "karachi-foods", role: "member" },
  { name: "Bilal Ahmed", email: "bilal@karachi-foods.example", company: "karachi-foods", role: "admin" },
  { name: "Sana Malik", email: "sana@lahore-traders.example", company: "lahore-traders", role: "member" },
  // One person who works for both. They pick the company when they sign in.
  { name: "Noor Baig", email: "noor@accountants.example", company: "karachi-foods", role: "member" },
  { name: "Noor Baig", email: "noor@accountants.example", company: "lahore-traders", role: "member" },
];

interface Desk {
  label: string;
  browser: Browser;
  path: string;
  page: string;
  session: string;
}
type RunRow = { run_id: string; org_id: string; user_id: string; vault_id: string; session_id: string | null; trigger: string; failure: string | null; status: string | null; status_reason: string | null };
type VaultRow = { org_id: string; user_id: string; vault_id: string };

// What must happen gets this long. It happens in a few seconds, and on a busy computer in many.
const SOON = { timeout: 120_000, interval: 1000 };

let world: World;
let desks: Desk[];
const runs = () => world.records<RunRow>("SELECT run_id, org_id, user_id, vault_id, session_id, trigger, failure, status, status_reason FROM public.runs ORDER BY created_at");
const vaults = () => world.records<VaultRow>("SELECT org_id, user_id, vault_id FROM public.vaults");
const textOf = (page: string) => page.replace(/<style[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const desk = (label: string) => desks.find((one) => one.label === label)!;

beforeAll(async () => {
  world = await startWorld([...COMPANIES], PEOPLE, {
    // So that a company's few bills make a job of several groups.
    policies: ({ month_end: job }) => {
      if (job) job.invoices = 5;
    },
  });
  desks = await Promise.all(
    world.seats.map(async (seat): Promise<Desk> => {
      const label = `${seat.name.split(" ")[0]} in ${seat.company}`;
      const browser = await new Browser(seat).signIn();
      const started = await browser.start();
      const page = await browser.ended(started.url.pathname);
      const session = /sess_[0-9a-f]{32}/.exec(page)?.[0];
      if (!session) throw new Error(`${label} started no session: ${textOf(page)}\n${world.lastWords()}`);
      return { label, browser, path: started.url.pathname, page, session };
    }),
  );
});
// A server on this computer can crash: Node.js itself did, with 3221226505 on Windows. Then the rows after it prove nothing.
beforeEach(() => {
  if (world.fell().length > 0) throw new Error(`Not tried, because a server ended by itself: ${world.fell().join("; ")}`);
});
// When a row fails, what the three servers said last is the first thing to read.
afterEach(({ task }) => {
  if (task.result?.state === "fail") console.error(`Ended by themselves: ${world.fell().join("; ") || "none"}\n${world.lastWords()}`);
});
afterAll(async () => {
  await world?.stop();
});

describe("the session matrix", () => {
  it("S1: each session ran with the one vault of the person and company who started it", async () => {
    const [allRuns, allVaults] = [await runs(), await vaults()];
    expect(allVaults).toHaveLength(5);
    expect(new Set(allVaults.map(({ vault_id }) => vault_id)).size).toBe(5);
    expect(allRuns).toHaveLength(5);
    for (const { label, browser, path, session } of desks) {
      const { companyId, personId } = browser.seat;
      const run = allRuns.find(({ run_id }) => path === `/runs/${run_id}`)!;
      expect(run, label).toMatchObject({ org_id: companyId, user_id: personId, session_id: session });
      expect(allVaults, label).toContainEqual({ org_id: companyId, user_id: personId, vault_id: run.vault_id });
      expect((await world.host(`vaults/${run.vault_id}`)).body, label).toMatchObject({ company: companyId, person: personId });
      expect(await world.session(session), label).toMatchObject({ company: companyId, person: personId });
    }
  });

  it("S1: each session read its own company's bills, with the person's own permission", async () => {
    const own = new Map<string, Set<string>>();
    for (const { org_id, invoice_number } of await world.records<{ org_id: string; invoice_number: string }>("SELECT org_id, invoice_number FROM public.supplier_invoices")) own.set(org_id, (own.get(org_id) ?? new Set()).add(invoice_number));
    for (const { label, browser, session, page } of desks) {
      const { bills, stop_reason } = await world.session(session);
      // The budget is too small for one model call, so it stopped before the first and nothing was spent.
      expect(stop_reason?.type, label).toBe("budget_reached");
      expect(bills.length, label).toBeGreaterThan(0);
      for (const { invoice } of bills) {
        expect(own.get(browser.seat.companyId)!.has(invoice), `${label}: ${invoice}`).toBe(true);
        expect(page).toContain(invoice);
      }
    }
    // The two companies have no bill number in common, so a mix-up could not hide.
    const [first, second] = [...own.values()] as [Set<string>, Set<string>];
    expect([...first].filter((invoice) => second.has(invoice))).toEqual([]);
  });

  it("S2: a vault, company, person or session that the browser sends is never used", async () => {
    const [ayesha, sana, bilal] = [desk("Ayesha in karachi-foods"), desk("Sana in lahore-traders"), desk("Bilal in karachi-foods")];
    const before = await runs();
    const [theirs, colleagues] = [sana, bilal].map((one) => before.find(({ session_id }) => session_id === one.session)!) as [RunRow, RunRow];
    const wishes = { vault_id: theirs.vault_id, vault_ids: colleagues.vault_id, org_id: theirs.org_id, company: theirs.org_id, user_id: theirs.user_id, session_id: theirs.session_id!, budget_usd: "1" };
    const started = await ayesha.browser.start(wishes, `?${new URLSearchParams(wishes)}`);
    await ayesha.browser.ended(started.url.pathname);
    const made = (await runs()).filter(({ run_id }) => !before.some((run) => run.run_id === run_id));
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ org_id: ayesha.browser.seat.companyId, user_id: ayesha.browser.seat.personId, vault_id: before.find(({ session_id }) => session_id === ayesha.session)!.vault_id });
    const view = await world.session(made[0]!.session_id!);
    expect(view).toMatchObject({ company: ayesha.browser.seat.companyId, person: ayesha.browser.seat.personId });
    expect(view.bills.map(({ invoice }) => invoice)).toEqual((await world.session(ayesha.session)).bills.map(({ invoice }) => invoice));
    expect(await vaults()).toHaveLength(5);
  });

  it("S3: the host starts no session without a vault, with two, or with one it doesn't know", async () => {
    const { resources } = (await world.host("resources")).body as { resources: { kind: string; id: string; version: number }[] };
    const [agent, environment] = ["agent", "environment"].map((kind) => resources.find((one) => one.kind === kind)!).map(({ id, version }) => ({ id, version }));
    const ids = (await vaults()).map(({ vault_id }) => vault_id);
    for (const vault_ids of [[], ids.slice(0, 2), [`vlt_${"0".repeat(32)}`]]) {
      const { status, body } = await world.host("sessions", { agent, environment, vault_ids, trigger: "matrix", batch: 1 });
      expect(status, `${vault_ids.length} vaults: ${JSON.stringify(body)}`).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(500);
    }
    // And one that is empty: every permission here was already taken away when its session ended.
    expect((await world.host("sessions", { agent, environment, vault_ids: ids.slice(0, 1), trigger: "matrix", batch: 1 })).status).toBeGreaterThanOrEqual(400);
  });

  it("S4: somebody in two companies picks one at the sign-in, and sees that one only", async () => {
    const [karachi, lahore] = [desk("Noor in karachi-foods"), desk("Noor in lahore-traders")];
    expect(karachi.browser.seat.personId).toBe(lahore.browser.seat.personId);
    for (const [here, there] of [[karachi, lahore], [lahore, karachi]] as const) {
      const list = (await here.browser.go("/")).html;
      expect(list).toContain(here.path);
      expect(list).not.toContain(there.path);
      expect((await here.browser.go(there.path)).status).toBe(404);
    }
  });

  it("S8: every person opens their own run, and nobody else's; and answers nobody else's", async () => {
    const table: string[] = [];
    await Promise.all(
      desks.map(async ({ label, browser }) => {
        const form_token = await browser.formToken();
        for (const other of desks) {
          const mine = other.label === label;
          const seen = await browser.go(other.path);
          table.push(`${label} → ${other.label}: ${seen.status}`);
          expect(seen.status, `${label} opens the run of ${other.label}`).toBe(mine ? 200 : 404);
          if (mine) continue;
          expect(seen.html).not.toContain(other.session);
          const answered = await browser.go(`${other.path}/answers`, { form_token, "answer:call_1": "allow" });
          expect(answered.status, `${label} answers the run of ${other.label}`).toBe(404);
        }
      }),
    );
    expect(table).toHaveLength(25);
    console.log(table.sort().join("\n"));
  });

  it("S13: goods that a closed bill has billed already go to a person, and another company's closed bill changes nothing", async () => {
    const [ayesha, sana] = [desk("Ayesha in karachi-foods"), desk("Sana in lahore-traders")].map(({ browser }) => browser.seat.companyId) as [string, string];
    // Once more what is on a bill, as one that was approved a month ago. `supplier` has to be one of that company's own.
    const close = (invoice: string, org: string, supplier: string, number: string) =>
      world.records(`WITH original AS (SELECT * FROM public.supplier_invoices WHERE org_id = '${ayesha}' AND invoice_number = '${invoice}'),
        closed AS (INSERT INTO public.supplier_invoices (org_id, supplier_id, invoice_number, invoice_date, po_number, total, status) SELECT '${org}', ${supplier}, '${number}', '2026-11-01', po_number, total, 'approved' FROM original RETURNING invoice_id)
        INSERT INTO public.supplier_invoice_lines (org_id, invoice_id, line_no, sku, description, quantity, unit_price)
        SELECT '${org}', closed.invoice_id, line_no, sku, description, quantity, unit_price FROM closed, original JOIN public.supplier_invoice_lines l ON l.org_id = original.org_id AND l.invoice_id = original.invoice_id RETURNING invoice_id`);
    try {
      expect((await close("SSH-219", ayesha, "supplier_id", "CLOSED-1")).length).toBeGreaterThan(0);
      expect((await close("IRM-1187", sana, "'S-201'", "CLOSED-2")).length).toBeGreaterThan(0);
      const { browser } = desk("Ayesha in karachi-foods");
      const started = await browser.start();
      const page = await browser.ended(started.url.pathname);
      const { bills } = await world.session(/sess_[0-9a-f]{32}/.exec(page)![0]);
      expect(bills.find(({ invoice }) => invoice === "SSH-219")).toMatchObject({ verdict: "needs a person", code: "duplicate", reason: "duplicate of CLOSED-1. CLOSED-1 is from 2026-11-01 and is closed already" });
      expect(bills.find(({ invoice }) => invoice === "IRM-1187")).toMatchObject({ code: "held_back", reason: expect.stringContaining("not checked") });
      expect(page).not.toContain("CLOSED-2");
    } finally {
      await world.records("DELETE FROM public.supplier_invoice_lines l USING public.supplier_invoices i WHERE l.org_id = i.org_id AND l.invoice_id = i.invoice_id AND i.invoice_number LIKE 'CLOSED-%'");
      await world.records("DELETE FROM public.supplier_invoices WHERE invoice_number LIKE 'CLOSED-%'");
    }
  });

  it("S7: no page, address or event of any session has a token, a key or a vault ID in it", async () => {
    const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/;
    for (const { session_id } of await runs()) {
      const { status, body } = await world.host(`sessions/${session_id}/events?after=0`);
      expect(status).toBe(200);
      expect(body.events.length).toBeGreaterThan(2);
      const events = JSON.stringify(body);
      expect(events).not.toMatch(JWT);
      expect(events).not.toMatch(/refresh_token|client_secret|Bearer /);
      for (const secret of world.secrets) expect(events.includes(secret)).toBe(false);
    }
    const ids = (await vaults()).map(({ vault_id }) => vault_id);
    for (const { label, browser } of desks) {
      const all = browser.seen.join("\n");
      expect(all.length, label).toBeGreaterThan(1000);
      expect(all, label).not.toMatch(JWT);
      for (const secret of [...world.secrets, ...ids]) expect(all.includes(secret), label).toBe(false);
    }
  });

  it("finishes the handover for a person who closes the page halfway", async () => {
    const { browser } = desk("Bilal in karachi-foods");
    const before = (await runs()).length;
    // At a few moments, because each stops the portal at another step.
    for (const after of [300, 1200, 2400]) await browser.startAndLeave(after);
    await expect.poll(async () => (await runs()).filter(({ session_id }) => session_id).length, SOON).toBe(before + 3);
    for (const { run_id } of (await runs()).slice(before)) await browser.ended(`/runs/${run_id}`);
  });

  it("leaves nothing behind: each vault is empty, and the connector refuses every long token that a session had", async () => {
    const state = async () => Promise.all((await vaults()).map(async ({ vault_id }) => (await world.host(`vaults/${vault_id}`)).body as { has_credential: boolean; still_to_revoke: number }));
    await expect.poll(async () => (await state()).every((vault) => !vault.has_credential && vault.still_to_revoke === 0), SOON).toBe(true);
    const [tokens] = (await world.signIns('SELECT count(*) AS given, sum("revoked" IS NULL) AS alive FROM "oauthRefreshToken"')) as [{ given: number; alive: number }];
    expect(tokens.given).toBeGreaterThanOrEqual(6);
    expect(tokens.alive).toBe(0);
  });
});

// Runs that nobody starts. The queue and its 30 seconds between two looks are the real ones, on this computer.
describe("the session matrix, with nobody there", () => {
  /** The runs that came after `before`, once there are some and the program has finished with each. */
  const newRuns = async (before: RunRow[], many = 1): Promise<RunRow[]> => {
    let made: RunRow[] = [];
    await expect
      .poll(async () => {
        made = (await runs()).filter(({ run_id }) => !before.some((run) => run.run_id === run_id));
        return made.length >= many && made.every(({ failure, status }) => failure ?? status);
      }, { timeout: 200_000, interval: 2000 })
      .toBeTruthy();
    return made;
  };
  const turn = async ({ browser }: Desk, to: "on" | "off") => (await browser.go(`/schedule/${to}`, { form_token: await browser.formToken() })).html;
  const vaultOf = async ({ browser }: Desk) => {
    const { vault_id } = (await vaults()).find(({ org_id, user_id }) => org_id === browser.seat.companyId && user_id === browser.seat.personId)!;
    return (await world.host(`vaults/${vault_id}`)).body as { has_credential: boolean; still_to_revoke: number };
  };
  /** Yesterday was the last morning, and today's has come. */
  const morningComes = ({ browser }: Desk) => world.signIns(`UPDATE "triage_schedule" SET "localTime" = '00:00', "lastDay" = '2000-01-01' WHERE "organizationId" = '${browser.seat.companyId}'`);

  it("S9: a webhook starts one run for its own company's clerk, however often it comes, and none for another company", async () => {
    const [ayesha, sana] = [desk("Ayesha in karachi-foods"), desk("Sana in lahore-traders")];
    for (const one of [ayesha, sana]) expect(await turn(one, "on"), one.label).toContain("On, with your permission");
    const [bill] = (await world.session(ayesha.session)).bills;
    const news = { company: "karachi-foods", invoice_number: bill!.invoice };
    const before = await runs();
    expect((await world.webhook("lahore-traders", news)).status).toBe(403);
    expect((await world.webhook("karachi-foods", news, { secret: "somebody-elses-key" })).status).toBe(401);
    // The same message three times at once, and once more as a new message about the same bill.
    const id = `msg_${randomUUID()}`;
    for (const answer of [...(await Promise.all([1, 2, 3].map(() => world.webhook("karachi-foods", news, { id })))), await world.webhook("karachi-foods", news)]) expect(answer).toEqual({ status: 202, body: '{"received":true}' });
    const made = await newRuns(before);
    expect(made).toHaveLength(1);
    const { companyId, personId } = ayesha.browser.seat;
    // The budget is too small for a model call, so the outer loop finds no list, and says so.
    expect(made[0]).toMatchObject({ org_id: companyId, user_id: personId, trigger: "invoice", failure: null, status: "failed", status_reason: expect.stringContaining("the worker stopped") });
    const view = await world.session(made[0]!.session_id!);
    expect(view).toMatchObject({ company: companyId, person: personId });
    expect(view.bills.map(({ invoice }) => invoice)).toEqual([bill!.invoice]);
    expect((await ayesha.browser.go(`/runs/${made[0]!.run_id}`)).html).toContain("Started by a supplier");
    expect((await desk("Bilal in karachi-foods").browser.go(`/runs/${made[0]!.run_id}`)).status).toBe(404);
  });

  it("S10: the morning starts one run in each company, each with its own clerk's vault, and a second timer starts none", async () => {
    const both = [desk("Ayesha in karachi-foods"), desk("Sana in lahore-traders")];
    const before = await runs();
    for (const one of both) await morningComes(one);
    await world.tick();
    await world.tick();
    const made = await newRuns(before, 2);
    expect(made).toHaveLength(2);
    for (const { label, browser, session } of both) {
      const run = made.find(({ org_id }) => org_id === browser.seat.companyId)!;
      expect(run, label).toMatchObject({ user_id: browser.seat.personId, trigger: "morning", failure: null });
      const [view, own] = [await world.session(run.session_id!), await world.session(session)];
      expect(view, label).toMatchObject({ company: browser.seat.companyId, person: browser.seat.personId });
      expect(view.bills.map(({ invoice }) => invoice), label).toEqual(own.bills.map(({ invoice }) => invoice));
      // The permission stays, because tomorrow's run needs it.
      expect(await vaultOf({ browser } as Desk), label).toMatchObject({ has_credential: true });
    }
  });

  it("S12: a month-end job belongs to one company: another one can't read it or go on with it under the same ID, and a colleague can", async () => {
    const JOB = thisMonthsJob();
    type Job = { state: string; next_group: number; sessions: { person: string; start: string }[]; bills: { invoice: string }[]; progress: { text: string } };
    const [bilal, noor, sana] = [desk("Bilal in karachi-foods"), desk("Noor in karachi-foods"), desk("Sana in lahore-traders")];
    const vaultOfDesk = async ({ browser: { seat } }: Desk) => (await vaults()).find(({ org_id, user_id }) => org_id === seat.companyId && user_id === seat.personId)!.vault_id;
    const jobFor = async (one: Desk) => {
      const { status, body } = await world.host(`vaults/${await vaultOfDesk(one)}/jobs/${JOB}`);
      return { status, job: body as Job };
    };
    const billsOf = async ({ browser: { seat } }: Desk) => new Set((await world.records<{ invoice_number: string }>(`SELECT invoice_number FROM public.supplier_invoices WHERE org_id = '${seat.companyId}'`)).map(({ invoice_number }) => invoice_number));

    const first = await bilal.browser.startJob(JOB);
    await bilal.browser.ended(first.url.pathname);
    const { job: karachi } = await jobFor(bilal);
    expect(karachi).toMatchObject({ state: "paused", next_group: 2, sessions: [{ person: bilal.browser.seat.personId }] });
    const theirs = await billsOf(bilal);
    expect(karachi.bills.every(({ invoice }) => theirs.has(invoice))).toBe(true);

    // Lahore, with the same ID: it reads nothing, and what it sends about Karachi's job starts nothing.
    expect((await jobFor(sana)).status).toBe(404);
    expect((await world.host(`vaults/${await vaultOfDesk(sana)}/jobs`)).body).toEqual({ jobs: [] });
    expect((await sana.browser.go(first.url.pathname)).status).toBe(404);
    const page = (await sana.browser.go(`/jobs/${JOB}`)).html;
    expect([...theirs].filter((invoice) => page.includes(invoice))).toEqual([]);
    const before = (await runs()).length;
    const wishes = { vault_id: await vaultOfDesk(bilal), org_id: bilal.browser.seat.companyId, company: bilal.browser.seat.companyId, group: "2", batch: "2" };
    expect((await sana.browser.startJob(JOB, { holder: "1", ...wishes })).url.pathname).toBe(`/jobs/${JOB}`);
    expect(await runs()).toHaveLength(before);

    // Its own job under this ID has its own bills, and Karachi's doesn't notice.
    const own = await sana.browser.startJob(JOB, wishes);
    await sana.browser.ended(own.url.pathname);
    const { job: lahore } = await jobFor(sana);
    const hers = await billsOf(sana);
    expect(lahore.sessions.map(({ person }) => person)).toEqual([sana.browser.seat.personId]);
    expect(lahore.bills.length).toBeGreaterThan(0);
    expect(lahore.bills.every(({ invoice }) => hers.has(invoice))).toBe(true);
    expect((await jobFor(bilal)).job).toEqual(karachi);

    // A colleague sees it and goes on, with the progress file and in their own name.
    const seen = (await noor.browser.go(`/jobs/${JOB}`)).html;
    expect(seen).toContain("Go on with group 2");
    const next = await noor.browser.startJob(JOB);
    await noor.browser.ended(next.url.pathname);
    expect((await jobFor(noor)).job).toMatchObject({ sessions: [{ person: bilal.browser.seat.personId, start: "new" }, { person: noor.browser.seat.personId, start: "progress" }] });
    expect((await jobFor(sana)).job).toEqual(lahore);
  });

  it("S11: a clerk who was removed: the refresh is refused, the run stops before any tool call, and the portal says sign in again", async () => {
    const sana = desk("Sana in lahore-traders");
    const { companyId, personId } = sana.browser.seat;
    // Today's morning has been already (S10), and a company has one a day. So the next run is a bill's.
    const [bill] = (await world.session(sana.session)).bills;
    const news = { company: "lahore-traders", invoice_number: bill!.invoice };
    const before = await runs();
    await world.signIns(`DELETE FROM "member" WHERE "userId" = '${personId}'`);
    expect((await world.webhook("lahore-traders", news)).status).toBe(202);
    const made = await newRuns(before);
    expect(made).toHaveLength(1);
    // The reason is the sign-in server's own: the permission was really tried.
    expect(made[0]).toMatchObject({ org_id: companyId, user_id: personId, trigger: "invoice", session_id: null, failure: expect.stringContaining("no longer a member") });
    // A run's session has the run's ID. There is none, so no tool was ever called.
    expect((await world.host(`sessions/sess_${made[0]!.run_id.replaceAll("-", "")}`)).status).toBe(404);
    expect(await vaultOf(sana)).toMatchObject({ has_credential: false });
    const [schedule] = await world.signIns(`SELECT "state", "reason" FROM "triage_schedule" WHERE "organizationId" = '${companyId}'`);
    expect(schedule).toMatchObject({ state: "needs_sign_in" });
    const page = await sana.browser.go("/");
    expect(page.html).toContain("Please sign in again");
    expect(page.html).toContain("Sign in");
    expect(page.html).not.toMatch(/That didn(&#39;|')t work|sess_/);
    // Nothing more starts for this company, and a colleague sees why.
    expect((await world.webhook("lahore-traders", news)).status).toBe(202);
    await morningComes(sana);
    await world.tick();
    await new Promise((resolve) => setTimeout(resolve, 8000));
    expect(await runs()).toHaveLength(before.length + 1);
    const noor = desk("Noor in lahore-traders");
    expect((await noor.browser.go("/")).html).toContain("Sign in again to go on: Sana Malik");
  });

  it("turning it off takes the permission away for good", async () => {
    const ayesha = desk("Ayesha in karachi-foods");
    expect(await turn(ayesha, "off")).toContain("Turn it on");
    await expect.poll(() => vaultOf(ayesha), SOON).toMatchObject({ has_credential: false, still_to_revoke: 0 });
    const [tokens] = (await world.signIns('SELECT sum("revoked" IS NULL) AS alive FROM "oauthRefreshToken"')) as [{ alive: number }];
    expect(tokens.alive).toBe(0);
  });
});

// These two change who works where, so they come last.
describe("the session matrix, when somebody leaves", () => {
  const refused = async ({ label, browser, path }: Desk, formToken: string) => {
    const before = (await runs()).length;
    const answers = [await browser.go("/runs", { form_token: formToken, start_key: randomUUID(), batch: "1" }), await browser.go(path), await browser.go("/")];
    expect(answers[0]!.status, label).toBe(403);
    expect(answers[0]!.html, label).toContain("not a member of this company any more");
    for (const { html } of answers) expect(html, label).not.toMatch(/sess_|Your runs/);
    expect(await runs(), label).toHaveLength(before);
    // Signing in again doesn't help either.
    await expect(browser.signIn(), label).rejects.toThrow();
  };

  it("S5: a removed person starts nothing and sees nothing, and their colleague still does", async () => {
    const ayesha = desk("Ayesha in karachi-foods");
    const formToken = await ayesha.browser.formToken();
    await world.signIns(`DELETE FROM "member" WHERE "userId" = '${ayesha.browser.seat.personId}'`);
    await refused(ayesha, formToken);
    expect((await desk("Bilal in karachi-foods").browser.go("/")).html).toContain("Your runs");
  });

  it("S6: when a company leaves Stockroom, nobody starts anything for it, and the other company goes on", async () => {
    // Sana, the other one there, was removed in S11.
    const gone = desk("Noor in lahore-traders");
    const formToken = await gone.browser.formToken();
    await world.signIns(`DELETE FROM "member" WHERE "organizationId" = '${gone.browser.seat.companyId}'`);
    await refused(gone, formToken);
    // The same person, at their other company.
    const noor = desk("Noor in karachi-foods");
    const started = await noor.browser.start();
    expect(started.url.pathname).toMatch(/^\/runs\//);
    expect(await noor.browser.ended(started.url.pathname)).toContain("What is written down");
    expect(started.url.origin).toBe(PORTAL);
  });
});
