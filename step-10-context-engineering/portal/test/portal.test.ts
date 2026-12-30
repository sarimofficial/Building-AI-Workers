import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { plain } from "../src/html.ts";
import worker from "../src/index.ts";
import { AYESHA, BILAL, PORTAL, pretend, SANA, type Someone } from "./pretend.ts";

let world: ReturnType<typeof pretend>;
beforeEach(() => void (world = pretend()));
afterEach(() => {
  vi.useRealTimers();
  world.restore();
  // After every test here: a permission a person gave is in their vault, or it was taken back. Never lost on the way.
  expect(world.loose()).toHaveLength(world.state.revokeDown ? 1 : 0);
});
const browserOf = (person: Someone) => new world.Browser(person).signIn();
const sessionOf = (run: number) => world.sessions.get(world.runs[run]!.session_id!)!;
const lent = () => [...world.tokens].filter(([, { scope }]) => scope !== "runs:own").map(([token]) => token);

const AGREES = { reason: "All agree.", code: "agrees", also: [], question: null, warning: null };
const waiting = (run: number) =>
  Object.assign(sessionOf(run), {
    status: "idle",
    stop_reason: { type: "requires_action", answer_before: "2026-12-24T12:00:00Z" },
    questions: [
      { tool: "submit_triage", tool_use_id: "call_1", bills: [{ invoice: "INV-1", worker_says: "match", list_will_say: "match", held_back: false, ...AGREES }] },
      { tool: "propose_ready_to_pay", tool_use_id: "call_2", invoice: "INV-1", invoice_date: "2026-12-01", supplier: "S-101", order: "PO-1", total: 125000.5, reason: "All agree." },
    ],
  });
const KEY = "11111111-1111-4111-8111-111111111111";
const YES = { "answer:call_1": "allow", "answer:call_2": "deny" };

describe("signing in", () => {
  it("shows nobody anything before they sign in, and does nothing for them", async () => {
    const nobody = new world.Browser(null);
    const page = await nobody.go("/");
    expect(page.html).toContain('href="/sign-in"');
    expect(page.html).not.toContain("Your runs");
    for (const path of ["/runs/11111111-1111-4111-8111-111111111111"]) expect((await nobody.send(path)).headers.get("location")).toBe("/");
    expect((await nobody.send("/runs", { batch: "1" })).headers.get("location")).toBe("/");
    expect(world.asked).toHaveLength(0);
  });

  it("asks for the list of runs only, with a one-time number, PKCE and nothing secret in the address", async () => {
    const response = await new world.Browser(AYESHA).send("/sign-in");
    const to = new URL(response.headers.get("location")!);
    expect(`${to.origin}${to.pathname}`).toBe(`${env.CONNECTOR_URL}/api/auth/oauth2/authorize`);
    expect(Object.fromEntries(to.searchParams)).toEqual({
      response_type: "code",
      client_id: "stockroom-portal",
      redirect_uri: `${PORTAL}/callback`,
      scope: "runs:own",
      state: expect.stringMatching(/^[\w-]{43}$/),
      resource: `${env.CONNECTOR_URL}/mcp`,
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge_method: "S256",
    });
    expect(to.href).not.toContain(env.PORTAL_CLIENT_SECRET);
  });

  it("gives the browser only a random number, in a cookie no script and no other site can use, and a new one at the sign-in", async () => {
    const browser = new world.Browser(AYESHA);
    const first = await browser.send("/sign-in");
    expect(first.headers.get("set-cookie")).toMatch(/^__Host-visit=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
    const before = browser.cookie;
    const back = await browser.send(browser.back(first.headers.get("location")!));
    expect(back.headers.get("set-cookie")).toMatch(/^__Host-visit=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
    expect(browser.cookie).not.toBe(before);
    // The number from before the sign-in, which somebody could have planted, opens nothing.
    expect(await (await browser.send("/", undefined, { cookie: before })).text()).not.toContain("Your runs");
    expect((await browser.go("/")).html).toContain("Karachi Foods");
  });

  it("takes an answer from the sign-in server once, and only in the browser that left with it", async () => {
    const browser = new world.Browser(AYESHA);
    const other = new world.Browser(SANA);
    await other.send("/sign-in");
    const back = browser.back((await browser.send("/sign-in")).headers.get("location")!);
    expect((await other.send(back)).status).toBe(400);
    expect(world.asked).toHaveLength(0);
    expect((await browser.send(back)).status).toBe(303);
    const asked = world.asked.length;
    expect((await browser.send(back)).headers.get("location")).toBe("/");
    expect(world.asked).toHaveLength(asked);
    // An answer that says it is from another sign-in server is not taken.
    const third = new world.Browser(AYESHA);
    const forged = new URL(third.back((await third.send("/sign-in")).headers.get("location")!));
    forged.searchParams.set("iss", "https://evil.example/api/auth");
    expect(await (await third.send(forged.href)).text()).toContain("You were not signed in");
    expect(world.asked).toHaveLength(asked);
  });

  it("renews who is there without a page, and ends the visit when the person is signed out over there", async () => {
    const browser = await browserOf(AYESHA);
    vi.useFakeTimers({ now: Date.now() + 14 * 60_000 + 40_000, toFake: ["Date"] });
    const page = await browser.go("/");
    expect(page.trips).toEqual(["runs:own, quiet"]);
    expect(page.html).toContain("Your runs");
    vi.setSystemTime(Date.now() + 15 * 60_000);
    browser.person = null;
    const ended = await browser.go("/");
    expect(ended.html).toContain("Your sign-in has ended");
    expect(browser.cookie).toBe("");
  });

  it("somebody else at the same browser gets a visit of their own, and nothing the first person wanted is done", async () => {
    const browser = await browserOf(AYESHA);
    const formToken = await browser.formToken();
    const cookie = browser.cookie;
    // The token for the lists has little time left, so the start goes to find out who is there first.
    vi.useFakeTimers({ now: Date.now() + 12 * 60_000, toFake: ["Date"] });
    browser.person = SANA;
    const page = await browser.go("/runs", { form_token: formToken, batch: "1", start_key: crypto.randomUUID() });
    expect(page.path).toBe("/");
    expect(page.html).toContain("Lahore Traders");
    expect(world.runs).toHaveLength(0);
    expect(world.started).toHaveLength(0);
    browser.cookie = cookie;
    expect((await browser.go("/")).html).not.toContain("Your runs");
  });

  it("signs out here first, and then over there", async () => {
    const browser = await browserOf(AYESHA);
    const cookie = browser.cookie;
    const page = await browser.go("/sign-out", { form_token: await browser.formToken() });
    expect(page.path).toBe(`${env.CONNECTOR_URL}/api/auth/oauth2/end-session?client_id=stockroom-portal&post_logout_redirect_uri=${encodeURIComponent(`${PORTAL}/`)}`);
    browser.cookie = cookie;
    expect((await browser.go("/")).html).not.toContain("Your runs");
  });
});

describe("starting a run", () => {
  it("makes the person's vault once, fills it, and starts one session with that vault alone", async () => {
    const browser = await browserOf(AYESHA);
    const first = await browser.start();
    expect(first.trips).toEqual(["payables:read offline_access"]);
    expect(first.path).toBe(`/runs/${world.runs[0]!.id}`);
    expect(first.html).toContain("The worker is working");
    await browser.start();
    expect(world.vaults.size).toBe(1);
    const [[vault, { company, person, credentials }]] = [...world.vaults] as [[string, { company: string; person: string; credentials: Record<string, any>[] }]];
    expect({ company, person }).toEqual({ company: AYESHA.company, person: AYESHA.id });
    expect(credentials).toHaveLength(2);
    expect(credentials[0]).toEqual({
      mcp_server_url: `${env.CONNECTOR_URL}/mcp`,
      standing: false,
      access_token: lent()[0],
      refresh: { refresh_token: expect.stringMatching(/^refresh-/), token_endpoint: `${env.CONNECTOR_URL}/api/auth/oauth2/token`, revocation_endpoint: `${env.CONNECTOR_URL}/api/auth/oauth2/revoke`, client_id: "stockroom-portal", client_secret: env.PORTAL_CLIENT_SECRET },
    });
    const start = { agent: { id: "agent_1", version: 3 }, environment: { id: "env_1", version: 2 }, vault_ids: [vault], trigger: "portal", batch: 1, outer_loop: true };
    expect(world.started).toEqual(world.runs.map(({ id: run_id }) => ({ ...start, run_id })));
  });

  it("never reads a vault, a company, a person or a budget from the browser", async () => {
    const [ayesha, bilal, sana] = [await browserOf(AYESHA), await browserOf(BILAL), await browserOf(SANA)];
    await bilal.start();
    await sana.start();
    const theirs = [...world.vaults.keys()];
    for (const vault of theirs) {
      await ayesha.start({ vault_id: vault, vault_ids: vault, company: SANA.company, org_id: SANA.company, person: BILAL.id, user_id: BILAL.id, budget_usd: "99", session_id: world.runs[0]!.session_id! });
      const last = world.started.at(-1) as { vault_ids: string[] };
      expect(world.vaults.get(last.vault_ids[0]!)).toMatchObject({ company: AYESHA.company, person: AYESHA.id });
      expect(Object.keys(last).sort()).toEqual(["agent", "batch", "environment", "outer_loop", "run_id", "trigger", "vault_ids"]);
    }
    expect(world.vaults.size).toBe(3);
  });

  it("does nothing when the permission turns out to be somebody else's", async () => {
    const browser = await browserOf(AYESHA);
    const formToken = await browser.formToken();
    for (const other of [BILAL, SANA, { ...AYESHA, company: SANA.company }]) {
      browser.person = other;
      const page = await browser.go("/runs", { form_token: formToken, batch: "1", start_key: KEY });
      expect(page.status).toBe(409);
      expect(page.html).toContain("somebody else or for another company");
    }
    expect(world.takenBack).toEqual(world.refreshTokens);
    expect(world.takenBack).toHaveLength(3);
    expect(world.vaults.size + world.runs.length + world.started.length).toBe(0);
  });

  it("starts one run for one permission, however often the browser comes back with it", async () => {
    const browser = await browserOf(AYESHA);
    const back = browser.back((await browser.send("/runs", { form_token: await browser.formToken(), batch: "1", start_key: KEY })).headers.get("location")!);
    expect((await browser.send(back)).headers.get("location")).toBe(`/runs/${world.runs[0]!.id}`);
    const asked = world.asked.length;
    expect((await browser.send(back)).headers.get("location")).toBe("/");
    expect(world.asked).toHaveLength(asked);
    expect(world.runs).toHaveLength(1);
  });

  it("starts one run when the button is pressed twice", async () => {
    const browser = await browserOf(AYESHA);
    const form = { form_token: await browser.formToken(), batch: "1", start_key: KEY };
    const [first, second] = [await browser.go("/runs", form), await browser.go("/runs", form)];
    expect(second.path).toBe(first.path);
    expect(world.runs).toHaveLength(1);
    expect(world.started).toHaveLength(1);
    // The program's first look at it is on its way, once.
    expect(world.sent).toEqual([{ delaySeconds: 20, body: { kind: "look", orgId: AYESHA.company, userId: AYESHA.id, requestId: expect.any(String), runId: world.runs[0]!.id, look: 1 } }]);
  });

  it("takes a permission back at once when it doesn't get to the vault, whatever the reason", async () => {
    const browser = await browserOf(AYESHA);
    world.state.refuseVault = "The credential was not saved.";
    expect((await browser.start()).html).toContain("The credential was not saved");
    expect(world.takenBack).toHaveLength(1);
    Object.assign(world.state, { refuseVault: "", hostDown: true });
    expect((await browser.start()).status).toBe(502);
    expect(world.takenBack).toHaveLength(2);
    // An answer to a run that no longer waits.
    world.state.hostDown = false;
    await browser.start();
    expect((await browser.go(`/runs/${world.runs[0]!.id}/answers`, { form_token: await browser.formToken(), ...YES })).html).toContain("The worker is working");
    expect(world.takenBack).toHaveLength(3);
    expect(world.answered).toHaveLength(0);
  });

  it("finishes the handover when the person closes the page halfway", async () => {
    const browser = await browserOf(AYESHA);
    const back = browser.back((await browser.send("/runs", { form_token: await browser.formToken(), batch: "1", start_key: KEY })).headers.get("location")!);
    // Cloudflare waits for what was given to waitUntil, and for nothing else.
    const kept: Promise<unknown>[] = [];
    void worker.fetch(new Request(new URL(back, PORTAL), { headers: { cookie: browser.cookie } }) as Parameters<typeof worker.fetch>[0], world.env, { waitUntil: (work: Promise<unknown>) => void kept.push(work) } as unknown as ExecutionContext);
    expect(kept).toHaveLength(1);
    await Promise.all(kept);
    expect(world.refreshTokens).toHaveLength(1);
    expect(world.started).toHaveLength(1);
    expect(world.runs[0]!.session_id).toMatch(/^sess_/);
  });

  it("still tells the person what went wrong when the permission can't be taken back", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const browser = await browserOf(AYESHA);
    Object.assign(world.state, { refuseVault: "The credential was not saved.", revokeDown: true });
    expect((await browser.start()).html).toContain("The credential was not saved");
    expect(quiet.mock.calls.flat().join(" ")).toMatch(/could not be taken back/);
    expect(quiet.mock.calls.flat().join(" ")).not.toContain("refresh-");
    quiet.mockRestore();
  });

  it("does nothing when the person doesn't give the permission", async () => {
    const browser = await browserOf(AYESHA);
    const formToken = await browser.formToken();
    browser.person = null;
    expect((await browser.go("/runs", { form_token: formToken, batch: "1", start_key: KEY })).html).toContain("Nothing was done");
    expect(world.vaults.size + world.runs.length).toBe(0);
  });

  it("stops a person who left the company, before the sign-in server and after it", async () => {
    const browser = await browserOf(AYESHA);
    const formToken = await browser.formToken();
    world.state.removed.add(AYESHA.id);
    const page = await browser.go("/runs", { form_token: formToken, batch: "1", start_key: KEY });
    expect(page.status).toBe(403);
    expect(page.trips).toEqual([]);
    // The page asks to sign in again. It doesn't look like something broke.
    expect(page.html).toContain("Please sign in again. You are not a member of this company any more.");
    expect(page.html).toContain('href="/sign-in"');
    expect(page.html).not.toContain("That didn&#39;t work");
    expect(browser.cookie).toBe("");

    const other = await browserOf(BILAL);
    const away = await other.send("/runs", { form_token: await other.formToken(), batch: "1", start_key: KEY });
    world.state.removed.add(BILAL.id);
    expect((await other.go(other.back(away.headers.get("location")!))).html).toContain("not a member of this company any more");
    expect(world.vaults.size + world.runs.length).toBe(0);
  });

  it("says why a session didn't start, and keeps the run in the list", async () => {
    world.state.refuseStart = "This company has used its money for today.";
    const page = await (await browserOf(AYESHA)).start();
    expect(page.html).toContain("It did not start: This company has used its money for today.");
    expect(world.runs[0]).toMatchObject({ session_id: null, failure: "This company has used its money for today" });
  });

  it("needs a form of its own: another website, an old form or a wrong group does nothing", async () => {
    const browser = await browserOf(AYESHA);
    const form_token = await browser.formToken();
    const good = { form_token, batch: "1", start_key: KEY };
    for (const [form, headers, status] of [
      [good, { origin: "https://evil.example" }, 403],
      [good, { origin: "null" }, 403],
      [{ batch: "1" }, {}, 403],
      [{ ...good, form_token: "x".repeat(43) }, {}, 403],
      [{ ...good, form_token: await (await browserOf(SANA)).formToken() }, {}, 403],
      [{ ...good, batch: "0" }, {}, 400],
      [{ ...good, start_key: "1" }, {}, 400],
      [{ form_token, batch: "1" }, {}, 400],
      [{ form_token }, {}, 400],
    ] as const) {
      for (const path of ["/runs", ...(status === 403 ? ["/sign-out"] : [])]) expect((await browser.send(path, form as Record<string, string>, headers)).status, JSON.stringify([path, headers])).toBe(status);
    }
    for (const path of ["/runs", "/sign-out"]) expect((await browser.send(path)).status).toBe(404);
    expect(world.runs).toHaveLength(0);
    expect((await browser.go("/")).html).toContain("Your runs");
  });
});

describe("a run belongs to the person who started it", () => {
  it("nobody else finds it: not a colleague, not a manager, not another company", async () => {
    const ayesha = await browserOf(AYESHA);
    await ayesha.start();
    waiting(0);
    const path = `/runs/${world.runs[0]!.id}`;
    for (const person of [BILAL, SANA]) {
      const browser = await browserOf(person);
      const seen = await browser.go(path);
      expect(seen.status).toBe(404);
      expect(seen.html).not.toContain("INV-1");
      expect((await browser.go("/")).html).toContain("You have no runs yet");
      const answered = await browser.go(`${path}/answers`, { form_token: await browser.formToken(), ...YES });
      expect(answered.status).toBe(404);
      // They aren't even asked for a permission.
      expect(answered.trips).toEqual([]);
    }
    expect(world.answered).toHaveLength(0);
    // Nobody's permission was put anywhere for it either.
    expect([...world.vaults.values()].map((vault) => vault.credentials.length)).toEqual([1]);
    expect((await ayesha.go(path)).html).toContain("INV-1");
  });

  it("isn't shown when the list and the host disagree about whose it is", async () => {
    const ayesha = await browserOf(AYESHA);
    await ayesha.start();
    waiting(0);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const wrong of [{ person: BILAL.id }, { person: AYESHA.id, company: SANA.company }]) {
      Object.assign(sessionOf(0), wrong);
      const page = await ayesha.go(`/runs/${world.runs[0]!.id}`);
      expect(page.status).toBe(404);
      expect(page.html).not.toContain("INV-1");
      expect((await ayesha.go(`/runs/${world.runs[0]!.id}/answers`, { form_token: await ayesha.formToken(), ...YES })).status).toBe(404);
    }
    expect(quiet).toHaveBeenCalledTimes(4);
    quiet.mockRestore();
    expect(world.answered).toHaveLength(0);
  });

  it("sends all the answers at once, with a new permission in the person's own vault", async () => {
    const ayesha = await browserOf(AYESHA);
    await ayesha.start();
    waiting(0);
    const path = `/runs/${world.runs[0]!.id}`;
    const page = await ayesha.go(path);
    expect(page.html).toContain("Rs 125,000.50");
    expect(page.html.match(/type="radio"/g)).toHaveLength(4);
    const sent = await ayesha.go(`${path}/answers`, { form_token: await ayesha.formToken(), ...YES });
    expect(sent.trips).toEqual(["payables:read offline_access"]);
    expect(sent.path).toBe(path);
    expect(world.answered).toEqual([{ session: world.runs[0]!.session_id, answers: [{ tool_use_id: "call_1", result: "allow" }, { tool_use_id: "call_2", result: "deny" }] }]);
    expect([...world.vaults.values()][0]!.credentials).toHaveLength(2);
    for (const wrong of [{}, { "answer:call_1": "maybe" }]) expect((await ayesha.send(`${path}/answers`, { form_token: await ayesha.formToken(), ...wrong } as Record<string, string>)).status).toBe(400);
  });

  it("shows the run when the button was pressed twice and the worker is at its next question already", async () => {
    const ayesha = await browserOf(AYESHA);
    await ayesha.start();
    waiting(0);
    const path = `/runs/${world.runs[0]!.id}`;
    const form = { form_token: await ayesha.formToken(), ...YES };
    await ayesha.go(`${path}/answers`, form);
    const [, proposal] = sessionOf(0).questions;
    Object.assign(sessionOf(0), { questions: [{ ...proposal, tool_use_id: "call_9" }] });
    const again = await ayesha.go(`${path}/answers`, form);
    expect(again.status).toBe(200);
    expect(again.path).toBe(path);
    expect(again.html).toContain("Rs 125,000.50");
    // The old answer reached nobody, and its permission no vault.
    expect(world.answered).toHaveLength(1);
    expect([...world.vaults.values()][0]!.credentials).toHaveLength(2);
  });
});

describe("what a page shows", () => {
  const EVIL = `<script>alert(1)</script><img src=x onerror=alert(1)>"'><form action="https://evil.example">`;

  it("everything from a session as plain text, and lets no script run", async () => {
    const ayesha = await browserOf({ ...AYESHA, name: `Ayesha ${EVIL}` });
    await ayesha.start();
    const evil = { invoice: EVIL, reason: EVIL, code: EVIL, also: [EVIL], question: EVIL, warning: EVIL };
    const states = [
      { status: "idle", stop_reason: { type: "requires_action" }, questions: [
        { tool: "submit_triage", tool_use_id: EVIL, bills: [{ ...evil, worker_says: EVIL, list_will_say: EVIL, held_back: true }] },
        { tool: "propose_ready_to_pay", tool_use_id: EVIL, ...evil, invoice_date: EVIL, supplier: EVIL, order: EVIL, total: 5 },
      ] },
      { status: "terminated", stop_reason: { type: EVIL, message: EVIL }, questions: [], bills: [{ ...evil, verdict: EVIL, held_back: false }, { ...evil, verdict: "needs a person", held_back: false }], warning: EVIL, proposals: [{ invoice: EVIL, outcome: EVIL, why: EVIL }], records_read_at: EVIL },
    ];
    for (const state of states) {
      Object.assign(sessionOf(0), state);
      const { html, headers } = await ayesha.go(`/runs/${world.runs[0]!.id}`);
      expect(html).toContain("&lt;script&gt;");
      expect(html).not.toMatch(/<script|<img|<form action|onerror=alert\(1\)>"/);
      const policy = headers.get("content-security-policy")!;
      expect(policy).toMatch(/^default-src 'none'; style-src 'nonce-[0-9a-f]{32}'; form-action 'self' http:\/\/localhost:8787; frame-ancestors 'none'; base-uri 'none'$/);
      expect(Object.fromEntries(headers)).toMatchObject({ "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "x-frame-options": "DENY" });
    }
  });

  it("marks characters that nobody can see", () => {
    expect(plain("INV-1\u202e002\u200b\u0000")).toBe("INV-1\u25a1002\u25a1\u25a1");
    expect(plain("line one\r\nline two")).toBe("line one line two");
    expect(plain("چاول 5 کلو")).toBe("چاول 5 کلو");
  });

  it("beside a bill: the warning first, then the reason, what else is wrong, and what to find out (step 09)", async () => {
    const ayesha = await browserOf(AYESHA);
    await ayesha.start();
    const bill = { invoice: "INV-1", reason: "RICE is billed at 60 and was ordered at 50", code: "price_differs", also: ["total_wrong", "supplier_message"], question: "Did you agree on another price?", warning: "Call them on a number you already had." };
    const shown = '<strong class="bad">Call them on a number you already had.</strong><br>RICE is billed at 60 and was ordered at 50<br>Also: the total is wrong too, the supplier wrote something on it.<br><strong>Find out:</strong> Did you agree on another price?';
    Object.assign(waiting(0), { questions: [{ tool: "submit_triage", tool_use_id: "call_1", bills: [{ ...bill, worker_says: "mismatch", list_will_say: "mismatch", held_back: false }] }] });
    expect((await ayesha.go(`/runs/${world.runs[0]!.id}`)).html).toContain(shown);
    Object.assign(sessionOf(0), { status: "terminated", stop_reason: { type: "end_turn" }, questions: [], bills: [{ ...bill, verdict: "mismatch", held_back: false }] });
    expect((await ayesha.go(`/runs/${world.runs[0]!.id}`)).html).toContain(shown);
  });

  it("why a run ended early, what is done, what is left, and a button for a new run", async () => {
    const ayesha = await browserOf(AYESHA);
    await ayesha.start();
    Object.assign(sessionOf(0), {
      status: "terminated",
      stop_reason: { type: "permission_ended", message: "refused" },
      batches: 2,
      bills: [{ invoice: "INV-1", verdict: "match", held_back: false, ...AGREES }, { invoice: "INV-2", verdict: "needs a person", held_back: false, ...AGREES, reason: "The run stopped before this bill." }],
    });
    const { html } = await ayesha.go(`/runs/${world.runs[0]!.id}`);
    expect(html).toContain("your permission could not be renewed");
    expect(html).toContain("INV-1");
    expect(html).toContain("1 bill needs a person: INV-2.");
    expect(html).toContain("Start a new run for these bills");
    expect(html).toContain("Check group 2");
    // A session that did all its work has no reason to run again.
    Object.assign(sessionOf(0), { stop_reason: { type: "end_turn" }, batches: 1 });
    expect((await ayesha.go(`/runs/${world.runs[0]!.id}`)).html).not.toContain("Start a new run");
  });

  it("no token, key or vault ID, in any page, address or header", async () => {
    const ayesha = await browserOf(AYESHA);
    const seen: string[] = [];
    const keep = async (page: Promise<{ html: string; headers: Headers }>) => {
      const { html, headers } = await page;
      seen.push(html, JSON.stringify([...headers]));
    };
    await keep(ayesha.go("/"));
    await keep(ayesha.start());
    await keep(ayesha.go(`/runs/${world.runs[0]!.id}`));
    waiting(0);
    await keep(ayesha.go(`/runs/${world.runs[0]!.id}`));
    await keep(ayesha.go(`/runs/${world.runs[0]!.id}/answers`, { form_token: await ayesha.formToken(), ...YES }));
    const secrets = [...world.tokens.keys(), ...[...world.vaults.values()].flatMap((vault) => vault.credentials.map((one) => one.refresh.refresh_token as string)), ...world.vaults.keys(), env.HOST_API_KEY, env.PORTAL_CLIENT_SECRET];
    expect(secrets.length).toBeGreaterThan(5);
    for (const secret of secrets) expect(seen.some((text) => text.includes(secret))).toBe(false);
    // Each secret went to the one server it is for, and the token that a run gets was kept nowhere here.
    for (const { url, headers, body } of world.asked) {
      const all = body + JSON.stringify([...headers]);
      if (!url.startsWith(env.HOST_URL)) expect(all).not.toContain(env.HOST_API_KEY);
      for (const token of lent()) if (all.includes(token)) expect(url).toMatch(new RegExp(`^${env.HOST_URL}/v1/vaults/vlt_[0-9a-f]{32}/credentials$`));
    }
    const visit = exports.Visit.getByName(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ayesha.cookie.split("=")[1]!))).toHex());
    const kept = JSON.stringify(await visit.read());
    expect(kept).toContain("Ayesha");
    for (const token of lent()) expect(kept).not.toContain(token);
  });

  it("a clear page when the hosted worker or an address isn't there", async () => {
    const ayesha = await browserOf(AYESHA);
    await ayesha.start();
    world.state.hostDown = true;
    const page = await ayesha.go(`/runs/${world.runs[0]!.id}`);
    expect(page.status).toBe(502);
    expect(page.html).toContain("The hosted worker doesn&#39;t answer.");
    for (const path of ["/runs/1", "/admin", `/runs/${world.runs[0]!.id}/events`, "/runs/11111111-1111-4111-8111-111111111111"]) expect((await ayesha.go(path)).status, path).toBe(404);
  });
});

describe("a month-end job", () => {
  const JOB = "month-end-2099-12";
  // Far ahead, because a visit is wiped by a real alarm. With a day that is over by now it would be gone at once.
  beforeEach(() => void vi.useFakeTimers({ now: Date.parse("2099-12-28T05:00:00Z"), toFake: ["Date"] }));
  const press = async (browser: Awaited<ReturnType<typeof browserOf>>, holder: number, more: Record<string, string> = {}) =>
    browser.go("/jobs", { form_token: await browser.formToken(), start_key: crypto.randomUUID(), job: JOB, holder: `${holder}`, ...more });
  const jobOf = (company = "org-karachi") => world.jobs.get(`${company}/${JOB}`)!;
  const pause = (more = {}) => world.jobs.set(`org-karachi/${JOB}`, { ...jobOf(), state: "paused", next_group: 2, ...more });

  it("offers this month's job by the company's clock, and starts it with the job's ID", async () => {
    const browser = await browserOf(AYESHA);
    expect((await browser.go("/")).html).toContain(`href="/jobs/${JOB}"`);
    const before = await browser.go(`/jobs/${JOB}`);
    expect(before.html).toContain("It has not begun");
    expect(before.html).toContain('name="holder" value="0"');
    const run = await press(browser, 0);
    expect(run.path).toMatch(/^\/runs\//);
    expect(run.html).toContain(`href="/jobs/${JOB}"`);
    expect(world.started).toEqual([expect.objectContaining({ job: JOB, job_holder: 0, batch: 1, outer_loop: true })]);
    expect(world.sent).toEqual([expect.objectContaining({ body: expect.objectContaining({ kind: "look", runId: world.runs[0]!.id }) })]);
    vi.setSystemTime(Date.parse("2099-12-31T19:30:00Z"));
    expect((await browser.go("/")).html).toContain('href="/jobs/month-end-2100-01"');
  });

  it("says nothing about jobs when a run is an ordinary one", async () => {
    await (await browserOf(AYESHA)).start();
    expect(world.started[0]).not.toHaveProperty("job");
  });

  it("shows where it stands, also to a colleague, who goes on with the next group in their own name", async () => {
    await press(await browserOf(AYESHA), 0);
    pause();
    const bilal = await browserOf(BILAL);
    const page = await bilal.go(`/jobs/${JOB}`);
    expect(page.html).toContain("- INV-1: match");
    expect(page.html).toContain("a colleague");
    // The colleague's run is not theirs to open.
    expect(page.html).not.toContain(world.runs[0]!.id);
    expect(page.html).toContain("Go on with group 2");
    await press(bilal, 1);
    expect(world.started[1]).toMatchObject({ job: JOB, job_holder: 1, batch: 2 });
    expect(world.runs[1]).toMatchObject({ owner: "u-bilal@org-karachi", batch: 2 });
    expect(jobOf().sessions.map(({ person }) => person)).toEqual(["u-ayesha", "u-bilal"]);
  });

  it("shows another company nothing of it, and gives that company a job of its own under the same ID", async () => {
    await press(await browserOf(AYESHA), 0);
    const sana = await browserOf(SANA);
    const page = await sana.go(`/jobs/${JOB}`);
    expect(page.html).toContain("It has not begun");
    expect(page.html).not.toContain("INV-1");
    expect((await sana.go("/jobs/month-end-2099-11")).status).toBe(404);
    // What the browser says about a company or a vault is never read.
    await press(sana, 0, { company: "org-karachi", vault_id: world.listed.get("u-ayesha@org-karachi")! });
    expect(jobOf().sessions).toHaveLength(1);
    expect(jobOf("org-lahore").sessions.map(({ person }) => person)).toEqual(["u-sana"]);
  });

  it.each([["somebody took it since", {}, 0], ["it is finished", { state: "done", next_group: null }, 1], ["its time was over", { state: "expired" }, 1]])("starts nothing when %s, and takes the permission back", async (_, more, holder) => {
    const browser = await browserOf(AYESHA);
    await press(browser, 0);
    pause(more);
    const page = await press(browser, holder);
    expect(page.path).toBe(`/jobs/${JOB}`);
    expect(world.started).toHaveLength(1);
    expect(world.runs).toHaveLength(1);
  });

  it.each(["month-end-2026-13", "../other", "MONTH-END-2026-12", ""])("refuses the job ID %j", async (job) => {
    const page = await press(await browserOf(AYESHA), 0, { job });
    expect(page.status).toBe(400);
    expect(world.started).toHaveLength(0);
  });

  it.each(["month-end-2031-05", "month-end-2099-11", "month-end-2100-01"])("begins no job for another month, %s, and takes the permission back", async (job) => {
    const browser = await browserOf(AYESHA);
    const page = await press(browser, 0, { job });
    expect(page.status).toBe(404);
    expect(page.html).toContain("There is no such month-end job");
    expect([world.started, world.runs, [...world.jobs.keys()]]).toEqual([[], [], []]);
    expect(world.takenBack).toHaveLength(1);
    // One that began in its own month can still go on in the next.
    await press(browser, 0);
    pause();
    vi.setSystemTime(Date.parse("2099-12-31T19:30:00Z"));
    await press(browser, 1);
    expect(world.started).toHaveLength(2);
  });

  it("leads back to the job when it did not start, when it paused, and when another session went on with it", async () => {
    const browser = await browserOf(AYESHA);
    world.state.refuseStart = "This company's money for today is used up.";
    const failed = await press(browser, 0);
    expect(failed.html).toContain("used up");
    expect(failed.html).toContain(`href="/jobs/${JOB}"`);
    expect(failed.html).not.toContain("Try again");

    world.state.refuseStart = "";
    await press(browser, 0);
    const path = `/runs/${world.runs[1]!.id}`;
    waiting(1);
    world.state.refuseAnswer = "Another session has gone on with this month-end job, so these answers were not taken.";
    const refused = await browser.go(`${path}/answers`, { form_token: await browser.formToken(), ...YES });
    expect(refused.status).toBe(409);
    expect(refused.html).toContain("Another session has gone on");
    expect(refused.html).toContain(`href="/jobs/${JOB}"`);

    const session = sessionOf(1);
    Object.assign(session, { status: "terminated", stop_reason: { type: "connector_down" }, questions: [], job: { ...session.job!, paused: true } });
    const paused = await browser.go(path);
    expect(paused.html).toContain("This group is not finished");
    expect(paused.html).toContain("Go on with the month-end job");
    expect(paused.html).not.toContain("Start a new run");
  });

  it("still shows the runs when the host is down", async () => {
    const browser = await browserOf(AYESHA);
    await browser.start();
    world.state.hostDown = true;
    const page = await browser.go("/");
    expect(page.status).toBe(200);
    expect(page.html).toContain("The month-end jobs can't be shown now");
    expect(page.html).toContain(world.runs[0]!.id);
  });
});
