import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Case, problemsIn } from "./cases.ts";

// The sealed set. It stays in step 08, where the learner wrote it with that step's `npm run holdout`: one copy, so there is
// only one place to keep closed. Here only the eval opens it, and reports one score for all cases together. Nothing here ever says what is in a case, not even in an error: what gets out could
// end up in a prompt, a tool or a lesson, and then this set would measure nothing.
export const HOLDOUT = join(import.meta.dirname, "../../../step-08-golden-sets-and-judges/evals/holdout");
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
  if (problemsIn(cases).length > 0) throw new Error("The holdout set is not right. Look at it yourself, in step 08.");
  return cases;
}
