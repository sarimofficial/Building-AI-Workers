// A person's sign-in, end to end through the real endpoints: account, app registration, sign-in,
// company, consent, token, tools. Written and passed BEFORE the AP worker got its own identity
// (step 03), so it shows that adding the worker changed nothing for people.
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, connectAsPerson, mcp, tokenRequest } from "../oauth";

describe("a person's connection, start to finish", () => {
  it("gives a one-hour token for the person and the company they picked, and every tool", async () => {
    const person = await connectAsPerson();
    expect(person.answer).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "openid profile email offline_access" });
    expect(person.answer.refresh_token).toEqual(expect.any(String));
    expect(person.claims).toMatchObject({
      sub: person.userId,
      org_id: person.orgId,
      azp: person.clientId,
      aud: expect.anything(),
      scope: "openid profile email offline_access",
    });
    const { status, body } = await mcp(person.answer.access_token, "tools/list", {});
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.result.tools).toHaveLength(16);
  });

  it("stops working on the next call once the person leaves the company", async () => {
    const person = await connectAsPerson();
    expect((await mcp(person.answer.access_token, "tools/list", {})).status).toBe(200);
    await env.DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(person.userId).run();
    const refused = await mcp(person.answer.access_token, "tools/list", {});
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toContain("not a member of this company");
  });

  it("offers apps the same permissions as before", async () => {
    const server = await (await exports.default.fetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`)).json<Record<string, unknown>>();
    expect(server.scopes_supported).toEqual(["openid", "profile", "email", "offline_access"]);
    const resource = await (await exports.default.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json<Record<string, unknown>>();
    expect(resource.scopes_supported).toBeUndefined();
  });

  it("an app that registers itself can't get a token without a person", async () => {
    const person = await connectAsPerson();
    const asked = await tokenRequest({ grant_type: "client_credentials", client_id: person.clientId, client_secret: person.clientSecret });
    expect(asked.status).toBeGreaterThanOrEqual(400);
    expect(asked.body.access_token).toBeUndefined();
  });
});
