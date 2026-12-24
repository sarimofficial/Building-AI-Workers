import type { Client } from "pg";
import { z } from "zod";
import { TriageResult } from "../../shared/triage-result.ts";
import { currentRole } from "./identity";
import { beginRun, giveUp, type InboxEvent, invoiceArrived, isQueued, morningCame, recordCheck, runToCheck, stopRun } from "./inbox";
import { finishStart, NewRun } from "./runs";
import { bodyOf, envelopeJson, problem } from "./runs-api";
import { IS_OVER, isOn, morningIsQueued, scheduleOf, senderOf, stopSchedule, type Tenant, tenantOf, whoseMorning, whyNotAllowed } from "./schedule";
import type { TenantContext } from "./tenancy/context";
import { envelopeFor, type TenantEnvelope } from "./tenancy/names";
import type { Route } from "./tenancy/router";
import { forTenant } from "./tenant";

// What Stockroom's portal may ask in its own name, when nobody is signed in: which mornings have come, whether a bill
// that a supplier tells about is news, and how a run went. No answer has an amount or a line of a bill in it: an accepted
// result comes in here with its run, and no address gives it out again.
//
// A message from the queue is only a claim. So each time the clerk's membership is read again here, and an event or a
// run that isn't this clerk's in this company is "not found".

const Id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const Envelope = z.strictObject({ org_id: Id, user_id: Id, request_id: z.uuid() });
const EventEnvelope = Envelope.extend({ event_id: z.uuid() });
const Reason = z.string().trim().min(1).max(500);

const InvoiceBody = z.strictObject({
  sender: z.string().max(64),
  // What the message says about itself. It never chooses the company: it only has to agree with the sender's.
  company: z.string().max(64),
  invoice_number: z.string().min(1).max(64),
  supplier_id: z.string().max(64).optional(),
  year: z.number().int().min(2000).max(2100).optional(),
});
const QueuedBody = z.strictObject({ events: z.array(EventEnvelope.extend({ day: z.iso.date().optional() })).min(1).max(20) });
const BeginBody = z.strictObject({ event: EventEnvelope, run: NewRun });
const RunBody = z.strictObject({ envelope: Envelope, run_id: z.uuid() });
const StartedBody = RunBody.extend({ session_id: z.string().regex(/^sess_[0-9a-f]{32}$/) });
const StoppedBody = RunBody.extend({ reason: Reason, sign_in_again: z.boolean() });
const GiveUpBody = z.strictObject({ event: EventEnvelope, reason: Reason });
// A result has every line that the worker compared, so it is longer than anything else that comes here.
const LONGEST_CHECK = 400_000;
const CheckedBody = RunBody.extend({
  check: z
    .strictObject({
      round: z.number().int().min(1).max(10),
      problems: z.array(z.string().max(300)).max(60),
      status: z.enum(["passed", "failed"]).optional(),
      reason: Reason.optional(),
      // A supplier writes its own numbers, and nothing limits their length. The body as a whole has a limit.
      covered: z.array(z.string()).max(500).optional(),
      more: z.boolean().optional(),
      // The same schema that the worker's tool and the portal's check use.
      result: TriageResult.optional(),
    })
    .refine(({ status, covered = [], result }) => !result || (status === "passed" && result.invoices.every((one) => covered.includes(one.invoice_number))), "Only a result that passed is kept, and only for the run's own bills"),
});

const envelopeOf = ({ org_id, user_id, request_id }: z.infer<typeof Envelope>): TenantEnvelope => envelopeFor({ orgId: org_id, userId: user_id, requestId: request_id });
const eventOf = (event: z.infer<typeof EventEnvelope>): InboxEvent => ({ ...envelopeOf(event), eventId: event.event_id });

export interface InboxServices {
  db: D1Database;
  salesDatabase: (company: Pick<TenantContext, "tier" | "databaseBinding">) => Route;
  productId: string;
  now: number;
}

export async function inboxApi(request: Request, { db, salesDatabase, productId, now }: InboxServices): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  if (request.method !== "POST" || search) return problem(404, "Not found.");
  const log = (envelope: TenantEnvelope, what: string, more: Record<string, unknown> = {}) => console.log(JSON.stringify({ at: "inbox", what, ...envelope, ...more }));
  /** One transaction for one clerk in one company, in that company's own database. */
  const within = async <T>(company: Tenant, envelope: TenantEnvelope, work: (sales: Client) => Promise<T>): Promise<T> => {
    const route = salesDatabase(company);
    if (!route.ok) throw new Unavailable(route.message);
    return forTenant(route.connectionString, envelope, work, { readOnly: false });
  };
  const signInAgain = (envelope: TenantEnvelope, reason: string) => stopSchedule(db, envelope.orgId, envelope.userId, reason);

  try {
    switch (pathname.slice("/inbox-api/".length)) {
      case "mornings": {
        const events: unknown[] = [];
        for (const { userId, day, isOver, ...company } of await whoseMorning(db, now)) {
          const envelope = envelopeFor({ orgId: company.orgId, userId, requestId: crypto.randomUUID() });
          if (isOver) {
            await signInAgain(envelope, IS_OVER);
            continue;
          }
          // One company whose database doesn't answer must not cost the others their morning. The timer comes back.
          try {
            const event = await within(company, envelope, (sales) => morningCame(sales, envelope, day));
            if (event) events.push({ ...envelopeJson(event), day });
            else await morningIsQueued(db, company.orgId, day);
            log(event ?? envelope, "morning", { day, timeZone: company.timeZone });
          } catch (error) {
            console.error("A morning has to wait:", company.orgId, error instanceof Error ? error.message : error);
          }
        }
        return Response.json({ events });
      }

      case "invoice": {
        const body = await bodyOf(request, InvoiceBody);
        if (!body) return problem(400, "That is not the name of a bill.");
        const sender = await senderOf(db, body.sender);
        if (!sender) return problem(401, "This sender is not known.");
        if (body.company !== sender.slug) return problem(403, "This sender doesn't speak for that company.");
        const [company, schedule] = await Promise.all([tenantOf(db, sender.orgId), scheduleOf(db, sender.orgId)]);
        // Nobody lets the worker run by itself here, so there is no permission to run with. The next run a person starts finds the bill.
        if (!company || !schedule || !isOn(schedule, now)) return Response.json({ outcome: "off" });
        const envelope = envelopeFor({ orgId: sender.orgId, userId: schedule.userId, requestId: crypto.randomUUID() });
        const answer = await within(company, envelope, (sales) => invoiceArrived(sales, envelope, body));
        log("event" in answer ? answer.event : envelope, "invoice", { sender: body.sender, outcome: answer.outcome });
        return Response.json("event" in answer ? { outcome: answer.outcome, event: envelopeJson(answer.event) } : answer);
      }

      case "queued": {
        const body = await bodyOf(request, QueuedBody);
        if (!body) return problem(400, "Give only events.");
        for (const { day, ...event } of body.events) {
          const company = await tenantOf(db, event.org_id);
          if (!company) continue;
          await within(company, envelopeOf(event), (sales) => isQueued(sales, eventOf(event)));
          if (day) await morningIsQueued(db, event.org_id, day);
        }
        return Response.json({ ok: true });
      }

      case "begin": {
        const body = await bodyOf(request, BeginBody);
        if (!body) return problem(400, "Give only the event and the run.");
        const event = eventOf(body.event);
        const company = await tenantOf(db, event.orgId);
        if (!company) return problem(404, "Not found.");
        const begun = await within(company, event, (sales) => beginRun(sales, event, productId, body.run));
        if (!begun) return problem(404, "Not found.");
        // The row is there first, so also a run that may not start leaves its reason.
        const why = begun.finished ? null : await whyNotAllowed(db, event.orgId, event.userId, now);
        log(event, "begin", { finished: begun.finished, stopped: why });
        return Response.json({ ...begun, why_not: why });
      }

      case "started": {
        const body = await bodyOf(request, StartedBody);
        if (!body) return problem(400, "Give only the envelope, the run and the session.");
        const envelope = envelopeOf(body.envelope);
        const company = await tenantOf(db, envelope.orgId);
        if (!company) return problem(404, "Not found.");
        await within(company, envelope, (sales) => finishStart(sales, envelope, body.run_id, { session_id: body.session_id }));
        return Response.json({ ok: true });
      }

      case "stopped": {
        const body = await bodyOf(request, StoppedBody);
        if (!body) return problem(400, "Give only the envelope, the run, the reason and whether the clerk has to sign in again.");
        const envelope = envelopeOf(body.envelope);
        const company = await tenantOf(db, envelope.orgId);
        if (!company) return problem(404, "Not found.");
        await within(company, envelope, (sales) => stopRun(sales, envelope, body.run_id, body.reason));
        if (body.sign_in_again) await signInAgain(envelope, body.reason);
        log(envelope, "stopped", { runId: body.run_id, reason: body.reason });
        return Response.json({ ok: true });
      }

      case "give-up": {
        const body = await bodyOf(request, GiveUpBody);
        if (!body) return problem(400, "Give only the event and the reason.");
        const event = eventOf(body.event);
        const company = await tenantOf(db, event.orgId);
        if (company) await within(company, event, (sales) => giveUp(sales, event, body.reason));
        log(event, "gave up", { reason: body.reason });
        return Response.json({ ok: true });
      }

      case "run": {
        const body = await bodyOf(request, RunBody);
        if (!body) return problem(400, "Give only the envelope and the run.");
        const envelope = envelopeOf(body.envelope);
        const company = await tenantOf(db, envelope.orgId);
        const run = company && (await within(company, envelope, (sales) => runToCheck(sales, envelope, body.run_id)));
        if (!run) return problem(404, "Not found.");
        // A run that the clerk started needs no schedule, but its clerk must still be in the company.
        const why = run.trigger !== "person" ? await whyNotAllowed(db, envelope.orgId, envelope.userId, now) : (await currentRole(db, envelope.userId, envelope.orgId)) === null ? "the clerk is not a member of this company any more" : null;
        return Response.json({ ...run, why_not: why });
      }

      case "checked": {
        const body = await bodyOf(request, CheckedBody, LONGEST_CHECK);
        if (!body) return problem(400, "Give only the envelope, the run and the check.");
        const envelope = envelopeOf(body.envelope);
        const company = await tenantOf(db, envelope.orgId);
        const written = company && (await within(company, envelope, (sales) => recordCheck(sales, envelope, body.run_id, body.check)));
        if (!written) return problem(404, "Not found.");
        log(envelope, "checked", { runId: body.run_id, round: body.check.round, problems: body.check.problems.length, status: body.check.status ?? null });
        return Response.json({ ok: true });
      }

      default:
        return problem(404, "Not found.");
    }
  } catch (error) {
    if (error instanceof Unavailable) return problem(503, error.message);
    throw error;
  }
}

class Unavailable extends Error {}
