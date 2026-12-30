import type { Message, ModelTool } from "./model.ts";
import { isConnectorTool } from "./resources.ts";

// What a month-end job sends to the model. The job's conversation is kept whole. Only the copy that goes out is edited: old
// results of the read tools are taken out of it by a fixed rule, and no model writes a summary of anything.

export const PLACEHOLDER = "[Removed by the program. That group is finished.]";

// What the model counted for the last request, and how long that request was. The next one is measured from there.
export interface Measured {
  tokens: number;
  chars: number;
}
export const charsOf = (messages: readonly Message[], tools: readonly ModelTool[]): number => JSON.stringify(messages).length + JSON.stringify(tools).length;
/** A high guess: what was counted, and a token for every three characters that came after it. */
export function guessTokens(chars: number, measured: Measured | null): number {
  if (!measured) return Math.ceil(chars / 3);
  return chars >= measured.chars ? measured.tokens + Math.ceil((chars - measured.chars) / 3) : Math.ceil((measured.tokens * chars) / measured.chars);
}

export interface Asked {
  system: Message;
  // The groups that are done, and the group that is worked on. Nothing in the second is ever touched.
  finished: Message[];
  current: Message[];
  tools: ModelTool[];
  measured: Measured | null;
  // Null: everything stays.
  clearing: { after_tokens: number; keep_reads: number } | null;
}
export interface Outgoing {
  messages: Message[];
  chars: number;
  inputTokens: number;
  // How many results are taken out of this copy, and what it would have been without that.
  cleared: number;
  tokensBefore: number;
}

export function outgoing({ system, finished, current, tools, measured, clearing }: Asked): Outgoing {
  const whole = [system, ...finished, ...current];
  const chars = charsOf(whole, tools);
  const tokensBefore = guessTokens(chars, measured);
  const asItIs = { messages: whole, chars, inputTokens: tokensBefore, cleared: 0, tokensBefore };
  if (!clearing || tokensBefore <= clearing.after_tokens) return asItIs;

  const old = readsIn(finished);
  const kept = Math.max(0, clearing.keep_reads - readsIn(current).length);
  const gone = new Set(old.slice(0, Math.max(0, old.length - kept)));
  if (gone.size === 0) return asItIs;
  const messages = [system, ...finished.map((message, place): Message => (gone.has(place) && message.role === "tool" ? { ...message, content: PLACEHOLDER } : message)), ...current];
  const left = charsOf(messages, tools);
  return { messages, chars: left, inputTokens: guessTokens(left, measured), cleared: gone.size, tokensBefore };
}

// Where the answers of the connector's tools stand. A call and its result belong together by their place, because a model
// uses the same ids again in another reply.
function readsIn(messages: readonly Message[]): number[] {
  return messages.flatMap((message, at) =>
    message.role !== "assistant"
      ? []
      : (message.tool_calls ?? []).flatMap((call, i) => {
          const result = messages[at + 1 + i];
          return result?.role === "tool" && result.tool_call_id === call.id && isConnectorTool(call.function.name) ? [at + 1 + i] : [];
        }),
  );
}
