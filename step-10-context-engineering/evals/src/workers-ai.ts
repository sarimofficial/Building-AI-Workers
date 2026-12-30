import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";
import { MODEL_TIMEOUT_MS } from "../../agent/src/config.ts";
import { readReply } from "../../agent/src/model.ts";
import { neurons, PRICES } from "../../agent/src/prices.ts";
import type { Replies } from "./replies.ts";

// The evals ask the free models over Cloudflare's REST API, on this computer and in CI alike. The key can do nothing but
// that. It stays in this program: the worker under test sends its calls to the relay below, which adds the key.

export interface Account {
  id: string;
  token: string;
}
export function account(): Account {
  const file = join(import.meta.dirname, "../../../.env");
  const settings = { ...(existsSync(file) && parseEnv(readFileSync(file, "utf8"))), ...process.env };
  const { CLOUDFLARE_ACCOUNT_ID: id, WORKERS_AI_API_TOKEN: token } = settings;
  if (!id || !token) throw new Error("CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN are missing. On this computer they are in the .env at the top of the repo, in CI in the repository secrets.");
  return { id, token };
}

export const askModel = ({ id, token }: Account, model: string, input: unknown, { headers = {}, timeoutMs = 120_000 }: { headers?: Record<string, string>; timeoutMs?: number } = {}) =>
  fetch(`https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/${model}`, {
    method: "POST",
    headers: { ...headers, authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(timeoutMs),
  });

const Used = z.object({ prompt_tokens: z.number(), completion_tokens: z.number() });
const Reply = z.union([z.object({ result: z.object({ usage: Used }) }).transform(({ result }) => result.usage), z.object({ usage: Used }).transform(({ usage }) => usage)]);
const Asked = z.strictObject({ model: z.literal(PRICES.model), input: z.record(z.string(), z.unknown()) });

/** One request that waits at the door while the eval does something else, for example starts another session. */
interface Hold {
  when: (input: Record<string, unknown>) => boolean;
  reach: () => void;
  released: Promise<"refuse" | "answer">;
}

/**
 * A door on this computer to the worker's model, and to no other. It counts what is used, and closes when `mostNeurons` came
 * on top of `before`. A request that `replies` knows is answered from there, and that uses nothing.
 */
export async function startRelay(to: Account, { mostNeurons, before = { calls: 0, neurons: 0 }, ask = askModel, replies }: { mostNeurons: number; before?: { calls: number; neurons: number }; ask?: typeof askModel | undefined; replies?: Replies | undefined }) {
  // A run that goes on where it stopped goes on counting there too. The limit is for this start alone.
  const used = { ...before };
  let replayed = 0;
  let hold: Hold | undefined;
  const isFull = () => used.neurons - before.neurons >= mostNeurons;
  const server = createServer((request, response) => {
    const answer = (status: number, body: string, headers: Record<string, string> = {}) => void response.writeHead(status, { "content-type": "application/json", ...headers }).end(body);
    void (async () => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      const body = Asked.safeParse(JSON.parse(Buffer.concat(parts).toString("utf8")));
      if (request.method !== "POST" || !body.success) return answer(400, '{"error":"Only the worker\'s own model can be asked here."}');
      const { input } = body.data;
      if (hold?.when(input)) {
        const { reach, released } = hold;
        hold = undefined;
        reach();
        if ((await released) === "refuse") return answer(400, '{"error":"The eval stopped this session here."}');
      }
      const known = replies?.read(input);
      if (known !== undefined) {
        replayed++;
        return answer(200, known);
      }
      if (isFull()) return answer(400, `{"error":"This eval may use ${mostNeurons} neurons, and they are used up."}`);
      used.calls++;
      const affinity = request.headers["x-session-affinity"];
      // The host is the one that gives up on a slow model, as it does online. So this waits a little longer than the host.
      const reply = await ask(to, body.data.model, input, { headers: typeof affinity === "string" ? { "x-session-affinity": affinity } : {}, timeoutMs: MODEL_TIMEOUT_MS + 10_000 });
      const text = await reply.text();
      const usage = Reply.safeParse(jsonOf(text));
      if (usage.success) used.neurons += neurons({ inputTokens: usage.data.prompt_tokens, outputTokens: usage.data.completion_tokens });
      // One that the host can't read is asked for again, so it must not come back from the file each time.
      if (reply.ok && readReply(text)) replies?.keep(input, text);
      const id = reply.headers.get("cf-ai-req-id") ?? reply.headers.get("cf-ray");
      answer(reply.status, text, id ? { "cf-ai-req-id": id } : {});
    })().catch((error: unknown) => answer(502, JSON.stringify({ error: `The model could not be reached: ${error instanceof Error ? error.message : "unknown"}` })));
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/`,
    used: () => ({ ...used }),
    isFull,
    /** Requests that a saved reply answered. */
    replayed: () => replayed,
    /** Holds the next request that `when` says yes to, until it is released. Then it is refused, and no model has seen it, or it gets its late answer. */
    holdNext: (when: Hold["when"]) => {
      const gone = Promise.withResolvers<"refuse" | "answer">();
      const reached = Promise.withResolvers<void>();
      hold = { when, reach: reached.resolve, released: gone.promise };
      return {
        reached: reached.promise,
        release: (how: "refuse" | "answer" = "refuse") => {
          hold = undefined;
          gone.resolve(how);
        },
      };
    },
    stop: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export type Relay = Awaited<ReturnType<typeof startRelay>>;

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
