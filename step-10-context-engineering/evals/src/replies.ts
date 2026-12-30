import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

// The model's replies of one long run, kept as they came. A run that broke off starts from the beginning in a new world, and
// for every request that is the same as before it gets the saved reply and pays nothing. From the first new one on it asks
// the model again. One file belongs to one way, one version of the worker and one set of bills: a reply never gets from one
// way to another, because then the ways would not be measured apart.

const Line = z.object({ key: z.string(), body: z.string() });
export interface Replies {
  read: (input: unknown) => string | undefined;
  keep: (input: unknown, body: string) => void;
}

/** A company has another ID in each new world, the job has the name of the month, and the progress file names both. Nothing else in a request changes by itself. */
export const keyOfRequest = (input: unknown) => createHash("sha256").update(JSON.stringify(input).replaceAll(/Company: [\w-]+\. Bills: /g, "Company: this one. Bills: ").replaceAll(/month-end-\d{4}-\d{2}/g, "this job")).digest("hex");

export function savedReplies(file: string, { fresh = false } = {}): Replies {
  if (fresh) rmSync(file, { force: true });
  const saved = new Map<string, string>();
  for (const text of existsSync(file) ? readFileSync(file, "utf8").split("\n") : []) {
    try {
      const { key, body } = Line.parse(JSON.parse(text));
      saved.set(key, body);
    } catch {
      // The program was stopped while it wrote this line. That call is made again.
    }
  }
  return {
    read: (input) => saved.get(keyOfRequest(input)),
    keep: (input, body) => {
      const key = keyOfRequest(input);
      saved.set(key, body);
      mkdirSync(dirname(file), { recursive: true });
      // A line that was cut off has no end, so each one begins on a new line.
      appendFileSync(file, `\n${JSON.stringify({ key, body })}`);
    },
  };
}
