import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { SessionEvent } from "../src/events.ts";
import { hostSettings, main, ROOT, stop } from "./files.ts";
import { Host } from "./host.ts";
import { eventLines, runRecord } from "./run-record.ts";
import { traceOf } from "./trace.ts";

// Writes down one session that a person started in the portal: its record, its events and its trace.
//
//   npm run record -- sess_...      add --local for the copy on this computer
main(async () => {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { local: { type: "boolean", default: false } } });
  const [sessionId] = positionals;
  if (!sessionId || !/^sess_[0-9a-f]{32}$/.test(sessionId)) return stop("Give the session's id: npm run record -- sess_...");
  const host = new Host(hostSettings(values.local));
  const events: SessionEvent[] = [];
  for (;;) {
    const more = await host.events(sessionId, events.at(-1)?.seq ?? 0);
    if (more.length === 0) break;
    events.push(...more);
  }
  if (events.length === 0) stop("There is no such session.");
  console.log(eventLines(events));
  if (!events.some(({ type }) => type === "session.status_terminated")) console.log("\nThis session hasn't ended yet, so its record is only what happened so far.");

  const folder = join(ROOT, "runs", sessionId);
  mkdirSync(folder, { recursive: true });
  const { traceId, json } = await traceOf(sessionId, events);
  writeFileSync(join(folder, "events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  writeFileSync(join(folder, "trace.json"), json);
  writeFileSync(join(folder, "run.md"), runRecord(sessionId, events, traceId));
  console.log(`\nRecord, events and trace: agent/runs/${sessionId}/`);
});
