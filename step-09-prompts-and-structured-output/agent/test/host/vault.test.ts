import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { generateKeyPair } from "jose";
import { describe, expect, it } from "vitest";
import type { TokenAnswer, VaultView } from "../../src/vault.ts";
import { AHEAD, CONNECTOR, connector, token } from "../pretend.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MCP = `${CONNECTOR}/mcp`;
let count = 0;

// One vault with its own pretend connector and its own clock.
async function vaultFor(company = "org-a", person = "bilal") {
  const id = `vlt-${++count}`;
  const server = connector({});
  const clock = { ahead: AHEAD };
  server.state.now = () => Date.now() + clock.ahead;
  const vault = exports.Vault.getByName(id);
  await runInDurableObject(vault, (instance) => {
    instance.outside = { now: () => Date.now() + clock.ahead, sleep: async () => {}, send: server.send };
  });
  await vault.create(id, { company, person });
  const signIn = async (standing = false) => {
    const credential = await server.credential(company, person);
    expect(await vault.put(credential, standing)).toEqual({ ok: true });
    return credential;
  };
  const view = async () => (await vault.view()) as VaultView;
  const tokenFor = async (lease: string) => (await vault.token(lease)) as TokenAnswer;
  // The alarm runs only when the test says so, and only does what is due by the vault's clock.
  const later = async (milliseconds: number) => {
    clock.ahead += milliseconds;
    await runDurableObjectAlarm(vault);
  };
  const alive = () => [...server.grants.values()].filter((grant) => grant.alive).length;
  return { id, server, clock, vault, signIn, view, tokenFor, later, alive };
}

describe("what goes into a vault", () => {
  it("is only this person's own permission in this company, signed by the connector, for reading bills", async () => {
    const v = await vaultFor("org-a", "bilal");
    const stranger = await generateKeyPair("EdDSA");
    const right = await v.server.credential("org-a", "bilal");
    const at = v.server.state.now();
    const bad: [status: number, change: object][] = [
      [403, { access_token: await token("org-a", { person: "hina", at }) }],
      [403, { access_token: await token("org-b", { person: "bilal", at }) }],
      // The portal's own token, with no person behind it.
      [401, { access_token: await token("org-a", { person: "the-portal", at }) }],
      [401, { access_token: await token("org-a", { person: "bilal", at, scope: "runs:own" }) }],
      [401, { access_token: await token("org-a", { person: "bilal", at, scope: "payables:read orders:write" }) }],
      [401, { access_token: await token("org-a", { person: "bilal", at, key: stranger.privateKey }) }],
      [401, { access_token: await token("org-a", { person: "bilal", at, audience: "https://somewhere.example/mcp" }) }],
      [401, { access_token: await token("org-a", { person: "bilal", at: at - HOUR }) }],
      [401, { access_token: "nonsense-nonsense-nonsense" }],
      // A refresh token must never be sent to another host.
      [400, { refresh: { ...right.refresh, token_endpoint: "https://evil.example/token" } }],
      [400, { refresh: { ...right.refresh, revocation_endpoint: "https://evil.example/revoke" } }],
    ];
    for (const [status, change] of bad) expect(await v.vault.put({ ...right, ...change }), JSON.stringify(change).slice(0, 60)).toMatchObject({ ok: false, status });
    expect(await v.view()).toMatchObject({ has_credential: false });
    expect(await v.vault.put(right)).toEqual({ ok: true });
  });

  it("never comes out again: not in an answer, and not readable in storage", async () => {
    const v = await vaultFor();
    const credential = await v.signIn();
    const secrets = [credential.access_token, credential.refresh.refresh_token, credential.refresh.client_secret];
    const stored = await runInDurableObject(v.vault, (_, state) =>
      [...state.storage.kv.list()].map(([key, value]) => key + JSON.stringify(value, (_key, part) => (part instanceof ArrayBuffer ? new TextDecoder("latin1").decode(part) : part instanceof Uint8Array ? new TextDecoder("latin1").decode(part) : part))).join("\n"),
    );
    expect(stored).toContain("org-a");
    for (const secret of secrets) {
      expect(stored).not.toContain(secret);
      expect(JSON.stringify(await v.view())).not.toContain(secret);
    }
  });

  it("can't be moved into another person's vault and opened there", async () => {
    const [from, to] = [await vaultFor("org-a", "bilal"), await vaultFor("org-a", "hina")];
    await from.signIn();
    const saved = await runInDurableObject(from.vault, (_, state) => state.storage.kv.get("saved"));
    await to.vault.open("before/1", MCP);
    await runInDurableObject(to.vault, (_, state) => {
      state.storage.kv.put("saved", saved);
      state.storage.kv.put("leases", ["s/1"]);
    });
    await expect(runInDurableObject(to.vault, (instance) => instance.token("s/1"))).rejects.toThrow();
  });

  it("is one credential: a new one takes the old one's place, and the old one is revoked", async () => {
    const v = await vaultFor();
    const old = await v.signIn();
    await v.signIn();
    expect(await v.view()).toMatchObject({ has_credential: true, still_to_revoke: 1 });
    await v.later(0);
    expect(v.server.revoked).toEqual([old.refresh.refresh_token]);
    expect(await v.view()).toMatchObject({ has_credential: true, still_to_revoke: 0 });
    expect(v.alive()).toBe(1);
  });
});

describe("how long a credential lives (my design call)", () => {
  it("gives a token only to a session that has opened the vault, for the connector it is for", async () => {
    const v = await vaultFor();
    expect(await v.vault.open("s/1", MCP)).toMatchObject({ ok: false, status: 401 });
    const { access_token } = await v.signIn();
    expect(await v.vault.open("s/1", "https://another.example/mcp")).toMatchObject({ ok: false, status: 401 });
    expect(await v.tokenFor("s/1")).toMatchObject({ ok: false, reason: "ended" });
    expect(await v.vault.open("s/1", MCP)).toEqual({ ok: true, company: "org-a", person: "bilal" });
    expect(await v.tokenFor("s/1")).toEqual({ ok: true, token: access_token });
    expect(await v.tokenFor("s/2")).toMatchObject({ ok: false, reason: "ended" });
  });

  it("renews the 15-minute token by itself while a session works, once for all who ask", async () => {
    const v = await vaultFor();
    const first = await v.signIn();
    await v.vault.open("s/1", MCP);
    const { ends_at } = await v.view();
    v.clock.ahead += 14 * MINUTE;
    const answers = await Promise.all([v.tokenFor("s/1"), v.tokenFor("s/1"), v.tokenFor("s/1")]);
    expect(new Set(answers.map((one) => one.ok && one.token)).size).toBe(1);
    expect(answers[0]).toMatchObject({ ok: true });
    expect(answers[0]!.ok && answers[0]!.token).not.toBe(first.access_token);
    expect(v.server.renewals).toEqual([first.refresh.refresh_token]);
    // Renewing doesn't move the end.
    expect((await v.view()).ends_at).toBe(ends_at);
  });

  it("wipes and revokes it as soon as no session works, and not before", async () => {
    const v = await vaultFor();
    await v.signIn();
    await v.vault.open("one/1", MCP);
    await v.vault.open("two/1", MCP);
    await v.vault.close("one/1");
    expect(await v.view()).toMatchObject({ has_credential: true, sessions_working: 1 });
    await v.vault.close("two/1");
    expect(await v.view()).toMatchObject({ has_credential: false, sessions_working: 0 });
    await v.later(0);
    expect(v.alive()).toBe(0);
    expect(await v.tokenFor("two/1")).toMatchObject({ ok: false, reason: "ended" });
  });

  it("does not take a new credential away when an older session stops", async () => {
    const v = await vaultFor();
    await v.signIn();
    await v.vault.open("s/1", MCP);
    await v.signIn();
    await v.vault.close("s/1");
    expect(await v.view()).toMatchObject({ has_credential: true });
    expect(await v.vault.open("s/2", MCP)).toMatchObject({ ok: true });
  });

  it("renews nothing while nobody works, and wipes what nobody uses within 5 minutes", async () => {
    const v = await vaultFor();
    await v.signIn();
    await v.later(4 * MINUTE);
    expect(await v.view()).toMatchObject({ has_credential: true });
    await v.later(MINUTE);
    expect(await v.view()).toMatchObject({ has_credential: false });
    expect(v.server.renewals).toEqual([]);
    expect(v.alive()).toBe(0);
  });

  it("ends it after 24 hours, also when a session still works", async () => {
    const v = await vaultFor();
    await v.signIn();
    await v.vault.open("s/1", MCP);
    for (let hour = 0; hour < 23; hour++) {
      v.clock.ahead += HOUR;
      expect(await v.tokenFor("s/1")).toMatchObject({ ok: true });
    }
    expect(v.server.renewals).toHaveLength(23);
    v.clock.ahead += HOUR;
    expect(await v.tokenFor("s/1")).toMatchObject({ ok: false, reason: "ended" });
    await v.later(0);
    expect(await v.view()).toMatchObject({ has_credential: false });
    expect(v.alive()).toBe(0);
  });
});

describe("a standing credential, for runs that nobody starts (step 07)", () => {
  const DAY = 24 * HOUR;

  it("stays between runs, is renewed twice a day, and is gone after 7 days", async () => {
    const v = await vaultFor();
    await v.signIn(true);
    const { ends_at } = await v.view();
    for (let half = 1; half < 14; half++) {
      await v.later(12 * HOUR);
      expect(await v.view(), `after ${half} half days`).toMatchObject({ has_credential: true, standing: true, ends_at });
    }
    expect(v.server.renewals).toHaveLength(13);
    expect(await v.vault.open("s/1", MCP)).toMatchObject({ ok: true });
    await v.vault.close("s/1");
    expect(await v.view()).toMatchObject({ has_credential: true });
    await v.later(12 * HOUR);
    expect(await v.view()).toMatchObject({ has_credential: false });
    await v.later(0);
    expect(v.alive()).toBe(0);
    expect(await v.vault.check()).toMatchObject({ result: "invalid" });
  });

  it("is really renewed when a run asks, and a clerk who left the company is refused in the connector's words", async () => {
    const v = await vaultFor();
    await v.signIn(true);
    expect(await v.vault.check()).toEqual({ result: "valid", message: "" });
    expect(v.server.renewals).toHaveLength(1);
    v.server.state.signInDown = true;
    expect(await v.vault.check()).toMatchObject({ result: "unknown" });
    v.server.state.signInDown = false;
    v.server.state.removed.add("bilal");
    expect(await v.vault.check()).toEqual({ result: "invalid", message: "the permission this person gave has ended. The connector says: You are no longer a member of that company." });
    expect(await v.view()).toMatchObject({ has_credential: false });
    // Only refused, it would work again when the person comes back to the company. So it is revoked too.
    await v.later(0);
    v.server.state.removed.delete("bilal");
    expect(v.alive()).toBe(0);
  });

  it("tries again within the hour when the connector is down at the moment of renewing", async () => {
    const v = await vaultFor();
    await v.signIn(true);
    v.server.state.signInDown = true;
    await v.later(12 * HOUR);
    expect(await v.view()).toMatchObject({ has_credential: true });
    v.server.state.signInDown = false;
    await v.later(HOUR);
    expect(v.server.renewals).toHaveLength(1);
  });

  it("is used for the clerk's own runs too: a second credential ends as soon as it comes in", async () => {
    const v = await vaultFor();
    await v.signIn(true);
    const second = await v.signIn();
    expect(await v.view()).toMatchObject({ standing: true, still_to_revoke: 1 });
    await v.later(0);
    expect(v.server.revoked).toEqual([second.refresh.refresh_token]);
    expect(await v.vault.check()).toMatchObject({ result: "valid" });
  });

  it("takes the place of a run's credential, and starts its 7 days again when the clerk turns it on again", async () => {
    const v = await vaultFor();
    await v.signIn();
    await v.signIn(true);
    const first = (await v.view()).ends_at!;
    await v.later(DAY);
    await v.signIn(true);
    expect(Date.parse((await v.view()).ends_at!) - Date.parse(first)).toBeGreaterThanOrEqual(DAY - MINUTE);
    await v.later(0);
    expect(v.alive()).toBe(1);
  });

  it("is wiped and revoked at once when the clerk turns it off, also while a session works", async () => {
    const v = await vaultFor();
    await v.signIn(true);
    await v.vault.open("s/1", MCP);
    await v.vault.forget();
    expect(await v.tokenFor("s/1")).toMatchObject({ ok: false, reason: "ended" });
    await v.later(0);
    expect(v.alive()).toBe(0);
  });
});

describe("when something goes wrong", () => {
  it("ends for good when the connector refuses to renew it", async () => {
    const v = await vaultFor();
    await v.signIn();
    await v.vault.open("s/1", MCP);
    v.server.state.removed.add("bilal");
    v.clock.ahead += 14 * MINUTE;
    expect(await v.tokenFor("s/1")).toMatchObject({ ok: false, reason: "ended" });
    expect(await v.view()).toMatchObject({ has_credential: false });
    await v.later(0);
    expect(await v.view()).toMatchObject({ still_to_revoke: 0 });
    expect(v.alive()).toBe(0);
  });

  it("keeps it when the connector is only down, and says so", async () => {
    const v = await vaultFor();
    await v.signIn();
    await v.vault.open("s/1", MCP);
    v.server.state.signInDown = true;
    v.clock.ahead += 14 * MINUTE;
    expect(await v.tokenFor("s/1")).toMatchObject({ ok: false, reason: "unreachable" });
    v.server.state.signInDown = false;
    expect(await v.tokenFor("s/1")).toMatchObject({ ok: true });
  });

  it("goes on trying to revoke until the connector has heard it", async () => {
    const v = await vaultFor();
    await v.signIn();
    await v.vault.open("s/1", MCP);
    v.server.state.signInDown = true;
    await v.vault.close("s/1");
    await v.later(0);
    // Gone here at once, and not forgotten there.
    expect(await v.view()).toMatchObject({ has_credential: false, still_to_revoke: 1 });
    await v.later(30_000);
    expect(v.alive()).toBe(1);
    v.server.state.signInDown = false;
    await v.later(MINUTE);
    expect(await v.view()).toMatchObject({ still_to_revoke: 0 });
    expect(v.alive()).toBe(0);
  });

  it("revokes a renewed credential that arrives after the vault was wiped", async () => {
    const v = await vaultFor();
    await v.signIn();
    await v.vault.open("s/1", MCP);
    v.clock.ahead += 14 * MINUTE;
    // The connector is slow: the session ends while the vault waits for the renewed token.
    const { promise: waiting, resolve: answer } = Promise.withResolvers<void>();
    const { promise: isAsked, resolve: asked } = Promise.withResolvers<void>();
    await runInDurableObject(v.vault, (instance) => {
      instance.outside.send = async (request) => {
        const response = await v.server.send(request);
        if (request.url.endsWith("/token")) {
          asked();
          await waiting;
        }
        return response;
      };
    });
    // Both from inside the vault: that is where the two meet.
    const late = await runInDurableObject(v.vault, async (instance) => {
      const token = instance.token("s/1");
      await isAsked;
      await instance.close("s/1");
      answer();
      return token;
    });
    expect(late).toMatchObject({ ok: false, reason: "ended" });
    await v.later(0);
    expect(v.alive()).toBe(0);
    expect(await v.view()).toMatchObject({ has_credential: false, still_to_revoke: 0 });
  });
});
