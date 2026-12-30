import assert from "node:assert/strict";
import test from "node:test";
import { createToolScheduler, writeKeysFor } from "../src/scheduler.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("parallel calls run up to the limit, rest queue FIFO", async () => {
  const s = createToolScheduler(4);
  let peak = 0;
  const order: number[] = [];
  const jobs = Array.from({ length: 8 }, (_, i) =>
    s.schedule([], async () => {
      peak = Math.max(peak, s.active());
      await sleep(30);
      order.push(i);
      return i;
    }));
  const results = await Promise.all(jobs);
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(peak, 4);
  assert.equal(s.active(), 0);
  assert.equal(s.queued(), 0);
});

test("same write path serializes, different paths parallel", async () => {
  const s = createToolScheduler(4);
  const events: string[] = [];
  const job = (name: string, key: string, ms: number) =>
    s.schedule([key], async () => {
      events.push(`${name}:start`);
      await sleep(ms);
      events.push(`${name}:end`);
    });
  await Promise.all([job("a1", "/tmp/a", 40), job("a2", "/tmp/a", 1), job("b", "/tmp/b", 1)]);
  assert.ok(events.indexOf("a1:end") < events.indexOf("a2:start"), events.join(","));
  assert.ok(events.indexOf("b:end") < events.indexOf("a1:end"), events.join(","));
});

test("writeKeysFor maps write tools only", () => {
  assert.deepEqual(writeKeysFor("write_file", { path: "/x" }), ["/x"]);
  assert.deepEqual(writeKeysFor("move_file", { source: "/a", destination: "/b" }), ["/a", "/b"]);
  assert.deepEqual(writeKeysFor("read_file", { path: "/x" }), []);
  assert.deepEqual(writeKeysFor("execute_command", { command: "ls" }), []);
});
