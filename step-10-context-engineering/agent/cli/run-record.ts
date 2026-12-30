import type { SessionEvent } from "../src/events.ts";

type Of<T extends SessionEvent["type"]> = Extract<SessionEvent, { type: T }>;

// One session on one page, for a person. Everything in it comes from the session's events.
export function runRecord(sessionId: string, events: SessionEvent[], traceId: string): string {
  const all = <T extends SessionEvent["type"]>(type: T) => events.filter((event): event is Of<T> => event.type === type);
  const [created] = all("session.created");
  if (!created) throw new Error("The session's first event is missing.");
  const usage = all("session.usage").at(-1);
  const stop = all("session.status_idle").at(-1)?.stop_reason;
  // The last one counts: a copy of a closed bill is found only when the orders are read.
  const sorted = all("host.bills_sorted").at(-1);
  const result = all("host.result").at(-1);
  const uses = [...all("agent.mcp_tool_use"), ...all("agent.tool_use")];
  const errors = new Set([...all("agent.mcp_tool_result"), ...all("agent.tool_result")].flatMap((event) => (event.is_error ? [event.tool_use_id] : [])));
  const tools = Map.groupBy(uses, (use) => `${use.name}|${use.type === "agent.mcp_tool_use" ? "connector" : "host"}|${use.evaluated_permission}`);
  const lookups = all("host.lookup").reduce((sum, event) => sum + event.calls, 0);
  const waits = all("session.status_idle").filter((event) => event.stop_reason.type === "requires_action").length;
  const refused = all("environment.host_refused");
  const jobs = all("host.job");
  const edits = all("host.context_edited");
  const outer = all("host.outer_check");
  const opened = all("host.vault").filter((event) => event.what === "opened").length;
  const closed = all("host.vault").length - opened;
  const seconds = events.length > 1 ? (Date.parse(events.at(-1)!.at) - Date.parse(created.at)) / 1000 : 0;
  const count = (outcome: string) => result?.proposals.filter((made) => made.outcome === outcome).length ?? 0;
  const why = !stop ? "still running" : stop.type === "budget_reached" ? `\`budget_reached\`: $${stop.spent_usd.toFixed(5)} of $${stop.budget_usd.toFixed(5)} was spent, and the next model call needed at least $${stop.next_call_at_least_usd.toFixed(5)}` : "message" in stop ? `\`${stop.type}\`: ${stop.message}` : `\`${stop.type}\``;

  return `- **Trigger:** ${created.trigger}
- **Person and company:** \`${created.person}\` in \`${created.company}\`, as the person's vault says
- **Vault:** opened ${opened} times and closed ${closed} times: this session could use it only while it worked
- **Session:** \`${sessionId}\`, batch ${created.batch}${sorted ? ` of ${sorted.batches}` : ""}
${jobs.length === 0 ? "" : `- **Month-end job:** \`${jobs[0]!.job}\`, group ${jobs[0]!.group}, as holder ${jobs[0]!.holder}, way \`${jobs[0]!.way}\`, began with ${{ new: "nothing before it", conversation: "the job's conversation", progress: "the progress file" }[jobs[0]!.start]}. Then: ${jobs.slice(1).map((one) => one.what).join(", ") || "still at work"}
- **Old tool results left out:** ${edits.length === 0 ? "none" : `in ${edits.length} calls, at most ${Math.max(...edits.map((one) => one.results_cleared))} results. In the last of these calls about ${edits.at(-1)!.tokens_before} tokens became ${edits.at(-1)!.tokens_after}`}
`}- **Agent:** \`${created.agent.name}\`, \`${created.agent.id}\`, version ${created.agent.version}
- **Environment:** \`${created.environment.name}\`, \`${created.environment.id}\`, version ${created.environment.version}
- **Model:** \`${created.model}\`
- **Started:** ${created.at}, and ended ${seconds.toFixed(1)} seconds later${usage ? `, ${usage.active_seconds} of them working` : ""}
- **Stop reason:** ${why}, after ${usage?.turns ?? 0} of at most ${created.max_turns} turns
- **Cost:** $${(usage?.list_cost_usd ?? 0).toFixed(5)} of a budget of $${created.budget_usd.toFixed(5)}, at list price; on the free allowance nothing is paid
- **Tokens:** ${usage?.input_tokens ?? 0} in, of which ${usage?.cache_read_input_tokens ?? 0} read from the cache, and ${usage?.output_tokens ?? 0} out
- **The outer loop's check:** ${outer.map(({ round, result: found }) => `look ${round}: ${found === "again" ? "feedback, and the worker went on" : found === "none" ? "nobody looked in time" : found === "no_room" ? "something was wrong, and too little money, time or turns were left for another list" : found}`).join("; ") || "none before the session ended"}
- **Waited for a person:** ${waits} times, and got ${all("user.tool_confirmation").length} answers
${result && sorted ? `- **Bills:** ${sorted.open} open, ${sorted.in_this_session} given to the model, ${sorted.settled_by_program} settled by the program. Verdicts reached: ${result.bills.filter((bill) => bill.reached).length} of ${result.bills.length}. Held back: ${result.bills.filter((bill) => bill.held_back).map((bill) => bill.invoice).join(", ") || "none"}
- **Proposals:** ${result.proposals.length === 0 ? "none" : `${count("approved")} approved, ${count("rejected")} rejected, ${count("changed")} stopped because the records had changed, ${count("unchecked")} stopped because the records couldn't be read again, ${count("nobody")} without an answer, ${count("refused")} refused by the program`}
- **The program's own lookups:** ${lookups} calls to the connector
` : ""}- **Hosts refused by the allow list:** ${refused.map((event) => `\`${event.host}\``).join(", ") || "none"}
- **Trace id:** \`${traceId}\`

| Turn | Attempt | Request id | Outcome | Tokens in | From cache | Tokens out | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
${all("span.model_request_end").map((call) => `| ${call.turn} | ${call.attempt} | \`${call.request_id ?? "none"}\` | ${call.outcome} | ${call.model_usage.input_tokens} | ${call.model_usage.cache_read_input_tokens} | ${call.model_usage.output_tokens} | $${call.cost_usd.toFixed(5)} |`).join("\n") || "| none | | | | | | | |"}

| Tool the model asked for | Ran on | The policy said | Calls | Errors |
| --- | --- | --- | --- | --- |
${[...tools.values()].map((calls) => `| \`${calls[0]!.name}\` | ${calls[0]!.type === "agent.mcp_tool_use" ? "connector" : "host"} | ${calls[0]!.evaluated_permission} | ${calls.length} | ${calls.filter((use) => errors.has(use.tool_use_id)).length} |`).join("\n") || "| none | | | | |"}
${result ? `
| Bill | Verdict | Held back | Proposal |
| --- | --- | --- | --- |
${result.bills.map((bill) => `| ${bill.invoice} | ${bill.verdict} | ${bill.held_back ? "yes" : ""} | ${result.proposals.filter((made) => made.invoice === bill.invoice).map((made) => made.outcome).join(", ")} |`).join("\n")}
` : ""}`;
}

// The events themselves, a line each, for reading why a session stopped.
export function eventLines(events: SessionEvent[]): string {
  return events.map(({ seq, at, type, ...rest }) => `${String(seq).padStart(3)}  ${at.slice(11, 23)}  ${type}  ${JSON.stringify(Object.fromEntries(Object.entries(rest).filter(([key]) => key !== "started_at")))}`).join("\n");
}
