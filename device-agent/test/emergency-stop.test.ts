import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { hasRunningChildren, runTool, stopRunningCommands } from "../src/tools.js";
import { withUnconfirmedStop } from "./unconfirmed-stop.js";

type Command = { taskId: string; status: string; endedAt: string | null };
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "0ps-stop-"));
  t.after(async () => {
    await stopRunningCommands();
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, "wait.cjs"), "setTimeout(() => {}, 30000);");
  await writeFile(join(root, "mark.cjs"), "require('node:fs').writeFileSync('marker', 'ran');");
  const run = (command: string, waitMs = 0) => runTool("execute_command",
    { command, cwd: root, waitMs }, [root]) as Promise<Command>;
  const status = (taskId: string) => runTool("get_task_status", { taskId }, [root]) as Promise<Command>;
  return { root, run, status };
}

test("owner stop waits for actual closes, retains history and returns only counts", async t => {
  const { run, status } = await fixture(t);
  const done = await run("node -v", 10000);
  assert.equal(done.status, "done");
  const tasks = await Promise.all([run("node wait.cjs"), run("node wait.cjs")]);
  assert.ok(hasRunningChildren());
  assert.deepEqual(await stopRunningCommands(), { stopped: 2, remaining: 0 });
  assert.ok(!hasRunningChildren());
  for (const task of tasks) {
    const final = await status(task.taskId);
    assert.equal(final.status, "cancelled");
    assert.ok(final.endedAt);
  }
  assert.equal((await status(done.taskId)).status, "done");
  assert.deepEqual(await stopRunningCommands(), { stopped: 0, remaining: 0 });
});

test("owner stop invalidates commands awaiting path checks and stale approvals", async t => {
  const { root, run } = await fixture(t);
  const crossing = run("node mark.cjs");
  const stop = stopRunningCommands();
  await assert.rejects(crossing, { code: "PERMISSION_DENIED" });
  assert.deepEqual(await stop, { stopped: 0, remaining: 0 });
  await assert.rejects(runTool("execute_command",
    { cwd: root, command: "node mark.cjs", changeActive: true }, [root],
    { changeActive: () => false }), { code: "PERMISSION_DENIED" });
  assert.equal(existsSync(join(root, "marker")), false);
  assert.ok(!hasRunningChildren());
});

test("owner stop fails an interrupted plan step before the next command", async t => {
  const { root } = await fixture(t);
  const env = { LOCALBRIDGE_CONFIG_DIR: root, LOCALBRIDGE_VERLAUF_PASSWORT: randomUUID() };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const steps = ["node wait.cjs", "node mark.cjs"].map(command => ({
    tool: "execute_command", args: { command, cwd: root },
  }));
  const enc = await runTool("plan_encrypt", { steps, approvalMode: "once" }, [root]) as { blob: string };
  const plan = runTool("plan_run", { blob: enc.blob, approvalMode: "once", planApproved: true },
    [root], { scopes: ["shell"], permissionMode: "folder-bypass" }) as Promise<{ status: string; currentStep: number }>;
  for (let i = 0; i < 500 && !hasRunningChildren(); i++) await delay(10);
  assert.ok(hasRunningChildren());
  assert.deepEqual(await stopRunningCommands(), { stopped: 1, remaining: 0 });
  const final = await plan;
  assert.equal(final.status, "failed");
  assert.equal(final.currentStep, 0);
  assert.equal(existsSync(join(root, "marker")), false);
});

test("an unconfirmed cancellation stays visible and a later stop retries it",
  async t => {
    const { run, status } = await fixture(t);
    const task = await run("node wait.cjs");
    await withUnconfirmedStop(t, async () => {
      const receipts = await Promise.all([stopRunningCommands(), stopRunningCommands()]);
      for (const receipt of receipts) assert.deepEqual(receipt, { stopped: 0, remaining: 1 });
      assert.equal((await status(task.taskId)).endedAt, null);
      assert.ok(hasRunningChildren());
    });
    assert.deepEqual(await stopRunningCommands(), { stopped: 1, remaining: 0 });
    assert.ok((await status(task.taskId)).endedAt);
  });

test("emergency stop waits for the entire group even when the shell closes first", async t => {
  const { root, run, status } = await fixture(t);
  await writeFile(join(root, "family.cjs"), `
    const fs = require("node:fs");
    if (process.argv[2] === "child") {
      process.on("SIGTERM", () => {});
      const poll = setInterval(() => {
        if (fs.existsSync("released")) {
          clearInterval(poll);
          fs.writeFileSync("late-write", "1");
        }
      }, 20);
      setTimeout(() => process.exit(2), 12000).unref();
      fs.writeFileSync("ready", "1");
    } else {
      require("node:child_process").spawn(process.execPath, ["family.cjs", "child"],
        { stdio: "ignore", windowsHide: true });
    }
  `);
  const job = await run("node family.cjs");
  for (let n = 0; n < 500 && !existsSync(join(root, "ready")); n++) await delay(10);
  assert.ok(existsSync(join(root, "ready")));
  assert.deepEqual(await stopRunningCommands(), { stopped: 1, remaining: 0 });
  assert.ok((await status(job.taskId)).endedAt);
  await writeFile(join(root, "released"), "1");
  await delay(250);
  assert.equal(existsSync(join(root, "late-write")), false);
});
