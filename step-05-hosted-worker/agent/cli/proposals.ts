import { parseArgs } from "node:util";
import { visible } from "../src/visible.ts";
import { connectorOf, type AgentConfig } from "../src/resources.ts";
import { hostSettings, main, readFiles, readLock, stop } from "./files.ts";
import { Host } from "./host.ts";
import { identityOf, newToken } from "./token.ts";

// Shows a company's approved proposals. Nothing pays them in this step.
//
//   npm run proposals -- --company karachi-foods
main(async () => {
  const { values } = parseArgs({ options: { company: { type: "string" }, local: { type: "boolean", default: false } } });
  if (!values.company) stop("Say which company: npm run proposals -- --company karachi-foods");
  const settings = hostSettings(values.local);
  const { agent, environment } = readLock(values.local, settings.url).resources;
  if (!agent || !environment) return stop("Nothing is live yet. Run npm run apply first.");
  const config = readFiles(values.local).find((one) => one.key === "agent")!.config as AgentConfig;
  const identity = identityOf(values.company!, connectorOf(config).url.origin);
  const found = await new Host(settings).proposals({ agent: { id: agent.id, version: agent.version }, environment: { id: environment.id, version: environment.version }, connector_token: await newToken(identity) });
  console.log(`${identity.company} (${found.company}): ${found.proposals.length} approved proposals`);
  for (const one of found.proposals) console.log(`${visible(one.invoice)}  Rs ${one.total.toLocaleString("en-US")}  supplier ${visible(one.supplier)}  ${one.at}  ${one.sessionId}\n    ${visible(one.reason)}`);
});
