import { DurableObject } from "cloudflare:workers";

export interface SavedProposal {
  invoice: string;
  supplier: string;
  invoiceDate: string;
  total: number;
  reason: string;
  sessionId: string;
  at: string;
}

// One company's own cupboard: the proposals a person approved, and what its sessions spent today. Each company has an
// object of its own, picked by the company in the verified token, so no query could ever reach another company's rows.
// Nothing in this step reads a proposal to pay it.
export class CompanyDesk extends DurableObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS proposals (bill TEXT PRIMARY KEY, invoice TEXT, supplier TEXT, invoice_date TEXT, total REAL, reason TEXT, session_id TEXT, at TEXT);
      CREATE TABLE IF NOT EXISTS spend (session_id TEXT PRIMARY KEY, day TEXT, dollars REAL);
    `);
  }

  // Sets a session's whole budget aside before it starts, so that sessions side by side can't pass the daily limit together.
  // Returns what the session may spend, or 0 when the day's money is used up.
  reserve(sessionId: string, day: string, dollars: number, dailyLimit: number): number {
    const used = this.ctx.storage.sql.exec<{ used: number }>("SELECT COALESCE(SUM(dollars), 0) AS used FROM spend WHERE day = ?", day).one().used;
    const allowed = Math.max(0, Math.min(dollars, dailyLimit - used));
    if (allowed > 0) this.ctx.storage.sql.exec("INSERT INTO spend VALUES (?, ?, ?)", sessionId, day, allowed);
    return allowed;
  }

  // Gives back what the session didn't spend.
  settle(sessionId: string, dollars: number): void {
    this.ctx.storage.sql.exec("UPDATE spend SET dollars = ? WHERE session_id = ?", dollars, sessionId);
  }

  proposedIn(bill: string): string | null {
    return this.ctx.storage.sql.exec<{ session_id: string }>("SELECT session_id FROM proposals WHERE bill = ?", bill).toArray()[0]?.session_id ?? null;
  }

  // One row for a bill, ever. The same session may write it again: a step that was cut off is done again.
  propose(bill: string, row: SavedProposal): boolean {
    this.ctx.storage.sql.exec("INSERT INTO proposals VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (bill) DO NOTHING", bill, row.invoice, row.supplier, row.invoiceDate, row.total, row.reason, row.sessionId, row.at);
    return this.proposedIn(bill) === row.sessionId;
  }

  proposals(): SavedProposal[] {
    return this.ctx.storage.sql
      .exec<{ invoice: string; supplier: string; invoiceDate: string; total: number; reason: string; sessionId: string; at: string }>(
        "SELECT invoice, supplier, invoice_date AS invoiceDate, total, reason, session_id AS sessionId, at FROM proposals ORDER BY at",
      )
      .toArray();
  }
}
