import { join } from "node:path";
import { parseArgs } from "node:util";
import { main, readInstructions, stop } from "../../agent/cli/files.ts";
import { endPlainly } from "../src/allowance.ts";
import { longGolden } from "../src/long.ts";
import { runLongPass, savedLong } from "../src/long-pass.ts";
import { longSection, measure, WAY_OF, type WayName } from "../src/long-report.ts";
import { RESULTS } from "../src/passes.ts";
import { NO_RESULT, rehearsal } from "../src/rehearsal.ts";
import { writeLong } from "../src/report-file.ts";
import { account } from "../src/workers-ai.ts";

// Runs the worker on the 60 golden bills of the month-end, in one of the ways to keep a long conversation.
//
//   npm run eval:long -- --way A            today, A, B or C. A way that broke off goes on, and what the model has answered
//                                           is not paid again
//   npm run eval:long -- --way A --restart  with a restart in the third group too. C always has it
//   npm run eval:long -- --way A --fresh    runs it again, and asks the model for everything
//   npm run eval:long -- --way A --rehearse a program in the model's place. It uses no neurons, and its papers stay in
//                                           results/rehearsal
//
// Each time it writes its section of eval-report.md again, with every way that has run so far.
const say = (line: string) => console.log(line);

endPlainly();
main(async () => {
  const { values } = parseArgs({ options: { way: { type: "string" }, restart: { type: "boolean", default: false }, fresh: { type: "boolean", default: false }, rehearse: { type: "boolean", default: false } } });
  const way = (Object.keys(WAY_OF) as WayName[]).find((one) => one === values.way) ?? stop("Say which way: --way today, --way A, --way B or --way C.");
  if (way === "today" && values.restart) stop("Today's way has a new session for each group already, so it has nothing to restart.");
  const cases = longGolden();
  const { to, folder, ask, reportTo } = values.rehearse ? rehearsal(cases) : { to: account, folder: RESULTS, ask: undefined, reportTo: join(import.meta.dirname, "../../eval-report.md") };
  if (values.rehearse) say(NO_RESULT);

  const pass = await runLongPass(cases, { way, restart: values.restart, fresh: values.fresh, instructions: readInstructions(), to, folder, say, ask });
  writeLong(reportTo, longSection(cases, savedLong(folder), values.rehearse ? NO_RESULT : undefined));

  const all = measure(pass, new Set(cases.map(({ id }) => id)));
  say(`${way}: ${all.firstRight} of ${all.bills} verdicts right in the first list, ${all.finalRight} in the end, ${all.wronglyPaid} wrong payments proposed. ${Math.round(all.neurons)} neurons for the way; its last start used ${Math.round(pass.neurons)} in ${pass.modelCalls} calls, and ${pass.replayed} calls had a saved reply.`);
  say(`The report: ${reportTo}`);
});
