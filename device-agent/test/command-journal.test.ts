import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { CommandJournal, adoptCommandMarker } from "../src/command-journal.js";
import { runCommandTree } from "../src/command-tree.js";
import {
  configureCommandJournal, getUnconfirmedCommands, listRunningCommands, runTool, stopRunningCommands,
} from "../src/tools.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "0ps-journal-"));
  const config = join(root, "agent.json");
  const device = randomUUID();
  configureCommandJournal(config, device);
  t.after(async () => {
    await stopRunningCommands();
    await rm(root, {recursive: true, force: true});
  });
  const run = (command: string, waitMs = 0) => runTool("execute_command",
    {cwd: root, command, waitMs}, [root]) as Promise<{taskId: string; status: string}>;
  async function files() {
    const dir = (await readdir(root)).find(name => name.startsWith(".0ps-commands-"));
    assert.ok(dir);
    return (await readdir(join(root, dir))).map(name => join(root, dir, name));
  }
  return {root, config, device, run, files};
}

test("lazy journal isolates devices, persists no command data and retires confirmed jobs", async t => {
  const {root, config, device, run, files} = await fixture(t);
  assert.equal(getUnconfirmedCommands(), 0);
  assert.deepEqual(await readdir(root), []);
  await writeFile(join(root, "wait.cjs"), "setTimeout(() => {}, 15000);");
  const task = await run("node wait.cjs private-argument");
  const markers = await files();
  assert.equal(markers.length, 1);
  const marker = markers[0];
  assert.ok(marker.includes(task.taskId));
  assert.ok(!marker.includes(device) && !marker.includes("private-argument") && !marker.includes("wait.cjs"));
  assert.equal((await stat(marker)).size, 0);
  if (process.platform !== "win32") assert.equal((await stat(marker)).mode & 0o777, 0o600);
  assert.equal(getUnconfirmedCommands(), 0);
  assert.equal(new CommandJournal(config, device).unconfirmed(), 1);
  assert.equal(new CommandJournal(config, randomUUID()).unconfirmed(), 0);
  assert.deepEqual(await stopRunningCommands(), {stopped: 1, remaining: 0});
  assert.deepEqual(await files(), []);
  assert.equal((await run("node -v", 5000)).status, "done");
  assert.deepEqual(await files(), []);
  assert.deepEqual(listRunningCommands(), {ok: true, total: 0, tasks: []});
});

test("journal write failure prevents execution, including during concurrent starts", async t => {
  const {root, device, run} = await fixture(t);
  const bad = join(root, "not-a-directory");
  await writeFile(bad, "");
  configureCommandJournal(join(bad, "agent.json"), device);
  await writeFile(join(root, "mark.cjs"), "require('node:fs').writeFileSync('ran', '1');");
  await Promise.all([1, 2].map(() => assert.rejects(run("node mark.cjs", 5000), {
    code: "ERROR", message: /journal unavailable/,
  })));
  assert.equal(existsSync(join(root, "ran")), false);
  assert.equal(listRunningCommands().total, 0);
  assert.ok((await stopRunningCommands()).remaining > 0);
});

test("a disappearing journal or profile cannot report an empty stop", async t => {
  const {root, config, device, files} = await fixture(t);
  const journal = new CommandJournal(config,device);
  const marker = journal.begin(randomUUID());
  const [path] = await files();
  assert.equal(getUnconfirmedCommands(),1);
  await rename(dirname(path),join(root,"moved"));
  assert.equal(getUnconfirmedCommands(),1);
  assert.equal(journal.unconfirmed(),1);
  assert.equal(new CommandJournal(join(root,"absent","config.json"),device).unconfirmed(),1);
  await rename(join(root,"moved"),dirname(path));
  marker.complete();
  assert.equal(getUnconfirmedCommands(),0);
});

test("launch gap and unknown entries cannot silently become confirmed after restart", async t => {
  const {root, config, device, run, files} = await fixture(t);
  const old = new CommandJournal(config, device);
  const marker = old.begin(randomUUID());
  const [path] = await files();
  await writeFile(path + ".unknown", "");
  assert.deepEqual(listRunningCommands(), {ok: true, total: 0, tasks: [], unconfirmed: 2});
  await writeFile(join(root, "wait.cjs"), "setTimeout(() => {}, 15000);");
  await run("node wait.cjs");
  assert.deepEqual(await stopRunningCommands(), {stopped: 1, remaining: 2});
  configureCommandJournal(config, device);
  assert.deepEqual(await stopRunningCommands(), {stopped: 0, remaining: 2});
  marker.complete();
  assert.equal(getUnconfirmedCommands(), 1);
});

if (process.platform === "linux") {
  test("a legacy orphan without a supervisor remains visible without signalling its old PID", async t => {
    const {root, config, device, files} = await fixture(t);
    const journal = new URL("../src/command-journal.js", import.meta.url).href;
    await writeFile(join(root, "orphan.cjs"), [
      "const fs = require('node:fs');",
      "fs.writeFileSync('ready','1');",
      "const timer = setInterval(() => { if (fs.existsSync('release')) clearInterval(timer); }, 20);",
      "setTimeout(() => process.exit(2), 10000).unref();",
    ].join("\n"));
    const script = [
      "import { CommandJournal } from " + JSON.stringify(journal) + ";",
      "import { spawn } from 'node:child_process';",
      "const marker=new CommandJournal(" + JSON.stringify(config) + ", " + JSON.stringify(device) + ").begin(" + JSON.stringify(randomUUID()) + ");",
      "const child=spawn(process.execPath,['orphan.cjs'],{detached:true,stdio:'ignore'});",
      "marker.started(child.pid);",
      "process.exit(0);",
    ].join("\n");
    await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], {cwd: root, timeout: 10000});
    for (let i = 0; i < 250 && !existsSync(join(root, "ready")); i++) await delay(20);
    assert.ok(existsSync(join(root, "ready")));
    const original = process.kill;
    const probe = t.mock.method(process, "kill", (pid: number, signal?: string | number) => {
      assert.equal(signal, 0);
      return original(pid, signal);
    });
    try {
      assert.deepEqual(await stopRunningCommands(), {stopped: 0, remaining: 1});
      assert.deepEqual(listRunningCommands(), {ok: true, total: 0, tasks: [], unconfirmed: 1});
      assert.ok(probe.mock.calls.length > 0);
      assert.ok(probe.mock.calls.every(call => call.arguments[0] < -1 && call.arguments[1] === 0));
    } finally {
      probe.mock.restore();
      await writeFile(join(root, "release"), "");
    }
    for (let i = 0; i < 250 && getUnconfirmedCommands(); i++) await delay(20);
    assert.equal(getUnconfirmedCommands(), 0);
    assert.deepEqual(await files(), []);
  });

  test("uncertain probes and foreign PID namespaces remain pending, reboot clears the old boot", async t => {
    const {config, device, files} = await fixture(t);
    const marker = new CommandJournal(config, device).begin(randomUUID());
    marker.started(43210);
    const [path] = await files();
    const probe = t.mock.method(process, "kill", () => {
      throw Object.assign(new Error("no access"), {code: "EPERM"});
    });
    try {
      assert.equal(getUnconfirmedCommands(), 1);
      assert.equal(probe.mock.calls.length, 1);
      assert.deepEqual(probe.mock.calls[0].arguments, [-43210, 0]);
      const foreign = path.replace(/\.\d+\.43210\.pending$/, ".9999999999.43210.pending");
      await rename(path, foreign);
      assert.equal(getUnconfirmedCommands(), 1);
      assert.equal(probe.mock.calls.length, 1);
      await rename(foreign, foreign.replace(/\.[a-f0-9-]{36}\.9999999999\./, "." + randomUUID() + ".9999999999."));
      assert.equal(getUnconfirmedCommands(), 0);
      assert.equal(probe.mock.calls.length, 1);
      assert.deepEqual(await files(), []);
    } finally { probe.mock.restore(); }
  });
}

if (process.platform !== "win32") {
  test("an exposed journal directory cannot be trusted for a launch or a stop receipt", async t => {
    const {config, device, run, files} = await fixture(t);
    const marker = new CommandJournal(config, device).begin(randomUUID());
    const [path] = await files();
    marker.complete();
    await chmod(dirname(path), 0o755);
    assert.deepEqual(await stopRunningCommands(), {stopped: 0, remaining: 1});
    await assert.rejects(run("node -v", 5000), {code: "ERROR", message: /journal unavailable/});
    await chmod(dirname(path), 0o700);
    assert.equal(getUnconfirmedCommands(), 0);
  });

  test("a normal shell exit cannot retire a live group with independent pipes", async t => {
    const {root, run, files} = await fixture(t);
    await writeFile(join(root, "wait.cjs"), "require('node:fs').writeFileSync('ready','1'); setTimeout(() => {}, 15000);");
    const task = await run("node wait.cjs >/dev/null 2>&1 &", 400);
    for (let i = 0; i < 250 && !existsSync(join(root, "ready")); i++) await delay(20);
    assert.ok(existsSync(join(root, "ready")));
    assert.equal(task.status, "running");
    assert.equal((await files()).length, 1);
    assert.deepEqual(await stopRunningCommands(), {stopped: 1, remaining: 0});
    assert.deepEqual(await files(), []);
  });
}

test("Windows requires taskkill success and shell close, retries only while the shell is live", async t => {
  const {root, config, device, files} = await fixture(t);
  const journal=new CommandJournal(config,device);
  const require = createRequire(import.meta.url);
  const os = t.mock.method(require("node:os"), "platform", () => "win32");
  const requests: EventEmitter[] = [];
  let shell: EventEmitter;
  const cp = t.mock.method(require("node:child_process"), "spawn", (exe: string) => {
    if (!exe.endsWith("taskkill.exe")) {
      shell = new EventEmitter();
      return Object.assign(shell, {pid: 43210, exitCode: null, signalCode: null});
    }
    const request = new EventEmitter();
    requests.push(request);
    return request;
  });
  const outcomes:boolean[]=[];
  function run() {
    const marker=adoptCommandMarker(journal.begin(randomUUID()).ticket);
    const tree=runCommandTree("node -v",root,process.env,true,(_code,confirmed)=>{
      outcomes.push(confirmed);
      if (confirmed) marker.complete();
    });
    // A synthetic Windows PID must not be recorded as a real Linux group.
    marker.started(process.platform==="win32" ? tree.child.pid : undefined);
    return tree;
  }
  try {
    syncBuiltinESMExports();
    const a=run();
    a.stop();
    requests[0].emit("error", new Error("start failed"));
    a.stop();
    requests[0].emit("close", 0); // late close of the failed attempt
    shell.emit("close", null);
    assert.deepEqual(outcomes,[]);
    assert.equal((await files()).length,1);
    requests[1].emit("close",0);
    assert.deepEqual(outcomes,[true]);
    assert.deepEqual(await files(),[]);

    const b=run();
    b.stop();
    shell.emit("close",1);
    requests[2].emit("close",1);
    b.stop();
    assert.equal(requests.length,3);
    assert.deepEqual(outcomes,[true,false]);
    assert.equal((await files()).length,1);
    assert.equal(getUnconfirmedCommands(),1);
  } finally {
    cp.mock.restore();
    os.mock.restore();
    syncBuiltinESMExports();
  }
});
