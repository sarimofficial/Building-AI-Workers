import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SessionView } from "../../agent/src/events.ts";
import type { World } from "../../portal/matrix/world.ts";
import { AllowanceUsed } from "../src/allowance.ts";
import { longGolden } from "../src/long.ts";
import { runLongPass, savedLong } from "../src/long-pass.ts";
import type { WayName } from "../src/long-report.ts";
import type { askModel } from "../src/workers-ai.ts";

// One way over a long job costs up to a day's free allowance. So a day without any left must cost nothing that the model has
// answered already. No server, no database and no model here: this world is a pretend one, with one bill in each group.

const cases = longGolden().filter(({ expect: { decision } }) => decision === "match").slice(0, 3);
// Which groups a clerk started, and what happens to a group, once for each entry.
let started: string[] = [];
let trouble: Record<number, SessionView["stop_reason"][]> = {};
const NO_ALLOWANCE = { type: "failed" as const, message: 'HTTP 429 {"errors":[{"message":"you have used up your daily free allocation of 10,000 neurons","code":3036}]}' };

vi.mock("../../portal/matrix/world.ts", async (original) => {
  const real = await original<typeof import("../../portal/matrix/world.ts")>();
  // `stop` is null for as long as the session's request to the model is held.
  const runs = new Map<string, { batch: number; stop: SessionView["stop_reason"]; isJob: boolean }>();
  let relay = "";
  let next = 1;
  class Browser {
    readonly seat: World["seats"][number];
    constructor(seat: World["seats"][number]) {
      this.seat = seat;
    }
    signIn = async () => this;
    #begin = async (batch: number, isJob: boolean) => {
      const id = crypto.randomUUID();
      started.push(`${isJob ? "job" : "run"} ${batch}`);
      const planned = trouble[batch]?.shift();
      // A session that somebody or something else stops never gets as far as its list here. A model that fails does so at the list.
      const read = ["get_invoice", "get_goods_receipt"].map((name) => ({ function: { name } }));
      const messages = [{ role: "user", content: `Check these open bills: group ${batch}` }, ...(planned && planned.type !== "failed" ? [] : [{ role: "assistant", tool_calls: read }, { role: "tool", content: "a bill" }])];
      const session = { batch, stop: null as SessionView["stop_reason"], isJob };
      runs.set(`sess_${id.replaceAll("-", "")}`, session);
      const isHeld = Promise.withResolvers<void>();
      const answered = fetch(relay, { method: "POST", body: JSON.stringify({ model: "@cf/zai-org/glm-4.7-flash", input: { messages } }) }).then((response) => {
        session.stop = planned ?? (response.ok ? { type: "end_turn" } : { type: "taken_over", message: "another session has gone on" });
        if (isJob && session.stop.type === "end_turn") next++;
      });
      const timer = setTimeout(isHeld.resolve, 300);
      await Promise.race([answered, isHeld.promise]);
      clearTimeout(timer);
      return { url: new URL(`http://localhost:8789/runs/${id}`) };
    };
    start = ({ batch }: { batch: string }) => this.#begin(Number(batch), false);
    startJob = () => this.#begin(next, true);
  }
  const startWorld = async (_: unknown, people: { name: string; company: string }[], { agentEnv }: { agentEnv: { LSIW_AI_RELAY: string } }) => {
    relay = agentEnv.LSIW_AI_RELAY;
    // A new world knows nothing of the job in the last one.
    next = 1;
    return {
      seats: people.map((person) => ({ ...person, companyId: person.company, personId: "p", password: "" })),
      fell: () => [],
      lastWords: () => "",
      stop: async () => undefined,
      host: async (path: string) => {
        const [, id, events] = path.split("/");
        const { batch, stop, isJob } = runs.get(id!)!;
        if (events) return { status: 200, body: { events: [{ seq: 1, at: "", type: "host.outer_check", round: 1, result: "passed" }, { seq: 2, at: "", type: "session.usage", turns: 4, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, list_cost_usd: 0.001, budget_usd: 1, active_seconds: 9 }] } };
        const bill = { invoice: cases[batch - 1]!.invoice.invoiceNumber, reason: "it agrees", code: "agrees", also: [], question: null, warning: null, verdict: "match", held_back: false };
        const job = { id: "month-end-2026-12", group: batch, holder: 1, way: "everything", start: "conversation", list_accepted_in: null, paused: stop?.type === "connector_down" };
        return { status: 200, body: { id, company: "karachi-foods", person: "p", status: stop ? "terminated" : "running", stop_reason: stop, batch, batches: cases.length, records_read_at: null, questions: [], work: null, outer_checks: 1, bills: [bill], warning: null, proposals: [], answer: "Done", ...(isJob && { job }) } };
      },
    };
  };
  return { ...real, Browser, startWorld };
});

let folder = "";
let asked = 0;
const ask: typeof askModel = async () => {
  asked++;
  return Response.json({ result: { choices: [{ finish_reason: "stop", message: { content: "Done" } }], usage: { prompt_tokens: 1000, completion_tokens: 0 } } });
};
const run = (way: WayName, more: { restart?: boolean; fresh?: boolean } = {}) => runLongPass(cases, { way, restart: false, fresh: false, instructions: "Check the bills.", to: () => ({ id: "", token: "" }), folder, say: () => undefined, ask, ...more });

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "lsiw-long-"));
  [started, trouble, asked] = [[], {}, 0];
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

test("without any allowance left it stops at once and saves no result, and the next day it pays only for the rest", async () => {
  trouble = { 2: [NO_ALLOWANCE] };
  await expect(run("A")).rejects.toThrow(AllowanceUsed);
  expect(started).toEqual(["job 1", "job 2"]);
  expect(savedLong(folder)).toEqual([]);
  expect(asked).toBe(2);
  const pass = await run("A");
  expect(started.slice(2)).toEqual(["job 1", "job 2", "job 3"]);
  expect([asked, pass.modelCalls, pass.replayed, pass.scores.length]).toEqual([3, 1, 2, 3]);
  // A way that is done is not done again, unless somebody asks for it. Then the model answers everything anew.
  expect((await run("A")).startedAt).toBe(pass.startedAt);
  expect(started).toHaveLength(5);
  expect((await run("A", { fresh: true })).modelCalls).toBe(3);
});

test("a new run of a way that was done, and that breaks off, goes on the next day and doesn't give the old result", async () => {
  const old = await run("A");
  trouble = { 2: [NO_ALLOWANCE] };
  await expect(run("A", { fresh: true })).rejects.toThrow(AllowanceUsed);
  expect(savedLong(folder)).toEqual([]);
  const pass = await run("A");
  expect([pass.modelCalls, pass.replayed]).toEqual([1, 2]);
  expect(pass.startedAt).not.toBe(old.startedAt);
  // The old one is put aside and not lost.
  expect(existsSync(join(folder, "long-A.json.before"))).toBe(true);
  expect(savedLong(folder)).toHaveLength(1);
});

test("no way gets another's replies, and a restart that was asked for is a run of its own", async () => {
  for (const way of ["today", "A", "B"] as const) expect((await run(way)).modelCalls).toBe(3);
  expect(started).toEqual(["run 1", "run 2", "run 3", ...["A", "B"].flatMap(() => ["job 1", "job 2", "job 3"])]);
  expect(await run("A", { restart: true })).toMatchObject({ modelCalls: 3, restarted: 3 });
  expect(savedLong(folder).map(({ way, isForced }) => `${way} ${isForced}`)).toEqual(["today false", "A false", "A true", "B false"]);
  expect(readdirSync(folder).filter((name) => name.endsWith(".jsonl"))).toHaveLength(4);
});

test("a job that paused goes on, and what the stopped session used is counted. One that ended for a reason outside the worker can't count", async () => {
  trouble = { 2: [{ type: "connector_down", message: "no answer" }] };
  const pass = await run("A");
  expect(started).toEqual(["job 1", "job 2", "job 2", "job 3"]);
  expect([pass.sessions.length, pass.broken.length]).toEqual([4, 1]);
  trouble = { 3: [{ type: "approval_expired", message: "nobody answered" }] };
  await expect(run("B")).rejects.toThrow("This run can't count");
  expect(existsSync(join(folder, "long-B.json"))).toBe(false);
});

test("a restart that a broken group kept from happening is tried again in the next attempt, and only until it happened", async () => {
  trouble = { 3: [{ type: "connector_down", message: "no answer" }] };
  const pass = await run("A", { restart: true });
  // The third group: one that broke off, one that was held and let go, and the one that took over.
  expect(started).toEqual(["job 1", "job 2", "job 3", "job 3", "job 3"]);
  expect(pass).toMatchObject({ restarted: 3, sessions: { length: 5 }, broken: { length: 1 } });
  expect(pass.sessions.map(({ stop }) => stop)).toEqual(["end_turn", "end_turn", "connector_down", "taken_over", "end_turn"]);
});

test("a run whose planned restart never happened is not saved as done", async () => {
  // It ends as a worker's own failure, so nobody goes on with the group, and it had read nothing.
  trouble = { 3: [{ type: "turn_limit", message: "all its turns" }] };
  await expect(run("C")).rejects.toThrow("the restart that was planned in group 3 never happened");
  expect(savedLong(folder)).toEqual([]);
  expect((await run("C")).restarted).toBe(3);
});
