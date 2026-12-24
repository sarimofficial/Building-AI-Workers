import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { RETRY } from "./config.ts";
import { ConnectorError } from "./connector.ts";
import { openDoor, type Fetch, type Send } from "./door.ts";
import { seal, unseal, type Sealed } from "./seal.ts";
import { holderOf, TokenRefused } from "./token.ts";

// One person's credential for the connector, in one company: my own small stand-in for a Managed Agents vault. A person
// who works for two companies has two. What goes in never comes out over the host's address: only a running session
// gets the short token, and the model never does.
//
// How long a credential lives is the design call in ../../NOTES.md:
//   - the short token (15 minutes, set by the connector) is renewed here, but only while a session works;
//   - when no session works, because it ended or waits for a person, the credential is wiped and revoked;
//   - whatever happens, it is gone after 24 hours.
// Step 07 adds a second kind, for a clerk who lets the worker run by itself: a STANDING credential. It stays between
// runs, because nobody is there to give a new one, and it is gone 7 days after the clerk gave it.
export const CREDENTIAL_HOURS = 24;
export const STANDING_DAYS = 7;
// The connector's refresh token lives 24 hours, so one that waits for the next morning is renewed in between.
const STANDING_RENEW_MS = 12 * 3_600_000;
const STANDING_RETRY_MS = 3_600_000;
// A credential that no session has started to use by then is wiped too.
export const UNUSED_MINUTES = 5;
// A token that ends sooner than this is renewed first, so that it doesn't end in the middle of a step.
const RENEW_BEFORE_MS = 90_000;
const REVOKE_AGAIN_MS = 60_000;

const Secret = z.string().min(20).max(5000);
export const CredentialInput = z.strictObject({
  mcp_server_url: z.url(),
  access_token: Secret,
  refresh: z.strictObject({
    refresh_token: Secret,
    token_endpoint: z.url(),
    revocation_endpoint: z.url(),
    client_id: z.string().min(1).max(200),
    client_secret: Secret,
  }),
});
export type CredentialInput = z.infer<typeof CredentialInput>;

const Refusal = z.object({ error_description: z.string().min(1).transform((text) => text.slice(0, 200)) });
const Renewed = z.object({ access_token: Secret, refresh_token: Secret.optional(), expires_in: z.number().positive() });

export interface Owner {
  company: string;
  person: string;
}
type Credential = CredentialInput & { accessUntil: number };
interface Saved {
  // Which connector it is for, and when it ends. Neither is secret.
  server: string;
  endsAt: number;
  savedAt: number;
  // Goes up with every new credential, so an answer that comes late can't overwrite a newer one.
  generation: number;
  // A session has used it. One that nobody has used yet isn't wiped when an older session stops.
  opened: boolean;
  // Only a standing credential has this: when it is renewed next, whether a session works or not.
  renewAt: number | null;
  sealed: Sealed;
}
interface ToRevoke {
  id: string;
  endsAt: number;
  attempt: number;
  nextAt: number;
  sealed: Sealed;
}

export type Put = { ok: true } | { ok: false; status: 400 | 401 | 403 | 404 | 503; message: string };
export type Opened = { ok: true; company: string; person: string } | { ok: false; status: 401 | 404; message: string };
export type TokenAnswer = { ok: true; token: string } | { ok: false; reason: "ended" | "unreachable"; message: string };
// invalid: the connector itself said no, or there is nothing here. unknown: it gave no answer, so ask again later.
export type Checked = { result: "valid" | "invalid" | "unknown"; message: string };
export interface VaultView extends Owner {
  id: string;
  has_credential: boolean;
  standing: boolean;
  ends_at: string | null;
  sessions_working: number;
  still_to_revoke: number;
}

const NONE = "the permission this person gave has ended";

export class Vault extends DurableObject<Env> {
  outside: { send: Send; now: () => number; sleep: (milliseconds: number) => Promise<void> } = {
    send: (request) => fetch(request),
    now: () => Date.now(),
    sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  };
  // Two steps that need a new token at the same moment wait for the same one: a refresh token works only once.
  #renewing: Promise<TokenAnswer> | undefined;

  // ---------- What the host's address calls. None of it gives a secret back ----------

  create(id: string, owner: Owner): boolean {
    if (this.#owner) return false;
    this.ctx.storage.kv.put("id", id);
    this.ctx.storage.kv.put("owner", owner);
    return true;
  }

  view(): VaultView | null {
    const owner = this.#owner;
    const saved = this.#saved;
    return owner && { id: this.#id, ...owner, has_credential: saved !== undefined, standing: typeof saved?.renewAt === "number", ends_at: saved ? new Date(saved.endsAt).toISOString() : null, sessions_working: this.#leases.length, still_to_revoke: this.#toRevoke.length };
  }

  // Takes a new credential in the place of the old one. The connector's signature has to say that it is this vault's
  // person, in this vault's company: so even a portal with a bug can't put one person's token into another's vault.
  async put(input: CredentialInput, standing = false): Promise<Put> {
    const owner = this.#owner;
    if (!owner) return { ok: false, status: 404, message: "There is no such vault." };
    const server = new URL(input.mcp_server_url);
    for (const other of [input.refresh.token_endpoint, input.refresh.revocation_endpoint]) {
      if (new URL(other).origin !== server.origin) return { ok: false, status: 400, message: "The credential's addresses must all be the connector's own." };
    }
    let holder: Awaited<ReturnType<typeof holderOf>>;
    try {
      holder = await holderOf(input.access_token, server, this.#door(server), this.outside.now());
    } catch (error) {
      if (error instanceof TokenRefused) return { ok: false, status: 401, message: error.message };
      if (error instanceof ConnectorError) return { ok: false, status: 503, message: `The credential was not saved: ${error.message}.` };
      throw error;
    }
    if (holder.company !== owner.company || holder.person !== owner.person) return { ok: false, status: 403, message: "This credential is not this vault's person in this vault's company." };
    const now = this.outside.now();
    const credential: Credential = { ...input, accessUntil: holder.until };
    const sealed = await seal(this.env.VAULT_KEY, this.#id, credential);
    const endsAt = now + (standing ? STANDING_DAYS * 24 : CREDENTIAL_HOURS) * 3_600_000;
    // No await from here on, so nothing can come in between.
    const before = this.#saved;
    if (!standing && before && before.renewAt !== null && before.endsAt > now && before.server === server.href) {
      // The clerk already lets the worker run by itself, with this same permission. One is enough, so the new one ends here.
      this.#addToRevoke({ endsAt, sealed });
    } else {
      this.#wipe();
      this.#save({ server: server.href, endsAt, savedAt: now, generation: this.#nextGeneration(), opened: false, renewAt: standing ? now + STANDING_RENEW_MS : null, sealed });
    }
    await this.#setAlarm();
    return { ok: true };
  }

  // Is the permission still good? Only the connector knows, so this really renews it. A run that nobody started asks
  // before it begins: when the person has left the company, the connector refuses, and the reason comes back in its words.
  async check(): Promise<Checked> {
    const saved = this.#saved;
    if (!saved || saved.endsAt <= this.outside.now()) return { result: "invalid", message: NONE };
    const answer = await this.#renewOnce(saved);
    if (this.#isNewerThan(saved)) return this.check();
    return answer.ok ? { result: "valid", message: "" } : { result: answer.reason === "ended" ? "invalid" : "unknown", message: answer.message };
  }

  // The clerk takes the permission back. That counts at once, also for a session that works now.
  async forget(): Promise<void> {
    this.#wipe();
    await this.#setAlarm();
  }

  // ---------- What only a session calls ----------

  // From now on a session may use the credential, and the vault keeps it alive. A lease is one stretch of a session's
  // work: the session takes a new one each time a person's answer sets it going again.
  async open(lease: string, server: string): Promise<Opened> {
    const owner = this.#owner;
    if (!owner) return { ok: false, status: 404, message: "There is no such vault." };
    const saved = this.#saved;
    if (!saved || saved.endsAt <= this.outside.now()) return { ok: false, status: 401, message: "This vault holds no credential. The person has to give permission first." };
    if (saved.server !== server) return { ok: false, status: 401, message: "This vault holds no credential for the agent's connector." };
    this.ctx.storage.kv.put("leases", [...new Set([...this.#leases, lease])]);
    this.#save({ ...saved, opened: true });
    await this.#setAlarm();
    return { ok: true, ...owner };
  }

  // The session stopped working. When it was the last one, the credential goes, unless it is a standing one.
  async close(lease: string): Promise<void> {
    if (!this.#leases.includes(lease)) return;
    const left = this.#leases.filter((one) => one !== lease);
    this.ctx.storage.kv.put("leases", left);
    if (left.length === 0 && this.#saved?.opened && this.#saved.renewAt === null) this.#wipe();
    await this.#setAlarm();
  }

  async token(lease: string): Promise<TokenAnswer> {
    const saved = this.#saved;
    if (!saved || !this.#leases.includes(lease) || saved.endsAt <= this.outside.now()) return { ok: false, reason: "ended", message: NONE };
    const credential = await unseal<Credential>(this.env.VAULT_KEY, this.#id, saved.sealed);
    if (credential.accessUntil - this.outside.now() > RENEW_BEFORE_MS) return { ok: true, token: credential.access_token };
    const answer = await this.#renewOnce(saved);
    return !answer.ok && this.#isNewerThan(saved) ? this.token(lease) : answer;
  }

  // ---------- Renewing, wiping, revoking ----------

  #renewOnce(saved: Saved): Promise<TokenAnswer> {
    return (this.#renewing ??= this.#renew(saved).finally(() => (this.#renewing = undefined)));
  }
  // The person signed in again while we renewed the old credential: then the new one counts.
  #isNewerThan(saved: Saved): boolean {
    return this.#saved !== undefined && this.#saved.generation !== saved.generation;
  }

  async #renew({ generation }: Saved): Promise<TokenAnswer> {
    // Read again: another renewal can have finished since the caller looked, and a refresh token works only once.
    const saved = this.#saved;
    if (saved?.generation !== generation) return { ok: false, reason: "ended", message: NONE };
    const credential = await unseal<Credential>(this.env.VAULT_KEY, this.#id, saved.sealed);
    const { refresh } = credential;
    const answer = await this.#post(credential, refresh.token_endpoint, { grant_type: "refresh_token", refresh_token: refresh.refresh_token, resource: credential.mcp_server_url });
    if (answer === "unreachable") return { ok: false, reason: "unreachable", message: "the connector's sign-in couldn't be reached" };
    const body: unknown = await answer.json().catch(() => undefined);
    const renewed = answer.ok ? Renewed.safeParse(body) : undefined;
    if (!renewed?.success) {
      // The connector said no: the person left the company, or took the permission back. It only refused, so we have it
      // revoked too: otherwise the same token would work again for somebody who comes back to the company.
      if (this.#saved?.generation === saved.generation) this.#wipe();
      await this.#setAlarm();
      const why = Refusal.safeParse(body).data?.error_description;
      return { ok: false, reason: "ended", message: why ? `${NONE}. The connector says: ${why}` : NONE };
    }
    const { access_token, refresh_token = refresh.refresh_token, expires_in } = renewed.data;
    const next: Credential = { ...credential, access_token, accessUntil: this.outside.now() + expires_in * 1000, refresh: { ...refresh, refresh_token } };
    const sealed = await seal(this.env.VAULT_KEY, this.#id, next);
    if (this.#saved?.generation !== saved.generation) {
      // While we asked, the credential was wiped or replaced. The one that just arrived must not stay behind.
      this.#addToRevoke({ ...saved, sealed });
      await this.#setAlarm();
      return { ok: false, reason: "ended", message: NONE };
    }
    // The end stays where it was: renewing never makes a credential live longer than its 24 hours, or its 7 days.
    this.#save({ ...this.#saved, sealed, renewAt: saved.renewAt === null ? null : this.outside.now() + STANDING_RENEW_MS });
    await this.#setAlarm();
    return { ok: true, token: access_token };
  }

  // Takes the credential away at once. Telling the connector to refuse it from now on can take longer, so the alarm does that.
  #wipe(): void {
    const saved = this.#saved;
    if (!saved) return;
    this.ctx.storage.kv.delete("saved");
    this.#addToRevoke(saved);
  }
  #addToRevoke({ endsAt, sealed }: Pick<Saved, "endsAt" | "sealed">): void {
    this.ctx.storage.kv.put("revoke", [...this.#toRevoke, { id: crypto.randomUUID(), endsAt, sealed, attempt: 0, nextAt: this.outside.now() }]);
  }

  override async alarm(): Promise<void> {
    const saved = this.#saved;
    const now = this.outside.now();
    const unused = this.#leases.length === 0 && saved !== undefined && saved.renewAt === null && saved.savedAt + UNUSED_MINUTES * 60_000 <= now;
    if (saved && (unused || saved.endsAt <= now)) this.#wipe();
    else if (saved && saved.renewAt !== null && saved.renewAt <= now) {
      const { result } = await this.check();
      if (result === "unknown" && this.#saved) this.#save({ ...this.#saved, renewAt: this.outside.now() + STANDING_RETRY_MS });
    }
    // The clock again, and not `now`: what was wiped a moment ago is to be revoked in this same alarm.
    const due = this.outside.now();
    for (const one of this.#toRevoke.filter(({ nextAt }) => nextAt <= due)) {
      const credential = await unseal<Credential>(this.env.VAULT_KEY, this.#id, one.sealed);
      const answer = await this.#post(credential, credential.refresh.revocation_endpoint, { token: credential.refresh.refresh_token, token_type_hint: "refresh_token" }, 1);
      // A "no" means the connector doesn't know the token any more, which is what we want.
      const done = answer !== "unreachable" || one.endsAt <= now;
      const others = this.#toRevoke.filter(({ id }) => id !== one.id);
      this.ctx.storage.kv.put("revoke", done ? others : [...others, { ...one, attempt: one.attempt + 1, nextAt: this.outside.now() + REVOKE_AGAIN_MS * 2 ** Math.min(one.attempt, 6) }]);
    }
    await this.#setAlarm();
  }

  // "unreachable" when the connector gave no answer that means anything, after trying again.
  async #post(credential: Credential, url: string, form: Record<string, string>, attempts = RETRY.attempts): Promise<Response | "unreachable"> {
    const { client_id, client_secret } = credential.refresh;
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await this.#door(new URL(credential.mcp_server_url))(url, {
          method: "POST",
          headers: { authorization: `Basic ${btoa(`${encodeURIComponent(client_id)}:${encodeURIComponent(client_secret)}`)}`, accept: "application/json" },
          body: new URLSearchParams(form),
          signal: AbortSignal.timeout(20_000),
        });
        if (response.status < 500 && ![408, 429].includes(response.status)) return response;
      } catch {
        // No answer at all: the same as a 500.
      }
      if (attempt >= attempts) return "unreachable";
      await this.outside.sleep(RETRY.firstWaitMs * 2 ** (attempt - 1));
    }
  }

  // ---------- Small parts ----------

  get #id(): string {
    return this.ctx.storage.kv.get<string>("id")!;
  }
  get #owner(): Owner | null {
    return this.ctx.storage.kv.get<Owner>("owner") ?? null;
  }
  get #saved(): Saved | undefined {
    return this.ctx.storage.kv.get<Saved>("saved");
  }
  get #leases(): string[] {
    return this.ctx.storage.kv.get<string[]>("leases") ?? [];
  }
  get #toRevoke(): ToRevoke[] {
    return this.ctx.storage.kv.get<ToRevoke[]>("revoke") ?? [];
  }
  #save(saved: Saved): void {
    this.ctx.storage.kv.put("saved", saved);
  }
  #nextGeneration(): number {
    const next = (this.ctx.storage.kv.get<number>("generation") ?? 0) + 1;
    this.ctx.storage.kv.put("generation", next);
    return next;
  }
  // The vault can reach the credential's own connector and nothing else.
  #door(server: URL): Fetch {
    return openDoor([server.host], (request) => this.outside.send(request));
  }
  async #setAlarm(): Promise<void> {
    const saved = this.#saved;
    const times = this.#toRevoke.map(({ nextAt }) => nextAt);
    if (saved) times.push(saved.endsAt);
    if (saved && saved.renewAt !== null) times.push(saved.renewAt);
    else if (saved && this.#leases.length === 0) times.push(saved.savedAt + UNUSED_MINUTES * 60_000);
    if (times.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(Math.min(...times), this.outside.now()));
  }
}
