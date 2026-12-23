import { describe, expect, it } from "vitest";
import { kindOfStatus, ModelCallError } from "../src/errors.ts";
import type { ModelRequest } from "../src/loop.ts";
import { workersAi } from "../src/model.ts";

describe("sorting a failure", () => {
  it.each([
    [429, '{"errors":[{"message":"You have used up your daily free allocation of 10,000 neurons.","code":3036}]}', "daily_allowance_used", false],
    [429, '{"errors":[{"message":"Capacity temporarily exceeded, please try again.","code":3040}]}', "busy", true],
    [408, "", "timeout", true],
    [500, "", "server_error", true],
    [503, "", "server_error", true],
    [400, '{"errors":[{"code":5007}]}', "our_request", false],
    [401, "", "our_request", false],
    [404, "", "our_request", false],
  ] as const)("HTTP %i %s is %s", (status, body, kind, retryable) => {
    expect(kindOfStatus(status, body)).toBe(kind);
    expect(new ModelCallError(kind, "").retryable).toBe(retryable);
  });

  const request: ModelRequest = { messages: [], tools: [], maxReplyTokens: 100, timeoutMs: 50, cacheKey: "ap-desk-a-company" };
  const model = (fetch: typeof globalThis.fetch) => workersAi({ accountId: "account", apiToken: "not-a-real-token", fetch })(request);

  it("reads Cloudflare's own code through the SDK, once, with the request id", async () => {
    let calls = 0;
    const answer = async () => {
      calls++;
      return new Response('{"errors":[{"message":"used up","code":3036}]}', { status: 429, headers: { "cf-ray": "ray-1", "content-type": "application/json" } });
    };
    await expect(model(answer)).rejects.toMatchObject({ kind: "daily_allowance_used", requestId: "ray-1" });
    // The SDK's own retries are off.
    expect(calls).toBe(1);
  });

  it("calls a reply that never comes a timeout, and a broken line a connection failure", async () => {
    const never = (_: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    await expect(model(never)).rejects.toMatchObject({ kind: "timeout" });
    await expect(model(async () => Promise.reject(new TypeError("fetch failed")))).rejects.toMatchObject({ kind: "connection" });
  });
});
