import { parseArgs } from "node:util";
import { MAX_TURNS, MODEL } from "./config.ts";
import { COMPANIES, CompanyId, loadCompany, type ReadFile } from "./data.ts";
import { runLoop, type CallModel, type LoopResult, type Turn } from "./loop.ts";
import { workersAi } from "./model.ts";
import { SYSTEM_PROMPT } from "./prompt.ts";
import { runTool, TOOL_DEFINITIONS } from "./tools.ts";

export const VERDICTS = ["match", "mismatch", "needs a person"] as const;
export type Verdict = (typeof VERDICTS)[number];
export interface TriageLine {
  invoiceNumber: string;
  verdict: Verdict;
  reason: string;
}

const NO_CLEAR_VERDICT = "the model gave no single clear verdict";

// Reads the model's answer. An invoice without one clear verdict goes to a person: the worker never guesses.
export function readVerdicts(answer: string, invoiceNumbers: string[]): TriageLine[] {
  const rows = answer.split("\n").map((line) => line.split("|").map((part) => part.trim().replace(/^[*`]+|[*`]+$/g, "")));
  return invoiceNumbers.map((invoiceNumber) => {
    const found = rows.map((row) => (row[0] === "" ? row.slice(1) : row)).filter((row) => row[0] === invoiceNumber);
    const verdict = VERDICTS.find((v) => v === found[0]?.[1]?.toLowerCase());
    if (found.length !== 1 || !verdict) {
      return { invoiceNumber, verdict: "needs a person", reason: NO_CLEAR_VERDICT };
    }
    return { invoiceNumber, verdict, reason: found[0]?.slice(2).filter(Boolean).join(" | ") ?? "" };
  });
}

export async function triage(
  company: CompanyId,
  callModel: CallModel,
  options: { read?: ReadFile; onTurn?: (turn: Turn) => void } = {},
): Promise<{ loop: LoopResult; lines: TriageLine[] }> {
  const data = loadCompany(company, options.read);
  const loop = await runLoop({
    callModel,
    tools: TOOL_DEFINITIONS,
    runTool: (name, rawArguments) => runTool(data, name, rawArguments),
    system: SYSTEM_PROMPT,
    task: "Check all of this company's open supplier invoices.",
    maxTurns: MAX_TURNS,
    ...(options.onTurn && { onTurn: options.onTurn }),
  });
  return { loop, lines: loop.finished ? readVerdicts(loop.answer, data.invoices.map((i) => i.invoiceNumber)) : [] };
}

function printTurn(turn: Turn): void {
  console.log(`turn ${turn.number}  request ${turn.requestId}  stopped: ${turn.finishReason}  tokens ${turn.inputTokens} in, ${turn.outputTokens} out`);
  for (const call of turn.toolCalls) console.log(`    ${call.isError ? "ERROR " : ""}${call.name} ${call.arguments}`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { company: { type: "string" } } });
  const company = CompanyId.safeParse(values.company);
  if (!company.success) throw new Error(`Say which company: npm run triage -- --company ${COMPANIES.join(" or ")}`);
  const { CLOUDFLARE_ACCOUNT_ID: accountId, WORKERS_AI_API_TOKEN: token } = process.env;
  if (!accountId || !token) throw new Error("CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be in the .env file at the repo root.");

  console.log(`Company: ${company.data}\nModel: ${MODEL}\n`);
  const { loop, lines } = await triage(company.data, workersAi(accountId, token), { onTurn: printTurn });
  const total = (key: "inputTokens" | "outputTokens") => loop.turns.reduce((sum, turn) => sum + turn[key], 0);
  console.log(`\nThe loop ended: ${loop.stopReason}. ${loop.turns.length} turns, ${total("inputTokens")} tokens in, ${total("outputTokens")} out.\n`);
  if (!loop.finished) throw new Error("There is no triage, because the run did not finish.");
  const width = Math.max(...lines.map((line) => line.invoiceNumber.length));
  for (const line of lines) console.log(`${line.invoiceNumber.padEnd(width)}  ${line.verdict.padEnd(14)}  ${line.reason}`);
  // Show the raw answer when part of it could not be read, so a person can see what the model wrote.
  if (lines.some((line) => line.reason === NO_CLEAR_VERDICT)) console.log(`\nThe model's answer, as it was:\n${loop.answer}`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
