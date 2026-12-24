import { z } from "zod";
import { createRun, finishStart, keepVault, listRuns, NewRun, readRun, vaultOf } from "./runs";
import { forTenant } from "./tenant";
import type { TenantContext } from "./tenancy/context";

// What the portal may ask this server, for the one person who is signed in there. The portal has no way to the database
// of its own (ARCHITECTURE.md, rule 1). The company and the person come from the token and from nowhere else: a request
// that names one is refused, and somebody else's run is "not found", as if it weren't there.

const RUN = /^\/portal-api\/runs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/start)?$/;
const VaultBody = z.strictObject({ vault_id: z.string().regex(/^vlt_[0-9a-f]{32}$/) });
const StartBody = z.union([z.strictObject({ session_id: z.string().regex(/^sess_[0-9a-f]{32}$/) }), z.strictObject({ failure: z.string().min(1).max(300) })]);
const MAX_BODY = 5_000;

const problem = (status: number, message: string) => Response.json({ error: message }, { status });
const NOT_FOUND = () => problem(404, "Not found.");

async function bodyOf<T>(request: Request, schema: z.ZodType<T>): Promise<T | undefined> {
  const text = await request.text();
  if (text.length > MAX_BODY) return undefined;
  try {
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export interface PortalCaller {
  context: TenantContext;
  // The portal's own client ID, from the token. Every run says which product started it.
  productId: string;
}

export async function runsApi(request: Request, { context, productId }: PortalCaller, services: { db: D1Database; salesDb: string }): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const { method } = request;
  // Nothing here is ever chosen in the address, so anything there is a mistake or a try.
  if (search) return problem(400, "This address takes no query.");
  const mine = <T>(work: Parameters<typeof forTenant<T>>[2], readOnly = false) => forTenant(services.salesDb, context, work, { readOnly });

  if (pathname === "/portal-api/me" && method === "GET") {
    const names = await services.db
      .prepare('SELECT u."name" AS person, o."name" AS company FROM "user" u, "organization" o WHERE u."id" = ? AND o."id" = ?')
      .bind(context.userId, context.orgId)
      .first<{ person: string; company: string }>();
    if (!names) return NOT_FOUND();
    return Response.json({ person: { id: context.userId, name: names.person }, company: { id: context.orgId, name: names.company }, role: context.role });
  }

  if (pathname === "/portal-api/vault") {
    if (method === "GET") return Response.json({ vault_id: await mine((db) => vaultOf(db, context), true) });
    if (method === "PUT") {
      const body = await bodyOf(request, VaultBody);
      if (!body) return problem(400, "Give only vault_id.");
      const kept = await mine((db) => keepVault(db, context, body.vault_id));
      return kept ? Response.json({ vault_id: kept }) : problem(409, "That vault can't be this person's.");
    }
  }

  if (pathname === "/portal-api/runs") {
    if (method === "GET") return Response.json({ runs: await mine((db) => listRuns(db, context), true) });
    if (method === "POST") {
      const body = await bodyOf(request, NewRun);
      if (!body) return problem(400, "Give only the agent, the environment and the batch.");
      const run = await mine((db) => createRun(db, context, productId, body));
      return run ? Response.json(run, { status: 201 }) : problem(409, "This person has no vault yet.");
    }
  }

  const [, runId, start] = RUN.exec(pathname) ?? [];
  if (runId && !start && method === "GET") {
    const run = await mine((db) => readRun(db, context, runId), true);
    return run ? Response.json(run) : NOT_FOUND();
  }
  if (runId && start && method === "POST") {
    const body = await bodyOf(request, StartBody);
    if (!body) return problem(400, "Give either session_id or failure.");
    return (await mine((db) => finishStart(db, context, runId, body))) ? Response.json({ ok: true }) : NOT_FOUND();
  }
  return NOT_FOUND();
}
