import {
  Client,
  ClientCredentialsProvider,
  OAuthClientFlowError,
  OAuthError,
  ProtocolError,
  ProtocolErrorCode,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { CONNECTOR_TIMEOUT_MS } from "./config.ts";
import type { WorkerIdentity } from "./identity.ts";
import type { RetryPolicy } from "./limits.ts";

// The only file that talks to the connector. The worker reads a company's records here and nowhere else:
// no database, no files, and no old copy to fall back on (ARCHITECTURE.md, rules 1 and 4).

// All this worker may use (rule 3). The connector refuses its token every other tool too.
export const CONNECTOR_TOOLS = ["list_open_invoices", "get_invoice", "get_purchase_order", "get_goods_receipt"] as const;
export type ConnectorTool = (typeof CONNECTOR_TOOLS)[number];
export const isConnectorTool = (name: string): name is ConnectorTool => (CONNECTOR_TOOLS as readonly string[]).includes(name);

// The permission that connector/src/auth-options.ts gives the worker.
const SCOPE = "payables:read";

// Why the connector gave no answer.
//   unreachable: it is down, slow, or can't reach its database. Worth trying again.
//   refused: it doesn't accept this worker, for example because it was switched off.
//   bad_answer: it answered with something this worker doesn't understand.
//   out_of_time: the run's own time ended first.
export type ConnectorFailure = "unreachable" | "refused" | "bad_answer" | "out_of_time";

export class ConnectorError extends Error {
  readonly kind: ConnectorFailure;

  constructor(kind: ConnectorFailure, message: string) {
    super(message);
    this.name = "ConnectorError";
    this.kind = kind;
  }
}

export interface ToolDefinition {
  name: ConnectorTool;
  description: string;
  parameters: Record<string, unknown>;
}

// What a tool said. An answer with isError is still an answer, such as "no such order".
export interface ToolAnswer {
  isError: boolean;
  text: string;
  data: unknown;
}

// One try at one call. The tests put a pretend server here.
export interface ToolServer {
  tools: ToolDefinition[];
  call: (name: ConnectorTool, args: Record<string, unknown>, timeoutMs: number) => Promise<ToolAnswer>;
}

export interface Patience {
  retry: RetryPolicy;
  // The tests pass one that doesn't really wait.
  sleep?: (milliseconds: number) => Promise<void>;
}

const realSleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
const forever = () => Number.POSITIVE_INFINITY;

// Tries again only when the connector couldn't be reached. Every tool only reads, so a second try can't do anything twice.
async function patiently<T>(
  work: (timeoutMs: number) => Promise<T>,
  { retry, sleep = realSleep }: Patience,
  remainingMs: () => number = forever,
  gaveUp: () => ConnectorError | undefined = () => undefined,
): Promise<T> {
  const outOfTime = () => new ConnectorError("out_of_time", "the run's time was used up");
  for (let attempt = 1; ; attempt++) {
    const down = gaveUp();
    if (down) throw down;
    const left = remainingMs();
    if (left <= 0) throw outOfTime();
    try {
      return await work(Math.min(CONNECTOR_TIMEOUT_MS, Math.ceil(left)));
    } catch (error) {
      if (remainingMs() <= 0) throw outOfTime();
      const failure = sortFailure(error);
      if (failure.kind !== "unreachable") throw failure;
      if (attempt >= retry.attempts) throw new ConnectorError("unreachable", `${failure.message} (tried ${attempt} times)`);
      const wait = retry.firstWaitMs * 2 ** (attempt - 1);
      if (wait >= remainingMs()) throw outOfTime();
      await sleep(wait);
    }
  }
}

export class Connector {
  readonly tools: ToolDefinition[];
  // Every call made, for the run's record.
  calls = 0;
  readonly #server: ToolServer;
  readonly #patience: Patience;
  #down: ConnectorError | undefined;

  constructor(server: ToolServer, patience: Patience) {
    const missing = CONNECTOR_TOOLS.filter((name) => !server.tools.some((tool) => tool.name === name));
    if (missing.length > 0) throw new ConnectorError("bad_answer", `the connector doesn't offer ${missing.join(", ")}`);
    // Only our four, in our order, even if the server ever lists more.
    this.tools = CONNECTOR_TOOLS.flatMap((name) => server.tools.filter((tool) => tool.name === name));
    this.#server = server;
    this.#patience = patience;
  }

  // Throws a ConnectorError when there is no answer. Once the connector is down it stays down for this job, so nothing waits for it again.
  async call(name: ConnectorTool, args: Record<string, unknown>, remainingMs: () => number = forever): Promise<ToolAnswer> {
    if (!isConnectorTool(name)) throw new Error(`This worker may not use ${String(name)}.`);
    this.calls++;
    try {
      return await patiently((timeoutMs) => this.#server.call(name, args, timeoutMs), this.#patience, remainingMs, () => this.#down);
    } catch (error) {
      const failure = sortFailure(error);
      if (failure.kind !== "out_of_time") this.#down ??= failure;
      throw failure;
    }
  }
}

// Signs in as one company's worker and asks the connector which tools it has.
export async function openConnector(identity: WorkerIdentity, patience: Patience): Promise<Connector> {
  return new Connector(await patiently((timeoutMs) => connect(identity, timeoutMs), patience), patience);
}

async function connect(identity: WorkerIdentity, timeoutMs: number): Promise<ToolServer> {
  // Gets a token with the worker's key, and a new one when that has expired.
  const authProvider = new ClientCredentialsProvider({
    clientId: identity.clientId,
    clientSecret: identity.clientSecret,
    scope: SCOPE,
    // The key goes to this sign-in server or to none.
    expectedIssuer: `${identity.url}/api/auth`,
  });
  const client = new Client({ name: "stockroom-ap-worker", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", identity.url), { authProvider }), { timeout: timeoutMs });
    const { tools } = await client.listTools({}, { timeout: timeoutMs });
    return {
      tools: tools.flatMap(({ name, description = "", inputSchema: { $schema: _, ...parameters } }) => (isConnectorTool(name) ? [{ name, description, parameters }] : [])),
      call: async (name, args, callTimeoutMs) => {
        try {
          return toAnswer(await client.callTool({ name, arguments: args }, { timeout: callTimeoutMs }));
        } catch (error) {
          // The connector is there and says that the call itself was wrong. That is an answer the model can use.
          if (error instanceof ProtocolError && error.code !== ProtocolErrorCode.InternalError) return { isError: true, text: error.message, data: undefined };
          throw error;
        }
      },
    };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

function toAnswer(result: Awaited<ReturnType<Client["callTool"]>>): ToolAnswer {
  const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  // connector/src/tool-results.ts marks the answers that only say its database can't be reached.
  if (result._meta?.["lsiw/temporary"] === true) throw new ConnectorError("unreachable", "the connector can't reach its database");
  return { isError: result.isError === true, text, data: result.structuredContent };
}

const TRY_AGAIN: ReadonlySet<string> = new Set([SdkErrorCode.RequestTimeout, SdkErrorCode.ConnectionClosed, SdkErrorCode.SendFailed, SdkErrorCode.NotConnected]);

function sortFailure(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error;
  if (error instanceof SdkHttpError) {
    const { status } = error;
    if (status === 401 || status === 403) return new ConnectorError("refused", `the connector refused this worker (HTTP ${status}). It may be switched off`);
    if (status === 408 || status === 429 || status >= 500) return new ConnectorError("unreachable", `the connector answered HTTP ${status}`);
    return new ConnectorError("bad_answer", `the connector answered HTTP ${status}`);
  }
  if (error instanceof OAuthError) {
    return error.code === "server_error" || error.code === "temporarily_unavailable"
      ? new ConnectorError("unreachable", "the connector's sign-in didn't answer")
      : new ConnectorError("refused", `the connector gave this worker no token (${error.code}). Its key may be old, or the worker switched off`);
  }
  if (error instanceof UnauthorizedError || error instanceof OAuthClientFlowError) return new ConnectorError("refused", "signing in to the connector failed");
  if (error instanceof SdkError && TRY_AGAIN.has(error.code)) return new ConnectorError("unreachable", error.code === SdkErrorCode.RequestTimeout ? "the connector didn't answer in time" : "the connection to the connector broke");
  if (error instanceof ProtocolError && error.code === ProtocolErrorCode.InternalError) return new ConnectorError("unreachable", "the connector had an error of its own");
  // fetch throws a TypeError when it can't reach the server at all. The client can put its own error around it.
  if (error instanceof TypeError || (error instanceof Error && error.cause instanceof TypeError)) return new ConnectorError("unreachable", "the connector couldn't be reached");
  return new ConnectorError("bad_answer", `the connector's answer made no sense: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
}
