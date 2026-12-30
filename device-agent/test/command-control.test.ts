import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { listRunningCommands, runTool, stopRunningCommand, stopRunningCommands } from "../src/tools.js";
import { withUnconfirmedStop } from "./unconfirmed-stop.js";

type TaskView = { taskId:string; status:string; endedAt:string|null };
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "0ps-commands-"));
  t.after(async () => {
    await stopRunningCommands();
    await rm(root, {recursive:true, force:true});
  });
  await writeFile(join(root, "wait.cjs"), "console.log('local-output'); setTimeout(()=>{},30000);");
  const run = (command = "node wait.cjs", waitMs = 0) => runTool("execute_command",
    {command, waitMs, cwd:root}, [root]) as Promise<TaskView>;
  const status = (taskId:string) => runTool("get_task_status", {taskId}, [root]) as Promise<TaskView>;
  return {root, run, status};
}

test("command list returns fixed labels and timing only, newest live tasks first", async t => {
  const {run} = await fixture(t);
  assert.deepEqual(listRunningCommands(), {ok:true, tasks:[], total:0});
  const a = await run("node wait.cjs private-argument");
  const b = await run('"node" wait.cjs another-argument');
  const {tasks, total} = listRunningCommands();
  assert.equal(total, 2);
  assert.deepEqual(tasks.map(x=>[x.taskId,x.program]), [[b.taskId,"command"],[a.taskId,"node"]]);
  for (const item of tasks) {
    assert.deepEqual(Object.keys(item).sort(), ["elapsedMs","program","startedAt","stopping","taskId"]);
    assert.ok(Number.isSafeInteger(item.startedAt) && item.startedAt > 0 && item.startedAt <= Date.now());
    assert.ok(Number.isSafeInteger(item.elapsedMs) && item.elapsedMs >= 0);
    assert.equal(item.stopping, false);
  }
});

test("single stop is limited to the selected live task and never accepts a PID or stale ID", async t => {
  const {run,status} = await fixture(t);
  const a = await run(), b = await run();
  const missing = {ok:false, code:"NOT_RUNNING"};
  for(const id of [String(process.pid), randomUUID(), a.taskId.slice(0,8), ""]) {
    assert.deepEqual(await stopRunningCommand(id),missing);
  }
  assert.equal(listRunningCommands().total,2);
  assert.deepEqual(await stopRunningCommand(a.taskId),{ok:true,taskId:a.taskId,status:"stopped"});
  assert.equal((await status(a.taskId)).status,"cancelled");
  assert.ok((await status(a.taskId)).endedAt);
  assert.deepEqual(await stopRunningCommand(a.taskId),missing);
  assert.deepEqual(listRunningCommands().tasks.map(x=>x.taskId),[b.taskId]);
  assert.equal((await status(b.taskId)).status,"running");
  const c = await run("node -v",10000);
  assert.equal(c.status,"done");
  assert.deepEqual(await stopRunningCommand(c.taskId),missing);
  assert.equal((await status(c.taskId)).status,"done");
  assert.equal((await status(b.taskId)).status,"running");
});

test("pending single stop is reported honestly until the selected child closes",
  async t => {
    const {run} = await fixture(t);
    const a = await run(), b = await run();
    await withUnconfirmedStop(t, async () => {
      const results = await Promise.all([stopRunningCommand(a.taskId),stopRunningCommand(a.taskId)]);
      for (const result of results) assert.deepEqual(result,{ok:true,taskId:a.taskId,status:"pending"});
      assert.deepEqual(listRunningCommands().tasks.map(x=>[x.taskId,x.stopping]),
        [[b.taskId,false],[a.taskId,true]]);
    });
    assert.deepEqual(await stopRunningCommand(a.taskId),{ok:true,taskId:a.taskId,status:"stopped"});
    assert.deepEqual(listRunningCommands().tasks.map(x=>x.taskId),[b.taskId]);
  });

test("stopping an active plan command prevents the next step without interrupting another command",async t=>{
  const {run,root,status} = await fixture(t);
  await writeFile(join(root,"mark.cjs"),"require('node:fs').writeFileSync('marker','ran');");
  const env = {LOCALBRIDGE_CONFIG_DIR:root, LOCALBRIDGE_VERLAUF_PASSWORT:randomUUID()};
  for(const [key,value] of Object.entries(env)){
    const old = process.env[key];
    process.env[key] = value;
    t.after(()=>{ if(old===undefined)delete process.env[key]; else process.env[key]=old; });
  }
  const other = await run();
  const steps = ["node wait.cjs","node mark.cjs"].map(command=>({tool:"execute_command",args:{command,cwd:root}}));
  const enc = await runTool("plan_encrypt",{steps,approvalMode:"once"},[root]) as {blob:string};
  const plan = runTool("plan_run",{blob:enc.blob,approvalMode:"once",planApproved:true},
    [root],{scopes:["shell"],permissionMode:"folder-bypass"}) as Promise<{status:string;currentStep:number}>;
  for(let i=0;i<500 && listRunningCommands().total<2;i++)await delay(10);
  const selected = listRunningCommands().tasks.find(item=>item.taskId!==other.taskId);
  assert.ok(selected);
  assert.deepEqual(await stopRunningCommand(selected.taskId),{ok:true,taskId:selected.taskId,status:"stopped"});
  const final = await plan;
  assert.equal(final.status,"failed");
  assert.equal(final.currentStep,0);
  assert.equal(existsSync(join(root,"marker")),false);
  assert.equal((await status(other.taskId)).status,"running");
});

test("single stop reaches descendants with independent pipes and leaves a peer running", async t => {
  const { root, run, status } = await fixture(t);
  await writeFile(join(root, "tree.cjs"), `
    const fs = require("node:fs"), role = process.argv[2];
    if (role === "parent") require("node:child_process").spawn(
      process.execPath, ["tree.cjs", "child"], { stdio: "ignore", windowsHide: true });
    if (role === "child") process.on("SIGTERM", () => {});
    fs.writeFileSync(role + ".ready", "1");
    const timer = setInterval(() => {
      if (!fs.existsSync("release")) return;
      clearInterval(timer);
      setTimeout(() => fs.writeFileSync(role + ".done", "1"), role === "peer" ? 500 : 0);
    }, 20);
    setTimeout(() => process.exit(2), 15000).unref();
  `);
  const a = await run("node tree.cjs parent"), b = await run("node tree.cjs peer");
  const exists = (name: string) => existsSync(join(root, name));
  const ready = () => ["parent", "child", "peer"].every(role => exists(role + ".ready"));
  for (let i = 0; i < 500 && !ready(); i++) await delay(10);
  assert.ok(ready());
  assert.deepEqual(await stopRunningCommand(a.taskId), { ok: true, taskId: a.taskId, status: "stopped" });
  assert.equal((await status(b.taskId)).status, "running");
  await writeFile(join(root, "release"), "1");
  for (let i = 0; i < 500 && !(await status(b.taskId)).endedAt; i++) await delay(10);
  assert.equal((await status(b.taskId)).status, "done");
  assert.ok(exists("peer.done"));
  assert.equal(exists("parent.done"), false);
  assert.equal(exists("child.done"), false);
});

if (process.platform !== "win32") {
  test("a closed shell cannot confirm an unverified group or signal a reused leader", async t => {
    const { run, status } = await fixture(t);
    const task = await run();
    const original = process.kill;
    let group = 0;
    let checks = 0;
    const signals = t.mock.method(process, "kill", (pid: number, signal?: string | number) => {
      if (signal === "SIGTERM" && pid < -1 && !group) {
        group = pid;
        return original(pid, signal);
      }
      // Only the real initial stop is delivered. Simulate an unqueryable
      // group after close, followed by a new leader reusing the old number.
      if (signal === 0 && pid === group && checks++ < 2) {
        throw Object.assign(new Error("unavailable"), { code: "EPERM" });
      }
      return true;
    });
    try {
      const result = await stopRunningCommand(task.taskId);
      assert.equal(result.ok, true);
      assert.ok(group < -1);
      assert.ok(checks >= 3);
      assert.deepEqual(signals.mock.calls.map(call => call.arguments).filter(([,s]) => s !== 0),
        [[group, "SIGTERM"]]);
      assert.ok(signals.mock.calls.some(call => call.arguments[0] === -group && call.arguments[1] === 0));
      assert.ok((await status(task.taskId)).endedAt);
    } finally {
      signals.mock.restore();
    }
  });
}
