import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CONNECTOR_TOOLS, isConnectorTool, type Connector, type ToolDefinition } from "./connector.ts";
import { ProposalInput, PROPOSE, PROPOSE_DESCRIPTION, type ProposalDesk } from "./proposals.ts";
import { Verdict, type VerdictBook } from "./verdicts.ts";

// The model has six tools. Four are the connector's: it says what they do and what they take, and it checks every input.
// None takes a company: the connector reads that from the worker's token. The other two run here in the program: one writes
// down verdicts, and one proposes a payment, which needs permission every time.
const RECORD = "record_verdicts";
const TOOLS: readonly string[] = [...CONNECTOR_TOOLS, RECORD, PROPOSE];

const OneVerdict = z.strictObject({
  invoice_number: z.string().max(64).describe("The invoice number exactly as your task gives it"),
  verdict: Verdict,
  note: z.string().max(200).optional().describe("Only for a needs a person that has an order and a receipt: what is wrong, in words without any number"),
});
// A list, because the model tends to make one call per reply, and every reply sends the whole conversation again.
const VerdictsInput = z.strictObject({
  verdicts: z.array(OneVerdict).min(1).max(50).describe("One entry for each invoice you have checked"),
});

const RECORD_DESCRIPTION =
  "Writes down your verdicts. Give all the invoices you have checked in one call, after you have looked up their orders and receipts. The program adds the figures. " +
  "It pays nothing and changes no company record.";

// The SDK names a tool after the server that offers it.
export const SERVER = "ap_desk";
export const onSdk = (name: string) => `mcp__${SERVER}__${name}`;
export const shortName = (sdkName: string) => TOOLS.find((name) => onSdk(name) === sdkName);

// What one run may use: its company's connector, for as long as the run has time, its own book of verdicts, and its proposals.
export interface RunState {
  connector: Connector;
  verdicts: VerdictBook;
  proposals: ProposalDesk;
  remainingMs: () => number;
}

// What the model sees of a tool: a name, a description and a JSON Schema.
export interface OfferedTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  // The SDK runs these side by side, and every other tool on its own.
  onlyReads: boolean;
  // An engine must ask whyNotAllowed before every call of such a tool.
  needsPermission: boolean;
}

export function offeredTools(connectorTools: ToolDefinition[]): OfferedTool[] {
  return [
    ...connectorTools.map((tool) => ({ ...tool, onlyReads: true, needsPermission: false })),
    { name: RECORD, description: RECORD_DESCRIPTION, parameters: jsonSchema(VerdictsInput), onlyReads: false, needsPermission: false },
    { name: PROPOSE, description: PROPOSE_DESCRIPTION, parameters: jsonSchema(ProposalInput), onlyReads: false, needsPermission: true },
  ];
}

function jsonSchema(input: z.ZodType): Record<string, unknown> {
  const { $schema: _, ...schema } = z.toJSONSchema(input);
  return schema;
}

export interface ToolOutcome {
  isError: boolean;
  content: string;
  // Safe to put in a trace: record numbers and verdicts, never an invoice's own text.
  name: string;
  inputSummary: string;
  ranOn: "connector" | "worker";
}

// The tools as an MCP server inside this program, which is how the SDK takes them. The connector's tools go through it
// too, with the names, descriptions and schemas the connector gave, so the worker's key and the rule that stops a run stay here.
export function deskServer(tools: OfferedTool[], run: (name: string, input: Record<string, unknown>, callId: string) => Promise<ToolOutcome>): McpServer {
  const desk = new McpServer({ name: SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
  desk.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map(({ name, description, parameters, onlyReads }) => ({ name, description, inputSchema: { ...parameters, type: "object" as const }, annotations: { readOnlyHint: onlyReads } })),
  }));
  desk.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const callId = params._meta?.["claudecode/toolUseId"];
    const { isError, content } = await run(params.name, params.arguments ?? {}, typeof callId === "string" ? callId : "");
    return { isError, content: [{ type: "text", text: content }] };
  });
  return desk;
}

const failed = (message: string) => ({ isError: true, content: JSON.stringify({ is_error: true, error: message }) });

// The model wrote something that can't be a tool's input at all.
export const badInput = (name: string, why: string): ToolOutcome => ({ name: TOOLS.includes(name) ? name : "unknown_tool", ranOn: "worker", inputSummary: "not valid input", ...failed(why) });

// Runs one tool. A failure becomes an answer the model can read and recover from, never a crash.
// Only a connector that gives no answer at all throws, a ConnectorError, because then the run has to stop.
export async function runTool(state: RunState, name: string, input: Record<string, unknown>): Promise<ToolOutcome> {
  if (name === RECORD) return { name, ranOn: "worker", ...recordVerdicts(state.verdicts, input) };
  if (name === PROPOSE) return propose(state.proposals, input);
  if (!isConnectorTool(name)) return badInput(name, `There is no tool called ${name}. Use one of: ${TOOLS.join(", ")}.`);
  const answer = await state.connector.call(name, input, state.remainingMs);
  return { name, ranOn: "connector", inputSummary: recordNumbers(input), ...(answer.isError ? failed(answer.text) : { isError: false, content: answer.text }) };
}

// The permission check for a tool that needs one, the same for both engines. It can wait minutes for a person.
// Returns what the model gets instead of the tool's answer, or undefined when the call may run.
export async function whyNotAllowed(state: RunState, name: string, raw: Record<string, unknown>): Promise<ToolOutcome | undefined> {
  if (name !== PROPOSE) return badInput(name, `${TOOLS.includes(name) ? name : "This tool"} may not be used here.`);
  const input = ProposalInput.safeParse(raw);
  if (!input.success) return badInput(name, z.prettifyError(input.error));
  const refusal = await state.proposals.whyNot(input.data.invoice_number);
  return refusal === undefined ? undefined : { name, ranOn: "worker", inputSummary: `${recordNumber(input.data.invoice_number)}: not allowed`, ...failed(refusal) };
}

function propose(proposals: ProposalDesk, raw: Record<string, unknown>): ToolOutcome {
  const input = ProposalInput.safeParse(raw);
  if (!input.success) return badInput(PROPOSE, z.prettifyError(input.error));
  const { invoice_number } = input.data;
  proposals.write(invoice_number);
  return { name: PROPOSE, ranOn: "worker", inputSummary: `${recordNumber(invoice_number)}: approved`, isError: false, content: JSON.stringify({ proposed: invoice_number, paid: false }) };
}

// The model wrote these inputs, perhaps with a supplier's words in them, so a trace shows only what looks like a record number.
const recordNumber = (text: string) => (/^[\w./-]{1,40}$/.test(text) ? text : "not a record number");

function recordNumbers(input: Record<string, unknown>): string {
  return ["invoice_number", "po_number"].flatMap((key) => (typeof input[key] === "string" ? [recordNumber(input[key])] : [])).join(", ");
}

function recordVerdicts(verdicts: VerdictBook, raw: Record<string, unknown>): Pick<ToolOutcome, "isError" | "content" | "inputSummary"> {
  const input = VerdictsInput.safeParse(raw);
  if (!input.success) return { inputSummary: "not valid input", ...failed(z.prettifyError(input.error)) };
  const refused: string[] = [];
  for (const { invoice_number, verdict, note } of input.data.verdicts) {
    try {
      verdicts.record(invoice_number, verdict, note);
    } catch (error) {
      refused.push(error instanceof Error ? error.message : String(error));
    }
  }
  const all = input.data.verdicts;
  const inputSummary = all.map((one) => `${recordNumber(one.invoice_number)}: ${one.verdict}`).join(", ");
  // The good entries stay written down, so the model needs to send only the others again.
  const recorded = all.length - refused.length;
  if (refused.length > 0) return { inputSummary, ...failed(`Recorded ${recorded} of ${all.length}. ${refused.join(" ")}`) };
  return { inputSummary, isError: false, content: JSON.stringify({ recorded, still_to_do: verdicts.stillToDo }) };
}
