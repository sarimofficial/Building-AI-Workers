import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Browser, PORTAL, startWorld, type World } from "./world.ts";

// The session matrix: five people in two companies, each with a run of their own, and every one of them trying every
// other one's. The rows S1 to S8 are in ../../NOTES.md. Here nothing is pretend: real sign-ins, tokens, vaults and rows.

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
type RunRow = { run_id: string; org_id: string; user_id: string; vault_id: string; session_id: string | null };
type VaultRow = { org_id: string; user_id: string; vault_id: string };

let world: World;
let desks: Desk[];
const runs = () => world.records<RunRow>("SELECT run_id, org_id, user_id, vault_id, session_id FROM public.runs ORDER BY created_at");
const vaults = () => world.records<VaultRow>("SELECT org_id, user_id, vault_id FROM public.vaults");
const textOf = (page: string) => page.replace(/<style[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const desk = (label: string) => desks.find((one) => one.label === label)!;

beforeAll(async () => {
  world = await startWorld([...COMPANIES], PEOPLE);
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
// When a row fails, what the three servers said last is the first thing to read.
afterEach(({ task }) => {
  if (task.result?.state === "fail") console.error(world.lastWords());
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
    await expect.poll(async () => (await runs()).filter(({ session_id }) => session_id).length, { timeout: 40_000, interval: 1000 }).toBe(before + 3);
    for (const { run_id } of (await runs()).slice(before)) await browser.ended(`/runs/${run_id}`);
  });

  it("leaves nothing behind: each vault is empty, and the connector refuses every long token that a session had", async () => {
    const state = async () => Promise.all((await vaults()).map(async ({ vault_id }) => (await world.host(`vaults/${vault_id}`)).body as { has_credential: boolean; still_to_revoke: number }));
    await expect.poll(async () => (await state()).every((vault) => !vault.has_credential && vault.still_to_revoke === 0), { timeout: 30_000, interval: 1000 }).toBe(true);
    const [tokens] = world.signIns('SELECT count(*) AS given, sum("revoked" IS NULL) AS alive FROM "oauthRefreshToken"') as [{ given: number; alive: number }];
    expect(tokens.given).toBeGreaterThanOrEqual(6);
    expect(tokens.alive).toBe(0);
  });
});

// These two change who works where, so they come last.
describe("the session matrix, when somebody leaves", () => {
  const refused = async ({ label, browser, path }: Desk, formToken: string) => {
    const before = (await runs()).length;
    const answers = [await browser.go("/runs", { form_token: formToken, batch: "1" }), await browser.go(path), await browser.go("/")];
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
    world.signIns(`DELETE FROM "member" WHERE "userId" = '${ayesha.browser.seat.personId}'`);
    await refused(ayesha, formToken);
    expect((await desk("Bilal in karachi-foods").browser.go("/")).html).toContain("Your runs");
  });

  it("S6: when a company leaves Stockroom, nobody starts anything for it, and the other company goes on", async () => {
    const gone = [desk("Sana in lahore-traders"), desk("Noor in lahore-traders")];
    const formTokens = await Promise.all(gone.map(({ browser }) => browser.formToken()));
    world.signIns(`DELETE FROM "member" WHERE "organizationId" = '${gone[0]!.browser.seat.companyId}'`);
    for (const [index, one] of gone.entries()) await refused(one, formTokens[index]!);
    // The same person, at their other company.
    const noor = desk("Noor in karachi-foods");
    const started = await noor.browser.start();
    expect(started.url.pathname).toMatch(/^\/runs\//);
    expect(await noor.browser.ended(started.url.pathname)).toContain("What is written down");
    expect(started.url.origin).toBe(PORTAL);
  });
});
