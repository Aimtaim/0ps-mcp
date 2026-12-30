import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createToolScheduler } from "../src/scheduler.js";
import { observeCommand, runningCommandCount, runTool, stopRunningCommand, stopRunningCommands } from "../src/tools.js";

function gate() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

test("queued counts each blocked writer once alongside jobs waiting for capacity", async () => {
  const scheduler = createToolScheduler(1);
  const counts = () => [scheduler.active(), scheduler.queued()];
  const first = gate(), unblock = gate();
  const write = scheduler.schedule(["a", "b"], async () => {
    first.release();
    await unblock.ready;
    throw Error("failed write");
  });
  await first.ready;
  assert.deepEqual(counts(), [1, 0]);
  const nextWrite = scheduler.schedule(["a", "b", "a"], async () => counts());
  const read = scheduler.schedule([], async () => counts());
  await Promise.resolve();
  assert.deepEqual(counts(), [1, 2]);
  unblock.release();
  await assert.rejects(write, /failed write/);
  assert.deepEqual(await read, [1, 1]);
  assert.deepEqual(await nextWrite, [1, 0]);
  assert.deepEqual(counts(), [0, 0]);
});

type Snapshot = {taskId: string; status: string; endedAt: string | null};
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "0ps-activity-"));
  t.after(async () => {
    await stopRunningCommands();
    await rm(root, {recursive:true, force:true});
  });
  return (command: string, timeoutMs = 10_000) =>
    runTool("execute_command", {command, cwd:root, waitMs:0, timeoutMs}, [root]) as Promise<Snapshot>;
}

test("command completion reports only the final state and timestamp, including late registration", async t => {
  const run = await fixture(t);
  assert.equal(observeCommand("unknown", () => {}), false);
  const snapshot = await run("node -v");
  assert.equal(snapshot.status, "running");
  assert.equal(runningCommandCount(), 1);
  const calls: unknown[][] = [];
  const finished = gate();
  assert.equal(observeCommand(snapshot.taskId, () => calls.push(["old view"])), true);
  assert.equal(observeCommand(snapshot.taskId, (...args) => {
    calls.push(args);
    finished.release();
  }), true);
  await finished.ready;
  assert.equal(runningCommandCount(), 0);
  const final = await runTool("get_task_status", {taskId:snapshot.taskId}, []) as Snapshot;
  assert.equal(final.status, "done");
  const result = ["ok", Date.parse(final.endedAt!)];
  assert.deepEqual(calls, [result]);
  assert.equal(observeCommand(snapshot.taskId, (...args) => calls.push(args)), true);
  assert.deepEqual(calls, [result, result]);
  assert.doesNotThrow(() => observeCommand(snapshot.taskId, () => { throw Error("view gone"); }));
});

test("child exit, manual stop and timeout remain distinct, even with parallel commands", { timeout: 15_000 }, async t => {
  const run = await fixture(t);
  const wait = 'node -e "setTimeout(function(){}, 3000)"';
  const failed = await run('node -e "process.exit(7)"');
  const stopped = await run(wait);
  const timed = await run(wait, 1_000);
  const outcomes = [failed, stopped, timed].map(({taskId}) => new Promise<string>(resolve => {
    assert.equal(observeCommand(taskId, resolve), true);
  }));
  await stopRunningCommand(stopped.taskId);
  assert.deepEqual(await Promise.all(outcomes), ["failed", "stopped", "timeout"]);
  assert.equal(runningCommandCount(), 0);
});
