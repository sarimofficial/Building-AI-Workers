import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { AllowanceUsed, saysAllowanceUsed } from "./allowance.ts";
import { type Account, askModel } from "./workers-ai.ts";

// Code scores what can be right or wrong. Whether a message is clear is the only thing left for a model to judge, and it is
// another model than the worker's: one that marks its own work is too kind to it.
export const JUDGE = { model: "@cf/google/gemma-4-26b-a4b-it", neuronsPerMillionIn: 9091, neuronsPerMillionOut: 27273, thinking: false } as const;
export const RUBRIC = join(import.meta.dirname, "../judge/rubric.md");

export interface Message {
  caseId: string;
  invoice: string;
  decision: string;
  message: string;
}
export const Judged = z.object({ explanation: z.string().min(1), verdict: z.enum(["clear", "unclear", "unknown"]) });
export type Judged = z.infer<typeof Judged>;

const Reply = z.object({
  result: z.object({
    choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }) })).min(1),
    usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }),
  }),
});

/** An answer that isn't in the agreed form counts as "unknown", and never as clear. */
export function readVerdict(content: string): Judged {
  try {
    const read = Judged.safeParse(JSON.parse(content.replace(/^```(json)?|```$/g, "")));
    if (read.success) return read.data;
  } catch {
    // Falls through.
  }
  return { explanation: "The judge gave no answer in the agreed form.", verdict: "unknown" };
}

export async function judge(to: Account, { invoice, decision, message }: Message, ask: typeof askModel = askModel): Promise<Judged & { neurons: number }> {
  const input = {
    messages: [
      { role: "system", content: readFileSync(RUBRIC, "utf8") },
      { role: "user", content: `Bill: ${invoice}\nPile: ${decision}\nMessage: ${JSON.stringify(message)}` },
    ],
    response_format: { type: "json_schema", json_schema: { name: "verdict", schema: z.toJSONSchema(Judged) } },
    temperature: 0,
    // With thinking on, it used up 1,500 tokens on some messages and never came to an answer.
    chat_template_kwargs: { enable_thinking: JUDGE.thinking },
    max_completion_tokens: 400,
  };
  for (let attempt = 1; ; attempt++) {
    const response = await ask(to, JUDGE.model, input);
    const text = await response.text();
    if (response.ok) {
      const { result } = Reply.parse(JSON.parse(text));
      const { prompt_tokens: tokensIn, completion_tokens: tokensOut } = result.usage;
      return { ...readVerdict(result.choices[0]!.message.content ?? ""), neurons: (tokensIn * JUDGE.neuronsPerMillionIn + tokensOut * JUDGE.neuronsPerMillionOut) / 1e6 };
    }
    if (saysAllowanceUsed(text)) throw new AllowanceUsed();
    if (attempt === 3 || (response.status < 500 && response.status !== 429)) throw new Error(`The judge gave no answer: ${response.status} ${text.slice(0, 300)}`);
    await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
  }
}
