import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SessionView } from "../../agent/src/events.ts";
import type { TriageEntry } from "../../shared/triage-result.ts";
import { ServerFell, type World } from "../../portal/matrix/world.ts";
import { AllowanceUsed, LimitReached, WorkerChanged } from "../src/allowance.ts";
import { type Case, goldenCases } from "../src/cases.ts";
import { keyOf, mostNeurons, type Plan, runPass } from "../src/passes.ts";
import type { askModel } from "../src/workers-ai.ts";

// A pass costs a sixth of a day's free allowance or more. So what is finished must outlive a crash, a day without any
// allowance left, and a program that was stopped. No server, no database and no model here: this world is a pretend one.

const cases = goldenCases().filter(({ id }) => ["KF-01", "KF-02", "KF-03", "LT-01"].includes(id));
const numbers = (company: string) => cases.filter((one) => one.company === company).map(({ invoice }) => invoice.invoiceNumber);
const one: Plan = { name: "all-1", cases, trials: [1], isolation: false };

// Each company's bills are in groups of one. `started` are the groups that a clerk pressed the button for.
let started: string[] = [];
let worlds = 0;
// What happens to a group when it is started, once for each entry.
let trouble: Record<string, ("the server falls" | "the allowance ends" | "the connector is away" | "a file is saved" | "nobody looks" | "a look fails" | "nobody is there")[]> = {};
// The lists that a group handed in, the last one last. Without an entry: one that is right.
let handedIn: Record<string, { decision: "match" | "mismatch"; problems: string[] }[]> = {};
// Which version the worker's files are.
let onDisk = "v1";

vi.mock("../../portal/matrix/world.ts", async (original) => {
  const real = await original<typeof import("../../portal/matrix/world.ts")>();
  const runs = new Map<string, { company: string; batch: number; stop: SessionView["stop_reason"]; isLookedAt: boolean; failedLooks: number }>();
  let fell: string[] = [];
  let relay = "";
  class Browser {
    readonly seat: World["seats"][number];
    constructor(seat: World["seats"][number]) {
      this.seat = seat;
    }
    signIn = async () => this;
    start = async ({ batch }: { batch: string }) => {
      const id = crypto.randomUUID();
      const { company } = this.seat;
      const group = `${company} ${batch}`;
      started.push(group);
      // Every session asks the model once, also one that never gets to its end.
      await fetch(relay, { method: "POST", body: JSON.stringify({ model: "@cf/zai-org/glm-4.7-flash", input: {} }) });
      const now = trouble[group]?.shift();
      if (now === "the server falls") fell.push("the connector, with 3221226505");
      if (now === "a file is saved") onDisk = "v2";
      const stop = now === "the allowance ends" ? { type: "failed" as const, message: 'HTTP 429 {"errors":[{"message":"you have used up your daily free allocation of 10,000 neurons","code":4006}]}' } : now === "the connector is away" ? { type: "connector_down" as const, message: "no answer" } : { type: "end_turn" as const };
      runs.set(`sess_${id.replaceAll("-", "")}`, { company, batch: Number(batch), stop, isLookedAt: now !== "nobody looks", failedLooks: now === "a look fails" ? 1 : now === "nobody is there" ? 99 : 0 });
      return { url: new URL(`http://localhost:8789/runs/${id}`) };
    };
  }
  const startWorld = async (companies: { slug: string }[], people: { name: string; company: string }[], { agentEnv }: { agentEnv: { LSIW_AI_RELAY: string } }) => {
    worlds++;
    fell = [];
    relay = agentEnv.LSIW_AI_RELAY;
    return {
      seats: people.map((person) => ({ ...person, companyId: person.company, personId: "p", password: "" })),
      fell: () => fell,
      lastWords: () => "",
      stop: async () => undefined,
      host: async (path: string) => {
        const [, id, events] = path.split("/");
        const now = runs.get(id!)!;
        if (now.failedLooks-- > 0) throw new TypeError("fetch failed");
        const { company, batch, stop, isLookedAt } = now;
        const wrongAtLast = handedIn[`${company} ${batch}`]?.at(-1)?.problems ?? [];
        const checked = { seq: 1, at: "", type: "host.outer_check", round: 1, result: !isLookedAt ? "none" : wrongAtLast.length > 0 ? "failed" : "passed" };
        if (events) return { status: 200, body: { events: [checked, { seq: 2, at: "", type: "session.usage", turns: 4, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, list_cost_usd: 0.001, budget_usd: 1, active_seconds: 9 }] } };
        const bill = { invoice: numbers(company)[batch - 1]!, reason: "it agrees", code: "agrees", also: [], question: null, warning: null };
        const lists = (handedIn[`${company} ${batch}`] ?? [{ decision: "match" as const, problems: [] }]).map(({ decision, problems }) => {
          const rest = { invoice_number: bill.invoice, compared: { order_lines: [], receipt_lines: [] }, amounts: { billed: 1, to_pay: 1 }, message_to_clerk: "it agrees" };
          const entry: TriageEntry = decision === "match" ? { decision, reason: "agrees", ...rest } : { decision, reason: "price_differs", other_reasons: [], ...rest };
          return { result: { invoices: [entry] }, problems };
        });
        const { result, problems } = lists.at(-1)!;
        const [entry] = result.invoices;
        const listed = [{ ...bill, worker_says: entry!.decision, worker_reason: entry!.reason, list_will_say: "match", held_back: false, problems }];
        const went_back = lists.slice(0, -1).map((list) => ({ result: list.result, problems: [{ invoice: bill.invoice, problems: list.problems }] }));
        const work = { open: [{ invoice: bill.invoice, batch }], settled: [], listed, result, went_back };
        return { status: 200, body: { id, company, person: "p", status: "terminated", stop_reason: stop, batch, batches: numbers(company).length, records_read_at: null, questions: [], work, outer_checks: 1, bills: [{ ...bill, verdict: "match", held_back: false }], warning: null, proposals: [], answer: "Done" } };
      },
      companies,
    };
  };
  return { ...real, Browser, startWorld };
});

const said: string[] = [];
let folder = "";
// What one call costs, in neurons.
let price = 1;
const ask: typeof askModel = async () => Response.json({ result: { usage: { prompt_tokens: (price * 1_000_000) / 5500, completion_tokens: 0 } } });
const run = (change: { fresh?: boolean; one?: Plan } = {}) => runPass(change.one ?? one, { instructions: "Check the bills.", versionOf: () => onDisk, fresh: false, to: () => ({ id: "", token: "" }), say: (line) => void said.push(line), folder, ask, ...change });
const files = () => readdirSync(folder).toSorted();
const unfinished = `unfinished-${keyOf(one, "v1")}.json`;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "step-09-passes-"));
  [started, worlds, trouble, handedIn, onDisk, price] = [[], 0, {}, {}, "v1", 1];
  said.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true });
});

test("one look that fails ends nothing, and five in a row do", async () => {
  // The clerk waits 3 seconds between two looks. Nobody has to wait for that here.
  const wait = setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((work: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => wait(work, ms === 3000 ? 1 : ms, ...args)) as typeof setTimeout);
  trouble = { "karachi-foods 1": ["a look fails"] };
  expect((await run()).broken).toEqual([]);
  expect(worlds).toBe(1);
  trouble = { "karachi-foods 1": ["nobody is there"] };
  await expect(run({ fresh: true })).rejects.toThrow("fetch failed");
});

test("a pass is saved when it is complete, and isn't run again", async () => {
  const pass = await run();
  expect(started.toSorted()).toEqual(["karachi-foods 1", "karachi-foods 2", "karachi-foods 3", "lahore-traders 1"]);
  expect([pass.scores.length, pass.sessions.length, pass.broken, pass.modelCalls]).toEqual([4, 4, [], 4]);
  expect(files()).toEqual(["all-1.json"]);
  expect((await run()).startedAt).toBe(pass.startedAt);
  // The same cases on another version of the worker are another matter.
  expect(started).toHaveLength(4);
  onDisk = "v2";
  await run();
  expect(started).toHaveLength(8);
});

test("a pass says which worker it was, and keeps every list that the worker handed in", async () => {
  handedIn = { "karachi-foods 2": [{ decision: "match", problems: ["the records don't agree"] }, { decision: "mismatch", problems: [] }] };
  const pass = await run();
  expect([pass.version, pass.instructions]).toEqual(["v1", expect.stringMatching(/^[0-9a-f]{12}$/)]);
  const { answered } = pass.scores.find((score) => score.answered.caseId === "KF-02")!;
  expect([answered.first, answered.last]).toEqual([{ said: "match", reason: "agrees", problems: 1 }, { said: "mismatch", reason: "price_differs", problems: 0 }]);
  const { lists } = pass.sessions.find((session) => session.company === "karachi-foods" && session.batch === 2)!;
  expect(lists.map(({ invoices, problems }) => [invoices[0]!.decision, problems.length])).toEqual([["match", 1], ["mismatch", 0]]);
  // One list that was right at once is first and last.
  const once = pass.scores.find((score) => score.answered.caseId === "KF-01")!.answered;
  expect(once.first).toEqual(once.last);
});

test("a pass knows which sessions ended without an accepted result, and runs one again that nobody looked at", async () => {
  handedIn = { "karachi-foods 2": [{ decision: "match", problems: ["the records don't agree"] }] };
  trouble = { "lahore-traders 1": ["nobody looks"] };
  const pass = await run();
  expect(pass.sessions.map(({ company, batch, accepted }) => `${company} ${batch} ${accepted}`)).toEqual(["karachi-foods 1 true", "karachi-foods 2 false", "karachi-foods 3 true", "lahore-traders 1 true"]);
  expect(pass.broken).toEqual(["lahore-traders, run 1, group 1: the portal didn't look at the worker's list in time"]);
  expect(started.filter((group) => group === "lahore-traders 1")).toHaveLength(2);
});

test("a file of the worker that changes meanwhile ends the pass, and nothing of the new one is filed under the old", async () => {
  trouble = { "karachi-foods 2": ["a file is saved"] };
  await expect(run()).rejects.toThrow(WorkerChanged);
  const old = started.length;
  // The changed worker starts from the beginning.
  await run();
  expect(started.slice(old).toSorted()).toEqual(["karachi-foods 1", "karachi-foods 2", "karachi-foods 3", "lahore-traders 1"]);
  // With the old files back, what had ended before the change still counts, and only that.
  onDisk = "v1";
  rmSync(join(folder, "all-1.json"));
  const before = started.length;
  const pass = await run();
  expect(started.slice(before)).toContain("karachi-foods 2");
  expect(started.slice(before)).not.toContain("karachi-foods 1");
  expect(pass.broken).toContain("karachi-foods, run 1, group 2: a file of the worker was changed");
});

test("a pass may cost what its sessions may spend and some more, and then it stops with what it has", async () => {
  const most = mostNeurons(cases, [1]);
  // Two companies, one group each, and policies.yaml has the money of a session.
  expect(most).toBe(Math.ceil((2 * 1.5 * Number(/budget_usd: ([\d.]+)/.exec(readFileSync(join(import.meta.dirname, "../../agent/policies.yaml"), "utf8"))![1]) * 1000) / 0.011));
  expect(mostNeurons(cases, [2, 3, 4])).toBeGreaterThan(2.9 * most);
  price = most;
  trouble = { "karachi-foods 2": ["the connector is away"] };
  await expect(run()).rejects.toThrow(LimitReached);
  expect(files()).toEqual([unfinished]);
  price = 1;
  expect((await run()).scores).toHaveLength(4);
});

test("a server that ends by itself costs only the sessions that were running", async () => {
  trouble = { "karachi-foods 3": ["the server falls"] };
  const pass = await run();
  expect(worlds).toBe(2);
  expect(started.filter((group) => group === "karachi-foods 1")).toHaveLength(1);
  expect(started.filter((group) => group === "karachi-foods 3")).toHaveLength(2);
  expect(pass.scores).toHaveLength(4);
  expect(pass.broken).toContain("karachi-foods, run 1, group 3: a server ended by itself");
  // What the broken session used is used, and it is counted.
  expect(pass.modelCalls).toBe(started.length);
  expect(files()).toEqual(["all-1.json"]);
});

test("when servers keep falling it gives up, and the next run does only the rest", async () => {
  trouble = { "karachi-foods 2": ["the server falls", "the server falls", "the server falls"] };
  await expect(run()).rejects.toThrow(ServerFell);
  expect([worlds, files()]).toEqual([3, [unfinished]]);
  const before = started.length;
  const pass = await run();
  expect(said).toContainEqual(expect.stringMatching(/^all-1: goes on where it stopped\. Sessions that are done: [123]\.$/));
  expect(started.slice(before)).not.toContain("karachi-foods 1");
  expect(started.slice(before)).toContain("karachi-foods 2");
  expect([pass.scores.length, pass.broken.filter((why) => why.includes("group 2")).length, files()]).toEqual([4, 3, ["all-1.json"]]);
});

test("without any allowance left it stops at once, and goes on the next day", async () => {
  trouble = { "karachi-foods 2": ["the allowance ends"], "lahore-traders 1": ["the connector is away"] };
  await expect(run()).rejects.toThrow(AllowanceUsed);
  expect([worlds, files()]).toEqual([1, [unfinished]]);
  const pass = await run();
  expect(started.filter((group) => group === "karachi-foods 1")).toHaveLength(1);
  expect(pass.broken).toContain("karachi-foods, run 1, group 2: the free allowance of that day was used up");
  expect(pass.scores).toHaveLength(4);
});

test("a fresh run that stopped is newer than a complete one from before", async () => {
  const old = await run();
  await new Promise((resolve) => setTimeout(resolve, 5));
  trouble = { "karachi-foods 2": ["the allowance ends"] };
  await expect(run({ fresh: true })).rejects.toThrow(AllowanceUsed);
  const pass = await run();
  expect(pass.startedAt > old.startedAt).toBe(true);
  expect(started.filter((group) => group === "karachi-foods 1")).toHaveLength(2);
});

test("what one pass left behind is not taken for another", async () => {
  trouble = { "karachi-foods 2": ["the allowance ends"] };
  await expect(run()).rejects.toThrow(AllowanceUsed);
  const before = started.length;
  const more: Case[] = cases.slice(0, 3);
  await run({ one: { ...one, name: "high-risk-2", cases: more, trials: [2] } });
  expect(started.slice(before).toSorted()).toEqual(["karachi-foods 1", "karachi-foods 2", "karachi-foods 3"]);
});
