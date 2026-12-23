import { parseArgs } from "node:util";
import { hashOf, connectorOf, type AgentConfig } from "../src/resources.ts";
import { hostSettings, main, readFiles, readLock, stop } from "./files.ts";
import { follow } from "./follow.ts";
import { Host } from "./host.ts";
import { identityOf, newToken } from "./token.ts";

// Starts one session of the hosted worker for one company, and shows what it does.
//
//   npm run start-session -- --company karachi-foods
//   --budget 0.0005   a smaller budget than policies.yaml gives (never a bigger one)
//   --door-test       the test of the network allow list, in the same environment
//   --local           the copy on this computer
main(async () => {
  const { values } = parseArgs({ options: { company: { type: "string" }, budget: { type: "string" }, "door-test": { type: "boolean", default: false }, local: { type: "boolean", default: false } } });
  if (!values.company) stop("Say which company: npm run start-session -- --company karachi-foods");
  const company = values.company!;
  const budget = values.budget === undefined ? undefined : Number(values.budget);
  if (budget !== undefined && !(budget > 0)) stop("--budget is an amount in dollars, for example 0.0005.");

  const settings = hostSettings(values.local);
  const host = new Host(settings);
  const lock = readLock(values.local, settings.url);
  const files = readFiles(values.local);
  const locked = async (key: "agent" | "environment" | "door-test") => {
    const wanted = files.find((one) => one.key === key)!;
    const one = lock.resources[key] ?? stop(`${key} is not live yet. Run npm run apply first.`);
    // Otherwise the session would not be what a reader of the files thinks it is.
    if (one.hash !== (await hashOf(wanted.config))) stop(`${wanted.files.join(" and ")} changed after the last apply. Run npm run apply first.`);
    return { config: wanted.config, ref: { id: one.id, version: one.version } };
  };
  const agent = await locked(values["door-test"] ? "door-test" : "agent");
  const environment = await locked("environment");

  // The token of this company, from the key on this computer. The session can't be told a company in any other way.
  const identity = identityOf(company, connectorOf(agent.config as AgentConfig).url.origin);
  const token = () => newToken(identity);
  for (let batch = 1, batches = 1; batch <= batches; batch++) {
    const id = await host.start({
      agent: agent.ref,
      environment: environment.ref,
      connector_token: await token(),
      trigger: "a person ran npm run start-session",
      batch,
      ...(budget !== undefined && { budget_usd: budget }),
    });
    console.log(`Session ${id} for ${identity.company}, batch ${batch}\n`);
    const { view, ended } = await follow(host, id, identity.company, token);
    if (!ended) {
      console.log(`\nThe session waits for a person: ${view.questions.length} questions. Nothing runs and nothing is spent meanwhile.\nAnswer them: npm run answer -- ${values.local ? "--local " : ""}--company ${identity.company} --session ${id}`);
      return;
    }
    if (view.stop_reason?.type !== "end_turn") process.exitCode = 1;
    // A company with many open bills gets a session, and a budget, for each batch.
    batches = view.batches;
  }
});
