import { join } from "node:path";
import type { Case } from "./cases.ts";
import { RESULTS } from "./passes.ts";
import { pretendModel } from "./pretend-model.ts";

// An eval costs more than half of a day's free allowance. A rehearsal goes the same way through the same servers, with a
// clerk, the checks, the report and the comparison, but a small program answers in the model's place. What it writes says
// nothing about the worker, so it stays in a folder of its own, where no real eval, comparison or record looks.
export const REHEARSED = join(RESULTS, "rehearsal");
export const NO_RESULT = "A rehearsal without a model. It shows whether the eval works, and says nothing about the worker.";

/** `worse`: it also overlooks what is wrong with three bills, so that a comparison has something to find. */
export function rehearsal(cases: readonly Case[], { worse = false } = {}) {
  const overlooks = worse ? cases.filter(({ expect }) => expect.decision === "mismatch").slice(0, 3).map(({ id }) => id) : [];
  return {
    // No key is read, because nothing is asked over the network.
    to: () => ({ id: "nobody", token: "none" }),
    folder: REHEARSED,
    ask: pretendModel(cases, { overlooks }),
    reportTo: join(REHEARSED, "eval-report.md"),
  };
}
