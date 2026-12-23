import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { Question, SessionEvent, SessionView } from "../src/events.ts";
import { visible } from "../src/visible.ts";
import { ROOT } from "./files.ts";
import { HostError, type Host } from "./host.ts";
import { eventLines, runRecord } from "./run-record.ts";
import { traceOf } from "./trace.ts";

export interface Followed {
  view: SessionView;
  // False when it still waits for a person and nobody is at this keyboard.
  ended: boolean;
}

// Shows a session's events as they come, asks the person at this keyboard what it waits for, and writes its record at the end.
export async function follow(host: Host, sessionId: string, company: string, token: () => Promise<string>): Promise<Followed> {
  const events: SessionEvent[] = [];
  for (;;) {
    const more = await host.events(sessionId, events.at(-1)?.seq ?? 0);
    if (more.length > 0) console.log(eventLines(more));
    events.push(...more);
    const view = await host.session(sessionId);
    if (view.status === "terminated" && events.at(-1)?.type === "session.status_terminated") {
      await save(sessionId, company, events, view);
      return { view, ended: true };
    }
    if (view.status === "idle" && view.questions.length > 0) {
      if (!process.stdin.isTTY) return { view, ended: false };
      for (const question of view.questions) await answer(host, sessionId, company, view, question, token);
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

async function answer(host: Host, sessionId: string, company: string, view: SessionView, question: Question, token: () => Promise<string>): Promise<void> {
  console.log(questionText(company, view, question));
  const screen = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const said = (await screen.question(question.tool === "record_verdicts" ? "Type yes to write this list down, or no: " : "Type yes to approve or no to reject: ")).trim().toLowerCase();
      // Only a clear yes is a yes.
      const result = said === "yes" || said === "y" ? "allow" : said === "no" || said === "n" ? "deny" : undefined;
      if (!result) continue;
      try {
        await host.confirm(sessionId, { tool_use_id: question.tool_use_id, result, connector_token: await token() });
        return;
      } catch (error) {
        if (!(error instanceof HostError)) throw error;
        console.log(error.message);
        // 503: the records couldn't be read just now, and the question still stands.
        if (error.status !== 503) return;
      }
    }
  } finally {
    screen.close();
  }
}

export function questionText(company: string, view: SessionView, question: Question): string {
  const line = "-".repeat(72);
  if (question.tool === "record_verdicts") {
    const width = Math.max(...question.bills.map((bill) => bill.invoice.length));
    const rows = question.bills.map((bill) => `  ${visible(bill.invoice).padEnd(width)}  ${bill.worker_says.padEnd(14)}  ${bill.held_back ? `HELD BACK, goes to a person: ${visible(bill.reason)}` : visible(bill.reason)}`);
    return `\n${line}\nWRITE DOWN THESE VERDICTS?  Nothing is paid.\n  Company: ${company}   Records read: ${view.records_read_at ?? "unknown"}\n${rows.join("\n")}\n${line}`;
  }
  return `\n${line}\nREADY TO PAY?  The session waits for your answer. Nothing is paid.\n  Company:   ${company}\n  Invoice:   ${visible(question.invoice)}, ${question.invoice_date}, supplier ${visible(question.supplier)}\n  Order:     ${visible(question.order)}\n  Total:     Rs ${question.total.toLocaleString("en-US")}\n  Checked:   ${visible(question.reason)}\n${line}`;
}

async function save(sessionId: string, company: string, events: SessionEvent[], view: SessionView): Promise<void> {
  const folder = join(ROOT, "runs", sessionId);
  mkdirSync(folder, { recursive: true });
  const { traceId, json } = await traceOf(sessionId, events);
  writeFileSync(join(folder, "events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  writeFileSync(join(folder, "trace.json"), json);
  writeFileSync(join(folder, "run.md"), runRecord(sessionId, company, events, traceId));
  console.log(`\n${resultText(view)}\n\nRecord, events and trace: agent/runs/${sessionId}/`);
}

export function resultText({ bills, warning, answer, stop_reason }: SessionView): string {
  const width = Math.max(0, ...bills.map((bill) => bill.invoice.length));
  const rows = bills.map((bill) => `${visible(bill.invoice).padEnd(width)}  ${bill.verdict.padEnd(14)}  ${bill.held_back ? "HELD BACK: " : ""}${visible(bill.reason)}`);
  return [`The session ended: ${stop_reason?.type}${stop_reason && "message" in stop_reason ? ` (${stop_reason.message})` : ""}`, warning && `WARNING: ${warning}`, rows.join("\n"), bills.length === 0 && answer && `The worker's last words: ${visible(answer)}`].filter(Boolean).join("\n\n");
}
