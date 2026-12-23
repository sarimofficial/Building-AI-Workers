import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import invoicesK from "../../connector/db/seed/karachi-foods/invoices.json";
import ordersK from "../../connector/db/seed/karachi-foods/purchase-orders.json";
import receiptsK from "../../connector/db/seed/karachi-foods/goods-receipts.json";
import type { GoodsReceipt, Invoice, PurchaseOrder } from "../src/records.ts";

export const CONNECTOR = "https://lsiw-step-05-connector.example.workers.dev";

// The sessions' clock runs an hour ahead of the real one. So an alarm that a session sets for "now" never goes off by
// itself in the middle of a test: every step runs when the test says so.
export const AHEAD = 3_600_000;

export interface Records {
  invoices: Invoice[];
  purchaseOrders: PurchaseOrder[];
  goodsReceipts: GoodsReceipt[];
}
// A copy each time, so a test can change it.
export const karachi = (): Records => structuredClone({ invoices: invoicesK, purchaseOrders: ordersK, goodsReceipts: receiptsK } as unknown as Records);

const keys: { private: CryptoKey; public: Record<string, unknown> } = await generateKeyPair("EdDSA").then(async ({ privateKey, publicKey }) => ({ private: privateKey, public: { ...(await exportJWK(publicKey)), kid: "test", alg: "EdDSA" } }));

export function token(company: string, change: { scope?: string; audience?: string; issuer?: string; at?: number; key?: CryptoKey } = {}): Promise<string> {
  const now = Math.floor((change.at ?? Date.now() + AHEAD) / 1000);
  return new SignJWT({ org_id: company, scope: change.scope ?? "payables:read" })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" })
    .setIssuer(change.issuer ?? `${CONNECTOR}/api/auth`)
    .setAudience(change.audience ?? `${CONNECTOR}/mcp`)
    .setIssuedAt(now)
    .setExpirationTime(now + 15 * 60)
    .sign(change.key ?? keys.private);
}

// A pretend connector that speaks MCP over HTTP, with the records of whichever company the token names.
export function connector(companies: Record<string, Records>) {
  const asked: { company: string; tool: string; args: Record<string, unknown> }[] = [];
  const hosts: string[] = [];
  const state = { down: false as boolean | ((tool: string) => boolean), page: "" };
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
    const order = records.purchaseOrders.find((one) => one.poNumber === args.po_number);
    if (!order) return bad("No such order was found in your company.");
    if (tool === "get_purchase_order") return good({ po_number: order.poNumber, supplier_id: order.supplierId, supplier: order.supplierId, order_date: order.orderDate, lines: lines(order.lines) });
    const receipts = records.goodsReceipts.filter((one) => one.poNumber === order.poNumber);
    return good({ po_number: order.poNumber, order_lines: [], receipts: receipts.map((r) => ({ receipt_number: r.receiptNumber, received_date: r.receivedDate, lines: r.lines.map((l) => ({ sku: l.sku, quantity_received: l.quantityReceived, short_that_day: 0 })) })), next_page: null });
  };

  const send = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    hosts.push(url.host);
    if (url.origin !== CONNECTOR) return new Response("the open Internet");
    if (state.down === true) throw new TypeError("connection refused");
    if (url.pathname === "/api/auth/jwks") return Response.json({ keys: [keys.public] });
    if (url.pathname !== "/mcp" || request.method !== "POST") return new Response(null, { status: 405 });
    const claims = JSON.parse(atob((request.headers.get("authorization") ?? "").split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as { org_id: string };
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
  return { send, asked, hosts, state };
}
