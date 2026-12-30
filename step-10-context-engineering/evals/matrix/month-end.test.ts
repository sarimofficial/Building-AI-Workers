import { afterAll, beforeAll, expect, it } from "vitest";
import { Browser, startWorld, thisMonthsJob, type World } from "../../portal/matrix/world.ts";
import { longGolden, monthEnd } from "../src/long.ts";
import { pretendModel } from "../src/pretend-model.ts";
import { recordsOf } from "../src/seed.ts";
import { type Followed, followRun, hasRead } from "../src/worker.ts";
import { type Relay, startRelay } from "../src/workers-ai.ts";

// All 600 bills of a month-end through the real connector, host and portal, with a program in the model's place. When 300
// are decided the host is killed in the middle of a group, with a session at work. A colleague goes on. In the end every
// bill must have exactly one decision, one accepted result and at most one proposal.

// LSIW_SHORT=1 does the same with the 60 golden ones and stops after 30: a look at whether this test works, and no proof for 600.
const cases = process.env.LSIW_SHORT ? longGolden() : monthEnd().cases;
const KILL_AFTER = cases.length / 2;
// The learner's limits are for 60 bills. These are the highest that the policies' form takes, only for this test.
const JOB_USD = 2;
const JOB = thisMonthsJob();
const DAY_USD = 1;

interface Bill {
  invoice: string;
  group: number;
  state: string;
  verdict: string | null;
  session_id: string | null;
}
interface Job {
  state: string;
  next_group: number | null;
  spent_usd: number;
  sessions: { session_id: string; person: string; group: number; start: string }[];
  bills: Bill[];
}

let relay: Relay;
let world: World;
beforeAll(async () => {
  relay = await startRelay({ id: "nobody", token: "none" }, { mostNeurons: Number.POSITIVE_INFINITY, ask: pretendModel(cases) });
  const clerk = (name: string, email: string) => ({ name, email: `${email}@karachi-foods.example`, company: "karachi-foods", role: "member" });
  world = await startWorld([{ slug: "karachi-foods", name: "Karachi Foods" }], [clerk("Asma Clerk", "asma"), clerk("Babar Clerk", "babar")], {
    budget: "policies",
    records: () => recordsOf(cases),
    agentEnv: { LSIW_AI_RELAY: relay.url },
    policies: ({ session, month_end: job }) => {
      session.company_daily_usd = DAY_USD;
      Object.assign(job!, { way: "progress_file", job_budget_usd: JOB_USD, budget_usd: 0.05 });
    },
  });
});
afterAll(async () => {
  await world?.stop();
  await relay?.stop();
});

const say = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
const twice = (list: readonly string[]) => [...Map.groupBy(list, (one) => one)].filter(([, own]) => own.length > 1).map(([one]) => one);
const isDecided = ({ state }: Bill) => state !== "open" && state !== "handed_in";

it(`decides each of the ${cases.length} bills once, although the host is killed after ${KILL_AFTER} and a colleague goes on`, async () => {
  const [asma, babar] = (await Promise.all(world.seats.map((seat) => new Browser(seat).signIn()))) as [Browser, Browser];
  const vaultOf = async ({ seat }: Browser) => (await world.records<{ vault_id: string }>(`SELECT vault_id FROM public.vaults WHERE user_id = '${seat.personId}'`))[0]!.vault_id;
  let vault: string | undefined;
  const jobNow = async () => (await world.host(`vaults/${(vault ??= await vaultOf(asma))}/jobs/${JOB}`)).body as Job;
  const all: Followed[] = [];
  const follow = async (browser: Browser, started: Awaited<ReturnType<Browser["startJob"]>>) => {
    const one = await followRun(world, browser, started, "allow").catch((error: unknown) => {
      // After an hour of work the reason must not be lost with the servers.
      console.error([...world.fell(), world.lastWords()].join("\n"));
      throw error;
    });
    all.push(one);
    say(`group ${one.view.job!.group} of ${one.view.batches}: ${one.view.stop_reason!.type}, began with: ${one.view.job!.start}`);
    return one;
  };

  let clerk = asma;
  let atKill: Bill[] | undefined;
  for (let start = 1; ; start++) {
    // 40 groups, and room for sessions that end because the conversation is full.
    expect(start, "it starts again and again").toBeLessThan(90);
    const isTime = !atKill && start > 1 && (await jobNow()).bills.filter(isDecided).length >= KILL_AFTER;
    if (isTime) {
      const held = relay.holdNext(hasRead);
      const old = await asma.startJob(JOB);
      await held.reached;
      const comeBack = await world.killAgent();
      // The model's answer reaches nobody. The host wakes up, and its old session asks again.
      held.release();
      const again = relay.holdNext(hasRead);
      await comeBack();
      const before = await jobNow();
      atKill = before.bills.filter(isDecided);
      say(`killed with ${atKill.length} bills decided, in group ${before.next_group}`);
      expect(before.state).toBe("running");
      await again.reached;
      clerk = babar;
      const next = await babar.startJob(JOB);
      await expect.poll(async () => (await jobNow()).sessions.some(({ person }) => person === babar.seat.personId), { timeout: 120_000, interval: 1000 }).toBe(true);
      // Only now the old session gets its answer. It works on, and the desk must take nothing more from it.
      again.release("answer");
      const [{ view: replaced }] = await Promise.all([follow(asma, old), follow(babar, next)]);
      expect(replaced.stop_reason?.type).toBe("taken_over");
    } else await follow(clerk, await clerk.startJob(JOB));
    if ((await jobNow()).state === "done") break;
  }

  const job = await jobNow();
  say(`done in ${job.sessions.length} sessions, for $${job.spent_usd.toFixed(3)} at list prices`);
  expect(atKill!.length).toBeGreaterThanOrEqual(KILL_AFTER);
  // One decision each: one row, and nothing left that waits for anybody.
  expect(job.bills).toHaveLength(cases.length);
  expect(job.bills.map(({ invoice }) => invoice).toSorted()).toEqual(cases.map(({ invoice }) => invoice.invoiceNumber).toSorted());
  expect(job.bills.filter(({ state, verdict }) => !(state === "proposed" || state === "person" || (state === "yes" && verdict !== "match")))).toEqual([]);
  // What was decided before the host fell is what is written there now.
  const rowOf = new Map(job.bills.map((bill) => [bill.invoice, bill]));
  expect(atKill!.map(({ invoice }) => rowOf.get(invoice))).toEqual(atKill);

  // One accepted result each, for every bill that the program didn't settle alone. The last one is written a moment later.
  const judged = job.bills.filter(({ group }) => group > 0).map(({ invoice }) => invoice);
  const accepted = async () => (await world.records<{ invoice: string }>("SELECT entry ->> 'invoice_number' AS invoice FROM public.runs, jsonb_array_elements(result -> 'invoices') entry")).map(({ invoice }) => invoice);
  await expect.poll(async () => (await accepted()).length, { timeout: 120_000, interval: 2000 }).toBeGreaterThanOrEqual(judged.length);
  expect(twice(await accepted())).toEqual([]);
  expect((await accepted()).toSorted()).toEqual(judged.toSorted());

  // At most one proposal each, and none for a bill with a mistake in it.
  const proposed = all.flatMap(({ view }) => view.proposals.filter(({ outcome, why }) => outcome === "approved" && !why.includes("earlier session")).map(({ invoice }) => invoice));
  expect(twice(proposed)).toEqual([]);
  expect(proposed.toSorted()).toEqual(job.bills.filter(({ state }) => state === "proposed").map(({ invoice }) => invoice).toSorted());
  const decisionOf = new Map(cases.map(({ invoice, expect: { decision } }) => [invoice.invoiceNumber, decision]));
  expect(proposed.filter((invoice) => decisionOf.get(invoice) !== "match")).toEqual([]);

  // Both names stay, and the colleague began with the progress file and no conversation.
  expect(new Set(job.sessions.map(({ person }) => person))).toEqual(new Set([asma, babar].map(({ seat }) => seat.personId)));
  expect(job.sessions.find(({ person }) => person === babar.seat.personId)!.start).toBe("progress");
});
