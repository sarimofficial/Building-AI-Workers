import { describe, expect, it } from "vitest";
import { differences, formatPlan, makePlan } from "../../cli/apply-plan.ts";
import { readFiles, type Lock, type Wanted } from "../../cli/files.ts";
import { AgentConfig, EnvironmentConfig, hashOf, type Resource } from "../../src/resources.ts";

const HOST = "https://host.example";
const emptyLock = (): Lock => ({ about: "", host: HOST, resources: {} });
const files = () => structuredClone(readFiles(false));

// The live side after an apply of these files.
async function applied(wanted: Wanted[]) {
  const lock = emptyLock();
  const live: Resource[] = [];
  for (const [i, { key, kind, config }] of wanted.entries()) {
    const one = { kind, id: `${kind}_${i}`, name: config.name, version: 1, hash: await hashOf(config) };
    lock.resources[key] = one;
    live.push({ ...one, at: "2026-12-23T00:00:00Z" });
  }
  const configs = new Map(live.map((one, i) => [one.id, structuredClone(wanted[i]!.config)]));
  return { lock, live, config: async (one: Resource) => configs.get(one.id) };
}
const change = (wanted: Wanted[], edit: (agent: AgentConfig) => void) => {
  edit(wanted.find((one) => one.key === "agent")!.config as AgentConfig);
  return wanted;
};

describe("the plan", () => {
  it("creates everything the first time, and has nothing to do right after", async () => {
    const wanted = files();
    const first = await makePlan(wanted, emptyLock(), [], async () => undefined);
    expect(first.refusals).toEqual([]);
    expect(first.changes.map((one) => one.action)).toEqual(["create", "create", "create"]);
    const { lock, live, config } = await applied(wanted);
    const second = await makePlan(files(), lock, live, config);
    expect(second.changes.map((one) => one.action)).toEqual(["unchanged", "unchanged", "unchanged"]);
    expect(formatPlan(second, HOST)).toContain("Nothing to change");
  });

  it("shows each value that changes, before and after, and nothing that doesn't", async () => {
    const { lock, live, config } = await applied(files());
    const wanted = change(files(), (agent) => {
      agent.policies.session.budget_usd = 0.01;
      agent.policies.tools.record_verdicts = { policy: "allow" };
      agent.system += "\nOne more line.";
    });
    const plan = await makePlan(wanted, lock, live, config);
    const text = formatPlan(plan, HOST);
    expect(plan.changes.find((one) => one.key === "agent")!.lines.sort()).toEqual(["+ system | One more line.", "~ policies.session.budget_usd: 0.0075 -> 0.01", "~ policies.tools.record_verdicts.policy: ask -> allow"]);
    expect(text).toContain("1 of 3 would change");
    expect(text).not.toContain("turns");
  });

  it("has an id that a yes can be held to: any other change makes another plan", async () => {
    const { lock, live, config } = await applied(files());
    const idOf = async (budget: number) => (await makePlan(change(files(), (agent) => void (agent.policies.session.budget_usd = budget)), lock, live, config)).id;
    expect(await idOf(0.01)).toBe(await idOf(0.01));
    expect(await idOf(0.01)).not.toBe(await idOf(0.02));
    // The same files over a newer live version are another plan too.
    const before = await idOf(0.01);
    lock.resources.agent!.version = live.find((one) => one.id === lock.resources.agent!.id)!.version = 2;
    expect(await idOf(0.01)).not.toBe(before);
  });

  it("refuses a live agent that somebody changed, added or removed outside the files", async () => {
    const wanted = files();
    const start = await applied(wanted);
    const refusals = async (edit: (live: Resource[]) => void) => {
      const live = structuredClone(start.live);
      edit(live);
      return (await makePlan(files(), start.lock, live, start.config)).refusals;
    };
    const agentAt = wanted.findIndex((one) => one.key === "agent");
    expect(await refusals(() => {})).toEqual([]);
    expect(await refusals((live) => void (live[agentAt]!.version = 2))).toEqual([expect.stringContaining("changed it outside the files")]);
    expect(await refusals((live) => void (live[agentAt]!.hash = "0".repeat(64)))).toEqual([expect.stringContaining("changed it outside the files")]);
    expect(await refusals((live) => void live.splice(agentAt, 1))).toEqual([expect.stringContaining("not live any more")]);
    expect(await refusals((live) => void live.push({ ...live[agentAt]!, id: "agent_by_hand", name: "lsiw-step-05-by-hand" }))).toEqual([expect.stringContaining("not in the lock file")]);
  });

  it("deletes nothing when a file goes away", async () => {
    const { lock, live, config } = await applied(files());
    const plan = await makePlan(files().filter((one) => one.key !== "door-test"), lock, live, config);
    expect(plan.refusals).toEqual([expect.stringContaining("deletes nothing")]);
  });
});

describe("the reviewed files", () => {
  const agent = () => files().find((one) => one.key === "agent")!.config as AgentConfig;

  it("say what my design call says", () => {
    const { policies } = agent();
    expect(policies.tools).toEqual({
      get_invoice: { policy: "allow", only: "this_session" },
      get_purchase_order: { policy: "allow", only: "this_session" },
      get_goods_receipt: { policy: "allow", only: "this_session" },
      list_open_invoices: { policy: "deny" },
      record_verdicts: { policy: "ask" },
      propose_ready_to_pay: { policy: "ask" },
    });
    expect(policies.session).toMatchObject({ budget_usd: 0.0075, answer_within_hours: 24 });
  });

  it("can't let a proposal through without a person, or name a tool without a policy", () => {
    const tries: [(one: AgentConfig) => void, string][] = [
      [(one) => void (one.policies.tools.propose_ready_to_pay = { policy: "allow" }), "never runs without a person"],
      [(one) => void delete one.policies.tools.get_invoice, "doesn't say allow, ask or deny for get_invoice"],
      [(one) => void (one.policies.tools.pay_now = { policy: "ask" }), "has no such tool"],
      [(one) => void (one.tools[0]!.runs_on = "host"), "runs on ap_connector"],
    ];
    expect(AgentConfig.safeParse(agent()).success).toBe(true);
    for (const [edit, message] of tries) {
      const one = agent();
      edit(one);
      expect(AgentConfig.safeParse(one).error?.message).toContain(message);
    }
  });

  it("run the door test in the real worker's own environment, with one host and no wildcard", () => {
    const environments = files().filter((one) => one.kind === "environment");
    expect(environments).toHaveLength(1);
    const { networking } = environments[0]!.config as EnvironmentConfig;
    expect(networking.allowed_hosts).toEqual([new URL(agent().mcp_servers[0]!.url).host]);
    for (const hosts of [["*.workers.dev"], ["*"], [], ["a.example", "b.example"], ["a.example/path"]]) expect(EnvironmentConfig.safeParse({ name: "lsiw-step-05-x", networking: { type: "limited", allowed_hosts: hosts } }).success).toBe(false);
  });

  it("are the same on this computer, apart from the connector's address", () => {
    const local = structuredClone(readFiles(true));
    const online = files();
    for (const [i, one] of online.entries()) {
      const lines = differences(one.config, local[i]!.config);
      expect(lines.every((line) => line.includes("localhost:8787"))).toBe(true);
      expect(lines).toHaveLength(1);
    }
  });
});
