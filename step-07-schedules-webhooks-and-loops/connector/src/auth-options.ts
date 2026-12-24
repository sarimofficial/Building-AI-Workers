import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { type ClientMetadataResourceFetch, DEFAULT_OAUTH_SCOPES } from "@better-auth/oauth-provider";
import type { BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";

// Better Auth's settings, kept apart from the Worker so the Better Auth CLI can
// read the same plugins to generate the D1 schema (it runs in Node.js, where
// "cloudflare:workers" does not exist). src/auth.ts adds the Worker parts.

// The access-token claim that names the company the user picked when connecting.
export const ORG_CLAIM = "org_id";

// Reading supplier invoices, orders and receipts, and nothing else. It is the only permission a run
// ever holds: a person lends it to the worker for their own company.
export const PAYABLES_SCOPE = "payables:read";
// Asking who is signed in, and keeping that person's own list of runs. The portal's own permission:
// it opens no bill, and the worker never gets it.
export const RUNS_SCOPE = "runs:own";
// The portal in its own name, with nobody there (step 07): whose morning it is, which bill is news, and
// how a run went (src/inbox-api.ts). It opens no bill, and no person's token ever has it.
export const INBOX_SCOPE = "inbox:work";
// Stockroom's portal. Its row is written by the server's owner (npm run portal:create). An app that
// registers itself gets a random ID or its own web address, so it can never be this one.
export const PORTAL_CLIENT_ID = "stockroom-portal";
// What any other app may ask for: Better Auth's defaults, exactly as before.
const PERSON_SCOPES = [...DEFAULT_OAUTH_SCOPES];
// All three permissions above live 15 minutes (design call, 23 December 2026). A copied token can't be
// taken back, it can only run out. Chat apps keep Better Auth's hour.
const SHORT_TOKEN = "15m";
const WORKER_TOKEN_SECONDS = 15 * 60;
// How long a permission can be renewed (the design call in ../../NOTES.md). The library's own default is 30 days.
const LONG_TOKEN_SECONDS = 24 * 60 * 60;

const isInboxToken = (scopes: readonly string[]) => scopes.length === 1 && scopes[0] === INBOX_SCOPE;
const isWorkerToken = (scopes: readonly string[]) => scopes.length === 1 && scopes[0] === PAYABLES_SCOPE;

/** Only the portal may hold a person's two, and never both in one token: what goes in a vault can't list runs, and what the portal keeps can't open a bill. */
function checkPortalScopes(clientId: string, scopes: readonly string[]) {
  if (![PAYABLES_SCOPE, RUNS_SCOPE, INBOX_SCOPE].some((one) => scopes.includes(one))) return;
  const pair = [...scopes].sort().join(" ");
  if (clientId === PORTAL_CLIENT_ID && (pair === RUNS_SCOPE || pair === `offline_access ${PAYABLES_SCOPE}`)) return;
  throw new APIError("BAD_REQUEST", { error: "invalid_scope", error_description: "This app may not ask for that permission." });
}

export interface AuthHooks {
  // A first sign-up gets a personal company, with the new user as its admin.
  createPersonalCompany: (user: { id: string; name: string }) => Promise<void>;
  // Before the sign-in flow continues: true sends the user to the company picker.
  needsCompanyPick: (input: { userId: string; activeOrganizationId?: string | null; alreadyAsked: boolean }) => Promise<boolean>;
  // Before a token is issued: is the user still a member of that company?
  isMember: (userId: string, orgId: string) => Promise<boolean>;
}

export function authOptions(settings: {
  baseURL: string;
  secret: string;
  database: BetterAuthOptions["database"];
  fetchClientMetadataResource: ClientMetadataResourceFetch;
  hooks: AuthHooks;
}) {
  const { baseURL, hooks } = settings;
  return {
    baseURL,
    // Every Better Auth route lives under /api/auth; the well-known metadata stays at the root.
    basePath: "/api/auth",
    // Signs session cookies and encrypts stored secrets. Comes from a Worker secret, never the code.
    secret: settings.secret,
    database: settings.database,
    // The only browser origin allowed to call the auth API with cookies (blocks cross-site requests).
    trustedOrigins: [baseURL],
    // Email and password sign-in, chosen for this step. No email service yet, so no verification email.
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    // The MCP docs require this: the jwt() plugin's own /token route would hand out session JWTs.
    disabledPaths: ["/token"],
    databaseHooks: {
      user: {
        create: {
          after: async (user: { id: string; name: string }) => hooks.createPersonalCompany(user),
        },
      },
    },
    plugins: [
      // Signs access tokens and publishes the public keys at /api/auth/jwks, so /mcp can check them.
      jwt({ disableSettingJwtHeader: true }),
      // Companies (tenants), members and roles. Whoever creates a company becomes its admin.
      organization({ creatorRole: "admin" }),
      // The OAuth 2.1 server for MCP clients. It is built on oauthProvider(), so that is not added separately.
      mcp({
        // Tokens are only valid for this server's /mcp (the token audience).
        resource: `${baseURL}/mcp`,
        // Our own pages, served by the Worker (src/pages.ts).
        loginPage: "/sign-in",
        consentPage: "/consent",
        // After sign-in, before consent: choose which company this connection acts for.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, scopes, isContinuation }) =>
            hooks.needsCompanyPick({
              userId: user.id,
              activeOrganizationId: session.activeOrganizationId as string | null | undefined,
              // The portal comes back here for every run and every answer. It asks once, at the sign-in,
              // and shows the company on each page; whoever wants another one signs out first.
              alreadyAsked: isContinuation || scopes.includes(RUNS_SCOPE) || scopes.includes(PAYABLES_SCOPE),
            }),
          // Consent is remembered per company, and this value reaches customAccessTokenClaims.
          consentReferenceId: ({ session }) => session.activeOrganizationId as string | undefined,
        },
        scopes: [...PERSON_SCOPES, PAYABLES_SCOPE, RUNS_SCOPE, INBOX_SCOPE],
        advertisedMetadata: { scopes_supported: PERSON_SCOPES },
        clientRegistrationDefaultScopes: PERSON_SCOPES,
        scopeExpirations: { [PAYABLES_SCOPE]: SHORT_TOKEN, [RUNS_SCOPE]: SHORT_TOKEN, [INBOX_SCOPE]: SHORT_TOKEN },
        m2mAccessTokenExpiresIn: WORKER_TOKEN_SECONDS,
        refreshTokenExpiresIn: LONG_TOKEN_SECONDS,
        extensions: [
          {
            claims: {
              // Runs for every token, also a renewed one, so a permission that slipped past the
              // sign-in pages still ends here.
              accessToken: ({ client, grantType, scopes }): Record<string, unknown> => {
                if (grantType !== "client_credentials") {
                  checkPortalScopes(client.clientId, scopes);
                  return {};
                }
                if (scopes.includes(INBOX_SCOPE)) {
                  if (client.clientId === PORTAL_CLIENT_ID && isInboxToken(scopes)) return {};
                  throw new APIError("BAD_REQUEST", { error: "invalid_scope", error_description: "This app may not ask for that permission." });
                }
                // A company's own identity (step 03): a client with a key, no person and no browser.
                // Its company was fixed when the owner created it, so nothing in the request changes it.
                if (!isWorkerToken(scopes)) return {};
                if (!client.referenceId) throw new Error("This worker belongs to no company.");
                return { [ORG_CLAIM]: client.referenceId };
              },
            },
          },
        ],
        // Put the chosen company in the access token, after checking the user still belongs to it.
        customAccessTokenClaims: async ({ user, referenceId, scopes }) => {
          // The worker's token has no user; its company comes from the extension above. The portal's own names no company at all.
          if (!user && (isWorkerToken(scopes) || isInboxToken(scopes))) return {};
          // A clear no, not a server error: whoever renews a token must stop, and not try again later.
          const refuse = (error_description: string) => new APIError("BAD_REQUEST", { error: "invalid_grant", error_description });
          if (!user || !referenceId) throw refuse("No company was chosen for this connection.");
          if (!(await hooks.isMember(user.id, referenceId))) throw refuse("You are no longer a member of that company.");
          return { [ORG_CLAIM]: referenceId };
        },
        // Fallback for clients without Client ID Metadata Documents: Dynamic Client
        // Registration (deprecated in the 2026-07-28 spec, still allowed). Open, because
        // a client registers before anyone has signed in.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
      }),
      // Client ID Metadata Documents: a client's ID is a URL to its own description.
      // The 2026-07-28 spec prefers this over registration.
      cimd({
        fetchClientMetadataResource: settings.fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  } satisfies BetterAuthOptions;
}
