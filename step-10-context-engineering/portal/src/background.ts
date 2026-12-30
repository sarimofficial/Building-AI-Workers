import { z } from "zod";
import { AskError } from "./ask.ts";
import { Host, type SessionView } from "./host.ts";
import { type EventMessage, Inbox, type InvoiceNews, type LookMessage, Message, messageFor } from "./inbox.ts";
import { acceptedResult, checkWork, coveredBy, MOST_FEEDBACK } from "./outer-loop.ts";
import { verified } from "./signature.ts";

// What the portal does with nobody there: a timer, a webhook, and the queue that both write to.
//
// Everything that comes from the queue can come twice, late, or after somebody left the company. So each step here can be
// done again without doing anything twice, and the connector checks the company and the clerk again each time.

const LOOK_AGAIN_SECONDS = 30;
/** A person waits in front of the page, so the first look at their run comes a little sooner. */
export const FIRST_LOOK_SECONDS = 20;
// A session works for 5 minutes at most, and a group of a month-end job for 15. The feedback rounds count in that. After this
// many looks something is wrong.
const MOST_LOOKS = 40;
const MOST_LOOKS_IN_A_JOB = 60;
const MAX_BODY = 20_000;
export const DEAD_LETTERS = "lsiw-step-10-ap-inbox-dead";

const log = (what: string, more: Record<string, unknown>) => console.log(JSON.stringify({ at: "portal", what, ...more }));
const trailOf = (message: Message) => ({ orgId: message.orgId, userId: message.userId, requestId: message.requestId });

// ---------- The timer ----------

/** Every 15 minutes: in which companies is it 07:00 by now, by their own clock? */
export async function morning(env: Env): Promise<void> {
  const inbox = new Inbox(env);
  const events = await inbox.mornings();
  if (events.length === 0) return;
  await env.INBOX.sendBatch(events.map((event) => ({ body: messageFor(event) })));
  // If this fails, the timer sends the same events again in 15 minutes, and they start nothing new.
  await inbox.queued(events);
  log("mornings", { companies: events.map((event) => event.org_id) });
}

// ---------- The webhook ----------

// Anything else in the message, an amount for example, is not read at all.
const Body = z.object({ company: z.string().min(1).max(64), invoice_number: z.string().min(1).max(64), supplier_id: z.string().max(64).optional(), year: z.number().int().min(2000).max(2100).optional() });
const answer = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** A supplier's system says: there is a bill. It learns nothing back, not even whether we know the bill. */
export async function invoiceWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return answer(405, { error: "Send this with POST." });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return answer(413, { error: "This message is too long." });
  const text = await request.text();
  if (text.length > MAX_BODY) return answer(413, { error: "This message is too long." });
  // The same words for a sender we don't know and for a wrong signature, so nobody can find out who sends here.
  const refused = () => answer(401, { error: "The signature is missing, wrong or too old." });
  const signed = await verified(env.WEBHOOK_SIGNING_SECRET, request.headers, text, Date.now());
  if (!signed) return refused();
  const body = Body.safeParse(jsonOf(text));
  if (!body.success) return answer(400, { error: "Give company and invoice_number, and if you can supplier_id and year." });

  const news: InvoiceNews = { sender: signed.sender, ...body.data };
  try {
    const inbox = new Inbox(env);
    const { outcome, event } = await inbox.invoice(news);
    log("webhook", { sender: signed.sender, webhookId: signed.id, outcome, ...(event && { orgId: event.org_id, requestId: event.request_id }) });
    if (event) {
      await env.INBOX.send(messageFor(event));
      // It is on the queue now. If this last note fails, the next copy sends the same event again, and that starts nothing new.
      await inbox.queued([event]).catch((error: unknown) => console.error("An event was sent but not noted:", error instanceof Error ? error.message : error));
    }
    return answer(202, { received: true });
  } catch (error) {
    if (error instanceof AskError && error.status === 401 && error.message === "This sender is not known") return refused();
    if (error instanceof AskError && error.status === 403) return answer(403, { error: "This sender doesn't speak for that company." });
    // Nothing is lost: a supplier's system sends it again when it gets a 5xx.
    console.error("A webhook could not be handled:", error instanceof Error ? error.message : error);
    return answer(503, { error: "Not now. Please send it again later." });
  }
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ---------- The queue ----------

export async function handleBatch(batch: MessageBatch, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const read = Message.safeParse(message.body);
    if (!read.success) {
      console.error("A message on the queue was not one of the portal's own, so it was thrown away.");
      message.ack();
      continue;
    }
    try {
      await (batch.queue === DEAD_LETTERS ? giveUp(read.data, env) : read.data.kind === "event" ? startRun(read.data, env) : look(read.data, env));
      message.ack();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      // No such event or run for this clerk in this company. Asking again doesn't change that.
      if (error instanceof AskError && error.status === 404) {
        console.error("A message was refused:", JSON.stringify({ ...trailOf(read.data), kind: read.data.kind, why: text }));
        message.ack();
        continue;
      }
      // 30 seconds, then 1, 2, 4 and 8 minutes. After that it goes to the dead letters.
      const delaySeconds = Math.min(LOOK_AGAIN_SECONDS * 2 ** (message.attempts - 1), 3600);
      console.error("A message has to wait:", JSON.stringify({ ...trailOf(read.data), kind: read.data.kind, attempt: message.attempts, delaySeconds, why: text }));
      message.retry({ delaySeconds });
    }
  }
}

/** One event, one session: however often the message comes, the run and the session are the same ones. */
async function startRun(message: EventMessage, env: Env): Promise<void> {
  const inbox = new Inbox(env);
  const host = new Host(env);
  const newest = await host.newest();
  // Here the connector checks the message: this event, this clerk, this company, still a member, still turned on.
  const begun = await inbox.begin(message, newest);
  if (begun.finished) return log("nothing to start", trailOf(message));
  const { run_id: runId, vault_id: vaultId } = begun;
  if (!begun.session_id) {
    const owner = await host.vaultOwner(vaultId);
    if (owner.company !== message.orgId || owner.person !== message.userId) {
      console.error("A run was given somebody else's vault, so it was stopped.");
      return inbox.stopped(message, runId, "the vault in the list is not this clerk's", false);
    }
    // Asked also when the connector has already said no. So the permission really is tried, refused and gone, and the
    // reason in the list is the sign-in server's own.
    const permission = await host.checkVault(vaultId);
    if (permission.result === "unknown" && !begun.why_not) throw new Error(permission.message);
    const why = permission.result === "invalid" ? permission.message : begun.why_not;
    if (why) {
      await inbox.stopped(message, runId, why, true);
      return log("a run was stopped before it began", { ...trailOf(message), runId, why });
    }
    let sessionId: string;
    try {
      sessionId = await host.start({ ...newest, vaultId, batch: message.batch, runId, trigger: begun.trigger, only: begun.only, hold: begun.hold });
    } catch (error) {
      // The host said no, and will say no again: the company's money for today is used up, for example.
      if (!(error instanceof AskError) || error.status < 400 || error.status >= 500) throw error;
      return inbox.stopped(message, runId, error.message, error.status === 401);
    }
    await inbox.started(message, runId, sessionId);
    log("started", { ...trailOf(message), runId, sessionId, trigger: begun.trigger });
  }
  await sendLook(env, { ...trailOf(message), runId }, 1);
}

export const sendLook = (env: Pick<Env, "INBOX">, of: Omit<LookMessage, "kind" | "look">, look: number, delaySeconds = LOOK_AGAIN_SECONDS) => env.INBOX.send({ kind: "look", ...of, look }, { delaySeconds });

/** The outer loop. The queue waits between two looks, so nothing runs meanwhile. */
async function look(message: LookMessage, env: Env): Promise<void> {
  const inbox = new Inbox(env);
  const host = new Host(env);
  const { runId } = message;
  const run = await inbox.run(message, runId);
  if (!run.session_id) return;
  const view = await host.session(run.session_id);
  if (view.company !== message.orgId || view.person !== message.userId) {
    console.error("A run was given somebody else's session, so it has failed.");
    return inbox.checked(message, runId, { round: run.rounds + 1, problems: [], status: "failed", reason: "the session in the list is not this clerk's" });
  }
  const isWaiting = view.stop_reason?.type === "requires_check";
  // The answer is written down, but perhaps the session hasn't heard it.
  if (run.status) return isWaiting ? host.check(view.id, { result: run.status }) : undefined;

  const again = () => sendLook(env, { ...trailOf(message), runId }, message.look + 1);
  const problems = checkWork(view, run.bills);
  // A group that its session left open: a list that nobody accepted there comes again from the next session, and only that one counts.
  const isLeft = view.status === "terminated" && (view.job?.paused === true || view.stop_reason?.type === "taken_over");
  const isDropped = isLeft && view.job?.list_accepted_in === null && (view.work?.listed.length ?? 0) > 0;
  const finish = async (status: "passed" | "failed", reason: string) => {
    const more = run.event_id !== null && view.batches > run.batch;
    // The next group first: when something fails after this, that group comes twice and is started once.
    if (more) await env.INBOX.send({ kind: "event", ...trailOf(message), eventId: run.event_id, batch: run.batch + 1 });
    // A month-end job hears it first: a session that was replaced a moment ago is refused here, before its list is kept. Also
    // when the look came late and the clerk has the list already, because the next session has to know that it is kept.
    const isKeptLate = status === "passed" && view.status === "idle" && view.job?.list_accepted_in === null;
    if (view.job && (isWaiting || isKeptLate)) await host.check(view.id, { result: status });
    await inbox.checked(message, runId, { round: run.rounds + 1, problems, status, reason: reason.slice(0, 500), more, ...(status === "passed" && { covered: coveredBy(view), ...withResult(view) }) });
    log("checked", { ...trailOf(message), runId, status, round: run.rounds + 1, problems: problems.length });
    if (isWaiting && !view.job) await host.check(view.id, { result: status });
  };
  if (run.why_not) return finish("failed", `its result was not used: ${run.why_not}`);
  if (view.status === "running") return message.look < (view.job ? MOST_LOOKS_IN_A_JOB : MOST_LOOKS) ? void (await again()) : finish("failed", "the worker was still busy long after its time was over");
  if (problems.length === 0 && !isDropped) return finish("passed", `each of the ${coveredBy(view).length} bills is in the list once, every mismatch has its reason, and every line that the worker cites is in the records`);
  if (isWaiting) {
    // `outer_checks` is what the session has heard. One behind the list: this round is written down, but the feedback didn't arrive.
    const isWritten = run.rounds > view.outer_checks;
    const round = isWritten ? run.rounds : run.rounds + 1;
    if (round <= MOST_FEEDBACK) {
      if (!isWritten) await inbox.checked(message, runId, { round, problems });
      await host.check(view.id, { result: "again", feedback: problems.join(" ").slice(0, 3000) });
      log("feedback", { ...trailOf(message), runId, round, problems: problems.length });
      return void (await again());
    }
  }
  const stopped = view.status === "terminated" ? stoppedEarly(view) : undefined;
  // The clerk reads this, and the problems are written for the worker.
  await finish("failed", [stopped ?? "the worker's list is not right. What the program says to it", problems.join(" ")].filter(Boolean).join(": "));
}

const withResult = (view: SessionView) => {
  // A session that went on with a list from before it: that one is kept already, with the run it came from.
  if (view.job?.list_accepted_in && view.job.list_accepted_in !== view.id) return undefined;
  const result = acceptedResult(view);
  return result && { result };
};
const stoppedEarly = ({ stop_reason }: SessionView) => (!stop_reason || stop_reason.type === "end_turn" ? undefined : `the worker stopped (${stop_reason.message ?? stop_reason.type.replaceAll("_", " ")})`);

/** A message that failed again and again. What it was about is written down as failed, so the news counts as not seen. */
async function giveUp(message: Message, env: Env): Promise<void> {
  const inbox = new Inbox(env);
  if (message.kind === "event") await inbox.giveUp(message, "the worker could not be started, although it was tried 6 times");
  else {
    const run = await inbox.run(message, message.runId);
    if (!run.status) await inbox.checked(message, message.runId, { round: run.rounds + 1, problems: [], status: "failed", reason: "the worker's list could not be checked, although it was tried 6 times" });
  }
  console.error("Given up:", JSON.stringify({ ...trailOf(message), kind: message.kind }));
}
