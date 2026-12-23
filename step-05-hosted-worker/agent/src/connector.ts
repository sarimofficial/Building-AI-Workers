import { Client, ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode, SdkHttpError, StreamableHTTPClientTransport, UnauthorizedError } from "@modelcontextprotocol/client";
import { CONNECTOR_TIMEOUT_MS, type RetryPolicy } from "./config.ts";
import type { Fetch } from "./door.ts";
import { CONNECTOR_TOOLS, isConnectorTool, type ConnectorTool } from "./resources.ts";

// The only file that talks to the connector. A session reads a company's records here and nowhere else: no database,
// no files, and no old copy to fall back on (ARCHITECTURE.md, rules 1 and 4).

// Why the connector gave no answer.
//   unreachable: it is down, slow, or can't reach its database. Worth trying again.
//   refused: it doesn't accept this token, for example because the worker was switched off.
//   bad_answer: it answered with something this host doesn't understand.
//   out_of_time: the session's own time ended first.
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
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

// What a tool said. An answer with isError is still an answer, such as "no such order".
export interface ToolAnswer {
  isError: boolean;
  text: string;
  data: unknown;
}

export interface ConnectorOptions {
  url: URL;
  // Good for 15 minutes. The key that gets one stays on my computer.
  token: string;
  // The session's door, so the connector is reached only because its host is on the allow list.
  fetch: Fetch;
  retry: RetryPolicy;
  sleep: (milliseconds: number) => Promise<void>;
  remainingMs: () => number;
}

// One step's connection. It is opened for the step and closed after it.
export class Connector {
  // Every call made, for the events.
  calls = 0;
  readonly #options: ConnectorOptions;
  readonly #client: Client;
  #down: ConnectorError | undefined;

  private constructor(client: Client, options: ConnectorOptions) {
    this.#client = client;
    this.#options = options;
  }

  static async open(options: ConnectorOptions): Promise<Connector> {
    const client = await patiently(options, async (timeout) => {
      const one = new Client({ name: "lsiw-step-05-agent", version: "1.0.0" });
      try {
        await one.connect(new StreamableHTTPClientTransport(options.url, { authProvider: { token: async () => options.token }, fetch: options.fetch }), { timeout });
        return one;
      } catch (error) {
        await one.close().catch(() => {});
        throw error;
      }
    });
    return new Connector(client, options);
  }

  // What the connector says about our tools, for the model.
  async definitions(): Promise<ToolDefinition[]> {
    const { tools } = await patiently(this.#options, (timeout) => this.#client.listTools({}, { timeout }));
    const missing = CONNECTOR_TOOLS.filter((name) => !tools.some((tool) => tool.name === name));
    if (missing.length > 0) throw new ConnectorError("bad_answer", `the connector doesn't offer ${missing.join(", ")}`);
    return tools.flatMap(({ name, description = "", inputSchema: { $schema: _, ...parameters } }) => (isConnectorTool(name) ? [{ name, description, parameters }] : []));
  }

  // Throws a ConnectorError when there is no answer. Once the connector is down it stays down for this step, so nothing waits for it again.
  async call(name: ConnectorTool, args: Record<string, unknown>): Promise<ToolAnswer> {
    if (!isConnectorTool(name)) throw new Error(`This worker may not use ${String(name)}.`);
    if (this.#down) throw this.#down;
    this.calls++;
    try {
      return await patiently(this.#options, async (timeout) => {
        try {
          const result = await this.#client.callTool({ name, arguments: args }, { timeout });
          // connector/src/tool-results.ts marks the answers that only say its database can't be reached.
          if (result._meta?.["lsiw/temporary"] === true) throw new ConnectorError("unreachable", "the connector can't reach its database");
          return { isError: result.isError === true, text: result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"), data: result.structuredContent };
        } catch (error) {
          // The connector is there and says that the call itself was wrong. That is an answer the model can use.
          if (error instanceof ProtocolError && error.code !== ProtocolErrorCode.InternalError) return { isError: true, text: error.message, data: undefined };
          throw error;
        }
      });
    } catch (error) {
      const failure = sortFailure(error);
      if (failure.kind !== "out_of_time") this.#down ??= failure;
      throw failure;
    }
  }

  async close(): Promise<void> {
    await this.#client.close().catch(() => {});
  }
}

// Tries again only when the connector couldn't be reached. Every tool only reads, so a second try can't do anything twice.
async function patiently<T>({ retry, sleep, remainingMs }: ConnectorOptions, work: (timeoutMs: number) => Promise<T>): Promise<T> {
  const outOfTime = () => new ConnectorError("out_of_time", "the session's time was used up");
  for (let attempt = 1; ; attempt++) {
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

const TRY_AGAIN: ReadonlySet<string> = new Set([SdkErrorCode.RequestTimeout, SdkErrorCode.ConnectionClosed, SdkErrorCode.SendFailed, SdkErrorCode.NotConnected]);

export function sortFailure(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error;
  if (error instanceof SdkHttpError) {
    const { status } = error;
    if (status === 401 || status === 403) return new ConnectorError("refused", `the connector refused this worker (HTTP ${status}). Its token may be too old, or the worker switched off`);
    if (status === 408 || status === 429 || (status !== undefined && status >= 500)) return new ConnectorError("unreachable", `the connector answered HTTP ${status}`);
    return new ConnectorError("bad_answer", `the connector answered HTTP ${status}`);
  }
  if (error instanceof UnauthorizedError) return new ConnectorError("refused", "the connector refused this worker. Its token may be too old, or the worker switched off");
  if (error instanceof SdkError && TRY_AGAIN.has(error.code)) return new ConnectorError("unreachable", error.code === SdkErrorCode.RequestTimeout ? "the connector didn't answer in time" : "the connection to the connector broke");
  if (error instanceof ProtocolError && error.code === ProtocolErrorCode.InternalError) return new ConnectorError("unreachable", "the connector had an error of its own");
  // fetch throws a TypeError when it can't reach the server at all. The client can put its own error around it.
  if (error instanceof TypeError || (error instanceof Error && error.cause instanceof TypeError)) return new ConnectorError("unreachable", "the connector couldn't be reached");
  return new ConnectorError("bad_answer", `the connector's answer made no sense: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
}
