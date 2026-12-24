import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type Case, goldenCases, problemsIn } from "../src/cases.ts";
import { draw, isOdd, makeRecords, PLANTED as ANSWER, SITUATIONS, type Situation, withAnswer } from "../src/holdout-maker.ts";

// These tests make cases of their own and never open the real holdout set.

const golden = goldenCases();

test("every situation gives a case that holds together, whatever the dice say", () => {
  for (let round = 0; round < 60; round++) {
    // A small generator, so a round that fails can be repeated.
    let seed = round * 7919 + 1;
    const pick = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    for (const company of ["karachi-foods", "lahore-traders"] as const) {
      const made: Case[] = [];
      for (const situation of Object.keys(SITUATIONS) as Situation[]) {
        const records = makeRecords(situation, { company, golden, holdout: made, pick, words: "some words" })!;
        made.push(withAnswer(records, ANSWER[situation], situation));
        expect(problemsIn(made), `round ${round}, ${company}, ${situation}`).toEqual([]);
      }
    }
  }
});

test("the short way draws only what is missing, with right bills and the supplier's words in it", () => {
  for (let seed = 1; seed < 200; seed++) {
    let last = seed;
    const pick = (below: number) => (last = (last * 48271) % 2147483647) % below;
    const all = draw([], 12, pick);
    expect(all).toHaveLength(12);
    expect(all.filter((one) => ANSWER[one] === "agrees")).toHaveLength(4);
    expect(all).toEqual(expect.arrayContaining(["credit", "message"]));
    expect(all.includes("again") ? all.at(-1) : "again").toBe("again");
    // What is there already is not drawn once more, whatever it was.
    expect(draw([{ about: SITUATIONS.credit }], 12, pick)).toHaveLength(11);
    expect(draw([{ about: SITUATIONS.credit }], 12, pick)).not.toContain("credit");
    expect(draw([{ about: SITUATIONS.chat }], 12, pick)).toHaveLength(11);
  }
});

test("an answer that doesn't fit what was put into the bill gets a second look", () => {
  const records = makeRecords("price_up", { company: "karachi-foods", golden, holdout: [], pick: () => 0 })!;
  expect(isOdd(withAnswer(records, "price_differs", SITUATIONS.price_up))).toBe(false);
  expect(isOdd(withAnswer(records, "agrees", SITUATIONS.price_up))).toBe(true);
});

test("a bill can only come again when there is one", () => {
  expect(makeRecords("again", { company: "karachi-foods", golden, holdout: [], pick: () => 0 })).toBeUndefined();
});

test("only the learner's program and the eval open the sealed set", () => {
  const root = join(import.meta.dirname, "../..");
  // It doesn't look into the sealed folder itself, or into the thousands of files of other people's packages.
  const filesIn = (folder: string): string[] =>
    readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
      const path = `${folder}${entry.name}`;
      if (["node_modules", ".cloudflare", "dist"].includes(entry.name) || path === "evals/holdout") return [];
      return entry.isDirectory() ? filesIn(`${path}/`) : [path];
    });
  const readers = filesIn("")
    .filter((file) => /\.(ts|mjs|js|yaml|yml|sql)$/.test(file))
    .filter((file) => /src\/holdout\.ts|\.\/holdout\.ts|evals\/holdout|HOLDOUT/.test(readFileSync(join(root, file), "utf8")))
    .filter((file) => !file.startsWith("evals/test/"));
  expect(readers.toSorted()).toEqual(["evals/cli/holdout-page.ts", "evals/cli/holdout.ts", "evals/src/holdout-run.ts", "evals/src/holdout.ts"]);
});
