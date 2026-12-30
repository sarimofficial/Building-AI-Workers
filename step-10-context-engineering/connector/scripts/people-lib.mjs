// The four people who try the portal: a clerk and a manager in each of the two companies. scripts/people.mjs runs this
// SQL on D1, and the tests run the same.
import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";

export const PEOPLE = [
  { key: "KARACHI_CLERK", name: "Ayesha Khan", email: "ayesha@karachi-foods.example", company: "karachi-foods", role: "member" },
  { key: "KARACHI_MANAGER", name: "Bilal Ahmed", email: "bilal@karachi-foods.example", company: "karachi-foods", role: "admin" },
  { key: "LAHORE_CLERK", name: "Sana Malik", email: "sana@lahore-traders.example", company: "lahore-traders", role: "member" },
  { key: "LAHORE_MANAGER", name: "Usman Tariq", email: "usman@lahore-traders.example", company: "lahore-traders", role: "admin" },
];

// All the statements go to D1 in one request, without parameters, so every value is checked against a strict pattern first.
function checked(what, value, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Not a valid ${what}.`);
  return value;
}

/**
 * One person in one company that already exists, and in no other: signing up on the page would also give them a company
 * of their own. The password is returned once; D1 gets only its hash. Running it again gives them a new password.
 */
export async function personSql({ name, email, company, role }) {
  const who = checked("name", name, /^[A-Za-z][A-Za-z .-]{1,60}$/);
  const mail = checked("email", email, /^[a-z0-9.-]+@[a-z0-9.-]+$/);
  const slug = checked("company", company, /^[a-z][a-z0-9-]{1,40}$/);
  const rank = checked("role", role, /^(member|admin)$/);
  const password = randomBytes(18).toString("base64url");
  const hash = checked("password hash", await hashPassword(password), /^[0-9a-f]+:[0-9a-f]+$/);
  const now = new Date().toISOString();
  const person = `(SELECT "id" FROM "user" WHERE "email" = '${mail}')`;
  return {
    password,
    sql: [
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       SELECT '${randomUUID()}', '${who}', '${mail}', 1, '${now}', '${now}' FROM "organization" WHERE "slug" = '${slug}'
       ON CONFLICT ("email") DO UPDATE SET "name" = excluded."name", "updatedAt" = excluded."updatedAt"`,
      `DELETE FROM "account" WHERE "providerId" = 'credential' AND "userId" = ${person}`,
      `INSERT INTO "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
       SELECT '${randomUUID()}', "id", 'credential', "id", '${hash}', '${now}', '${now}' FROM "user" WHERE "email" = '${mail}'`,
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
       SELECT '${randomUUID()}', o."id", ${person}, '${rank}', '${now}' FROM "organization" o
       WHERE o."slug" = '${slug}' AND NOT EXISTS (SELECT 1 FROM "member" m WHERE m."organizationId" = o."id" AND m."userId" = ${person})`,
      `SELECT u."id" AS id, o."id" AS companyId, o."name" AS company, m."role" AS role FROM "user" u JOIN "member" m ON m."userId" = u."id"
       JOIN "organization" o ON o."id" = m."organizationId" WHERE u."email" = '${mail}' AND o."slug" = '${slug}'`,
    ],
  };
}
