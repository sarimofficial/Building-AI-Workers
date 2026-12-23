import type { ChatCompletionFunctionTool } from "openai/resources/chat/completions";
import { z } from "zod";
import { CONNECTOR_TOOLS, isConnectorTool, type Connector, type ToolDefinition } from "./connector.ts";
import { Verdict, type VerdictBook } from "./verdicts.ts";

// The model has five tools. Four are the connector's: it says what they do and what they take, and it checks every input.
// None takes a company: the connector reads that from the worker's token. The fifth writes down verdicts, here in the program.
const RECORD = "record_verdicts";
const OneVerdict = z.strictObject({
  invoice_number: z.string().max(64).describe("The invoice number exactly as your task gives it"),
  verdict: Verdict,
  reason: z.string().max(200).describe("Short, with the figures, for example: billed 105, ordered at 100"),
});
// A list, because the model tends to make one call per reply, and every reply sends the whole conversation again.
const VerdictsInput = z.strictObject({
  verdicts: z.array(OneVerdict).min(1).max(50).describe("One entry for each invoice you have checked"),
});

const RECORD_DESCRIPTION =
  "Writes down your verdicts. Give all the invoices you have checked in one call, after you have looked up their orders and receipts. " +
  "It pays nothing and changes no company record.";

// What one run may use: its company's connector, for as long as the run has time, and its own book of verdicts.
export interface RunState {
  connector: Connector;
  verdicts: VerdictBook;
  remainingMs: () => number;
}

// What the model sees: a name, a description and a JSON Schema for each tool.
export function toolDefinitions(connectorTools: ToolDefinition[]): ChatCompletionFunctionTool[] {
  const { $schema: _, ...parameters } = z.toJSONSchema(VerdictsInput);
  return [
    ...connectorTools.map((tool): ChatCompletionFunctionTool => ({ type: "function", function: tool })),
    { type: "function", function: { name: RECORD, description: RECORD_DESCRIPTION, strict: true, parameters } },
  ];
}

export interface ToolOutcome {
  isError: boolean;
  content: string;
  // Safe to put in a trace: record numbers and verdicts, never an invoice's own text.
  name: string;
  inputSummary: string;
  ranOn: "connector" | "worker";
}

const failed = (message: string) => ({ isError: true, content: JSON.stringify({ is_error: true, error: message }) });

// Runs one tool. A failure becomes an answer the model can read and recover from, never a crash.
// Only a connector that gives no answer at all throws, a ConnectorError, because then the run has to stop.
export async function runTool(state: RunState, name: string, rawArguments: string): Promise<ToolOutcome> {
  if (name === RECORD) return { name, ranOn: "worker", ...recordVerdicts(state.verdicts, rawArguments) };
  if (!isConnectorTool(name)) {
    return { name: "unknown_tool", ranOn: "worker", inputSummary: "not valid input", ...failed(`There is no tool called ${name}. Use one of: ${[...CONNECTOR_TOOLS, RECORD].join(", ")}.`) };
  }
  const input = readArguments(rawArguments);
  if (!input) return { name, ranOn: "worker", inputSummary: "not valid input", ...failed("The arguments must be one JSON object.") };
  const answer = await state.connector.call(name, input, state.remainingMs);
  return { name, ranOn: "connector", inputSummary: recordNumbers(input), ...(answer.isError ? failed(answer.text) : { isError: false, content: answer.text }) };
}

function readArguments(raw: string): Record<string, unknown> | undefined {
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(raw || "{}"));
  } catch {
    return undefined;
  }
}

// The model wrote these inputs, perhaps with a supplier's words in them, so a trace shows only what looks like a record number.
const recordNumber = (text: string) => (/^[\w./-]{1,40}$/.test(text) ? text : "not a record number");

function recordNumbers(input: Record<string, unknown>): string {
  return ["invoice_number", "po_number"].flatMap((key) => (typeof input[key] === "string" ? [recordNumber(input[key])] : [])).join(", ");
}

function recordVerdicts(verdicts: VerdictBook, rawArguments: string): Pick<ToolOutcome, "isError" | "content" | "inputSummary"> {
  let input: z.infer<typeof VerdictsInput>;
  try {
    input = VerdictsInput.parse(JSON.parse(rawArguments));
  } catch (error) {
    return { inputSummary: "not valid input", ...failed(error instanceof z.ZodError ? z.prettifyError(error) : "The arguments must be one JSON object.") };
  }
  const refused: string[] = [];
  for (const { invoice_number, verdict, reason } of input.verdicts) {
    try {
      verdicts.record(invoice_number, verdict, reason);
    } catch (error) {
      refused.push(error instanceof Error ? error.message : String(error));
    }
  }
  const inputSummary = input.verdicts.map((one) => `${recordNumber(one.invoice_number)}: ${one.verdict}`).join(", ");
  // The good entries stay written down, so the model needs to send only the others again.
  const recorded = input.verdicts.length - refused.length;
  if (refused.length > 0) return { inputSummary, ...failed(`Recorded ${recorded} of ${input.verdicts.length}. ${refused.join(" ")}`) };
  return { inputSummary, isError: false, content: JSON.stringify({ recorded, still_to_do: verdicts.stillToDo }) };
}
