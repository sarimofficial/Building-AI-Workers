import { exports } from "cloudflare:workers";
import { z } from "zod";
import { AskError, CONNECTOR, HOST } from "./ask.ts";
import { FIRST_LOOK_SECONDS, handleBatch, invoiceWebhook, morning, sendLook } from "./background.ts";
import { credentialOf, holderOf, LEND, Lists, LIST_RUNS, random, signInUrl, signOutUrl, takeBack, type Tokens, tokensFor, type Who } from "./connector.ts";
import { type Answer, holderOfJob, Host, JobId, type JobLine, type JobView } from "./host.ts";
import type { Html } from "./html.ts";
import { Inbox, messageFor } from "./inbox.ts";
import { home, JOB_FAILED, jobPage, landing, monthEndOf, page, type PageOptions, problem, replaced, runPage } from "./pages.ts";
import type { Errand, SignedIn, Trip, Visit } from "./visit.ts";

export { Visit } from "./visit.ts";

// The portal: where a person starts the worker, sees what it did, and answers it.
//
// Whose run it is, is settled here in this order, and never from anything the browser sends:
//   1. the person and their company come from the sign-in server's token;
//   2. the connector checks that they are still a member, on every request;
//   3. their one vault for this company comes from the connector's list;
//   4. the session starts with that vault alone, and with the budget in ../agent/policies.yaml.
// A vault, a company or a person in a request is not refused but simply never read.
//
// What happens with nobody there, a timer, a webhook and the queue, is in src/background.ts.

const COOKIE = "__Host-visit";
const RUN_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const RUN_PATH = new RegExp(`^/runs/(${RUN_ID})(/answers)?$`);
const HELD_PATH = new RegExp(`^/held/(${RUN_ID})$`);
const JOB_PATH = /^\/jobs\/([a-z0-9-]{1,40})$/;
const MAX_FORM = 20_000;
// How much life the token for the lists must have left: enough for one page, or for a trip to the sign-in and back.
const FOR_A_PAGE_MS = 30_000;
const FOR_A_TRIP_MS = 5 * 60_000;

/** The visit's object is named after a hash, so a list of objects doesn't give away anybody's cookie. */
async function visitOf(id: string): Promise<DurableObjectStub<Visit>> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return exports.Visit.getByName(new Uint8Array(digest).toHex());
}
const cookieIn = (request: Request) => new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{43})(?:;|$)`).exec(request.headers.get("cookie") ?? "")?.[1];
const cookieFor = (id: string) => `${COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax`;
const NO_COOKIE = `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;

const go = (to: string, cookie?: string) => new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store", ...(cookie && { "set-cookie": cookie }) } });

const BatchField = z.coerce.number().int().min(1).max(100);
const KeyField = z.uuid();
const HolderField = z.coerce.number().int().min(0);
const AnswerField = z.enum(["allow", "deny"]);
const HeldField = z.enum(["run", "mine"]);

class Portal {
  readonly #request: Request;
  readonly #env: Env;
  readonly #id: string | undefined;
  #visit: DurableObjectStub<Visit> | undefined;
  #signedIn: SignedIn | null = null;
  // Whether the permission this request came back with is in the person's vault now.
  #inVault = false;

  constructor(request: Request, env: Env) {
    this.#request = request;
    this.#env = env;
    this.#id = cookieIn(request);
  }

  async answer(): Promise<Response> {
    const { pathname, searchParams } = new URL(this.#request.url);
    const { method } = this.#request;
    if (this.#id) {
      this.#visit = await visitOf(this.#id);
      this.#signedIn = await this.#visit.read();
    }
    try {
      if (method === "GET" && pathname === "/sign-in") return await this.#leave("who", { kind: "open", path: "/" });
      if (method === "GET" && pathname === "/callback") return await this.#callback(searchParams);
      const [, runId, answers] = RUN_PATH.exec(pathname) ?? [];
      const [, heldId] = HELD_PATH.exec(pathname) ?? [];
      const jobId = JobId.safeParse(JOB_PATH.exec(pathname)?.[1]).data;
      const known = ["/", "/sign-out", "/runs", "/jobs", "/schedule/on", "/schedule/off"].includes(pathname) || runId !== undefined || heldId !== undefined || jobId !== undefined;
      if (!known) return this.#show("Not found", problem("Not found", "There is no such page."), { status: 404 });

      const signedIn = this.#signedIn;
      if (!signedIn) return pathname === "/" ? this.#show("Sign in", landing()) : go("/");
      if (method === "GET" && pathname === "/") return await this.#open(signedIn, "/", async (lists) => {
        const [runs, schedule, jobs] = await Promise.all([lists.runs(), lists.schedule(), this.#jobs(signedIn, lists)]);
        return this.#show("Your runs", home(signedIn.who, runs, schedule, jobs, signedIn.formToken));
      });
      if (method === "GET" && jobId) return await this.#open(signedIn, pathname, (lists) => this.#job(signedIn, lists, jobId));
      if (method === "GET" && runId && !answers) return await this.#open(signedIn, pathname, (lists) => this.#run(signedIn, lists, runId));
      if (method !== "POST" || (runId && !answers) || jobId || pathname === "/") return this.#show("Not found", problem("Not found", "There is no such page."), { status: 404 });

      const form = await this.#form(signedIn);
      if (!form) return this.#show("Try again", problem("Nothing was done", "This form was too old, or it didn't come from the portal. Open the page again and try once more."), { status: 403 });
      if (pathname === "/sign-out") return await this.#signOut();
      if (pathname === "/runs") {
        const batch = BatchField.safeParse(form.get("batch"));
        const key = KeyField.safeParse(form.get("start_key"));
        return batch.success && key.success ? await this.#lend(signedIn, { kind: "start", batch: batch.data, key: key.data }) : this.#bad();
      }
      if (pathname === "/jobs") {
        const id = JobId.safeParse(form.get("job"));
        const holder = HolderField.safeParse(form.get("holder") || undefined);
        const key = KeyField.safeParse(form.get("start_key"));
        return id.success && holder.success && key.success ? await this.#lend(signedIn, { kind: "start", batch: 1, key: key.data, job: { id: id.data, holder: holder.data } }) : this.#bad();
      }
      if (pathname === "/schedule/on") return await this.#lend(signedIn, { kind: "standing" });
      if (pathname === "/schedule/off") return await this.#open(signedIn, "/", (lists) => this.#turnOff(signedIn, lists));
      if (heldId) {
        const answer = HeldField.safeParse(form.get("answer"));
        return answer.success ? await this.#open(signedIn, "/", (lists) => this.#answerHeld(lists, heldId, answer.data)) : this.#bad();
      }
      const given = answersIn(form);
      return given ? await this.#lend(signedIn, { kind: "answer", run: runId!, answers: given }) : this.#bad();
    } catch (error) {
      if (!(error instanceof AskError)) throw error;
      // The connector refused this person: they left the company, or their sign-in ended.
      if (error.from === CONNECTOR && (error.status === 401 || error.status === 403)) {
        await this.#visit?.end();
        this.#signedIn = null;
        return this.#show("Sign in", landing(`Please sign in again. ${error.message}.`), { status: 403, cookie: NO_COOKIE });
      }
      return this.#show("Something went wrong", problem("That didn't work", `${error.message}.`), { status: 502 });
    }
  }

  // ---------- To the sign-in server and back ----------

  async #leave(purpose: Trip["purpose"], errand: Errand, quiet = false): Promise<Response> {
    const id = this.#id ?? random();
    const verifier = random();
    const state = await (await visitOf(id)).leave({ purpose, verifier, quiet, errand });
    return go(await signInUrl(this.#env, { state, verifier, scope: purpose === "who" ? LIST_RUNS : LEND, quiet }), this.#id ? undefined : cookieFor(id));
  }

  async #callback(query: URLSearchParams): Promise<Response> {
    // The number must be one that this very browser left with, and it works once.
    const trip = await this.#visit?.comeBack(query.get("state") ?? "");
    if (!trip) return this.#signedIn ? go("/") : this.#show("Sign in", landing("That sign-in was already used, or it took too long. Please sign in again."), { status: 400 });
    const issuer = query.get("iss");
    const code = query.get("code");
    if (!code || (issuer !== null && new URL(issuer).origin !== new URL(this.#env.CONNECTOR_URL).origin)) {
      if (!trip.quiet) return this.#signedIn ? this.#show("Nothing was done", problem("Nothing was done", "The sign-in server gave no permission.")) : this.#show("Sign in", landing("You were not signed in."));
      // The quiet try found nobody signed in there any more, so the visit here ends too.
      await this.#visit!.end();
      this.#signedIn = null;
      return this.#show("Sign in", landing("Your sign-in has ended. Please sign in again."), { cookie: NO_COOKIE });
    }
    const tokens = await tokensFor(this.#env, code, trip.verifier).catch(async (error: unknown) => {
      // Perhaps because the person left the company in the meantime. Then the connector says so.
      if (this.#signedIn) await new Lists(this.#env, this.#signedIn.token).me();
      throw error;
    });
    if (trip.purpose === "who") return this.#cameIn(await new Lists(this.#env, tokens.access_token).me(), tokens.access_token, Date.now() + tokens.expires_in * 1000, trip.errand);

    // From here on the worker could read this person's bills with it. So when it doesn't get to their vault, whatever the
    // reason, it is taken back at once.
    try {
      return await this.#useLent(tokens, trip.errand);
    } finally {
      if (!this.#inVault) await takeBack(this.#env, tokens);
    }
  }

  async #useLent(tokens: Tokens, errand: Errand): Promise<Response> {
    const signedIn = this.#signedIn;
    if (!signedIn) return this.#show("Sign in", landing("Your sign-in has ended. Please sign in again."));
    const holder = holderOf(tokens.access_token);
    if (!isSame(signedIn.who, holder)) {
      return this.#show("Nothing was done", problem("Nothing was done", `You are signed in here for ${signedIn.who.company.name} as ${signedIn.who.person.name}, but the sign-in server answered for somebody else or for another company. Sign out here first.`), { status: 409 });
    }
    if (errand.kind === "start" && errand.job) {
      const lists = new Lists(this.#env, signedIn.token);
      const vaultId = await this.#ownVault(signedIn, lists);
      const job = vaultId ? await new Host(this.#env).job(vaultId, errand.job.id) : null;
      if (!job && !(await this.#canBegin(lists, errand.job.id))) return this.#noJob();
      // It has moved since the person looked, or it is over. They look again first, and nobody is replaced by surprise.
      if (holderOfJob(job) !== errand.job.holder || job?.state === "done" || job?.state === "expired") return go(`/jobs/${errand.job.id}`);
      errand = { ...errand, batch: job?.next_group ?? 1 };
    }
    if (errand.kind === "start") return go(`/runs/${await this.#start(signedIn, credentialOf(this.#env, tokens), errand)}`);
    if (errand.kind === "standing") return this.#turnOn(signedIn, credentialOf(this.#env, tokens));
    if (errand.kind === "answer") return this.#answer(signedIn, credentialOf(this.#env, tokens), errand);
    return go("/");
  }

  async #cameIn(who: Who, token: string, until: number, errand: Errand): Promise<Response> {
    if (this.#signedIn && isSame(this.#signedIn.who, { person: who.person.id, company: who.company.id })) {
      await this.#visit!.signIn(who, token, until);
      this.#signedIn = { ...this.#signedIn, who, token, tokenUntil: until };
      return errand.kind === "open" ? go(errand.path) : this.#leave("lend", errand);
    }
    // Somebody new, or another company. They get a new cookie, and nothing the visit before them wanted is done.
    await this.#visit?.end();
    const id = random();
    await (await visitOf(id)).signIn(who, token, until);
    return go("/", cookieFor(id));
  }

  /** Runs `work` with a token that is good for a page. An old one is renewed first, without showing the person anything. */
  async #open(signedIn: SignedIn, path: string, work: (lists: Lists) => Promise<Response>): Promise<Response> {
    if (signedIn.tokenUntil - Date.now() < FOR_A_PAGE_MS) return this.#leave("who", { kind: "open", path }, true);
    return work(new Lists(this.#env, signedIn.token));
  }

  /** Sends the person to give the worker permission for this one errand. Who they are must be settled before that. */
  async #lend(signedIn: SignedIn, errand: Errand): Promise<Response> {
    if (signedIn.tokenUntil - Date.now() < FOR_A_TRIP_MS) return this.#leave("who", errand, true);
    // Somebody who left the company, or who answers a run that isn't theirs, is stopped here, before they give any permission.
    const lists = new Lists(this.#env, signedIn.token);
    if (errand.kind !== "answer") await lists.me();
    else if (!(await lists.run(errand.run))) return this.#noRun();
    return this.#leave("lend", errand);
  }

  async #signOut(): Promise<Response> {
    await this.#visit!.end();
    return go(signOutUrl(this.#env), NO_COOKIE);
  }

  // ---------- Runs ----------

  async #start(signedIn: SignedIn, credential: object, { batch, key, job }: Extract<Errand, { kind: "start" }>): Promise<string> {
    const lists = new Lists(this.#env, signedIn.token);
    const host = new Host(this.#env);
    const { agent, environment } = await host.newest();
    const vaultId = await this.#fill(signedIn, lists, host, credential);
    // First the row that says whose it is, then the session: so there is never one that belongs to nobody.
    const run = await lists.createRun({ agent_id: agent.id, agent_version: agent.version, environment_id: environment.id, environment_version: environment.version, batch, start_key: key });
    // The person pressed the button twice: this is the first one's run.
    if (run.session_id) return run.id;
    let outcome: { session_id: string } | { failure: string };
    try {
      outcome = { session_id: await host.start({ agent, environment, vaultId: run.vault_id, batch, runId: run.id, trigger: "portal", job }) };
    } catch (error) {
      if (!(error instanceof AskError)) throw error;
      outcome = { failure: `${job ? `${JOB_FAILED} ${job.id}: ` : ""}${error.message}`.replace(/\.$/, "").slice(0, 300) };
    }
    if (run.vault_id !== vaultId) throw new Error("The run was given another vault than the one that was filled.");
    await lists.finishStart(run.id, outcome);
    if ("session_id" in outcome) {
      const { company, person } = signedIn.who;
      // Without this the list still comes to the person, 5 minutes later and not looked at by the outer loop.
      await sendLook(this.#env, { orgId: company.id, userId: person.id, requestId: crypto.randomUUID(), runId: run.id }, 1, FIRST_LOOK_SECONDS).catch((error: unknown) => console.error("A run's first look could not be sent:", error instanceof Error ? error.message : error));
    }
    return run.id;
  }

  // ---------- Runs that start by themselves ----------

  /** The clerk's permission stays in their vault from now on. The list says so first: when a colleague's is on, this one goes nowhere. */
  async #turnOn(signedIn: SignedIn, credential: object): Promise<Response> {
    const lists = new Lists(this.#env, signedIn.token);
    if (!(await lists.turnOn())) return this.#show("Nothing was done", problem("Nothing was done", "A colleague's permission is in use for this company already. They have to turn it off first."), { status: 409 });
    try {
      await this.#fill(signedIn, lists, new Host(this.#env), credential, true);
    } catch (error) {
      await lists.turnOff();
      throw error;
    }
    return go("/");
  }

  async #turnOff(signedIn: SignedIn, lists: Lists): Promise<Response> {
    const { schedule } = await lists.schedule();
    // Only their own: a colleague's isn't theirs to end.
    if (!schedule?.is_mine) return go("/");
    await lists.turnOff();
    const vaultId = await lists.vault();
    const host = new Host(this.#env);
    if (vaultId && isSame(signedIn.who, await host.vaultOwner(vaultId))) await host.takeCredential(vaultId);
    return go("/");
  }

  async #answerHeld(lists: Lists, id: string, answer: "run" | "mine"): Promise<Response> {
    const event = await lists.answerHeld(id, answer).catch((error: unknown) => {
      if (error instanceof AskError && error.status === 404) return null;
      throw error;
    });
    if (event) {
      await this.#env.INBOX.send(messageFor(event));
      await new Inbox(this.#env).queued([event]);
    }
    return go("/");
  }

  // ---------- A person's answers ----------

  async #answer(signedIn: SignedIn, credential: object, { run: runId, answers }: Extract<Errand, { kind: "answer" }>): Promise<Response> {
    const lists = new Lists(this.#env, signedIn.token);
    const run = await lists.run(runId);
    if (!run?.session_id) return this.#noRun();
    const host = new Host(this.#env);
    const view = await host.session(run.session_id);
    if (!isSame(signedIn.who, view)) return this.#notTheirs();
    // Nothing waits for these answers any more: the button was pressed twice, or in two windows. The first press counts.
    const asked = new Set(view.questions.map((question) => question.tool_use_id));
    if (view.stop_reason?.type !== "requires_action" || !answers.some((answer) => asked.has(answer.tool_use_id))) return go(`/runs/${runId}`);
    await this.#fill(signedIn, lists, host, credential);
    try {
      await host.answer(run.session_id, answers);
    } catch (error) {
      if (!view.job || !(error instanceof AskError) || error.status !== 409) throw error;
      return this.#show("Nothing was done", replaced(error.message, view.job.id), { status: 409 });
    }
    return go(`/runs/${runId}`);
  }

  /** The person's vault for this company, or null when they have none yet. */
  async #ownVault({ who }: SignedIn, lists: Lists): Promise<string | null> {
    const vaultId = await lists.vault();
    if (vaultId && !isSame(who, await new Host(this.#env).vaultOwner(vaultId))) throw new Error("The list gave a vault that is somebody else's.");
    return vaultId;
  }

  /** Puts the permission into the person's own vault for this company, and makes that vault the first time. */
  async #fill({ who }: SignedIn, lists: Lists, host: Host, credential: object, standing = false): Promise<string> {
    const vaultId = (await lists.vault()) ?? (await lists.keepVault(await host.createVault({ company: who.company.id, person: who.person.id })));
    if (!isSame(who, await host.vaultOwner(vaultId))) throw new Error("The list gave a vault that is somebody else's.");
    await host.giveCredential(vaultId, credential, standing);
    this.#inVault = true;
    return vaultId;
  }

  async #run(signedIn: SignedIn, lists: Lists, runId: string): Promise<Response> {
    const run = await lists.run(runId);
    if (!run) return this.#noRun();
    const view = run.session_id ? await new Host(this.#env).session(run.session_id) : null;
    if (view && !isSame(signedIn.who, view)) return this.#notTheirs();
    const { body, again } = runPage(run, view, signedIn.formToken);
    return this.#show("Run", body, { again });
  }

  // ---------- Month-end jobs ----------

  /** The company's jobs. Null: the host can't say now, and the rest of the page is still worth showing. */
  async #jobs(signedIn: SignedIn, lists: Lists): Promise<JobLine[] | null> {
    try {
      const vaultId = await this.#ownVault(signedIn, lists);
      return vaultId ? await new Host(this.#env).jobs(vaultId) : [];
    } catch (error) {
      if (error instanceof AskError && error.from === HOST) return null;
      throw error;
    }
  }

  /** Any clerk of the company sees the job, always through a vault of their own. Somebody new gets theirs here. */
  async #job(signedIn: SignedIn, lists: Lists, id: string): Promise<Response> {
    const { who } = signedIn;
    const host = new Host(this.#env);
    const vaultId = (await this.#ownVault(signedIn, lists)) ?? (await lists.keepVault(await host.createVault({ company: who.company.id, person: who.person.id })));
    const job: JobView | null = await host.job(vaultId, id);
    if (!job && !(await this.#canBegin(lists, id))) return this.#noJob();
    const { body, again } = jobPage(id, job, who, signedIn.formToken);
    return this.#show("Month-end job", body, { again });
  }

  /** Only this month's job, by the company's clock. A bill stays for good in the job that takes it, and each job has money of its own. */
  #canBegin = async (lists: Lists, id: string) => id === monthEndOf((await lists.schedule()).time_zone);

  // ---------- Small things ----------

  /** The form, when it is one of the portal's own for this visit. */
  async #form({ formToken }: SignedIn): Promise<URLSearchParams | null> {
    if (this.#request.headers.get("origin") !== new URL(this.#env.PORTAL_URL).origin) return null;
    const text = await this.#request.text();
    if (text.length > MAX_FORM) return null;
    const form = new URLSearchParams(text);
    return form.get("form_token") === formToken ? form : null;
  }

  #show(title: string, body: Html, options: PageOptions = {}): Response {
    return page(title, body, { ...(this.#signedIn && { signedIn: this.#signedIn }), ...options }, this.#env.CONNECTOR_URL);
  }
  #noRun = () => this.#show("Not found", problem("Not found", "There is no such run in your list."), { status: 404 });
  #noJob = () => this.#show("Not found", problem("Not found", "There is no such month-end job in your company."), { status: 404 });
  #bad = () => this.#show("Try again", problem("Nothing was done", "The form was not complete. Answer every question, then send it again."), { status: 400 });
  // The lists and the host don't agree about whose session this is. That must never happen, so it is written down, and nobody sees the session.
  #notTheirs(): Response {
    console.error("A session was not the signed-in person's own, so it was not shown.");
    return this.#noRun();
  }
}

const isSame = (who: Who, other: { person: string; company: string }) => who.person.id === other.person && who.company.id === other.company;

function answersIn(form: URLSearchParams): Answer[] | null {
  const answers: Answer[] = [];
  for (const [name, value] of form) {
    if (!name.startsWith("answer:")) continue;
    const result = AnswerField.safeParse(value);
    if (!result.success) return null;
    answers.push({ tool_use_id: name.slice("answer:".length), result: result.data });
  }
  return answers.length > 0 ? answers : null;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    // A supplier's system: no cookie, no form and no page.
    const isWebhook = new URL(request.url).pathname === "/webhooks/invoice";
    const answer = (isWebhook ? invoiceWebhook(request, env) : new Portal(request, env).answer()).catch((error: unknown) => {
      console.error("The portal failed:", error instanceof Error ? error.stack : error);
      return page("Something went wrong", problem("That didn't work", "The portal had an error of its own."), { status: 500 }, env.CONNECTOR_URL);
    });
    // Cloudflare stops the work when the person clicks twice or closes the page. Stopped halfway, a permission would be
    // in no vault and not taken back. So the work goes on, for at most 30 seconds.
    ctx.waitUntil(answer);
    return answer;
  },
  // Each morning by each company's own clock.
  scheduled: (_controller, env) => morning(env),
  // One message at a time: start a run, or look at one.
  queue: (batch, env) => handleBatch(batch, env),
} satisfies ExportedHandler<Env>;
