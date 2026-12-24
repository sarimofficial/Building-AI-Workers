import { z } from "zod";
import { triageJsonSchema } from "../../shared/triage-result.ts";
import type { HostTool } from "./resources.ts";

// The tools that run in the host itself. The connector describes its own four.

export const ProposalInput = z.strictObject({ invoice_number: z.string().max(64).describe("The invoice number exactly as your task gives it") });
export const PageInput = z.strictObject({ url: z.url().max(500).describe("The full address, starting with https://") });

const jsonSchemaOf = (input: z.ZodType) => {
  const { $schema: _, ...parameters } = z.toJSONSchema(input);
  return parameters;
};
const PARAMETERS: Record<HostTool, () => Record<string, unknown>> = { submit_triage: triageJsonSchema, propose_ready_to_pay: () => jsonSchemaOf(ProposalInput), fetch_page: () => jsonSchemaOf(PageInput) };
const DESCRIPTIONS: Record<HostTool, string> = {
  submit_triage:
    "Hands in your result. Give all the invoices you have checked in one call, after you have looked up their orders and receipts. " +
    "The program looks up every line you cite, and hands the result back to you when one is not in the records. A person sees the list before it counts. It pays nothing and changes no company record.",
  propose_ready_to_pay:
    "Proposes that one invoice can be paid. Only for an invoice you have handed in as a match. A person sees the proposal and says yes or no. It pays nothing. " +
    "If the answer is no, leave that invoice and go on.",
  fetch_page: "Fetches one web page and returns the start of its text.",
};

export function hostTool(name: HostTool): { name: string; description: string; parameters: Record<string, unknown> } {
  return { name, description: DESCRIPTIONS[name], parameters: PARAMETERS[name]() };
}
