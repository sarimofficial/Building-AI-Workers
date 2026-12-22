import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { CompanyId } from "./data.ts";

const Day = z.strictObject({ dollars: z.number().nonnegative(), runs: z.number().int().nonnegative() });
export type Day = z.infer<typeof Day>;

// What each company has spent today, in one small file per company and day, so the daily limit holds across commands.
export class SpendLedger {
  readonly #folder: string;
  readonly #now: () => Date;

  constructor(folder: string, now: () => Date = () => new Date()) {
    this.#folder = folder;
    this.#now = now;
  }

  #path(company: CompanyId): string {
    return join(this.#folder, company, `${this.#now().toISOString().slice(0, 10)}.json`);
  }

  today(company: CompanyId): Day {
    let text: string;
    try {
      text = readFileSync(this.#path(company), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { dollars: 0, runs: 0 };
      throw error;
    }
    // A damaged file throws: treating it as "nothing spent" would switch the limit off.
    return Day.parse(JSON.parse(text));
  }

  add(company: CompanyId, dollars: number): void {
    const day = this.today(company);
    const path = this.#path(company);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ dollars: day.dollars + dollars, runs: day.runs + 1 }));
  }
}
