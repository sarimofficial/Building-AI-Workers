import { z } from "zod";
import { ask, AskError, CONNECTOR, SIGN_IN } from "./ask.ts";
import { Event } from "./inbox.ts";

// The connector does two things for the portal. It is the sign-in server (one list of people, companies and passwords),
// and it keeps the lists that say whose vault and whose run is whose. It takes the company and the person from the token,
// so the portal never names one here.

export const CLIENT_ID = "stockroom-portal";
// Two permissions, never in one token. The first is the portal's own, and it opens no bill. The second is what a person
// lends to a run: it goes straight into their vault.
export const LIST_RUNS = "runs:own";
export const LEND = "payables:read offline_access";

export interface Settings {
  PORTAL_URL: string;
  CONNECTOR_URL: string;
  PORTAL_CLIENT_SECRET: string;
}

const Named = z.object({ id: z.string(), name: z.string() });
export const Who = z.object({ person: Named, company: Named, role: z.enum(["admin", "member"]) });
export type Who = z.infer<typeof Who>;
export const Run = z.object({
  id: z.string(),
  session_id: z.string().nullable(),
  failure: z.string().nullable(),
  // Who or what started it.
  trigger: z.enum(["person", "morning", "invoice"]),
  // What the outer loop found. Null: it hasn't finished looking.
  status: z.enum(["passed", "failed"]).nullable(),
  status_reason: z.string().nullable(),
  rounds: z.number(),
  agent_id: z.string(),
  agent_version: z.number(),
  environment_id: z.string(),
  environment_version: z.number(),
  batch: z.number(),
  created_at: z.string(),
});
export type Run = z.infer<typeof Run>;
export type NewRun = Pick<Run, "agent_id" | "agent_version" | "environment_id" | "environment_version" | "batch"> & { start_key: string };

/** Whether the company's runs start by themselves, with whose permission, and which changed bills wait for this person. */
export const Schedule = z.object({
  time_zone: z.string(),
  schedule: z.object({ clerk: z.string(), is_mine: z.boolean(), is_on: z.boolean(), reason: z.string().nullable(), local_time: z.string(), until: z.string() }).nullable(),
  held: z.array(z.object({ id: z.string(), invoice_number: z.string(), supplier_id: z.string(), since: z.string() })),
});
export type Schedule = z.infer<typeof Schedule>;

const Tokens = z.object({ access_token: z.string().min(20), refresh_token: z.string().min(20).optional(), expires_in: z.number().positive(), scope: z.string() });
export type Tokens = z.infer<typeof Tokens>;

const base64url = (bytes: ArrayBuffer | Uint8Array) => new Uint8Array(bytes).toBase64({ alphabet: "base64url", omitPadding: true });
export const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

const oauth = (settings: Settings, path: string) => `${settings.CONNECTOR_URL}/api/auth/oauth2/${path}`;
export const ownKey = (settings: Settings) => `Basic ${btoa(`${CLIENT_ID}:${settings.PORTAL_CLIENT_SECRET}`)}`;
export const tokenEndpoint = (settings: Settings) => oauth(settings, "token");
export const resourceOf = (settings: Settings) => `${settings.CONNECTOR_URL}/mcp`;
const callbackOf = (settings: Settings) => `${settings.PORTAL_URL}/callback`;

/** Where to send the browser. `quiet`: only when the person is still signed in there, without showing them a page. */
export async function signInUrl(settings: Settings, { state, verifier, scope, quiet }: { state: string; verifier: string; scope: string; quiet: boolean }): Promise<string> {
  const url = new URL(oauth(settings, "authorize"));
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: callbackOf(settings),
    scope,
    state,
    resource: resourceOf(settings),
    code_challenge: base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    code_challenge_method: "S256",
    ...(quiet && { prompt: "none" }),
  }).toString();
  return url.href;
}

/** Trades the code for tokens. The code alone is worth nothing: it needs this visit's verifier and the portal's key. */
export async function tokensFor(settings: Settings, code: string, verifier: string): Promise<Tokens> {
  return ask(SIGN_IN, oauth(settings, "token"), Tokens, {
    headers: { authorization: ownKey(settings) },
    form: { grant_type: "authorization_code", code, redirect_uri: callbackOf(settings), code_verifier: verifier, resource: resourceOf(settings) },
  });
}

/** Ends a permission that didn't get to a vault. One that did is ended by the vault. When this fails, the permission ends by itself, 24 hours after it was given. */
export async function takeBack(settings: Settings, { refresh_token }: Tokens): Promise<void> {
  if (!refresh_token) return;
  try {
    await ask(SIGN_IN, oauth(settings, "revoke"), z.unknown(), { headers: { authorization: ownKey(settings) }, form: { token: refresh_token, token_type_hint: "refresh_token" } });
  } catch (error) {
    if (!(error instanceof AskError)) throw error;
    console.error("A permission that nobody uses could not be taken back:", error.message);
  }
}

/** Whose token it is. It came straight from the sign-in server, so its contents can be read as they are; the host checks the signature. */
export function holderOf(token: string): { person: string; company: string } {
  try {
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.fromBase64(token.split(".")[1]!, { alphabet: "base64url" }))) as Record<string, unknown>;
    return z.object({ sub: z.string(), org_id: z.string() }).transform(({ sub, org_id }) => ({ person: sub, company: org_id })).parse(claims);
  } catch {
    throw new AskError(SIGN_IN, 502, "The sign-in server gave a permission the portal can't read");
  }
}

/** What goes into the person's vault. The portal keeps no copy. */
export const credentialOf = (settings: Settings, { access_token, refresh_token }: Tokens) => ({
  mcp_server_url: resourceOf(settings),
  access_token,
  refresh: { refresh_token, token_endpoint: oauth(settings, "token"), revocation_endpoint: oauth(settings, "revoke"), client_id: CLIENT_ID, client_secret: settings.PORTAL_CLIENT_SECRET },
});

/** Ends the person's sign-in at the connector too, after they say yes there. */
export const signOutUrl = (settings: Settings) => `${oauth(settings, "end-session")}?${new URLSearchParams({ client_id: CLIENT_ID, post_logout_redirect_uri: `${settings.PORTAL_URL}/` }).toString()}`;

/** The lists, for the one person whose token this is. */
export class Lists {
  readonly #settings: Settings;
  readonly #token: string;
  constructor(settings: Settings, token: string) {
    this.#settings = settings;
    this.#token = token;
  }
  #ask = <T>(path: string, schema: z.ZodType<T>, more: { method?: "PUT" | "POST" | "DELETE"; json?: unknown } = {}) =>
    ask(CONNECTOR, `${this.#settings.CONNECTOR_URL}/portal-api/${path}`, schema, { headers: { authorization: `Bearer ${this.#token}` }, ...more });

  me = () => this.#ask("me", Who);
  runs = async () => (await this.#ask("runs", z.object({ runs: z.array(Run) }))).runs;
  /** Null for a run that isn't there, and for one that is somebody else's: the connector doesn't say which. */
  run = (id: string): Promise<Run | null> =>
    this.#ask(`runs/${id}`, Run).catch((error: unknown) => {
      if (error instanceof AskError && error.status === 404) return null;
      throw error;
    });
  vault = async () => (await this.#ask("vault", z.object({ vault_id: z.string().nullable() }))).vault_id;
  keepVault = async (vaultId: string) => (await this.#ask("vault", z.object({ vault_id: z.string() }), { method: "PUT", json: { vault_id: vaultId } })).vault_id;
  createRun = (run: NewRun) => this.#ask("runs", z.object({ id: z.string(), vault_id: z.string(), session_id: z.string().nullable() }), { json: run });
  finishStart = async (id: string, outcome: { session_id: string } | { failure: string }) => void (await this.#ask(`runs/${id}/start`, z.object({ ok: z.literal(true) }), { json: outcome }));

  schedule = () => this.#ask("schedule", Schedule);
  /** False when a colleague's permission is in use already: one company, one permission at a time. */
  turnOn = (): Promise<boolean> =>
    this.#ask("schedule", z.object({ ok: z.literal(true) }), { method: "PUT" }).then(
      () => true,
      (error: unknown) => {
        if (error instanceof AskError && error.status === 409) return false;
        throw error;
      },
    );
  turnOff = async () => void (await this.#ask("schedule", z.object({ ok: z.literal(true) }), { method: "DELETE" }));
  /** The event to put on the queue, or null when there is nothing to start. */
  answerHeld = async (id: string, answer: "run" | "mine") => (await this.#ask(`held/${id}`, z.object({ event: Event.nullable() }), { json: { answer } })).event;
}
