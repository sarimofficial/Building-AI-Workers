import { z } from "zod";

// One way to ask the two servers behind the portal, and one kind of error when they say no.

export const CONNECTOR = "The connector";
export const SIGN_IN = "The sign-in server";
export const HOST = "The hosted worker";
export type Asked = typeof CONNECTOR | typeof SIGN_IN | typeof HOST;

export class AskError extends Error {
  readonly from: Asked;
  // The other server's HTTP status, or 0 when it didn't answer.
  readonly status: number;
  constructor(from: Asked, status: number, message: string) {
    super(message.replace(/\.$/, ""));
    this.from = from;
    this.status = status;
  }
}

export interface Question {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  headers: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
}
const LONGEST_WAIT_MS = 60_000;

export async function ask<T>(who: Asked, url: string, schema: z.ZodType<T>, { method, headers, json, form }: Question): Promise<T> {
  const body = json !== undefined ? JSON.stringify(json) : form && new URLSearchParams(form).toString();
  let response: Response;
  let data: unknown;
  try {
    response = await fetch(url, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { ...headers, ...(body !== undefined && { "content-type": json !== undefined ? "application/json" : "application/x-www-form-urlencoded" }) },
      ...(body !== undefined && { body }),
      // A key or a token never follows a redirect to somewhere else.
      redirect: "manual",
      signal: AbortSignal.timeout(LONGEST_WAIT_MS),
    });
    data = await response.json().catch(() => undefined);
  } catch {
    throw new AskError(who, 0, `${who} doesn't answer`);
  }
  if (!response.ok) {
    const said = z.object({ error: z.string(), error_description: z.string().optional() }).safeParse(data);
    throw new AskError(who, response.status || 502, said.success ? (said.data.error_description ?? said.data.error) : `${who} answered HTTP ${response.status}`);
  }
  const read = schema.safeParse(data);
  if (!read.success) throw new AskError(who, 502, `${who} gave an answer the portal doesn't understand`);
  return read.data;
}
