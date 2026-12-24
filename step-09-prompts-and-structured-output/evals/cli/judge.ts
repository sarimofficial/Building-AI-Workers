import { writeFileSync } from "node:fs";
import { AGREEMENT, type Agreement, countAgreement, judgeVersion, readMarks } from "../src/agreement.ts";
import { endPlainly } from "../src/allowance.ts";
import { inTurns } from "../src/in-turns.ts";
import { judge } from "../src/judge.ts";
import { readTarget } from "../src/target.ts";
import { account } from "../src/workers-ai.ts";

// Lets the judge mark the messages that the learner has marked, and saves how often they agree.
//
//   npm run judge
endPlainly();
const marks = readMarks();
if (marks.length < 20) throw new Error(`There are ${marks.length} marks of the learner in judge/marks.json, and 20 are needed.`);
const to = account();
const judged = await inTurns(marks, 5, (mark) => judge(to, mark));
const agreement: Agreement = {
  judge: judgeVersion(),
  at: new Date().toISOString(),
  neurons: Math.round(judged.reduce((sum, { neurons }) => sum + neurons, 0)),
  marks: marks.map((mark, i) => ({ ...mark, judge: judged[i]!.verdict, why: judged[i]!.explanation })),
};
writeFileSync(AGREEMENT, `${JSON.stringify(agreement, null, 2)}\n`);
for (const one of agreement.marks) if (one.mine !== one.judge) console.log(`${one.caseId}: the learner says ${one.mine}, the judge says ${one.judge}. "${one.message}"\n   ${one.why}`);
const { clear, unclear, agreed, of, share } = countAgreement(agreement);
const needed = readTarget().judgeAgreement;
console.log(`\nThey agree on ${agreed} of ${of} (${Math.round(share * 100)} %, ${needed * 100} % are needed): ${clear.agreed} of ${clear.of} that the learner calls clear, and ${unclear.agreed} of ${unclear.of} that the learner calls unclear. ${agreement.neurons} neurons.`);
process.exitCode = share >= needed ? 0 : 1;
