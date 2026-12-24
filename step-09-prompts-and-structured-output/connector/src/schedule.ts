// Each company's morning, and who may send it webhooks: the rows in migrations/0003, in D1.
import { currentRole } from "./identity";
import type { Tier } from "./tenancy/context";

export const DEFAULT_TIME_ZONE = "Asia/Karachi";
export const MORNING = "07:00";
// How long a clerk's "run by itself" lasts (the design call in ../../NOTES.md, 24 December 2026).
export const STANDING_DAYS = 7;
export const IS_OVER = `the clerk's permission was for ${STANDING_DAYS} days, and they are over`;
const DAY_MS = 86_400_000;
// Each company that is due opens a connection to Neon, and a Worker on the free plan may make 50 requests.
const MOST_AT_ONCE = 10;

/** The day and the time on the clocks of that time zone, summer time included. */
export function localNow(now: number, timeZone: string): { day: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export interface Tenant {
  orgId: string;
  name: string;
  timeZone: string;
  tier: Tier;
  databaseBinding: string | null;
}
const TENANT = `SELECT o."id" AS orgId, o."name" AS name, coalesce(t."timeZone", '${DEFAULT_TIME_ZONE}') AS timeZone,
  coalesce(t."tier", 'shared') AS tier, t."databaseBinding" AS databaseBinding
  FROM "organization" o LEFT JOIN "tenant" t ON t."organizationId" = o."id"`;

/** A company as the server knows it, whoever asks. It gives nobody any rights: see whyNotAllowed. */
export const tenantOf = (db: D1Database, orgId: string) => db.prepare(`${TENANT} WHERE o."id" = ?`).bind(orgId).first<Tenant>();

export interface Schedule {
  userId: string;
  clerk: string;
  state: "on" | "needs_sign_in";
  reason: string | null;
  localTime: string;
  until: string;
  lastDay: string | null;
}
export const scheduleOf = (db: D1Database, orgId: string) =>
  db
    .prepare('SELECT s."userId" AS userId, u."name" AS clerk, s."state" AS state, s."reason" AS reason, s."localTime" AS localTime, s."until" AS until, s."lastDay" AS lastDay FROM "triage_schedule" s JOIN "user" u ON u."id" = s."userId" WHERE s."organizationId" = ?')
    .bind(orgId)
    .first<Schedule>();

/** Whether this clerk's permission is the one in use now: turned on, and not over its 7 days. */
export const isOn = (schedule: Schedule, now: number): boolean => schedule.state === "on" && Date.parse(schedule.until) > now;

/** Turns it on for one clerk. False when a colleague's is on: one company, one permission at a time. */
export async function turnOn(db: D1Database, tenant: Tenant, userId: string, now: number): Promise<boolean> {
  const { day, time } = localNow(now, tenant.timeZone);
  // When this morning is over already, the first run is tomorrow's. So turning it on never starts anything by surprise.
  const lastDay = time >= MORNING ? day : null;
  const { meta } = await db
    .prepare(
      `INSERT INTO "triage_schedule" ("organizationId", "userId", "state", "localTime", "until", "lastDay") VALUES (?1, ?2, 'on', ?3, ?4, ?5)
       ON CONFLICT ("organizationId") DO UPDATE SET "userId" = ?2, "state" = 'on', "reason" = NULL, "until" = ?4, "lastDay" = max(coalesce("lastDay", ''), coalesce(?5, ''))
       WHERE "triage_schedule"."userId" = ?2 OR "triage_schedule"."state" <> 'on' OR "triage_schedule"."until" <= ?6`,
    )
    .bind(tenant.orgId, userId, MORNING, new Date(now + STANDING_DAYS * DAY_MS).toISOString(), lastDay, new Date(now).toISOString())
    .run();
  return meta.changes === 1;
}

/** Only the clerk whose permission it is turns it off. */
export const turnOff = (db: D1Database, orgId: string, userId: string) => db.prepare('DELETE FROM "triage_schedule" WHERE "organizationId" = ? AND "userId" = ?').bind(orgId, userId).run();

/** The permission was refused, or it is over. Nothing starts for this company until somebody turns it on again. */
export const stopSchedule = (db: D1Database, orgId: string, userId: string, reason: string) =>
  db.prepare(`UPDATE "triage_schedule" SET "state" = 'needs_sign_in', "reason" = ? WHERE "organizationId" = ? AND "userId" = ?`).bind(reason, orgId, userId).run();

/** The companies whose morning has come and isn't on the queue yet. `isOver`: their clerk's 7 days have ended. */
export async function whoseMorning(db: D1Database, now: number): Promise<(Tenant & { userId: string; day: string; isOver: boolean })[]> {
  const { results } = await db
    .prepare(`SELECT c.*, s."userId" AS userId, s."localTime" AS localTime, s."lastDay" AS lastDay, s."until" AS until FROM "triage_schedule" s JOIN (${TENANT}) c ON c.orgId = s."organizationId" WHERE s."state" = 'on'`)
    .all<Tenant & { userId: string; localTime: string; lastDay: string | null; until: string }>();
  return results
    .flatMap(({ localTime, lastDay, until, ...company }) => {
      const { day, time } = localNow(now, company.timeZone);
      return time >= localTime && (lastDay ?? "") < day ? [{ ...company, day, isOver: Date.parse(until) <= now }] : [];
    })
    .slice(0, MOST_AT_ONCE);
}

export const morningIsQueued = (db: D1Database, orgId: string, day: string) => db.prepare('UPDATE "triage_schedule" SET "lastDay" = ?2 WHERE "organizationId" = ?1 AND coalesce("lastDay", \'\') < ?2').bind(orgId, day).run();

export const senderOf = (db: D1Database, sender: string) =>
  db.prepare('SELECT s."organizationId" AS orgId, o."slug" AS slug FROM "webhook_sender" s JOIN "organization" o ON o."id" = s."organizationId" WHERE s."id" = ? AND s."disabled" = 0').bind(sender).first<{ orgId: string; slug: string }>();

/** The check that comes with every message from the queue: is this still the clerk, still in the company, still on? */
export async function whyNotAllowed(db: D1Database, orgId: string, userId: string, now: number): Promise<string | null> {
  const [role, schedule] = await Promise.all([currentRole(db, userId, orgId), scheduleOf(db, orgId)]);
  if (role === null) return "the clerk is not a member of this company any more";
  if (schedule?.userId !== userId) return "the clerk turned automatic runs off";
  if (!isOn(schedule, now)) return schedule.reason ?? IS_OVER;
  return null;
}
