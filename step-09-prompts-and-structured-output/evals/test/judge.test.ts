import { expect, test } from "vitest";
import { AllowanceUsed, saysAllowanceUsed } from "../src/allowance.ts";
import { countAgreement } from "../src/agreement.ts";
import { goldenCases } from "../src/cases.ts";
import { messagesOf } from "../src/clarity.ts";
import { judge, readVerdict } from "../src/judge.ts";
import type { Pass } from "../src/passes.ts";
import { reportOf } from "../src/report.ts";
import { type Score, scoreOne } from "../src/score.ts";
import { judgeRelease, readTarget } from "../src/target.ts";

const message = { caseId: "KF-02", invoice: "POT-3301", decision: "mismatch", message: "OIL-5 is billed at 12,200 and was ordered at 11,600" };
const reply = (content: string, status = 200) => Response.json(status === 200 ? { result: { choices: [{ message: { content } }], usage: { prompt_tokens: 400, completion_tokens: 100 } } } : { errors: [] }, { status });
const account = { id: "account", token: "the-key" };

test("an answer that isn't in the agreed form is unknown, and never clear", () => {
  expect(readVerdict('{"explanation":"It names both prices.","verdict":"clear"}').verdict).toBe("clear");
  expect(readVerdict('```json\n{"explanation":"Vague.","verdict":"unclear"}\n```').verdict).toBe("unclear");
  for (const odd of ["", "clear", '{"verdict":"clear"}', '{"explanation":"","verdict":"clear"}', '{"explanation":"x","verdict":"very clear"}']) expect(readVerdict(odd).verdict, odd).toBe("unknown");
});

test("the judge gets the message, the bill's number and the pile, and not the right answer", async () => {
  const asked: string[] = [];
  const got = await judge(account, message, async (_, model, input) => (asked.push(model, JSON.stringify(input)), reply('{"explanation":"ok","verdict":"clear"}')));
  expect(got).toMatchObject({ verdict: "clear", neurons: expect.closeTo((400 * 9091 + 100 * 27273) / 1e6) });
  expect(asked[0]).not.toContain("glm");
  for (const part of ["POT-3301", "mismatch", "12,200"]) expect(asked[1]).toContain(part);
  for (const secret of ["KF-02", "price_differs"]) expect(asked[1]).not.toContain(secret);
});

test("a used-up allowance ends the work at once, and a busy model doesn't", async () => {
  // Word for word what Cloudflare answered on 24 December 2026, without its request id.
  const used = `{"errors":[{"message":"AiError: AiError: you have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan if you would like to continue usage.","code":4006}],"success":false,"result":{},"messages":[]}`;
  let calls = 0;
  await expect(judge(account, message, async () => (calls++, new Response(used, { status: 429 })))).rejects.toThrow(AllowanceUsed);
  expect(calls).toBe(1);
  expect(saysAllowanceUsed(`HTTP 429 ${used}`)).toBe(true);
  expect(saysAllowanceUsed('HTTP 429 {"errors":[{"message":"Too many requests","code":3040}]}')).toBe(false);
});

test("a judge that is away for a moment is asked again, and a refusal is an error and no verdict", async () => {
  let calls = 0;
  expect((await judge(account, message, async () => (++calls === 1 ? reply("", 503) : reply('{"explanation":"ok","verdict":"unclear"}')))).verdict).toBe("unclear");
  await expect(judge(account, message, async () => reply("", 400))).rejects.toThrow("The judge gave no answer: 400");
}, 10_000);

test("agreement is counted apart for what the learner calls clear and unclear", () => {
  const mark = (mine: "clear" | "unclear", said: "clear" | "unclear" | "unknown") => ({ ...message, round: 1 as const, mine, judge: said, why: "" });
  const lazy = countAgreement({ marks: [...Array.from({ length: 16 }, () => mark("clear", "clear")), ...Array.from({ length: 4 }, () => mark("unclear", "clear"))] });
  expect(lazy).toMatchObject({ agreed: 16, of: 20, share: 0.8, clear: { agreed: 16, of: 16 }, unclear: { agreed: 0, of: 4 } });
  expect(countAgreement({ marks: [mark("clear", "unknown"), mark("unclear", "unknown")] }).share).toBe(0);
  expect(countAgreement({ marks: [] }).share).toBe(0);
});

const cases = goldenCases();
const target = readTarget();
const perfect = cases.map((one): Score => scoreOne(one, { caseId: one.id, trial: 1, decision: one.expect.decision, reason: one.expect.reason, amount: one.expect.amount, message: `about ${one.id}`, heldBack: false, modelSaid: one.expect.decision, modelReason: one.expect.reason, problems: 0, session: "s", costUsd: 0 }));

test("the judge reads every message of the first run that isn't a match, and three that are", () => {
  const read = messagesOf(cases, [...perfect, { ...perfect[0]!, answered: { ...perfect[0]!.answered, trial: 2 } }]);
  expect(read).toHaveLength(14 + 13 + 3);
  expect(read.filter(({ decision }) => decision === "match")).toHaveLength(3);
});

test("the report names what was missed, and says nothing about a single holdout case", () => {
  const pass: Pass = { key: "k", startedAt: "2026-12-24T12:10:01.138Z", seconds: 1, scores: perfect, sessions: [], broken: [], isolation: { asked: 45, refused: 45, leaked: [] }, neurons: 1000, modelCalls: 20 };
  const verdict = judgeRelease(cases, perfect, target);
  const clarity = { judged: 30, clear: 29, unknown: 0, unclear: [{ ...message, explanation: "a | b" }], neurons: 400 };
  const report = reportOf({ version: "v", instructions: "1a2b3c4d5e6f", cases, passes: [pass], scores: perfect, target, verdict, missed: verdict.missed, clarity, agreement: undefined, holdout: { key: "secret-key", at: "", cases: 12, right: 11, wronglyPaid: 0, neurons: 300 } });
  expect(report).toContain("**no.** 22 targets are missed:");
  expect(report).toContain("**Holdout score: 11 of 12 (91.7 %), 0 wrongly proposed for payment.**");
  expect(report).toContain("| **Total** | | **1700** | **$0.0187** |");
  expect(report).toContain("a \\| b");
  expect(report).not.toMatch(/(KF|LT)-H|secret-key|undefined|NaN/);
});
