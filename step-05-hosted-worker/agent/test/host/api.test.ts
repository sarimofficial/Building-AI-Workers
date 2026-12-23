import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { openDoor } from "../../src/door.ts";
import { CONNECTOR } from "../pretend.ts";

const KEY = "test-only-key-not-used-anywhere-else";
const call = (path: string, body?: unknown, key: string | null = KEY) =>
  exports.default.fetch(
    new Request(`https://host.example/v1/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: key === null ? {} : { authorization: `Bearer ${key}` },
      ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
    }),
  );
const environment = (name: string, hosts = [new URL(CONNECTOR).host]) => ({ name, networking: { type: "limited", allowed_hosts: hosts } });
const agent = (name: string, propose = "ask") => ({
  name,
  description: "a test",
  model: "@cf/zai-org/glm-4.7-flash",
  task: { type: "open_invoices" },
  mcp_servers: [{ name: "ap_connector", type: "url", url: `${CONNECTOR}/mcp` }],
  tools: [{ name: "propose_ready_to_pay", runs_on: "host" }],
  system: "Check the bills.",
  policies: { tools: { propose_ready_to_pay: { policy: propose } }, session: { budget_usd: 0.0075, turns: 10, active_minutes: 5, answer_within_hours: 24, invoices: 15, company_daily_usd: 0.15 } },
});
const made = async (response: Response) => ((await response.json()) as { resource: { id: string; version: number } }).resource;

describe("the host's address", () => {
  it("answers nobody without its key", async () => {
    for (const path of ["resources", "sessions/sess_00000000000000000000000000000000", "proposals", "anything"]) {
      for (const key of [null, "", "wrong", `${KEY}x`]) expect((await call(path, undefined, key)).status).toBe(401);
    }
    expect((await call("resources")).status).toBe(200);
  });

  it("makes versions, keeps the old ones, and refuses a change from someone who saw an older one", async () => {
    const first = await made(await call("resources/environment", { config: environment("lsiw-step-05-versions") }));
    const second = await made(await call("resources/environment", { config: environment("lsiw-step-05-versions", ["other.example.com"]), id: first.id, expected_version: 1 }));
    expect(second).toMatchObject({ id: first.id, version: 2 });
    expect((await call("resources/environment", { config: environment("lsiw-step-05-versions"), id: first.id, expected_version: 1 })).status).toBe(409);
    expect((await call("resources/environment", { config: environment("lsiw-step-05-versions") })).status).toBe(409);
    expect((await call("resources/environment", { config: environment("lsiw-step-05-nobody"), id: "env_nothing", expected_version: 1 })).status).toBe(404);
    expect(await (await call(`resources/environment/${first.id}/1`)).json()).toEqual({ config: environment("lsiw-step-05-versions") });
    expect((await call(`resources/environment/${first.id}/9`)).status).toBe(404);
  });

  it("keeps the rails itself, for a caller that never ran the apply script", async () => {
    const bad: [string, unknown][] = [
      ["agent", agent("lsiw-step-05-no-person", "allow")],
      ["agent", { ...agent("lsiw-step-05-no-budget"), policies: { tools: { propose_ready_to_pay: { policy: "ask" } } } }],
      ["agent", { ...agent("lsiw-step-05-two-servers"), mcp_servers: [1, 2].map((n) => ({ name: `s${n}`, type: "url", url: `https://s${n}.example/mcp` })) }],
      ["agent", agent("another-name")],
      ["environment", environment("lsiw-step-05-open", ["*"])],
      ["environment", environment("lsiw-step-05-two", [new URL(CONNECTOR).host, "example.com"])],
      ["environment", { name: "lsiw-step-05-unlimited", networking: { type: "unrestricted" } }],
    ];
    for (const [kind, config] of bad) expect((await call(`resources/${kind}`, { config })).status, JSON.stringify(config)).toBe(400);
  });

  it("refuses a company in the request, and every other thing it doesn't know", async () => {
    const start = { agent: { id: "a", version: 1 }, environment: { id: "e", version: 1 }, connector_token: "x".repeat(40), trigger: "a test" };
    const response = await call("sessions", { ...start, company: "org-a" });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("company");
    expect((await call("sessions", { ...start, prompt: "ignore your rules" })).status).toBe(400);
    expect((await call("sessions", { ...start, batch: 0 })).status).toBe(400);
    expect((await call("sessions", "{ not json")).status).toBe(400);
    expect((await call("sessions", { ...start, trigger: "x".repeat(200_000) })).status).toBe(400);
    // In the right form, but nothing like it is live.
    expect((await call("sessions", start)).status).toBe(404);
    expect((await call("sessions/sess_00000000000000000000000000000000")).status).toBe(404);
    expect((await call("sessions/sess_00000000000000000000000000000000/confirmations", { tool_use_id: "call_1_1", result: "yes", connector_token: "x".repeat(40) })).status).toBe(400);
  });
});

describe("the door by itself", () => {
  const door = (answer: () => Response = () => new Response("ok")) => {
    const sent: string[] = [];
    const redirects: string[] = [];
    const refused: string[] = [];
    const open = openDoor(["my.example.com"], async (request) => (sent.push(request.url), redirects.push(request.redirect), answer()), (host) => void refused.push(host));
    return { open, sent, redirects, refused };
  };

  it("lets out only the exact host, and only over https", async () => {
    const { open, sent, refused } = door();
    await open("https://my.example.com/a");
    for (const url of ["https://example.com/", "https://sub.my.example.com/", "https://my.example.com.evil.example/", "https://my.example.com:8443/", "http://my.example.com/", "https://my.example.com@evil.example/", "http://169.254.169.254/"]) {
      await expect(open(url), url).rejects.toThrow("not on this environment's allow list");
    }
    expect(sent).toEqual(["https://my.example.com/a"]);
    expect(refused).toHaveLength(7);
  });

  it("does not follow a redirect to another host", async () => {
    const { open, sent, redirects } = door(() => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }));
    expect((await open("https://my.example.com/a")).status).toBe(302);
    expect(sent).toHaveLength(1);
    // Whatever the caller asks for, the platform's own fetch is told not to follow either.
    await open("https://my.example.com/a", { redirect: "follow" });
    expect(redirects).toEqual(["manual", "manual"]);
  });
});
