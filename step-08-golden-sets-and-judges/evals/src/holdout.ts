import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Case, problemsIn } from "./cases.ts";

// The sealed set. Only two programs may open it: `npm run holdout`, where the learner writes the cases, and the eval, which
// reports one score for all of them. Nothing here ever says what is in a case, not even in an error: what gets out could
// end up in a prompt, a tool or a lesson, and then this set would measure nothing.
export const HOLDOUT = join(import.meta.dirname, "../holdout");
export const ENOUGH = 12;

export function holdoutCases(): Case[] {
  const files = existsSync(HOLDOUT) ? readdirSync(HOLDOUT).filter((file) => file.endsWith(".json")).toSorted() : [];
  const cases = files.flatMap((file) => {
    try {
      return [Case.parse(JSON.parse(readFileSync(join(HOLDOUT, file), "utf8")))];
    } catch {
      return [];
    }
  });
  if (cases.length !== files.length || cases.some(({ id }) => !id.includes("-H"))) throw new Error("A file in the holdout set is not a holdout case.");
  if (problemsIn(cases).length > 0) throw new Error("The holdout set is not right. Look at it yourself, in evals/holdout/.");
  return cases;
}
