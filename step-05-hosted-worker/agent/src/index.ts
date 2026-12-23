import { exports } from "cloudflare:workers";
import { z } from "zod";
import { ConnectorError } from "./connector.ts";
import { openDoor } from "./door.ts";
import { AgentConfig, EnvironmentConfig } from "./resources.ts";
import { companyOf, TokenRefused } from "./token.ts";

export { CompanyDesk } from "./company-desk.ts";
export { Registry } from "./registry.ts";
export { Session } from "./session.ts";

// The host's address. It does three things: checks the key, checks the form of what came in, and passes it on.

const Ref = z.strictObject({ id: z.string().max(60), version: z.number().int().positive() });
const Token = z.string().min(20).max(5000);
const Kind = z.enum(["agent", "environment"]);
const WriteBody = z.strictObject({ config: z.unknown(), id: z.string().max(60).optional(), expected_version: z.number().int().positive().optional() });
// No company here, and none is accepted: it is in the connector's token.
const StartBody = z.strictObject({
  agent: Ref,
  environment: Ref,
  connector_token: Token,
  trigger: z.string().min(1).max(200),
  batch: z.number().int().min(1).max(100).default(1),
  budget_usd: z.number().positive().optional(),
});
const ConfirmBody = z.strictObject({ tool_use_id: z.string().max(60), result: z.enum(["allow", "deny"]), connector_token: Token });
const ProposalsBody = z.strictObject({ agent: Ref, environment: Ref, connector_token: Token });
const MAX_BODY = 100_000;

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

  if (what === "sessions") {
    if (method === "POST" && !first) {
      const body = await bodyOf(request, StartBody);
      const sessionId = `sess_${crypto.randomUUID().replaceAll("-", "")}`;
      const started = await exports.Session.getByName(sessionId).start({ sessionId, agent: body.agent, environment: body.environment, token: body.connector_token, trigger: body.trigger, batch: body.batch, budgetUsd: body.budget_usd });
      return started.ok ? Response.json({ id: sessionId }) : problem(started.status, started.message);
    }
    if (first && /^sess_[0-9a-f]{32}$/.test(first)) {
      const session = exports.Session.getByName(first);
      if (method === "GET" && !second) {
        const view = await session.view();
        return view ? Response.json(view) : problem(404, "There is no such session.");
      }
      if (method === "GET" && second === "events") return Response.json({ events: await session.events(z.coerce.number().int().min(0).parse(searchParams.get("after") ?? "0")) });
      if (method === "POST" && second === "confirmations") {
        const body = await bodyOf(request, ConfirmBody);
        const done = await session.confirm(body.tool_use_id, body.result, body.connector_token);
        return done.ok ? Response.json({ ok: true }) : problem(done.status, done.message);
      }
    }
  }

  // A company's approved proposals. Its own token opens them, not a name.
  if (what === "proposals" && method === "POST") {
    const body = await bodyOf(request, ProposalsBody);
    const [agent, environment] = await Promise.all([registry.read("agent", body.agent.id, body.agent.version), registry.read("environment", body.environment.id, body.environment.version)]);
    if (!agent || !environment) return problem(404, "There is no such agent or environment.");
    const door = openDoor(EnvironmentConfig.parse(JSON.parse(environment.config)).networking.allowed_hosts, (out) => fetch(out));
    const company = await companyOf(body.connector_token, AgentConfig.parse(JSON.parse(agent.config)), door, new Date());
    return Response.json({ company, proposals: await exports.CompanyDesk.getByName(`company:${company}`).proposals() });
  }
  return problem(404, "Not found.");
}

export default {
  async fetch(request, env): Promise<Response> {
    const key = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    if (!env.HOST_API_KEY || !(await sameKey(key, env.HOST_API_KEY))) return problem(401, "This host needs its key.");
    try {
      return await route(request);
    } catch (error) {
      if (error instanceof z.ZodError) return problem(400, error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "));
      if (error instanceof TokenRefused) return problem(401, error.message);
      if (error instanceof ConnectorError) return problem(503, error.message);
      console.error("The host failed:", error instanceof Error ? error.stack : error);
      return problem(500, "The host had an error of its own.");
    }
  },
} satisfies ExportedHandler<Env>;
