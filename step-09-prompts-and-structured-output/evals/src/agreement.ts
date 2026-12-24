import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { JUDGE, Judged, RUBRIC } from "./judge.ts";

// The judge is only worth something when it agrees with the learner. The learner marks some messages first, without seeing
// what the judge says. `npm run judge` then lets the judge mark the same ones. The rubric was improved with the marks of
// round 1, so only the marks of round 2 were new to it.
const Mark = z.strictObject({ round: z.union([z.literal(1), z.literal(2)]), caseId: z.string(), invoice: z.string(), decision: z.string(), message: z.string(), mine: z.enum(["clear", "unclear"]) });
export type Mark = z.infer<typeof Mark>;
export const MARKS = join(import.meta.dirname, "../judge/marks.json");
export const AGREEMENT = join(import.meta.dirname, "../judge/agreement.json");
export const readMarks = (): Mark[] => (existsSync(MARKS) ? z.array(Mark).parse(JSON.parse(readFileSync(MARKS, "utf8"))) : []);

const Agreement = z.strictObject({ judge: z.string(), at: z.string(), neurons: z.number(), marks: z.array(Mark.extend({ judge: Judged.shape.verdict, why: z.string() })) });
export type Agreement = z.infer<typeof Agreement>;

/** Which judge it was: the model, the rubric and the messages it was checked on. Another one has to be checked again. */
export const judgeVersion = () => createHash("sha256").update(JSON.stringify([JUDGE, readFileSync(RUBRIC, "utf8").replaceAll("\r\n", "\n"), readMarks()])).digest("hex").slice(0, 12);

/** The saved check of this judge, or undefined when it has not been checked. */
export function readAgreement(): Agreement | undefined {
  if (!existsSync(AGREEMENT)) return undefined;
  const saved = Agreement.parse(JSON.parse(readFileSync(AGREEMENT, "utf8")));
  return saved.judge === judgeVersion() ? saved : undefined;
}

export function countAgreement({ marks }: Pick<Agreement, "marks">) {
  const same = (mine: Mark["mine"]) => {
    const own = marks.filter((mark) => mark.mine === mine);
    return { agreed: own.filter((mark) => mark.judge === mine).length, of: own.length };
  };
  const [clear, unclear] = [same("clear"), same("unclear")];
  // "unknown" agrees with nobody. The two kinds are shown apart: a judge that says "clear" to everything agrees often too.
  return { clear, unclear, agreed: clear.agreed + unclear.agreed, of: marks.length, share: marks.length > 0 ? (clear.agreed + unclear.agreed) / marks.length : 0 };
}
