// Signing out of the portal, as a browser does it. Found on the live portal: the person was signed out, but the page
// stood still, because the browser wasn't allowed to follow the server back to the portal.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addPortal, BASE, cookiesFrom, run, signIn } from "./oauth";

const PORTAL = "http://localhost:8789/";
const CLERK = { key: "KARACHI_CLERK", name: "Ayesha Khan", email: "ayesha@karachi-foods.example", company: "karachi-foods", role: "member" } as const;
const company = () => run([`INSERT OR IGNORE INTO "organization" ("id", "name", "slug", "createdAt") VALUES ('org-sign-out', 'Karachi Foods', 'karachi-foods', '2026-12-24T00:00:00.000Z')`]);

const logoutPage = (cookie: string, clientId: string, back: string) =>
  exports.default.fetch(`${BASE}/api/auth/oauth2/end-session?${new URLSearchParams({ client_id: clientId, post_logout_redirect_uri: back })}`, { headers: { cookie, accept: "text/html", "sec-fetch-mode": "navigate" }, redirect: "manual" });
const formMayGoTo = (page: Response) => /form-action ([^;]+)/.exec(page.headers.get("content-security-policy") ?? "")?.[1];

describe("signing out", () => {
  it("lets the browser follow the server back to the portal", async () => {
    await company();
    const portal = await addPortal();
    const { cookie, userId } = await signIn(CLERK);
    const page = await logoutPage(cookie, portal.clientId, PORTAL);
    expect(await page.clone().text()).toContain("Confirm logout");
    expect(await run([`SELECT "id" FROM "session" WHERE "userId" = '${userId}'`])).toHaveLength(1);
    expect(formMayGoTo(page)).toBe("'self' http://localhost:8789");

    const yes = await exports.default.fetch(`${BASE}/api/auth/oauth2/end-session/confirm`, {
      method: "POST",
      headers: { cookie: `${cookie}; ${cookiesFrom(page)}`, origin: BASE, accept: "text/html", "sec-fetch-mode": "navigate", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ action: "confirm" }),
      redirect: "manual",
    });
    expect(yes.headers.get("location")).toBe(PORTAL);
    // Really signed out here, not only in this browser.
    expect(await run([`SELECT "id" FROM "session" WHERE "userId" = '${userId}'`])).toEqual([]);
  });

  it("allows no address that isn't the portal's own", async () => {
    await company();
    const portal = await addPortal();
    const { cookie } = await signIn(CLERK);
    for (const back of ["https://evil.example/", "http://localhost:8789/elsewhere", "http://localhost:8789/; https://evil.example"]) {
      expect(formMayGoTo(await logoutPage(cookie, portal.clientId, back)), back).toBe("'self'");
    }
  });
});
