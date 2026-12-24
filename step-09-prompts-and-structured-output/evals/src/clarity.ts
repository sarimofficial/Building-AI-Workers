import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Case } from "./cases.ts";
import { inTurns } from "./in-turns.ts";
import { JUDGE, judge, type Message, RUBRIC } from "./judge.ts";
import { RESULTS } from "./passes.ts";
import type { Score } from "./score.ts";
import type { Account, askModel } from "./workers-ai.ts";

export interface Clarity {
  judged: number;
  clear: number;
  unknown: number;
  unclear: (Message & { explanation: string })[];
  neurons: number;
}

/** The messages worth judging. Every message for a match has the same form, so three of them are enough. */
export function messagesOf(cases: readonly Case[], scores: readonly Score[]): Message[] {
  const first = scores.filter(({ answered }) => answered.trial === 1).map(({ answered }): Message => ({ caseId: answered.caseId, invoice: cases.find(({ id }) => id === answered.caseId)!.invoice.invoiceNumber, decision: answered.decision, message: answered.message }));
  return [...first.filter(({ decision }) => decision !== "match"), ...first.filter(({ decision }) => decision === "match").slice(0, 3)];
}

export async function clarityOf(messages: readonly Message[], { to, fresh, name = "clarity", folder = RESULTS, ask }: { to: () => Account; fresh: boolean; name?: string; folder?: string; ask?: typeof askModel | undefined }): Promise<Clarity> {
  // The same messages under the same rubric are not judged twice.
  const file = join(folder, `${name}.json`);
  const key = createHash("sha256").update(JSON.stringify([JUDGE, readFileSync(RUBRIC, "utf8"), messages])).digest("hex");
  if (!fresh && existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as { key: string; clarity: Clarity };
    if (saved.key === key) return saved.clarity;
  }
  const judged = await inTurns(messages, 5, async (message) => ({ ...message, ...(await judge(to(), message, ask)) }));
  const clarity: Clarity = {
    judged: judged.length,
    clear: judged.filter(({ verdict }) => verdict === "clear").length,
    unknown: judged.filter(({ verdict }) => verdict === "unknown").length,
    unclear: judged.filter(({ verdict }) => verdict === "unclear").map(({ verdict: _, neurons: __, ...rest }) => rest),
    neurons: judged.reduce((sum, one) => sum + one.neurons, 0),
  };
  writeFileSync(file, `${JSON.stringify({ key, clarity }, null, 1)}\n`);
  return clarity;
}
