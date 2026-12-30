import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { PRICES } from "../../agent/src/prices.ts";
import { keyOfRequest, savedReplies } from "../src/replies.ts";
import { startRelay } from "../src/workers-ai.ts";

// A long run that broke off must not pay again for what the model has answered. And one way must never get another's replies.

let folder = "";
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), "lsiw-replies-"))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const input = (company: string, more = "") => ({ messages: [{ role: "user", content: `Read it first.\n\nCompany: ${company}. Bills: 60. Groups: 4.${more}` }] });
/** A door with a model that counts its calls behind it. */
async function door(file: string, { status = 200, isWhole = true } = {}) {
  const asked: unknown[] = [];
  const relay = await startRelay({ id: "", token: "" }, {
    mostNeurons: 1000,
    replies: savedReplies(join(folder, file)),
    ask: async (_, __, what) => {
      asked.push(what);
      return Response.json({ result: { choices: [{ ...(isWhole && { finish_reason: "stop" }), message: { content: `reply ${asked.length} of ${file}` } }], usage: { prompt_tokens: 1000, completion_tokens: 0 } } }, { status });
    },
  });
  const ask = async (what: unknown) => {
    const response = await fetch(relay.url, { method: "POST", body: JSON.stringify({ model: PRICES.model, input: what }) });
    return { status: response.status, text: await response.text() };
  };
  return { relay, ask, asked };
}

test("the second start gets the same replies and pays nothing, also in a world where the company has another ID", async () => {
  const first = await door("a.jsonl");
  const reply = await first.ask(input("org1"));
  await first.relay.stop();
  const second = await door("a.jsonl");
  expect(await second.ask(input("org2"))).toEqual(reply);
  expect(second.asked).toEqual([]);
  expect([second.relay.used().neurons, second.relay.used().calls, second.relay.replayed()]).toEqual([0, 0, 1]);
  // Anything else that is different is a new question.
  await second.ask(input("org2", " One more."));
  expect(second.asked).toHaveLength(1);
  expect(second.relay.used().neurons).toBe(5.5);
  await second.relay.stop();
});

test("another way has a file of its own, a refusal or half a reply is not kept, and a line that was cut off is asked again", async () => {
  const a = await door("a.jsonl");
  await a.ask(input("org1"));
  await a.relay.stop();
  const b = await door("b.jsonl", { status: 429 });
  expect((await b.ask(input("org1"))).status).toBe(429);
  await b.relay.stop();
  // Nor one that the host can't read. It counts, because the model has worked.
  const broken = await door("b.jsonl", { isWhole: false });
  await broken.ask(input("org1"));
  await broken.ask(input("org1"));
  expect([broken.asked.length, broken.relay.used().neurons]).toEqual([2, 11]);
  await broken.relay.stop();
  appendFileSync(join(folder, "b.jsonl"), '\n{"key":"abc","bo');
  const again = await door("b.jsonl");
  await again.ask(input("org1"));
  expect(again.asked).toHaveLength(1);
  await again.relay.stop();
  const last = await door("b.jsonl");
  expect((await last.ask(input("org1"))).text).toContain("of b.jsonl");
  expect(last.asked).toEqual([]);
  await last.relay.stop();
});

test("a saved reply is found again in another month, although the job has another name then", () => {
  const file = (month: string, bills = 60) => ({ messages: [{ role: "user", content: `progress/${month}.md\n# Progress of ${month}\nCompany: org1. Bills: ${bills}.` }] });
  expect(keyOfRequest(file("month-end-2026-12"))).toBe(keyOfRequest(file("month-end-2027-01")));
  expect(keyOfRequest(file("month-end-2026-12"))).not.toBe(keyOfRequest(file("month-end-2026-12", 59)));
});

test("a request can be held, and then it is refused without the model seeing it, or answered late", async () => {
  const { relay, ask, asked } = await door("a.jsonl");
  const held = relay.holdNext((what) => JSON.stringify(what).includes("group 3"));
  expect((await ask(input("org1"))).status).toBe(200);
  const waiting = ask(input("org1", " group 3"));
  await held.reached;
  // The session that takes over asks meanwhile, and gets its answer.
  expect((await ask(input("org1", " group 3"))).status).toBe(200);
  held.release();
  expect((await waiting).status).toBe(400);
  expect(asked).toHaveLength(2);
  // Or it gets its answer, only late.
  const late = relay.holdNext(() => true);
  const patient = ask(input("org1", " group 4"));
  await late.reached;
  expect(asked).toHaveLength(2);
  late.release("answer");
  expect((await patient).status).toBe(200);
  expect(asked).toHaveLength(3);
  await relay.stop();
});
