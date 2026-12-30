import { z } from "zod";

// What the reviewed files may say. The scripts on my computer and the host check with the same schemas, so a rail
// can't be switched off by leaving the script out and calling the host directly.

const Name = z.string().regex(/^lsiw-step-10-[a-z0-9-]{1,40}$/, "Every name starts with lsiw-step-10-");
export const CONNECTOR_TOOLS = ["list_open_invoices", "get_invoice", "get_purchase_order", "get_goods_receipt"] as const;
export const HOST_TOOLS = ["submit_triage", "propose_ready_to_pay", "fetch_page", "add_open_questions"] as const;
export type ConnectorTool = (typeof CONNECTOR_TOOLS)[number];
export type HostTool = (typeof HOST_TOOLS)[number];
// Only a month-end job has it.
export const isJobTool = (name: string): boolean => name === "add_open_questions";
export const isConnectorTool = (name: string): name is ConnectorTool => (CONNECTOR_TOOLS as readonly string[]).includes(name);

const ToolPolicy = z.discriminatedUnion("policy", [
  z.strictObject({ policy: z.literal("allow"), only: z.literal("this_session").optional() }),
  z.strictObject({ policy: z.literal("ask") }),
  z.strictObject({ policy: z.literal("deny") }),
]);
export type ToolPolicy = z.infer<typeof ToolPolicy>;

const McpServer = z.strictObject({ name: z.string().min(1).max(40), type: z.literal("url"), url: z.url() });

export const AgentFile = z.strictObject({
  name: Name,
  description: z.string().min(1).max(300),
  model: z.literal("@cf/zai-org/glm-4.7-flash", "prices.ts has a price only for this model, and without a price there is no budget"),
  task: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("open_invoices") }),
    z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(1000) }),
  ]),
  // A rail: my connector is the only one.
  mcp_servers: z.array(McpServer).length(1),
  tools: z.array(z.strictObject({ name: z.enum([...CONNECTOR_TOOLS, ...HOST_TOOLS]), runs_on: z.string() })).min(1),
  system: z.string().min(1).max(20_000),
  // Comes after `system` in a month-end job. An ordinary run never gets it.
  month_end_system: z.string().min(1).max(5_000).optional(),
});

// The three ways to keep a long conversation. everything: nothing is taken out. editing: old results of the read tools go.
// progress_file: the same, and a group that is started again begins with the progress file and not with the conversation.
export const WAYS = ["everything", "editing", "progress_file"] as const;
export type Way = (typeof WAYS)[number];

export const PoliciesFile = z.strictObject({
  agent: Name,
  tools: z.record(z.string(), ToolPolicy),
  session: z.strictObject({
    // A rail: there is no session without a budget.
    budget_usd: z.number().positive().max(0.05),
    turns: z.number().int().min(1).max(50),
    active_minutes: z.number().positive().max(30),
    answer_within_hours: z.number().positive().max(72),
    invoices: z.number().int().min(1).max(50),
    company_daily_usd: z.number().positive().max(1),
  }),
  // A month-end job: a session for each group. What isn't here is as in `session`.
  month_end: z
    .strictObject({
      way: z.enum(WAYS),
      budget_usd: z.number().positive().max(0.05),
      // All sessions of one job together, also after a restart.
      job_budget_usd: z.number().positive().max(2),
      turns: z.number().int().min(1).max(50),
      active_minutes: z.number().positive().max(30),
      invoices: z.number().int().min(1).max(50),
      clearing: z.strictObject({ after_tokens: z.number().int().min(1000).max(100_000), keep_reads: z.number().int().min(0).max(500) }),
      go_on_within_hours: z.number().positive().max(72),
      keep_conversation_days: z.number().positive().max(30),
    })
    .optional(),
});

const HostName = z.string().regex(/^[a-z0-9.-]+(:\d+)?$/, "Write a host like this: my-connector.example.com. No wildcard, no path.");
export const EnvironmentConfig = z.strictObject({
  name: Name,
  networking: z.strictObject({
    type: z.literal("limited"),
    // A rail: one host, my connector's.
    allowed_hosts: z.array(HostName).length(1, "The allow list holds exactly one host"),
  }),
});
export type EnvironmentConfig = z.infer<typeof EnvironmentConfig>;

// The agent and its policies are one resource, as in Managed Agents: a session can't get the one without the other.
export const AgentConfig = z.strictObject({ ...AgentFile.shape, policies: PoliciesFile.omit({ agent: true }) }).superRefine((agent, context) => {
  const problem = (message: string) => context.addIssue({ code: "custom", message });
  const names = agent.tools.map((tool) => tool.name);
  if (new Set(names).size !== names.length) problem("A tool is named twice");
  for (const { name, runs_on } of agent.tools) {
    const right = isConnectorTool(name) ? agent.mcp_servers[0]?.name : "host";
    if (runs_on !== right) problem(`${name} runs on ${right}, not on ${runs_on}`);
    if (!Object.hasOwn(agent.policies.tools, name)) problem(`policies.yaml doesn't say allow, ask or deny for ${name}`);
  }
  for (const name of Object.keys(agent.policies.tools)) if (!(names as string[]).includes(name)) problem(`policies.yaml names ${name}, and agent.yaml has no such tool`);
  if ((agent.policies.month_end === undefined) !== (agent.month_end_system === undefined)) problem("A month-end job needs both its limits in policies.yaml and its instructions");
  // The rail of this step: money never moves a step closer without a person.
  if (agent.policies.tools.propose_ready_to_pay?.policy === "allow") problem("propose_ready_to_pay never runs without a person: set it to ask or deny");
  for (const [name, policy] of Object.entries(agent.policies.tools)) {
    if (policy.policy === "allow" && policy.only && !["get_invoice", "get_purchase_order", "get_goods_receipt"].includes(name)) problem(`${name} can't be held to this session's bills`);
  }
});
export type AgentConfig = z.infer<typeof AgentConfig>;

export const KINDS = { agent: AgentConfig, environment: EnvironmentConfig } as const;
export type Kind = keyof typeof KINDS;

// One version of one resource. A version never changes: a change makes the next one.
export const Resource = z.object({ kind: z.enum(["agent", "environment"]), id: z.string(), name: z.string(), version: z.number().int(), hash: z.string(), at: z.string() });
export type Resource = z.infer<typeof Resource>;

export const policyOf = (agent: AgentConfig, tool: string): ToolPolicy =>
  agent.tools.some(({ name }) => name === tool) && Object.hasOwn(agent.policies.tools, tool) ? agent.policies.tools[tool]! : { policy: "deny" };

// The connector's MCP address, and from it who signs its tokens.
export function connectorOf(agent: AgentConfig): { url: URL; host: string; issuer: string; audience: string } {
  const url = new URL(agent.mcp_servers[0]!.url);
  return { url, host: url.host, issuer: `${url.origin}/api/auth`, audience: url.href };
}

// The same text for the same content, whatever order the keys are in.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
export async function hashOf(config: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(config)));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
