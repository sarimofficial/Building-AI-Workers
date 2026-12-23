// The real MCP client against a small pretend connector on this computer: signing in with the worker's key,
// the four tools, and what each kind of refusal or breakdown turns into. Nothing here leaves this computer.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { CONNECTOR_TOOLS, openConnector } from "../src/connector.ts";
import { identityFor, type WorkerIdentity } from "../src/identity.ts";
import { RETRY } from "../src/limits.ts";

type Rpc = { id?: number; method: string; params?: { name?: string; arguments?: unknown; protocolVersion?: string } };
interface Behaviour {
  tools?: string[];
  // Answers a tool call: a JSON-RPC result or error, or an HTTP status.
  onCall?: (callNumber: number) => { result?: unknown; error?: unknown; status?: number };
  tokenStatus?: number;
  issuer?: string;
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => (server.closeAllConnections(), server.close(done)))));
});
const listen = async (server: Server) => {
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const bodyOf = async (request: IncomingMessage) => {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text;
};

const ok = { content: [{ type: "text", text: '{"po_number":"KF-2001"}' }], structuredContent: { po_number: "KF-2001" } };

async function pretendConnector(behaviour: Behaviour = {}) {
  const seen = { tokens: [] as { form: URLSearchParams; authorization: string }[], calls: [] as Rpc["params"][], given: new Set<string>() };
  let base = "";
  const server = createServer(async (request, response) => {
    const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const issuer = behaviour.issuer ?? `${base}/api/auth`;
    const text = await bodyOf(request);
    if (request.url?.startsWith("/.well-known/oauth-protected-resource")) return send(200, { resource: `${base}/mcp`, authorization_servers: [issuer] });
    if (request.url?.startsWith("/.well-known/")) {
      return send(200, {
        issuer,
        authorization_endpoint: `${issuer}/oauth2/authorize`,
        token_endpoint: `${issuer}/oauth2/token`,
        response_types_supported: ["code"],
        grant_types_supported: ["client_credentials"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
        scopes_supported: ["openid", "profile", "email", "offline_access"],
      });
    }
    if (request.url === "/api/auth/oauth2/token") {
      seen.tokens.push({ form: new URLSearchParams(text), authorization: request.headers.authorization ?? "" });
      if (behaviour.tokenStatus) return send(behaviour.tokenStatus, behaviour.tokenStatus >= 500 ? { error: "server_error" } : { error: "invalid_client", error_description: "client is disabled" });
      const token = `token-${seen.tokens.length}`;
      seen.given.add(token);
      return send(200, { access_token: token, token_type: "Bearer", expires_in: 900, scope: "payables:read" });
    }
    if (request.url !== "/mcp" || request.method !== "POST") return send(405);
    if (!seen.given.has((request.headers.authorization ?? "").replace("Bearer ", ""))) {
      return send(401, { error: "sign in" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    }
    const rpc = JSON.parse(text) as Rpc;
    if (rpc.id === undefined) return send(202);
    const answer = (body: object) => send(200, { jsonrpc: "2.0", id: rpc.id, ...body });
    if (rpc.method === "initialize") return answer({ result: { protocolVersion: rpc.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "pretend", version: "1" } } });
    if (rpc.method === "tools/list") {
      return answer({ result: { tools: (behaviour.tools ?? [...CONNECTOR_TOOLS]).map((name) => ({ name, description: `About ${name}`, inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: {} } })) } });
    }
    if (rpc.method === "tools/call") {
      seen.calls.push(rpc.params);
      const { status, ...body } = behaviour.onCall?.(seen.calls.length) ?? { result: ok };
      return status ? send(status, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "no" } }) : answer(body);
    }
    return answer({ error: { code: -32601, message: "Method not found" } });
  });
  base = await listen(server);
  // Made fresh for each test: no key is ever written in a file Git keeps.
  const identity: WorkerIdentity = { company: "karachi-foods", url: base, clientId: "ap-worker-test", clientSecret: randomBytes(32).toString("base64url") };
  const waits: number[] = [];
  const open = () => openConnector(identity, { retry: RETRY, sleep: async (milliseconds) => void waits.push(milliseconds) });
  return { seen, identity, waits, open };
}

describe("signing in as the worker", () => {
  it("asks for a token with its key, for this connector and its one permission, and names no company", async () => {
    const { seen, identity, open } = await pretendConnector();
    await open();
    expect(seen.tokens).toHaveLength(1);
    const [{ form, authorization } = { form: new URLSearchParams(), authorization: "" }] = seen.tokens;
    expect(Object.fromEntries(form)).toEqual({ grant_type: "client_credentials", scope: "payables:read", resource: `${identity.url}/mcp` });
    expect(authorization === `Basic ${Buffer.from(`${identity.clientId}:${identity.clientSecret}`).toString("base64")}`).toBe(true);
  });

  it("gets a new token when the old one has expired, and repeats the call", async () => {
    const { seen, open, waits } = await pretendConnector();
    const connector = await open();
    seen.given.clear();
    expect(await connector.call("get_purchase_order", { po_number: "KF-2001" })).toMatchObject({ isError: false });
    expect(seen.tokens).toHaveLength(2);
    expect(waits).toEqual([]);
  });

  it("stops at once when it gets no token, and never shows its key", async () => {
    const { open, waits, identity } = await pretendConnector({ tokenStatus: 401 });
    const error = await open().then(() => undefined, (failure: Error) => failure);
    expect(error).toMatchObject({ kind: "refused", message: expect.stringContaining("no token") });
    expect(JSON.stringify([error?.message, error?.stack]).includes(identity.clientSecret)).toBe(false);
    expect(waits).toEqual([]);
  });

  it("sends its key to no other sign-in server, even if the connector names one", async () => {
    const other: string[] = [];
    const elsewhere = await listen(createServer((request, response) => (other.push(request.url ?? ""), response.writeHead(404).end())));
    const { open, seen } = await pretendConnector({ issuer: `${elsewhere}/api/auth` });
    await expect(open()).rejects.toMatchObject({ kind: expect.stringMatching(/refused|bad_answer/) });
    expect(seen.tokens).toHaveLength(0);
    expect(other.filter((path) => path.includes("token"))).toEqual([]);
  });
});

describe("the connector's tools", () => {
  it("keeps only our four, in our order, whatever the server lists", async () => {
    const { open } = await pretendConnector({ tools: ["create_order", ...[...CONNECTOR_TOOLS].reverse(), "invite_member"] });
    const connector = await open();
    expect(connector.tools.map((tool) => tool.name)).toEqual([...CONNECTOR_TOOLS]);
    expect(connector.tools[0]).toEqual({ name: "list_open_invoices", description: "About list_open_invoices", parameters: { type: "object", properties: {} } });
  });

  it("refuses any other tool before it reaches the connector", async () => {
    const { open, seen } = await pretendConnector({ tools: ["create_order", ...CONNECTOR_TOOLS] });
    const connector = await open();
    await expect(connector.call("create_order" as never, {})).rejects.toThrow("may not use create_order");
    expect(seen.calls).toHaveLength(0);
  });

  it("doesn't start when one of the four is missing", async () => {
    const { open } = await pretendConnector({ tools: CONNECTOR_TOOLS.slice(1) });
    await expect(open()).rejects.toMatchObject({ kind: "bad_answer", message: "the connector doesn't offer list_open_invoices" });
  });
});

describe("one call", () => {
  const call = async (onCall: Behaviour["onCall"]) => {
    const { open, waits, seen } = await pretendConnector(onCall ? { onCall } : {});
    const connector = await open();
    const outcome = await connector.call("get_purchase_order", { po_number: "KF-2001" }).catch((error: unknown) => error);
    return { outcome, waits, tries: seen.calls.length, sent: seen.calls[0], connector };
  };

  it("brings back the tool's text and data", async () => {
    const { outcome, sent } = await call(undefined);
    expect(outcome).toEqual({ isError: false, text: '{"po_number":"KF-2001"}', data: { po_number: "KF-2001" } });
    expect(sent).toMatchObject({ name: "get_purchase_order", arguments: { po_number: "KF-2001" } });
  });

  it.each([
    ["a tool's own error", { result: { isError: true, content: [{ type: "text", text: "No purchase order KF-9 was found in your company." }] } }],
    ["a refused input", { error: { code: -32602, message: "Invalid arguments" } }],
  ])("%s is an answer the model can use", async (_, body) => {
    const { outcome, tries } = await call(() => body);
    expect(outcome).toMatchObject({ isError: true, text: expect.stringMatching(/No purchase order|Invalid arguments/) });
    expect(tries).toBe(1);
  });

  it.each([
    ["the connector's database is down", { result: { isError: true, content: [{ type: "text", text: "Try again." }], _meta: { "lsiw/temporary": true } } }],
    ["HTTP 500", { status: 500 }],
    ["HTTP 503", { status: 503 }],
    ["HTTP 429", { status: 429 }],
    ["an internal error", { error: { code: -32603, message: "boom" } }],
  ])("%s: three tries, then the connector counts as down", async (_, body) => {
    const { outcome, tries, waits, connector } = await call(() => body);
    expect(outcome).toMatchObject({ kind: "unreachable", message: expect.stringContaining("(tried 3 times)") });
    expect(tries).toBe(3);
    expect(waits).toEqual([1000, 2000]);
    // The next call doesn't wait for it again.
    await expect(connector.call("get_invoice", {})).rejects.toMatchObject({ kind: "unreachable" });
    expect(waits).toHaveLength(2);
  });

  it("works on the third try", async () => {
    const { outcome, tries } = await call((callNumber) => (callNumber < 3 ? { status: 503 } : { result: ok }));
    expect(outcome).toMatchObject({ isError: false });
    expect(tries).toBe(3);
  });

  it("a worker that was switched off: refused at once, with a reason a person can act on", async () => {
    const { outcome, tries } = await call(() => ({ status: 403 }));
    expect(outcome).toMatchObject({ kind: "refused", message: expect.stringContaining("switched off") });
    expect(tries).toBe(1);
  });

  it("nothing listens at the address: tried three times, then down", async () => {
    const { identity } = await pretendConnector();
    await new Promise((done) => servers[0]?.close(done));
    const waits: number[] = [];
    const opening = openConnector(identity, { retry: RETRY, sleep: async (milliseconds) => void waits.push(milliseconds) });
    await expect(opening).rejects.toMatchObject({ kind: "unreachable", message: expect.stringContaining("(tried 3 times)") });
    expect(waits).toEqual([1000, 2000]);
  });
});

describe("choosing the company's key", () => {
  const settings = ["KARACHI_FOODS", "LAHORE_TRADERS"].flatMap((name) => [`AP_WORKER_${name}_URL=https://connector.example/mcp`, `AP_WORKER_${name}_ID=id-${name}`, `AP_WORKER_${name}_KEY=pretend-${name}`]).join("\n");

  it("takes one company's identity and nothing of the other's", () => {
    const identity = identityFor("lahore-traders", settings);
    expect(identity).toEqual({ company: "lahore-traders", url: "https://connector.example", clientId: "id-LAHORE_TRADERS", clientSecret: "pretend-LAHORE_TRADERS" });
  });

  it("names the companies it knows when there is none for this one, but no key", () => {
    expect(() => identityFor("quetta-spices", settings)).toThrow("no complete identity for quetta-spices. It has: karachi-foods, lahore-traders.");
    expect(() => identityFor("quetta-spices", settings)).not.toThrow("pretend-");
    expect(() => identityFor("karachi-foods", "")).toThrow("It has: none");
  });

  it("refuses a company written as anything but a name", () => {
    for (const company of ["", "../x", "Karachi Foods", "karachi_foods"]) expect(() => identityFor(company, settings)).toThrow(/karachi-foods/);
  });

  it("refuses to send a key over plain http, except to this computer", () => {
    const at = (url: string) => identityFor("a-b", `AP_WORKER_A_B_URL=${url}\nAP_WORKER_A_B_ID=x\nAP_WORKER_A_B_KEY=y`);
    expect(() => at("http://connector.example")).toThrow("must start with https://");
    expect(at("http://localhost:8787").url).toBe("http://localhost:8787");
  });
});
