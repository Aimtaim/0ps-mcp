import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { manualUpdate } from "../src/manual-update.js";
import { chooseLinuxUpdate, chooseWindowsUpdate, updateLock, waitForExit, waitInTerminal } from "../src/windows-update.js";
import { stageStartupAgent } from "../src/startup-handler.js";
import { DEFAULT_GATEWAY } from "../src/cli.js";
import { AGENT_VERSION } from "../src/permissions.js";

const fixture = (config:string) => ({
  config, gateway:DEFAULT_GATEWAY, version:AGENT_VERSION, paired:true, personal:true,
  interactive:true,entry:fileURLToPath(new URL("../src/agent.js",import.meta.url)),
  running:():number|null=>null, approve:async()=>true,
  ready:async(_count:number)=>{assert.fail("must not connect");},
  download:async():Promise<Map<string,Buffer>>=>{assert.fail("unexpected network access");}
});

async function releaseModules(entry:string) {
  const files=new Map<string,Buffer>();
  const src=dirname(entry);
  for (const f of await readdir(src)) if(f.endsWith(".js"))files.set(f,await readFile(join(src,f)));
  return files;
}

async function windowsFixture(t: TestContext) {
  const root=await mkdtemp(join(tmpdir(),"0ps-win-update-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const config=join(root,"config.json"), lock=join(root,"agent.lock"), pid=4812;
  const profileSource='{"name":"Gerät A"}';
  await writeFile(config,profileSource);
  await writeFile(lock,String(pid)+"\n");
  const opts={...fixture(config),profileSource,running:():number|null=>pid};
  const handover={
    choose:async()=>"prepare" as const,
    wait:async():Promise<never>=>assert.fail("must not ask to stop the old agent")
  };
  return {root,config,lock,pid,opts,handover};
}

test("manual update needs a paired local terminal, no other agent and explicit approval",async()=>{
  const defaults=fixture("unused");
  for (const option of [{paired:false},{interactive:false},{personal:false},{gateway:"https://other.invalid"}])
    assert.equal(await manualUpdate({...defaults,...option,approve:async()=>{throw Error()}}),"unavailable");
  assert.equal(await manualUpdate({...defaults,running:()=>345,approve:async()=>{throw Error()}}),"running");
  assert.equal(await manualUpdate({...defaults,approve:async()=>false}),"cancelled");
  let checks=0;
  assert.equal(await manualUpdate({...defaults,running:()=>++checks===1?null:123}),"running");
});

test("manual team update requires the saved profile and an unchanged team approval, even after staging", async t => {
  const {opts,config,lock}=await windowsFixture(t);
  await rm(lock);
  let approved=true, started=0;
  const local={...opts,personal:false,running:()=>null,teamApproval:async()=>approved,
    ready:async()=>{started++;},download:()=>releaseModules(opts.entry)};
  assert.equal(await manualUpdate({...local,profileSource:undefined}),"unavailable");
  assert.equal(await manualUpdate({...local,teamApproval:async()=>false}),"unavailable");
  assert.equal(await manualUpdate({...local,approve:async()=>false}),"cancelled");
  assert.equal(await manualUpdate({...local,download:async()=>{
    approved=false;
    return releaseModules(opts.entry);
  }}),"changed");
  assert.equal(started,0);
  approved=true;
  assert.equal(await manualUpdate(local),"started");
  assert.equal(started,1);
  assert.equal(await readFile(config,"utf8"),opts.profileSource);
});

test("Linux prepares only an older matching interactive agent and never redirects to the browser",async t=>{
  const {opts,config,pid}=await windowsFixture(t);
  const runtime={version:"0.4.51",folderSession:"test",matches:true,interactive:true};
  const shown:string[]=[];
  const input={pid,lang:"de" as const,runtime,version:"0.4.58",show:(line:string)=>shown.push(line)};
  assert.equal(chooseLinuxUpdate(input,"localbridge.service"),"running");
  for(const r of [undefined,{...runtime,interactive:false},{...runtime,matches:false}]){
    assert.equal(chooseLinuxUpdate({...input,runtime:r}),"running");
  }
  for(const version of ["0.4.58","0.4.59"])
    assert.equal(chooseLinuxUpdate({...input,runtime:{...runtime,version}}),"current");
  const handover={
    choose:async()=>chooseLinuxUpdate(input),
    wait:async(pid:number,lock:string)=>waitInTerminal({...input,platform:"linux",pid,config,lock,running:()=>pid+1}),
  };
  const local={...opts,personal:false,teamApproval:async()=>true,handover};
  assert.equal(await manualUpdate({...local,approve:async()=>false}),"cancelled");
  assert.doesNotMatch(shown.join("\n"),/Strg\+C/);
  assert.equal(await manualUpdate({...local,download:async()=>new Map()}),"unverified");
  assert.doesNotMatch(shown.join("\n"),/Strg\+C/);
  assert.equal(await manualUpdate({...local,download:()=>releaseModules(opts.entry)}),"changed");
  const output=shown.join("\n");
  assert.match(output,/Agent 0\.4\.51 · CLI 0\.4\.58/);
  assert.match(output,/Paket geprüft\.[\s\S]*Bisheriges Fenster \(PID 4812\).*Strg\+C/);
  assert.doesNotMatch(output,/Aufgabenplanung|LocalBridge|Browser|npx\.cmd|systemctl|kill/);
  assert.equal(await readFile(config,"utf8"),opts.profileSource);
});

test("Windows only offers team updates in the browser if the running profile reports owner support", async () => {
  const runtime={version:"0.4.51",folderSession:"test",matches:true,interactive:true};
  const opts={pid:4812,team:true,lang:"de" as const,version:"0.4.54",show:()=>{},
    open:async()=>assert.fail("must not open"),ask:async()=>"1"};
  for(const input of [undefined,runtime,{...runtime,matches:false,ownerTeamUpdate:true as const}]){
    assert.equal(await chooseWindowsUpdate({...opts,runtime:input}),"cancelled");
    assert.equal(await chooseWindowsUpdate({...opts,runtime:input,ask:async()=>"2"}),"prepare");
  }
  assert.equal(await chooseWindowsUpdate({...opts,runtime:{...runtime,ownerTeamUpdate:true},
    open:async url=>url==="https://gateway.0ps.ch/geraete"}),"browser");
});

test("manual update verifies the signed payload and respects a concurrent launch, without creating a service",async t=>{
  const root=await mkdtemp(join(tmpdir(),"0ps-manual-test-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const config=join(root,"config.json"), settings="untouched";
  await writeFile(config,settings);
  const opts=fixture(config);
  const files=await releaseModules(opts.entry);
  const download=async()=>files;
  assert.equal(await manualUpdate({...opts,download:async()=>new Map([["agent.js",Buffer.from("wrong")]])}),"unverified");
  assert.equal(await manualUpdate({...opts,download:async()=>{throw Error("registry unavailable")}}),"unverified");
  let calls=0,started=false;
  assert.equal(await manualUpdate({...opts,download,running:()=>++calls>=3?345:null}),"running");
  assert.equal(await manualUpdate({...opts,download,ready:async count=>{assert.equal(count,0);started=true}}),"started");
  assert.equal(started,true);
  assert.deepEqual(await readdir(root),["config.json"]);
  assert.equal(await readFile(config,"utf8"),settings);
  const launcher=join(root,"cli-app");
  await stageStartupAgent(opts.entry,join(launcher,"agent.js"));
  const marker=join(launcher,"permissions.js");
  await writeFile(marker,'export const AGENT_VERSION = "0.4.35";\n');
  assert.equal(await manualUpdate({...opts,download,ready:async count=>{assert.equal(count,1)}}),"started");
  assert.deepEqual(await readFile(marker),files.get("permissions.js"));
  assert.deepEqual((await readdir(root)).sort(),["cli-app","config.json"]);
  assert.equal(await readFile(config,"utf8"),settings);
});

test("Windows update offers the browser only when available and never opens it by default",async()=>{
  const opened:string[]=[], shown:string[]=[];
  const runtime={version:"0.4.35",folderSession:"test",matches:true,interactive:true};
  const opts={
    pid:4812,version:"0.4.54",lang:"de" as const,runtime,
    show:(line:string)=>shown.push(line), open:async(url:string)=>{opened.push(url);return false;},
    ask:async()=>"1"
  };
  for (const version of ["0.4.54","0.4.55"]) {
    assert.equal(await chooseWindowsUpdate({...opts,runtime:{...runtime,version},
      ask:async()=>assert.fail("no downgrade")}),"current");
  }
  assert.ok(shown.some(line=>line.endsWith("\nnpx.cmd @0ps/mcp@latest check")));
  for (const choice of ["","?", "1"]) {
    assert.equal(await chooseWindowsUpdate({...opts,runtime:{...runtime,version:"0.4.1"},ask:async()=>choice}),"cancelled");
  }
  assert.equal(await chooseWindowsUpdate({...opts,runtime:undefined,ask:async()=>" 2 "}),"prepare");
  assert.deepEqual(opened,[]);
  assert.ok(shown.some(line=>line.includes("4812") && line.includes("0.4.1")));
  assert.equal(await chooseWindowsUpdate(opts),"browser");
  assert.deepEqual(opened,["https://gateway.0ps.ch/geraete"]);
  assert.ok(shown.includes(opened[0]),"provide a copyable URL when opening the browser fails");
  assert.ok(shown.some(line=>line.includes("Der Browser konnte nicht geöffnet werden")));
  assert.ok(shown.some(line=>line.endsWith("\nnpx.cmd @0ps/mcp@latest update")));
});

test("Windows explains the PID and retries a typo without echoing input or opening a browser", async()=>{
  const shown:string[]=[], prompts:string[]=[];
  const answers=["1", "private-input"," 2 "];
  const opts={
    pid:4812,version:"0.4.54",lang:"de" as const,
    runtime:{version:"0.4.1",folderSession:"test",matches:true,interactive:true},
    show:(line:string)=>shown.push(line),open:async()=>assert.fail("unsupported browser update"),
    ask:async(question:string)=>{prompts.push(question);return answers.shift()!;}
  };
  assert.equal(await chooseWindowsUpdate(opts),"prepare");
  assert.equal(prompts.length,3);
  assert.ok(prompts.every(question=>question.startsWith("2 [Enter")));
  const output=shown.join("\n");
  assert.match(output,/Prozessnummer.*weiterlaufen/);
  assert.match(output,/Browser-Update noch nicht.*Wähle 2/);
  assert.match(output,/2\) Paket hier prüfen.*erst.*Paket geprüft/);
  assert.equal(shown.filter(line=>line.includes("Ungültige Auswahl")).length,2);
  assert.doesNotMatch(output,/private-input|1\) Im Browser|taskkill|Stop-Process/i);
  shown.length=0;
  assert.equal(await chooseWindowsUpdate({...opts,runtime:undefined,ask:async()=>"   "}),"cancelled");
  assert.match(shown.join("\n"),/Version unbekannt[\s\S]*wähle 2/);
  assert.doesNotMatch(shown.join("\n"),/Ungültige Auswahl|Erneut versuchen/);
  let attempts=0;
  assert.equal(await chooseWindowsUpdate({...opts,ask:async()=>{attempts++;return "?";}}),"cancelled");
  assert.equal(attempts,3);
  assert.match(shown.at(-1)!,/npx\.cmd @0ps\/mcp@latest update$/);
});

test("Windows gives a manual link even if the browser launch fails or shows no window",async()=>{
  for (const opened of [true,false,undefined]) {
    const shown:string[]=[];
    assert.equal(await chooseWindowsUpdate({
      pid:4812,version:"0.4.54",lang:"en",show:line=>shown.push(line),ask:async()=>"1",
      open:async()=>{if (opened===undefined) throw Error("private details"); return opened;},
    }),"browser");
    assert.equal(shown.filter(line=>line==="https://gateway.0ps.ch/geraete").length,1);
    assert.equal(shown.some(line=>line.includes("Open this link manually")),!opened);
    assert.match(shown.join("\n"),/choose 2\.\nnpx\.cmd @0ps\/mcp@latest update/);
    assert.doesNotMatch(shown.join("\n"),/private details|Ungültig|Aktualisieren/);
  }
});

test("Windows handover tells the user which window to stop and which to keep open",async t=>{
  const {config,pid}=await windowsFixture(t);
  for (const lang of ["de","en"] as const) {
    const shown:string[]=[];
    const result=await waitInTerminal({platform:"win32",pid,config,lock:updateLock(config)!,lang,
      show:line=>shown.push(line),running:()=>pid+1});
    assert.equal(result,"changed");
    const text=shown.join("\n");
    assert.match(text,lang==="de"?/Bisheriges Fenster \(PID 4812\).*Strg\+C/:/Original window \(PID 4812\).*Ctrl\+C/);
    assert.match(text,lang==="de"?/Lass dieses Fenster offen.*automatisch/:/Leave this window open.*automatically/);
    assert.match(text,lang==="de"?/0ps-Aufgabe «LocalBridge»/:/0ps task “LocalBridge”/);
    assert.match(text,lang==="de"?/3 Minuten.*hier bricht ab/:/3 minutes.*here cancels/);
  }
});

test("Windows handover skips approval and download for browser, current agent and cancellation",async t=>{
  const {opts,handover,lock}=await windowsFixture(t);
  for (const choice of ["browser","current","cancelled"] as const) {
    assert.equal(await manualUpdate({...opts,approve:async()=>assert.fail("unexpected approval"),
      handover:{...handover,choose:async()=>choice}}),choice);
  }
  assert.equal(await manualUpdate({...opts,handover,approve:async()=>false}),"cancelled");
  assert.equal(await manualUpdate({...opts,handover,profileSource:undefined}),"running");
  await rm(lock);
  assert.equal(await manualUpdate({...opts,handover}),"changed");
});

test("Windows waits for the original process, even without its lock, and detects a replacement",async t=>{
  const {config,pid,lock}=await windowsFixture(t);
  const stamp=updateLock(config)!;
  const interrupt=new AbortController();
  const opts={config,pid,lock:stamp,running:():number|null=>pid,signal:interrupt.signal,
    alive:()=>assert.fail("do not probe another process")};
  assert.equal(await waitForExit({...opts,running:()=>pid+1}),"changed");
  await rename(lock,lock+".old");
  await writeFile(lock,String(pid)+"\n");
  assert.equal(await waitForExit(opts),"changed","even a reused PID must not mask a new lock");
  await rm(lock);
  assert.equal(await waitForExit({...opts,running:()=>null,alive:()=>false}),"stopped");
  const waiting=waitForExit({...opts,running:()=>null,alive:id=>{assert.equal(id,pid);return true;}});
  interrupt.abort();
  assert.equal(await waiting,"cancelled");
  const deadline=new AbortController();
  const pending=waitForExit({...opts,signal:deadline.signal});
  deadline.abort(new DOMException("Timeout","TimeoutError"));
  assert.equal(await pending,"timeout");
});

test("Windows verifies and stages first, keeping the installation until the old process exits",async t=>{
  const {root,config,lock,pid,opts,handover}=await windowsFixture(t);
  const files=await releaseModules(opts.entry);
  const marker=join(root,"cli-app","permissions.js");
  await stageStartupAgent(opts.entry,join(root,"cli-app","agent.js"));
  const legacy='export const AGENT_VERSION = "0.4.35";\n';
  await writeFile(marker,legacy);
  const plan={...opts,download:async()=>files};
  assert.equal(await manualUpdate({...plan,handover,download:async()=>new Map([["agent.js",Buffer.from("wrong")]])}),"unverified");
  for (const result of ["timeout","cancelled","changed"] as const) {
    assert.equal(await manualUpdate({...plan,handover:{...handover,wait:async()=>result}}),result);
    assert.equal(await readFile(marker,"utf8"),legacy);
    assert.deepEqual((await readdir(root)).sort(),["agent.lock","cli-app","config.json"]);
  }
  let running:number|null=pid;
  const events:string[]=[];
  assert.equal(await manualUpdate({...plan,running:()=>running,
    download:async()=>{events.push("verify");return files;},
    handover:{...handover,wait:async (id,stamp)=>{
      events.push("wait");
      assert.equal(id,pid);
      assert.equal(stamp,updateLock(config));
      assert.equal(await readFile(marker,"utf8"),legacy);
      await rm(lock);
      running=null;
      return "stopped";
    }},
    ready:async count=>{events.push("connect");assert.equal(count,1);}
  }),"started");
  assert.deepEqual(events,["verify","wait","connect"]);
  assert.deepEqual(await readFile(marker),files.get("permissions.js"));
  assert.equal(await readFile(config,"utf8"),opts.profileSource);
});

test("Windows aborts on a changed profile, PID or lock, including while waiting",async t=>{
  const {root,config,lock,pid,opts,handover}=await windowsFixture(t);
  const changed='{"name":"Gerät B"}';
  assert.equal(await manualUpdate({...opts,handover,profileSource:changed}),"changed");
  let running:number|null=pid;
  const plan={...opts,running:()=>running,download:()=>releaseModules(opts.entry)};
  assert.equal(await manualUpdate({...plan,handover,approve:async()=>{running=pid+1;return true;}}),"running");
  running=pid;
  assert.equal(await manualUpdate({...plan,handover,download:async()=>{
    await writeFile(config,changed);
    return releaseModules(opts.entry);
  }}),"changed");
  await writeFile(config,opts.profileSource);
  assert.equal(await manualUpdate({...plan,handover:{...handover,wait:async()=>{
    await rename(lock,lock+".old");
    await writeFile(lock,String(pid+1));
    return "stopped";
  }}}),"changed");
  await rm(lock);
  await rename(lock+".old",lock);
  assert.equal(await manualUpdate({...plan,handover:{...handover,wait:async()=>{
    running=null;
    await rm(lock);
    await writeFile(config,changed);
    return "stopped";
  }}}),"changed");
  assert.equal(await readFile(config,"utf8"),changed);
  assert.deepEqual(await readdir(root),["config.json"]);
});
