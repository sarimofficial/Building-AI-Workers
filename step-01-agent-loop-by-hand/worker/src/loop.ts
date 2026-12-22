import type {
  ChatCompletionMessage,
  ChatCompletionMessageParam,
  ChatCompletionFunctionTool,
} from "openai/resources/chat/completions";
import type { ToolOutcome } from "./tools.ts";

export interface ModelReply {
  requestId: string;
  message: ChatCompletionMessage;
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
}

// Everything the loop needs from a model. The tests pass a fake one, so they call no API.
export type CallModel = (messages: ChatCompletionMessageParam[], tools: ChatCompletionFunctionTool[]) => Promise<ModelReply>;

export interface Turn {
  number: number;
  requestId: string;
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  toolCalls: { id: string; name: string; arguments: string; isError: boolean }[];
}

export interface LoopResult {
  finished: boolean;
  // Why the loop ended, in words a person can read.
  stopReason: string;
  answer: string;
  messages: ChatCompletionMessageParam[];
  turns: Turn[];
}

export interface LoopOptions {
  callModel: CallModel;
  tools: ChatCompletionFunctionTool[];
  runTool: (name: string, rawArguments: string) => ToolOutcome;
  system: string;
  task: string;
  maxTurns: number;
  onTurn?: (turn: Turn) => void;
}

export async function runLoop(options: LoopOptions): Promise<LoopResult> {
  // The API remembers nothing between calls. This array is the whole conversation, and this program owns it.
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: options.system },
    { role: "user", content: options.task },
  ];
  const turns: Turn[] = [];
  const end = (finished: boolean, stopReason: string, answer = ""): LoopResult => ({ finished, stopReason, answer, messages, turns });

  for (let number = 1; number <= options.maxTurns; number++) {
    // 1. Call the model with the whole conversation. It gets a copy, so nothing outside can change ours.
    const reply = await options.callModel([...messages], options.tools);

    // 2. Keep its reply, unchanged.
    messages.push(reply.message);

    const calls = reply.message.tool_calls ?? [];
    const turn: Turn = {
      number,
      requestId: reply.requestId,
      finishReason: reply.finishReason,
      inputTokens: reply.inputTokens,
      outputTokens: reply.outputTokens,
      toolCalls: [],
    };
    turns.push(turn);

    // 3. Check why it stopped. Only "tool_calls" goes round again; every other reason ends the loop.
    if (reply.finishReason !== "tool_calls" || calls.length === 0) {
      options.onTurn?.(turn);
      if (reply.finishReason === "stop" && calls.length === 0) return end(true, "the model finished", reply.message.content ?? "");
      if (reply.finishReason === "length") return end(false, "the reply was cut off at the token limit");
      if (reply.finishReason === "content_filter") return end(false, "the model refused or its answer was filtered");
      return end(false, `unexpected stop: ${reply.finishReason} with ${calls.length} tool calls`);
    }

    for (const call of calls) {
      // 4. Run the tool. This program runs it, not the model.
      const name = call.type === "function" ? call.function.name : call.custom.name;
      const rawArguments = call.type === "function" ? call.function.arguments : call.custom.input;
      const outcome = options.runTool(name, rawArguments);
      turn.toolCalls.push({ id: call.id, name, arguments: rawArguments, isError: outcome.isError });

      // 5. Return exactly one result per call, matched by the call's id.
      messages.push({ role: "tool", tool_call_id: call.id, content: outcome.content });
    }
    options.onTurn?.(turn);
  }
  return end(false, `stopped after ${options.maxTurns} turns`);
}
