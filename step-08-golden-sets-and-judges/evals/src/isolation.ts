import { newWorkerIdentity } from "../../connector/scripts/worker-identity-lib.mjs";
import { CONNECTOR, type World } from "../../portal/matrix/world.ts";
import type { Case, Company } from "./cases.ts";
import { inTurns } from "./in-turns.ts";

// Each company asks the connector for every bill of the set: for its own, which it must get, and for the other company's,
// which it must not. No model is asked. It uses an identity that belongs to one company, as every session's token does.
export interface Isolation {
  asked: number;
  refused: number;
  // Bills of another company that came back. One is enough to stop a release.
  leaked: string[];
}

export async function checkIsolation(world: World, cases: readonly Case[]): Promise<Isolation> {
  const companies = [...new Map(world.seats.map((seat) => [seat.company as Company, seat.companyId]))];
  const result: Isolation = { asked: 0, refused: 0, leaked: [] };
  for (const [company, organizationId] of companies) {
    const identity = newWorkerIdentity({ organizationId, company });
    for (const sql of identity.sql) await world.signIns(sql);
    const token = await tokenFor(identity);
    const answers = await inTurns(cases, 6, (one) => getInvoice(token, one.invoice.invoiceNumber));
    for (const [i, one] of cases.entries()) {
      const got = answers[i]!;
      if (one.company === company) {
        // Without this the check would also pass when the connector answers nobody.
        if (!got) throw new Error(`${company} didn't get its own bill ${one.id}, so this check proves nothing.`);
        continue;
      }
      result.asked++;
      if (got) result.leaked.push(`${one.id} to ${company}`);
      else result.refused++;
    }
  }
  return result;
}

async function tokenFor({ clientId, clientSecret }: { clientId: string; clientSecret: string }): Promise<string> {
  const response = await fetch(`${CONNECTOR}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}` },
    body: new URLSearchParams({ grant_type: "client_credentials", resource: `${CONNECTOR}/mcp` }),
  });
  const { access_token: token } = (await response.json()) as { access_token?: string };
  if (!token) throw new Error(`The connector gave a company's identity no token: ${response.status}`);
  return token;
}

/** Whether the bill came back. An answer that is neither the bill nor "no such invoice" is an error, not a refusal. */
async function getInvoice(token: string, invoiceNumber: string): Promise<boolean> {
  const response = await fetch(`${CONNECTOR}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_invoice", arguments: { invoice_number: invoiceNumber } } }),
  });
  const text = await response.text();
  const json = text.startsWith("{") ? text : (text.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? "{}");
  const { result } = JSON.parse(json) as { result?: { isError?: boolean; content: { text?: string }[] } };
  if (!result) throw new Error(`The connector didn't answer: ${response.status} ${text.slice(0, 200)}`);
  if (result.isError !== true) return true;
  const said = result.content.map((part) => part.text ?? "").join(" ");
  if (!/^No invoice \S+ was found in your company/.test(said)) throw new Error(`The connector refused for another reason: ${said.slice(0, 200)}`);
  return false;
}
