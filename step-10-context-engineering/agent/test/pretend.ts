import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import invoicesK from "../../connector/db/seed/karachi-foods/invoices.json";
import ordersK from "../../connector/db/seed/karachi-foods/purchase-orders.json";
import receiptsK from "../../connector/db/seed/karachi-foods/goods-receipts.json";
import { MISMATCH_REASONS, type TriageEntry, type TriageResult } from "../../shared/triage-result.ts";
import { whyNotMatch } from "../src/checks.ts";
import type { GoodsReceipt, Invoice, PurchaseOrder } from "../src/records.ts";
import type { CredentialInput } from "../src/vault.ts";

export const CONNECTOR = "https://lsiw-step-10-connector.example.workers.dev";

// The sessions' clock runs an hour ahead of the real one. So an alarm that a session sets for "now" never goes off by
// itself in the middle of a test: every step runs when the test says so.
export const AHEAD = 3_600_000;

export interface Records {
  invoices: Invoice[];
  purchaseOrders: PurchaseOrder[];
  goodsReceipts: GoodsReceipt[];
  // Bills that somebody has decided on. They are in no list, and only their order still names them.
  closed?: (Invoice & { status?: string })[];
  // As if the order had more of them than the connector gives.
  closedCut?: boolean;
}
// A copy each time, so a test can change it.
export const karachi = (): Records => structuredClone({ invoices: invoicesK, purchaseOrders: ordersK, goodsReceipts: receiptsK } as unknown as Records);

// A careful worker's result for these verdicts: every line is copied from the records, and every reason is the right one.
export function triage(of: Record<string, string>, records: Records = karachi()): TriageResult {
  const invoices = Object.entries(of).map(([invoice_number, verdict]): TriageEntry => {
    const invoice = records.invoices.find((one) => one.invoiceNumber === invoice_number);
    const finding = invoice && whyNotMatch(records, invoice);
    const isBilled = (line: { sku: string }) => invoice!.lines.some((billed) => billed.sku === line.sku);
    const bill = {
      invoice_number,
      compared: {
        order_lines: records.purchaseOrders.filter((one) => one.poNumber === invoice?.poNumber).flatMap((one) => one.lines.filter(isBilled).map((line) => ({ po_number: one.poNumber, sku: line.sku, unit_price: line.unitPrice }))),
        receipt_lines: records.goodsReceipts.filter((one) => one.poNumber === invoice?.poNumber).flatMap((one) => one.lines.filter(isBilled).map((line) => ({ receipt_number: one.receiptNumber, sku: line.sku, quantity_received: line.quantityReceived }))),
      },
      amounts: { billed: invoice?.total ?? 0, to_pay: verdict === "match" ? (invoice?.total ?? 0) : 0 },
      message_to_clerk: "The worker looked at every line.",
    };
    const codes = [finding?.code, ...(finding?.also ?? [])];
    if (verdict === "match") return { decision: "match", reason: "agrees", ...bill };
    if (verdict === "mismatch") {
      const [reason = "price_differs", ...other_reasons] = MISMATCH_REASONS.filter((code) => codes.includes(code));
      return { decision: "mismatch", reason, other_reasons, ...bill };
    }
    const reason = (["supplier_credit", "no_order_number", "order_not_found", "no_receipt", "supplier_message"] as const).find((code) => code === finding?.code) ?? "other";
    return { decision: "needs_person", reason, question: "Who knows more about this bill?", ...bill };
  });
  return { invoices };
}

const keys: { private: CryptoKey; public: Record<string, unknown> } = await generateKeyPair("EdDSA").then(async ({ privateKey, publicKey }) => ({ private: privateKey, public: { ...(await exportJWK(publicKey)), kid: "test", alg: "EdDSA" } }));

export const PORTAL = "the-portal";
// A person's permission for the vault, as the connector signs it.
export function token(company: string, change: { person?: string; scope?: string; audience?: string; issuer?: string; at?: number; key?: CryptoKey } = {}): Promise<string> {
  const now = Math.floor((change.at ?? Date.now() + AHEAD) / 1000);
  return new SignJWT({ org_id: company, sub: change.person ?? "a-person", azp: PORTAL, jti: crypto.randomUUID(), scope: change.scope ?? "payables:read offline_access" })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" })
    .setIssuer(change.issuer ?? `${CONNECTOR}/api/auth`)
    .setAudience(change.audience ?? `${CONNECTOR}/mcp`)
    .setIssuedAt(now)
    .setExpirationTime(now + 15 * 60)
    .sign(change.key ?? keys.private);
}

// A pretend connector: its sign-in server, and MCP over HTTP with the records of whichever company the token names.
export function connector(companies: Record<string, Records>) {
  const asked: { company: string; tool: string; args: Record<string, unknown> }[] = [];
  const hosts: string[] = [];
  // `removed` are people who left their company. `signInDown` is only the part that renews and revokes.
  const state = { down: false as boolean | ((tool: string) => boolean), signInDown: false, removed: new Set<string>(), now: () => Date.now() + AHEAD };
  // Every long token it ever gave out. A renewed or revoked one is dead.
  const grants = new Map<string, { company: string; person: string; alive: boolean }>();
  const renewals: string[] = [];
  const revoked: string[] = [];
  const newGrant = (company: string, person: string) => {
    const refreshToken = `refresh-${crypto.randomUUID()}`;
    grants.set(refreshToken, { company, person, alive: true });
    return refreshToken;
  };
  // What the portal hands to the vault after a person signed in.
  const credential = async (company: string, person = "a-person"): Promise<CredentialInput> => ({
    mcp_server_url: `${CONNECTOR}/mcp`,
    access_token: await token(company, { person, at: state.now() }),
    refresh: { refresh_token: newGrant(company, person), token_endpoint: `${CONNECTOR}/api/auth/oauth2/token`, revocation_endpoint: `${CONNECTOR}/api/auth/oauth2/revoke`, client_id: PORTAL, client_secret: "the-portal's-own-secret" },
  });
  const signIn = async (request: Request, path: string): Promise<Response> => {
    if (state.signInDown) return new Response(null, { status: 503 });
    if (request.headers.get("authorization") !== `Basic ${btoa(`${PORTAL}:${encodeURIComponent("the-portal's-own-secret")}`)}`) return Response.json({ error: "invalid_client" }, { status: 401 });
    const form = new URLSearchParams(await request.text());
    if (path === "revoke") {
      revoked.push(form.get("token")!);
      const grant = grants.get(form.get("token")!);
      if (grant) grant.alive = false;
      return Response.json({});
    }
    const old = form.get("refresh_token")!;
    renewals.push(old);
    const grant = grants.get(old);
    if (grant && state.removed.has(grant.person)) return Response.json({ error: "invalid_grant", error_description: "You are no longer a member of that company." }, { status: 400 });
    if (!grant?.alive) return Response.json({ error: "invalid_grant" }, { status: 400 });
    grant.alive = false;
    return Response.json({ access_token: await token(grant.company, { person: grant.person, at: state.now() }), refresh_token: newGrant(grant.company, grant.person), token_type: "Bearer", expires_in: 900 });
  };
  const answer = (records: Records, tool: string, args: Record<string, unknown>) => {
    const good = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
    const bad = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
    const lines = (of: { sku: string | null; description: string; quantity: number; unitPrice: number }[]) => of.map(({ sku, description, quantity, unitPrice }) => ({ sku, description, quantity, unit_price: unitPrice }));
    const row = (i: Invoice) => ({ invoice_number: i.invoiceNumber, supplier_id: i.supplierId, supplier: i.supplierId, po_number: i.poNumber, invoice_date: i.invoiceDate, total: i.total });
    if (tool === "list_open_invoices") return good({ invoices: records.invoices.map(row), next_cursor: null });
    if (tool === "get_invoice") {
      const found = records.invoices.find((i) => i.invoiceNumber === args.invoice_number && (args.supplier_id ?? i.supplierId) === i.supplierId);
      return found ? good({ ...row(found), notes: found.notes, status: "open", lines: lines(found.lines) }) : bad("No such invoice was found in your company.");
    }
    // The real one takes a space off as well.
    const order = records.purchaseOrders.find((one) => one.poNumber === String(args.po_number).trim());
    if (!order) return bad("No such order was found in your company.");
    if (tool === "get_purchase_order") {
      const shown = { po_number: order.poNumber, supplier_id: order.supplierId, supplier: order.supplierId, order_date: order.orderDate, lines: lines(order.lines) };
      const closed = (records.closed ?? []).filter((one) => one.poNumber === order.poNumber).map((one) => ({ invoice_number: one.invoiceNumber, supplier_id: one.supplierId, invoice_date: one.invoiceDate, total: one.total, status: one.status ?? "approved", lines: lines(one.lines) }));
      // As in the real one: what is for programs is not in the text that the model gets.
      return { ...good(shown), structuredContent: { ...shown, closed_invoices: closed, closed_invoices_cut: records.closedCut ?? false } };
    }
    const receipts = records.goodsReceipts.filter((one) => one.poNumber === order.poNumber);
    return good({ po_number: order.poNumber, order_lines: [], receipts: receipts.map((r) => ({ receipt_number: r.receiptNumber, received_date: r.receivedDate, lines: r.lines.map((l) => ({ sku: l.sku, quantity_received: l.quantityReceived, short_that_day: 0 })) })), next_page: null });
  };

  const send = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    hosts.push(url.host);
    if (url.origin !== CONNECTOR) return new Response("the open Internet");
    if (state.down === true) throw new TypeError("connection refused");
    if (url.pathname === "/api/auth/jwks") return Response.json({ keys: [keys.public] });
    if (url.pathname.startsWith("/api/auth/oauth2/")) return signIn(request, url.pathname.split("/").at(-1)!);
    if (url.pathname !== "/mcp" || request.method !== "POST") return new Response(null, { status: 405 });
    const claims = JSON.parse(atob((request.headers.get("authorization") ?? "").split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as { org_id: string; sub: string; exp: number };
    if (claims.exp * 1000 <= state.now() || state.removed.has(claims.sub)) return new Response(null, { status: 401 });
    const message = (await request.json()) as { id?: number; method: string; params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> } };
    if (message.id === undefined) return new Response(null, { status: 202 });
    const reply = (body: object) => Response.json({ jsonrpc: "2.0", id: message.id, ...body });
    if (message.method === "initialize") return reply({ result: { protocolVersion: message.params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "pretend", version: "1" } } });
    if (message.method === "tools/list") return reply({ result: { tools: ["list_open_invoices", "get_invoice", "get_purchase_order", "get_goods_receipt", "create_order"].map((name) => ({ name, description: name, inputSchema: { type: "object" } })) } });
    if (message.method === "tools/call") {
      const { name = "", arguments: args = {} } = message.params ?? {};
      asked.push({ company: claims.org_id, tool: name, args });
      if (typeof state.down === "function" && state.down(name)) throw new TypeError("connection refused");
      return reply({ result: answer(companies[claims.org_id]!, name, args) });
    }
    return reply({ error: { code: -32601, message: "Method not found" } });
  };
  return { send, asked, hosts, state, grants, renewals, revoked, credential };
}
