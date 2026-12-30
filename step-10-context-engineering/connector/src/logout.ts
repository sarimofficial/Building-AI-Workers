import { z } from "zod";

// After "yes" on Better Auth's logout page, this server sends the browser on to the portal. But the page's own rule,
// form-action 'self', holds for that second step too. So the person was signed out, and the page stood still.
const LOGOUT_PAGE = "/api/auth/oauth2/end-session";
const Addresses = z.array(z.string()).catch([]);

/** Lets the logout page lead back to the app that opened it, and only to an address in that app's own row. */
export async function leadsBack(db: D1Database, request: Request, response: Response): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const policy = response.headers.get("content-security-policy");
  const back = searchParams.get("post_logout_redirect_uri");
  if (pathname !== LOGOUT_PAGE || !policy || !back) return response;
  const app = await db.prepare('SELECT "postLogoutRedirectUris" AS addresses FROM "oauthClient" WHERE "clientId" = ?').bind(searchParams.get("client_id")).first<{ addresses: string | null }>();
  if (!Addresses.parse(JSON.parse(app?.addresses ?? "[]")).includes(back)) return response;
  const page = new Response(response.body, response);
  page.headers.set("content-security-policy", policy.replace("form-action 'self'", `form-action 'self' ${new URL(back).origin}`));
  return page;
}
