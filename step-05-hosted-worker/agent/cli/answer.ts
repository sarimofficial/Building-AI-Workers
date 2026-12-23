import { parseArgs } from "node:util";
import { connectorOf, type AgentConfig } from "../src/resources.ts";
import { hostSettings, main, readFiles, stop } from "./files.ts";
import { follow } from "./follow.ts";
import { Host } from "./host.ts";
import { identityOf, newToken } from "./token.ts";

// Answers what a session waits for, then follows it to its end.
//
//   npm run answer -- --company karachi-foods --session sess_...
main(async () => {
  const { values } = parseArgs({ options: { company: { type: "string" }, session: { type: "string" }, local: { type: "boolean", default: false } } });
  if (!values.company || !values.session) stop("Say which: npm run answer -- --company karachi-foods --session sess_...");
  if (!process.stdin.isTTY) stop("Only a person can answer, so this needs a keyboard.");
  const host = new Host(hostSettings(values.local));
  const agent = readFiles(values.local).find((one) => one.key === "agent")!.config as AgentConfig;
  const identity = identityOf(values.company!, connectorOf(agent).url.origin);
  const { view } = await follow(host, values.session!, identity.company, () => newToken(identity));
  if (view.stop_reason?.type !== "end_turn") process.exitCode = 1;
});
