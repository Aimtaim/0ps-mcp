import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const tools = new URL("../src/tools.js", import.meta.url).href;
const family = [
  'const fs = require("node:fs"), role = process.argv[2];',
  'if (role === "parent") require("node:child_process").spawn(process.execPath,',
  '  ["family.cjs", "child"], {stdio:"ignore", windowsHide:true});',
  'if (role === "child" && process.platform !== "win32") process.on("SIGTERM", () => {});',
  'fs.writeFileSync(role + ".tmp", String(process.pid));',
  'fs.renameSync(role + ".tmp", role + ".ready");',
  'setInterval(() => {',
  '  if (!fs.existsSync("release")) return;',
  '  fs.writeFileSync(role + ".done", "1");',
  '  process.exit(0);',
  '}, 20);',
  // A safety deadline, longer than the assertions, also covers failed tests.
  'setTimeout(() => process.exit(2), 30000);',
].join("\n");

async function until(check: () => boolean, label: string, ms = 7000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() >= deadline) assert.fail("Timed out waiting for " + label);
    await delay(25);
  }
}

// Only check existence. No signal is ever sent to a number from a file.
function alive(root: string, role: string) {
  const pid = Number(readFileSync(join(root, role + ".ready"), "utf8"));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function pending(root: string) {
  const folder = readdirSync(root).find(name => name.startsWith(".0ps-commands-"));
  assert.ok(folder, "journal must exist");
  return readdirSync(join(root, folder)).filter(name => name.endsWith(".pending")).length;
}

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), "0ps-watch-"));
  const agents: ChildProcess[] = [];
  const dirs: string[] = [];
  t.after(async () => {
    for (const dir of dirs) await writeFile(join(dir,"release"), "1");
    for (const agent of agents) {
      if (agent.exitCode === null && agent.signalCode === null) agent.kill("SIGKILL");
    }
    // Allow deliberately unsupervised fixtures to leave on their own.
    for (let n = 0; n < 80 && dirs.some(dir =>
      ["parent","child","peer"].some(role => existsSync(join(dir, role+".ready")) && alive(dir, role))); n++) {
      await delay(25);
    }
    await rm(base, {recursive:true, force:true, maxRetries:5});
  });
  async function directory(name: string) {
    const dir = join(base, name);
    await mkdir(dir);
    dirs.push(dir);
    await writeFile(join(dir, "family.cjs"), family);
    return dir;
  }
  async function launch(role: "parent" | "peer") {
    const dir = await directory(role);
    const source = [
      "import { configureCommandJournal, runTool } from " + JSON.stringify(tools) + ";",
      "configureCommandJournal(" + JSON.stringify(join(dir, "agent.json")) + ", " + JSON.stringify(randomUUID()) + ");",
      "const result = await runTool('execute_command', {command:'node family.cjs " + role +
        "', waitMs:20000, timeoutMs:25000}, [process.cwd()]);",
      "if (result.status !== 'done') process.exitCode = 1;",
    ].join("\n");
    const agent = spawn(process.execPath, ["--input-type=module","-e",source], {
      cwd:dir, stdio:["ignore","ignore","inherit"], windowsHide:true,
    });
    agents.push(agent);
    return {dir,agent};
  }
  return {directory,launch};
}

test("a hard agent crash stops its live family, including an independent child, and leaves a peer alone",
  {timeout: 22000}, async t => {
    const {launch} = await fixture(t);
    const [{dir,agent}, peer] = await Promise.all([launch("parent"), launch("peer")]);
    const roles = ["parent","child"];
    await until(() => roles.every(role => existsSync(join(dir,role+".ready"))) &&
      existsSync(join(peer.dir,"peer.ready")), "both commands and the grandchild");
    assert.equal(pending(dir),1);
    assert.equal(pending(peer.dir),1);
    assert.ok(roles.every(role => alive(dir,role)));
    const exited = once(agent,"exit");
    assert.ok(agent.kill("SIGKILL"));
    await exited;
    await until(() => roles.every(role => !alive(dir,role)) && pending(dir) === 0,
      "watchdog cleanup after verified tree exit");
    assert.ok(alive(peer.dir,"peer"));
    assert.equal(pending(peer.dir),1);
    await Promise.all([dir,peer.dir].map(path => writeFile(join(path,"release"),"1")));
    await until(() => peer.agent.exitCode !== null, "control agent's normal exit", 4000);
    assert.equal(peer.agent.exitCode,0);
    assert.equal(pending(peer.dir),0);
    assert.ok(existsSync(join(peer.dir,"peer.done")));
    for (const role of roles) assert.equal(existsSync(join(dir,role+".done")),false);
  });

test("losing the watchdog alone cannot turn a still-running job into a confirmed stop",
  {timeout: 18000}, async t => {
    const {directory} = await fixture(t);
    const dir = await directory("lost");
    const agent: typeof import("../src/tools.js") = await import(tools + "?lost-watchdog");
    agent.configureCommandJournal(join(dir,"agent.json"),randomUUID());
    const cp = createRequire(import.meta.url)("node:child_process");
    const original = cp.fork;
    let watcher: ChildProcess | undefined;
    const fork = t.mock.method(cp,"fork",(...args: unknown[]) => {
      const child: ChildProcess = original(...args);
      if (String(args[0]).endsWith("command-watchdog.js")) watcher = child;
      return child;
    });
    try {
      syncBuiltinESMExports();
      await agent.runTool("execute_command", {
        command:"node family.cjs peer", cwd:dir, waitMs:0, timeoutMs:25000,
      }, [dir]);
      await until(() => !!watcher && existsSync(join(dir,"peer.ready")), "supervised command");
    } finally {
      fork.mock.restore();
      syncBuiltinESMExports();
    }
    assert.ok(watcher);
    const exited = once(watcher,"exit");
    assert.ok(watcher.kill("SIGKILL"));
    await exited;
    await until(()=>agent.listRunningCommands().unconfirmed===1,"unconfirmed supervisor loss");
    const stopped = await agent.stopRunningCommands();
    assert.ok(stopped.remaining > 0);
    assert.equal(stopped.stopped,0);
    assert.ok(alive(dir,"peer"));
    assert.equal(pending(dir),1);
    await writeFile(join(dir,"release"),"1");
    await until(() => existsSync(join(dir,"peer.done")) && !alive(dir,"peer"), "orphan's natural exit");
  });

test("a stop or a revoked approval during startup prevents dispatch", async t=>{
  const {directory}=await fixture(t);
  const dir=await directory("before-launch");
  const api:typeof import("../src/tools.js")=await import(tools+"?startup");
  api.configureCommandJournal(join(dir,"config.json"),randomUUID());
  await writeFile(join(dir,"start.cjs"),'require("node:fs").writeFileSync("ran","1");');
  let allowed=true;
  const launch=()=>api.runTool("execute_command",{command:"node start.cjs",cwd:dir,waitMs:0},[dir],{
    changeActive:()=>allowed,
  }) as Promise<{taskId:string}>;
  const first=await launch();
  assert.deepEqual(await api.stopRunningCommand(first.taskId),{ok:true,taskId:first.taskId,status:"stopped"});
  assert.equal(existsSync(join(dir,"ran")),false);
  const second=await launch();
  allowed=false;
  await until(()=>api.listRunningCommands().total===0,"approval recheck");
  const status=await api.runTool("get_task_status",{taskId:second.taskId},[dir]) as {status:string};
  assert.equal(status.status,"cancelled");
  assert.equal(existsSync(join(dir,"ran")),false);
  assert.equal(pending(dir),0);
});

test("a supervised shell preserves output and exit status, and enforces its deadline",async t=>{
  const {directory}=await fixture(t);
  const dir=await directory("normal");
  const api:typeof import("../src/tools.js")=await import(tools+"?deadline");
  api.configureCommandJournal(join(dir,"config.json"),randomUUID());
  await writeFile(join(dir,"output.cjs"),[
    'process.stdout.write("test-output");',
    'process.stderr.write("test-error");',
    'process.exitCode=7;',
  ].join("\n"));
  const run=(command:string,timeoutMs:number)=>api.runTool("execute_command",{
    command,timeoutMs,waitMs:9000,cwd:dir,
  },[dir]) as Promise<{status:string;exitCode:number|null;stdout:string;stderr:string}>;
  const result=await run("node output.cjs",8000);
  assert.equal(result.status,"failed");
  assert.equal(result.exitCode,7);
  assert.equal(result.stdout,"test-output");
  assert.equal(result.stderr,"test-error");
  assert.equal(pending(dir),0);
  const timed=await run("node family.cjs peer",1500);
  assert.equal(timed.status,"timeout");
  assert.equal(pending(dir),0);
  if (existsSync(join(dir,"peer.ready"))) assert.equal(alive(dir,"peer"),false);
  assert.deepEqual(api.listRunningCommands(),{ok:true,tasks:[],total:0});
});
