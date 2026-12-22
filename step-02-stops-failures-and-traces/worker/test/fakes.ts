import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatCompletionMessage, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { CompanyData } from "../src/data.ts";
import { ModelCallError, type FailureKind } from "../src/errors.ts";
import { RETRY, RUN_LIMITS, type RunLimits } from "../src/limits.ts";
import type { CallModel, ModelReply, ModelRequest } from "../src/loop.ts";
import { runBatch } from "../src/run.ts";
import { SpendLedger } from "../src/spend.ts";

export type Call = [id: string, name: string, args: unknown];

export function reply(finishReason: string, content: string | null, calls: Call[] = [], tokens = { input: 1000, output: 100 }): ModelReply {
  const message: ChatCompletionMessage = { role: "assistant", content, refusal: null };
  if (calls.length > 0) {
    message.tool_calls = calls.map(([id, name, args]) => ({ id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }));
  }
  return { requestId: `req-${finishReason}`, message, finishReason, inputTokens: tokens.input, outputTokens: tokens.output, cachedTokens: 0 };
}

export const fails = (kind: FailureKind) => new ModelCallError(kind, `pretend ${kind}`, `req-${kind}`);
export const verdict = (invoice: string, value = "match", reason = "agrees"): Call => [`v-${invoice}`, "record_verdicts", { verdicts: [{ invoice_number: invoice, verdict: value, reason }] }];

// A pretend model: it gives these replies in order, throws the errors, and records what it was sent. No API is called.
export function fakeModel(...script: (ModelReply | Error | (() => ModelReply))[]) {
  const sent: ModelRequest[] = [];
  const callModel: CallModel = async (request) => {
    sent.push(request);
    const next = script[sent.length - 1];
    if (!next) throw new Error("The loop called the model more often than the test expected.");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  };
  return { callModel, sent };
}

// A clock that only moves when a test moves it, or when the code sleeps.
export function fakeClock() {
  let time = 0;
  const waits: number[] = [];
  return {
    now: () => time,
    pass: (milliseconds: number) => void (time += milliseconds),
    sleep: async (milliseconds: number) => {
      waits.push(milliseconds);
      time += milliseconds;
    },
    waits,
  };
}

export function run(data: CompanyData, callModel: CallModel, options: { limits?: Partial<RunLimits>; clock?: ReturnType<typeof fakeClock> } = {}) {
  const clock = options.clock ?? fakeClock();
  return runBatch({
    data,
    invoices: data.invoices,
    trigger: "a test",
    batch: "1 of 1",
    limits: { ...RUN_LIMITS, ...options.limits },
    retry: RETRY,
    callModel,
    now: clock.now,
    sleep: clock.sleep,
  });
}

export const newLedger = (now?: () => Date) => new SpendLedger(mkdtempSync(join(tmpdir(), "lsiw-spend-")), now);
export const toolMessages = (messages: ChatCompletionMessageParam[] | undefined) => (messages ?? []).filter((m) => m.role === "tool");
