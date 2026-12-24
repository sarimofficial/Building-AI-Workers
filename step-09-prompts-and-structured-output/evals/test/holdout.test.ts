import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// The learner wrote the sealed set in step 08, and there it stays. No test ever opens it.
test("only the eval opens the sealed set, and this step has no copy of it", () => {
  const root = join(import.meta.dirname, "../..");
  // Not the thousands of files of other people's packages, and not the saved results.
  const filesIn = (folder: string): string[] =>
    readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
      const path = `${folder}${entry.name}`;
      if (["node_modules", ".cloudflare", "dist"].includes(entry.name) || path === "evals/results") return [];
      return entry.isDirectory() ? filesIn(`${path}/`) : [path];
    });
  const readers = filesIn("")
    .filter((file) => /\.(ts|mjs|js|yaml|yml|sql)$/.test(file))
    .filter((file) => /src\/holdout\.ts|\.\/holdout\.ts|evals\/holdout|HOLDOUT/.test(readFileSync(join(root, file), "utf8")))
    .filter((file) => !file.startsWith("evals/test/"));
  expect(readers.toSorted()).toEqual(["evals/src/holdout-run.ts", "evals/src/holdout.ts"]);
  expect(existsSync(join(root, "evals/holdout"))).toBe(false);
});
