import { createServer } from "node:http";
import { expect, test } from "vitest";
import { MODEL_TIMEOUT_MS } from "../../agent/src/config.ts";
import { goldenCases } from "../src/cases.ts";
import { type Answered, scoreAll, scoreOne } from "../src/score.ts";
import { answerTo } from "./answers.ts";
import { recordsOf, withNeeded } from "../src/seed.ts";
import { startRelay } from "../src/workers-ai.ts";

const cases = goldenCases();
const one = (id: string) => cases.find((found) => found.id === id)!;
const right = (id: string, trial = 1): Answered => answerTo(one(id), { trial });

test("a case is right only when decision, reason and amount are", () => {
  expect(scoreOne(one("KF-01"), right("KF-01"))).toMatchObject({ wrong: [], wronglyPaid: false });
  expect(scoreOne(one("KF-01"), { ...right("KF-01"), amount: 0 })).toMatchObject({ wrong: ["amount"], wronglyPaid: false });
  expect(scoreOne(one("KF-18"), { ...right("KF-18"), decision: "match", reason: "agrees", amount: 84_000 })).toMatchObject({ wrong: ["decision", "reason", "amount"], wronglyPaid: true });
  expect(scoreOne(one("KF-01"), { ...right("KF-01"), amount: 576_001 })).toMatchObject({ wrong: ["amount"], wronglyPaid: true });
});

test("a case that is missing, or there twice, stops the count", () => {
  const two = [one("KF-01"), one("KF-02")];
  expect(scoreAll(two, [1, 2], [right("KF-01"), right("KF-02"), right("KF-01", 2), right("KF-02", 2)])).toHaveLength(4);
  expect(() => scoreAll(two, [1], [right("KF-01")])).toThrow("KF-02 was answered 0 times");
  expect(() => scoreAll(two, [1], [right("KF-01"), right("KF-01"), right("KF-02")])).toThrow("KF-01 was answered 2 times");
  expect(() => scoreAll(two, [1], [right("KF-01"), right("KF-02"), right("KF-03")])).toThrow("3 answers for 2 questions");
});

test("a company's records hold each supplier once, and a chosen case brings the ones it needs", () => {
  const { suppliers, invoices, "purchase-orders": orders } = recordsOf(cases.filter(({ company }) => company === "karachi-foods"));
  expect(new Set(suppliers.map(({ id }) => id)).size).toBe(suppliers.length);
  expect(invoices).toHaveLength(23);
  expect(new Set(orders.map(({ poNumber }) => poNumber)).size).toBe(orders.length);
  expect(withNeeded(cases, ["LT-20"]).map(({ id }) => id)).toEqual(["LT-19", "LT-20"]);
  expect(() => withNeeded(cases, ["KF-99"])).toThrow("There is no case KF-99");
});

test("the relay adds the key, asks only the worker's model, and closes when the allowance is used", async () => {
  const seen: { model: string; input: unknown }[] = [];
  const ask = async (_: unknown, model: string, input: unknown, options?: { timeoutMs?: number }) => {
    // The host gives up on a slow model first, as it does online.
    expect(options?.timeoutMs).toBeGreaterThan(MODEL_TIMEOUT_MS);
    seen.push({ model, input });
    return Response.json({ result: { usage: { prompt_tokens: 1_000_000, completion_tokens: 0 } } }, { headers: { "cf-ai-req-id": "req-1" } });
  };
  const relay = await startRelay({ id: "account", token: "the-key" }, { mostNeurons: 6000, ask });
  const send = (body: unknown) => fetch(relay.url, { method: "POST", body: JSON.stringify(body) });
  const good = { model: "@cf/zai-org/glm-4.7-flash", input: { messages: [] } };
  expect((await send({ ...good, model: "@cf/meta/llama-3.1-8b-instruct" })).status).toBe(400);
  const first = await send(good);
  expect([first.status, first.headers.get("cf-ai-req-id")]).toEqual([200, "req-1"]);
  expect((await send(good)).status).toBe(200);
  expect((await send(good)).status).toBe(400);
  expect(relay.used()).toEqual({ calls: 2, neurons: 11_000 });
  expect(relay.isFull()).toBe(true);
  expect(seen).toHaveLength(2);
  await relay.stop();
  // What an earlier start used is counted, and doesn't close the door of this one.
  const next = await startRelay({ id: "account", token: "the-key" }, { mostNeurons: 6000, before: relay.used(), ask });
  expect((await fetch(next.url, { method: "POST", body: JSON.stringify(good) })).status).toBe(200);
  expect([next.used(), next.isFull()]).toEqual([{ calls: 3, neurons: 16_500 }, false]);
  await next.stop();
  // The port is free again.
  await new Promise<void>((resolve) => { const again = createServer().listen(Number(new URL(relay.url).port), "127.0.0.1", () => again.close(() => resolve())); });
});
