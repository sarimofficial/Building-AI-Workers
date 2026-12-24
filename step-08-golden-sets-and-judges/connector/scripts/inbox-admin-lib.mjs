// Two things only Stockroom sets: a company's own clock, and who may send webhooks for it. scripts/inbox-admin.mjs runs
// this SQL on D1, and the tests run the same.
import { randomBytes } from "node:crypto";

// All the statements go to D1 in one request, without parameters, so every value is checked against a strict pattern first.
function checked(what, value, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Not a valid ${what}.`);
  return value;
}
const slugOf = (value) => checked("company (use its short name, like karachi-foods)", value, /^[a-z][a-z0-9-]{1,40}$/);

/** The company's mornings are by this clock from now on. */
export function timeZoneSql(company, timeZone) {
  const slug = slugOf(company);
  const zone = checked("time zone (use a name like Asia/Karachi)", timeZone, /^[A-Za-z]+(\/[A-Za-z_-]+){1,2}$/);
  // Throws for a zone that doesn't exist, so a typing mistake never gets as far as the timer.
  new Intl.DateTimeFormat("en", { timeZone: zone });
  return [
    `INSERT INTO "tenant" ("organizationId", "tier", "createdAt", "timeZone")
     SELECT "id", 'shared', '${new Date().toISOString().slice(0, 10)}', '${zone}' FROM "organization" WHERE "slug" = '${slug}'
     ON CONFLICT ("organizationId") DO UPDATE SET "timeZone" = excluded."timeZone"`,
    `SELECT o."name" AS company, t."timeZone" AS timeZone FROM "organization" o JOIN "tenant" t ON t."organizationId" = o."id" WHERE o."slug" = '${slug}'`,
  ];
}

/** One more sender of webhooks, for this company and no other. The ID isn't secret; the sender's key is made in ../portal. */
export function newSenderSql(company, name) {
  const slug = slugOf(company);
  const title = checked("sender's name", name, /^[A-Za-z0-9][A-Za-z0-9 .&-]{1,59}$/);
  const id = `snd_${randomBytes(12).toString("hex")}`;
  return {
    id,
    sql: [
      `INSERT INTO "webhook_sender" ("id", "organizationId", "name") SELECT '${id}', "id", '${title}' FROM "organization" WHERE "slug" = '${slug}'`,
      `SELECT s."id" AS id, s."name" AS name, o."name" AS company FROM "webhook_sender" s JOIN "organization" o ON o."id" = s."organizationId" WHERE s."id" = '${id}'`,
    ],
  };
}
