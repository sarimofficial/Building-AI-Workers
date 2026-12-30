import { z } from "zod";
import { SessionEvent } from "../src/events.ts";
import { Resource, type Kind } from "../src/resources.ts";
import { stop } from "./files.ts";

export type Ref = { id: string; version: number };
export class HostError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// The hosted worker's address, as the scripts use it.
export class Host {
  readonly url: string;
  readonly #key: string;
  constructor({ url, key }: { url: string; key: string }) {
    this.url = url;
    this.#key = key;
  }

  async #ask<T>(path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.url}/v1/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${this.#key}`, ...(body !== undefined && { "content-type": "application/json" }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(90_000),
      });
    } catch {
      return stop(`The hosted worker at ${this.url} doesn't answer.`);
    }
    const data: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const said = z.object({ error: z.string() }).safeParse(data);
      throw new HostError(response.status, said.success ? said.data.error : `The hosted worker answered HTTP ${response.status}.`);
    }
    return schema.parse(data);
  }

  resources = async () => (await this.#ask("resources", z.object({ resources: z.array(Resource) }))).resources;
  config = async (kind: Kind, { id, version }: Ref) => (await this.#ask(`resources/${kind}/${id}/${version}`, z.object({ config: z.unknown() }))).config;
  write = async (kind: Kind, body: { config: unknown; id?: string; expected_version?: number }) => (await this.#ask(`resources/${kind}`, z.object({ resource: Resource }), body)).resource;

  // Reading only. Sessions are started and answered in the portal, by the person they belong to.
  events = async (id: string, after: number) => (await this.#ask(`sessions/${id}/events?after=${after}`, z.object({ events: z.array(SessionEvent) }))).events;
}
