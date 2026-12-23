import { afterEach, expect, it, vi } from "vitest";
import { newToken } from "../../cli/token.ts";

const identity = { url: "https://connector.example", clientId: "worker-1", clientSecret: "s:e/c+r=et", company: "karachi-foods" };
afterEach(() => vi.unstubAllGlobals());

it("shows the key only in the one header the connector takes it in, and asks for the smallest scope", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => (sent.push({ url, init }), Response.json({ access_token: "a-token" })));
  expect(await newToken(identity)).toBe("a-token");
  const { url, init } = sent[0]!;
  expect(url).toBe("https://connector.example/api/auth/oauth2/token");
  expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ grant_type: "client_credentials", scope: "payables:read", resource: "https://connector.example/mcp" });
  const [, basic] = new Headers(init.headers).get("authorization")!.split(" ");
  expect(Buffer.from(basic!, "base64").toString().split(":").map(decodeURIComponent)).toEqual(["worker-1", "s:e/c+r=et"]);
  // A redirect would carry the key to wherever it points.
  expect(init.redirect).toBe("error");
});

it("says what went wrong without the key", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "invalid_client", echo: identity.clientSecret }, { status: 401 }));
  const message = await newToken(identity).catch((error: Error) => error.message);
  expect(message).toContain("HTTP 401");
  expect(message).not.toContain(identity.clientSecret);
});
