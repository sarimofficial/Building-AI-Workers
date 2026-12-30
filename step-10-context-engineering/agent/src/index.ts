import { exports } from "cloudflare:workers";
import { z } from "zod";
import { isInDate } from "./host-key.ts";
import { CredentialInput } from "./vault.ts";

export { CompanyDesk } from "./company-desk.ts";
export { Registry } from "./registry.ts";
export { Session } from "./session.ts";
export { Vault } from "./vault.ts";

// The host's address. It does three things: checks the key, checks the form of what came in, and passes it on.

const Ref = z.strictObject({ id: z.string().max(60), version: z.number().int().positive() });
const Kind = z.enum(["agent", "environment"]);
const WriteBody = z.strictObject({ config: z.unknown(), id: z.string().max(60).optional(), expected_version: z.number().int().positive().optional() });
const VaultId = z.string().regex(/^vlt_[0-9a-f]{32}$/);
const Id = z.string().regex(/^[\w-]{1,80}$/);
// A supplier can use a number again another year, so a bill has three parts to its name.
const BillName = z
  .strictObject({ invoice_number: z.string().min(1).max(64), supplier_id: z.string().min(1).max(64), year: z.number().int().min(2000).max(2100) })
  .transform((bill) => ({ invoiceNumber: bill.invoice_number, supplierId: bill.supplier_id, invoiceDate: `${bill.year}-01-01`, poNumber: null }));
const VaultBody = z.strictObject({ owner: z.strictObject({ company: Id, person: Id }) });
// No company or person here, and none is accepted: the vault knows whose it is.
const JobId = z.string().regex(/^[a-z0-9-]{1,40}$/);
const StartBody = z.strictObject({
  agent: Ref,
  environment: Ref,
  // A list, as in Managed Agents. One session, one person, one company: so it always has exactly one.
  vault_ids: z.array(VaultId).length(1),
  trigger: z.string().min(1).max(200),
  // In a month-end job: which group, and without it the first one that isn't finished.
  batch: z.number().int().min(1).max(100).optional(),
  // The portal makes the name. Whose job it is, the vault says: two companies can have one with the same name.
  job: JobId.optional(),
  // Which holder the person saw on the job's page. When somebody has taken the job since, nothing starts.
  job_holder: z.number().int().min(0).optional(),
  budget_usd: z.number().positive().optional(),
  // The same run ID always gives the same session, so asking twice starts one.
  run_id: z.uuid().optional(),
  only: z.array(BillName).min(1).max(100).optional(),
  hold: z.array(BillName).max(500).optional(),
  // The caller checks the worker's list before a person sees it: POST /v1/sessions/:id/check.
  outer_loop: z.boolean().default(false),
}).refine((body) => !body.job || !body.only, { path: ["only"], message: "A month-end job is about every open bill" });
const CheckBody = z.discriminatedUnion("result", [z.strictObject({ result: z.enum(["passed", "failed"]) }), z.strictObject({ result: z.literal("again"), feedback: z.string().min(1).max(3000) })]);
const CredentialBody = CredentialInput.extend({ standing: z.boolean().default(false) });
const ConfirmBody = z.strictObject({ answers: z.array(z.strictObject({ tool_use_id: z.string().max(60), result: z.enum(["allow", "deny"]) })).min(1).max(100) });
const MAX_BODY = 100_000;

const newId = (kind: "sess" | "vlt") => `${kind}_${crypto.randomUUID().replaceAll("-", "")}`;
const problem = (status: number, message: string) => Response.json({ error: message }, { status });

async function sameKey(given: string, right: string): Promise<boolean> {
  // Hashes have one length, so the comparison takes the same time whatever was sent.
  const digest = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const [a, b] = await Promise.all([digest(given), digest(right)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

async function bodyOf<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new z.ZodError([{ code: "custom", message: "The body is too long", path: [], input: undefined }]);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new z.ZodError([{ code: "custom", message: "The body is not JSON", path: [], input: undefined }]);
  }
  return schema.parse(value);
}

async function route(request: Request): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const [, version, what, first, second, third] = pathname.split("/");
  const { method } = request;
  const registry = exports.Registry.getByName("all");
  if (version !== "v1") return problem(404, "Not found.");

  if (what === "resources") {
    if (method === "GET" && !first) return Response.json({ resources: await registry.list() });
    const kind = Kind.parse(first);
    if (method === "GET" && second && third) {
      const found = await registry.read(kind, second, z.coerce.number().int().parse(third));
      return found ? Response.json({ config: JSON.parse(found.config) }) : problem(404, "There is no such version.");
    }
    if (method === "POST" && !second) {
      const { config, id, expected_version } = await bodyOf(request, WriteBody);
      const written = await registry.write(kind, config, id, expected_version);
      return written.ok ? Response.json({ resource: written.resource }) : problem(written.status, written.message);
    }
  }

  // Secrets go in here and never come out: there is no route that shows one.
  if (what === "vaults") {
    if (method === "POST" && !first) {
      const { owner } = await bodyOf(request, VaultBody);
      const id = newId("vlt");
      await exports.Vault.getByName(id).create(id, owner);
      return Response.json({ id });
    }
    if (first && VaultId.safeParse(first).success) {
      const vault = exports.Vault.getByName(first);
      if (method === "GET" && !second) {
        const view = await vault.view();
        return view ? Response.json(view) : problem(404, "There is no such vault.");
      }
      if (method === "POST" && second === "credentials") {
        const { standing, ...credential } = await bodyOf(request, CredentialBody);
        const put = await vault.put(credential, standing);
        return put.ok ? Response.json({ ok: true }) : problem(put.status, put.message);
      }
      if (method === "DELETE" && second === "credentials") {
        await vault.forget();
        return Response.json({ ok: true });
      }
      if (method === "POST" && second === "check") return Response.json(await vault.check());
      // The month-end jobs of the vault's company, for whoever is signed in there. No address here takes a company.
      if (method === "GET" && second === "jobs") {
        const owner = await vault.view();
        if (!owner) return problem(404, "There is no such vault.");
        const desk = exports.CompanyDesk.getByName(`company:${owner.company}`);
        if (!third) return Response.json({ jobs: await desk.jobs() });
        const id = JobId.parse(third);
        const job = await desk.jobView(id);
        return job ? Response.json({ ...job, progress: await desk.progress(id, owner.company) }) : problem(404, "There is no such job.");
      }
    }
  }

  if (what === "sessions") {
    if (method === "POST" && !first) {
      const body = await bodyOf(request, StartBody);
      const sessionId = body.run_id ? `sess_${body.run_id.replaceAll("-", "").toLowerCase()}` : newId("sess");
      const started = await exports.Session.getByName(sessionId).start({ sessionId, agent: body.agent, environment: body.environment, vaultId: body.vault_ids[0]!, trigger: body.trigger, batch: body.batch ?? 1, job: body.job === undefined ? undefined : { id: body.job, group: body.batch, seen: body.job_holder }, budgetUsd: body.budget_usd, selection: { only: body.only, hold: body.hold }, outerLoop: body.outer_loop });
      return started.ok ? Response.json({ id: sessionId }) : problem(started.status, started.message);
    }
    if (first && /^sess_[0-9a-f]{32}$/.test(first)) {
      const session = exports.Session.getByName(first);
      if (method === "GET" && !second) {
        const view = await session.view();
        return view ? Response.json(view) : problem(404, "There is no such session.");
      }
      if (method === "GET" && second === "events") return Response.json({ events: await session.events(z.coerce.number().int().min(0).parse(searchParams.get("after") ?? "0")) });
      if (method === "POST" && second === "check") {
        const done = await session.check(await bodyOf(request, CheckBody));
        return done.ok ? Response.json({ ok: true }) : problem(done.status, done.message);
      }
      if (method === "POST" && second === "confirmations") {
        const { answers } = await bodyOf(request, ConfirmBody);
        const done = await session.confirm(answers.map(({ tool_use_id, result }) => ({ callId: tool_use_id, result })));
        return done.ok ? Response.json({ ok: true }) : problem(done.status, done.message);
      }
    }
  }
  return problem(404, "Not found.");
}

export default {
  async fetch(request, env): Promise<Response> {
    const key = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    if (!env.HOST_API_KEY || !(await sameKey(key, env.HOST_API_KEY)) || !isInDate(env.HOST_API_KEY, Date.now())) return problem(401, "This host needs its key, and a key ends after 90 days.");
    try {
      return await route(request);
    } catch (error) {
      if (error instanceof z.ZodError) return problem(400, error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "));
      console.error("The host failed:", error instanceof Error ? error.stack : error);
      return problem(500, "The host had an error of its own.");
    }
  },
} satisfies ExportedHandler<Env>;
