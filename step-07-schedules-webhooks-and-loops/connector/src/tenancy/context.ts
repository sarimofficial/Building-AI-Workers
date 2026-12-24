// One tenant context per request (TENANCY.md, section 3).
//
// src/index.ts calls resolveTenant once, after the access token has been verified,
// and hands the result to every tool. Nothing in a tool call can change it:
// - the company comes only from the token's org_id claim, chosen when the user
//   connected. A token speaks for one company for its whole life; to work in
//   another company the user reconnects;
// - the membership and role are read from D1 on every request, so a removed member
//   is refused, and a demoted admin loses admin tools, on their very next call
//   (not when the token runs out);
// - the tier comes from the tenant registry (migrations/0002_tenant_registry.sql).
//
// Four kinds of caller, told apart by what their token may do (src/auth-options.ts):
// - person: someone in a chat app, with every tool their role allows;
// - delegate: a run that works for a person. The token names that person and their
//   company, and opens only the accounts payable tools, whatever the person's role is;
// - portal: Stockroom's portal, asking about the person who is signed in there. It
//   opens no tool at all, only src/runs-api.ts;
// - worker: a company's own service identity (step 03), with no person in it. Its row is
//   read on every request too, so one that is switched off is refused on its next call.
import { PAYABLES_SCOPE, RUNS_SCOPE } from "../auth-options";
import { type Role, toRole } from "../identity";

export type Tier = "shared" | "dedicated";

export interface TenantContext {
  kind: "person" | "delegate" | "portal" | "worker";
  orgId: string; // the company, from the verified token
  userId: string; // the person, or the worker's own ID, from the verified token
  role: Role; // their role in that company, read from D1 on this request; a worker is never an admin
  tier: Tier; // shared tables with RLS, or the company's own database
  databaseBinding: string | null; // a dedicated company's Hyperdrive binding name, else null
  requestId: string; // one per request, for logs and the tenant envelope
}

export type Resolved = { ok: true; context: TenantContext } | { ok: false; message: string };

// The member row and the registry row in one query. LEFT JOIN: no registry row
// means the shared tier. No member row means no access at all.
const RESOLVE_SQL =
  'SELECT m."role" AS role, t."tier" AS tier, t."databaseBinding" AS databaseBinding ' +
  'FROM "member" m LEFT JOIN "tenant" t ON t."organizationId" = m."organizationId" ' +
  'WHERE m."userId" = ? AND m."organizationId" = ?';

// The worker's row, its company and its tier. The company must be the one the worker was
// created for, and both must still be there.
const RESOLVE_WORKER_SQL =
  'SELECT t."tier" AS tier, t."databaseBinding" AS databaseBinding ' +
  'FROM "oauthClient" c JOIN "organization" o ON o."id" = c."referenceId" LEFT JOIN "tenant" t ON t."organizationId" = o."id" ' +
  'WHERE c."clientId" = ? AND c."referenceId" = ? AND coalesce(c."disabled", 0) = 0';

/** What a person's token is for. A token with one of the two narrow permissions and anything else beside it is nobody's: refused. */
function personKind(scope: unknown): "person" | "delegate" | "portal" | null {
  const scopes = typeof scope === "string" ? scope.split(" ").filter(Boolean) : [];
  if (scopes.includes(RUNS_SCOPE)) return scopes.length === 1 ? "portal" : null;
  if (scopes.includes(PAYABLES_SCOPE)) return scopes.every((each) => each === PAYABLES_SCOPE || each === "offline_access") ? "delegate" : null;
  return "person";
}

export async function resolveTenant(db: D1Database, claims: Record<string, unknown>, orgClaim: string): Promise<Resolved> {
  const userId = typeof claims.sub === "string" && claims.sub ? claims.sub : undefined;
  const orgId = typeof claims[orgClaim] === "string" && claims[orgClaim] ? (claims[orgClaim] as string) : undefined;
  if (!userId || !orgId) {
    return { ok: false, message: "This token does not name a user and a company. Reconnect to sign in again." };
  }
  // Better Auth signs a token with no person in it as the client itself: sub and azp are both the
  // client's ID. In a person's token sub is the person, so it never matches the app's ID.
  const isWorker = claims.sub === claims.azp;
  if (isWorker && claims.scope !== PAYABLES_SCOPE) {
    return { ok: false, message: "This token belongs to no person, and it is not the AP worker's token." };
  }
  const kind = isWorker ? "worker" : personKind(claims.scope);
  if (!kind) return { ok: false, message: "This token mixes permissions that never go together. Sign in again." };
  const row = isWorker
    ? await db.prepare(RESOLVE_WORKER_SQL).bind(userId, orgId).first<{ role?: string; tier: string | null; databaseBinding: string | null }>()
    : await db.prepare(RESOLVE_SQL).bind(userId, orgId).first<{ role?: string; tier: string | null; databaseBinding: string | null }>();
  if (!row) {
    return {
      ok: false,
      message: isWorker
        ? "This worker is switched off, or its company is gone. Ask Stockroom to create a new worker identity."
        : "You are not a member of this company any more. Reconnect and pick another company.",
    };
  }
  const tier: Tier = row.tier === "dedicated" ? "dedicated" : "shared";
  return {
    ok: true,
    context: {
      kind,
      orgId,
      userId,
      role: isWorker ? "member" : toRole(row.role ?? ""),
      tier,
      databaseBinding: tier === "dedicated" ? row.databaseBinding : null,
      requestId: crypto.randomUUID(),
    },
  };
}
