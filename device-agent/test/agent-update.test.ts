import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { automaticUpdateSchedule, updateGate, updateSite, prepareModules } from "../src/agent-update.js";
import { signedIntegrity, releaseFiles, upgradeable, writeModules, downloadRelease } from "../src/update-release.js";
import { AGENT_VERSION } from "../src/permissions.js";
import { matchesCliApp, prepareManagedUpdates, removeCliApp } from "../src/managed-updates.js";
import { stageStartupAgent, updateQuestion } from "../src/startup-handler.js";
import { DEFAULT_GATEWAY as gateway } from "../src/cli.js";

const site={entry:join("local","app","agent.js"),config:join("local","profile.json"),gateway};
const message=()=>({type:"update", requestId:randomUUID(),version:"0.4.36"});
const options=()=>({
  current:"0.4.35", site, active:()=>true, busy:()=>false,
  approve:async()=>true, prepare:async()=>({activate:()=>async()=>{},dispose:async()=>{}}),
  ready:()=>{},
});
test("only stable upgrades on managed or npx installations of the official gateway",()=>{
  assert.equal(updateSite(site),"managed");
  assert.equal(updateSite({...site,entry:"local/cli-app/agent.js"}),"managed");
  assert.equal(updateSite({...site,entry:"other/cli-app/agent.js"}),undefined);
  assert.equal(updateSite({...site,entry:"foo/agent.js"}),undefined);
  assert.equal(updateSite({...site,entry:"local/_npx/123/node_modules/@0ps/mcp/dist/agent.js"}),"npx");
  assert.equal(updateSite({...site,gateway:"https://example.invalid"}),undefined);
  assert.equal(updateSite({...site,entry:"other/app/agent.js"}),undefined);
  assert.ok(upgradeable("0.4.9","0.4.10"));
  for(const v of ["0.4.10","0.4.09","0.4.1","latest","0.4.11-beta","0.4.11\n","0.4.11; echo",null])
    assert.equal(upgradeable("0.4.10",v),false);
  assert.match(updateQuestion("0.4.36",true),/0\.4\.36/);
  assert.throws(()=>updateQuestion("0.4.36-test",true));
});
test("invalid requests never prompt or load code",async()=>{
  let calls=0;
  const gate=updateGate({...options(),approve:async()=>{calls++;return false;}});
  for(const change of [{type:"tool"},{requestId:"bad"},{version:"0.4.35"},{version:"0.4.32"},{url:gateway},{command:"no"}])
    assert.deepEqual(await gate.handle({...message(),...change}),{ok:false,code:"update_unsupported"});
  assert.equal(calls,0);
});
test("no download on refusal, absent desktop, disconnect, busy state or replay", async()=>{
  let count=0;
  for(const ok of [null,false,true] as const){
    let active=true,busy=true;
    const opts={...options(),active:()=>active,busy:()=>busy,approve:async()=>{active=ok!==true;return ok;},
      prepare:async()=>{count++;throw Error();}};
    const gate=updateGate(opts), msg=message();
    assert.deepEqual(await gate.handle(msg),{ok:false,code:"BUSY"});
    busy=false;
    assert.deepEqual(await gate.handle(msg),{ok:false,code:ok===null?"update_unavailable":"update_declined"});
    active=true;
    assert.deepEqual(await gate.handle(msg),{ok:false,code:"update_unsupported"});
    assert.ok(!gate.updating());
  }
  assert.equal(count,0);
});
test("reject concurrent prompts and discard staged files on socket change or active work", async()=>{
  for(const why of ["disconnect","work","failed","success"]){
    let active=true, busy=false, prepared=0, disposed=0, activated=0, ready=0;
    const gate=updateGate({...options(),active:()=>active,busy:()=>busy,
      prepare:async()=>{
        prepared++;
        if(why==="failed")throw Error("signature");
        active=why!=="disconnect";
        busy=why==="work";
        return {activate:()=>{activated++;return async()=>{};},dispose:async()=>{disposed++;}};
      },ready:()=>{ready++;}});
    const first=gate.handle(message());
    const second=gate.handle(message());
    assert.deepEqual(await second,{ok:false,code:"BUSY"});
    const success=why==="success";
    const result=await first;
    assert.equal(result.ok,success);
    assert.equal(prepared,1);
    assert.equal(activated,Number(success));
    assert.equal(ready,Number(success));
    assert.equal(gate.updating(),success);
    assert.equal(disposed,Number(why==="disconnect"||why==="work"));
  }
});
test("team updates recheck the local approval before prompting, downloading and activation",async()=>{
  for(const invalidAt of [1,2,3,4]){
    let checks=0,asked=0,downloads=0,activated=0,disposed=0;
    const gate=updateGate({...options(),
      teamApproval:async()=>++checks!==invalidAt,
      approve:async()=>{asked++;return true;},
      prepare:async()=>{downloads++;return {
        supportsOwnerTeamUpdate:true,activate:()=>{activated++;return async()=>{};},
        dispose:async()=>{disposed++;}
      };}
    });
    const result=await gate.handle(message());
    assert.equal(result.ok,invalidAt===4);
    assert.equal(asked,Number(invalidAt>1));
    assert.equal(downloads,Number(invalidAt>2));
    assert.equal(activated,Number(invalidAt>3));
    assert.equal(disposed,Number(invalidAt===3));
  }
});
test("team updates cannot hand off to a build without team profile revalidation",async()=>{
  let disposed=false;
  const gate=updateGate({...options(),teamApproval:async()=>true,
    prepare:async()=>({activate:()=>assert.fail("incompatible release"),dispose:async()=>{disposed=true;}})});
  assert.deepEqual(await gate.handle(message()),{ok:false,code:"update_unsupported"});
  assert.equal(disposed,true);
});
test("an owner-verified update requires the current web capability and strict message shape",async()=>{
  const msg={...message(),ownerVerified:true};
  const unused=async()=>assert.fail("must not prompt or download");
  const base={...options(),approve:unused,prepare:unused,withoutPrompt:async()=>true};
  assert.deepEqual(await updateGate(base).handle(msg),{ok:false,code:"update_unsupported"});
  const gate=updateGate({...base,ownerWebUpdate:async()=>false});
  for(const extra of [{ownerVerified:false},{ownerVerified:1},{ownerVerified:"true"},{version:"0.4.35"},
      {updateWithoutPrompt:true},{action:"updates-auto"},{ownerWebUpdate:true}]){
    assert.deepEqual(await gate.handle({...msg,...extra}),{ok:false,code:"update_unsupported"});
  }
  assert.deepEqual(await gate.handle(msg),{ok:false,code:"update_unavailable"});
  assert.deepEqual(await gate.handle(msg),{ok:false,code:"update_unsupported"});
  const custom=updateGate({...base,site:{...site,gateway:"https://example.invalid"},ownerWebUpdate:async()=>true});
  assert.deepEqual(await custom.handle(msg),{ok:false,code:"update_unsupported"});
  const legacy=updateGate({...base,withoutPrompt:async()=>false,ownerWebUpdate:async()=>true,approve:async()=>false});
  assert.deepEqual(await legacy.handle(message()),{ok:false,code:"update_declined"});
});
for(const team of [false,true])test(`web updates recheck the ${team?"team":"personal"} pairing before activation`,async()=>{
  for(const state of ["success","busy","withdrawn","connection","invalid","approval"]){
    let checks=0,downloads=0,installs=0,disposed=0,prompts=0;
    const gate=updateGate({...options(),ownerWebUpdate:async()=>++checks===1 || state!=="withdrawn",
      teamApproval:team?async()=>!downloads || state!=="approval":undefined,
      active:()=>!downloads || state!=="connection",busy:()=>state==="busy",
      approve:async()=>{prompts++;return true;},
      prepare:async()=>{
        downloads++;
        if(state==="invalid")throw Error("invalid signature");
        return {supportsOwnerTeamUpdate:true,activate:()=>{installs++;return async()=>{};},dispose:async()=>{disposed++;}};
      }});
    const result=await gate.handle({...message(),ownerVerified:true});
    const success=state==="success" || (state==="approval" && !team);
    assert.equal(result.ok,success,state);
    assert.equal(prompts,0);
    assert.equal(downloads,Number(state!=="busy"));
    assert.equal(installs,Number(success));
    assert.equal(disposed,Number(!success && !["busy","invalid"].includes(state)));
    if(success || state==="withdrawn")assert.equal(checks,2);
  }
});
test("idle checks use a single short-lived target and back off across activity and reconnects",()=>{
  let time=0;
  const sweep=automaticUpdateSchedule(()=>time);
  const target={type:"update-target",version:"0.4.36"};
  assert.equal(sweep.accept(target),false);
  time=59_999;
  assert.equal(sweep.request(),false);
  sweep.activity();
  time+=60_000;
  assert.equal(sweep.request(),true);
  assert.equal(sweep.request(),false);
  for(const extra of [{version:9},{type:"update"},{url:gateway},{ownerVerified:true}])
    assert.equal(sweep.accept({...target,...extra}),false);
  sweep.activity();
  assert.equal(sweep.accept(target),false);
  time+=60_000;
  assert.equal(sweep.request(),true);
  time+=30_000;
  assert.equal(sweep.accept(target),false);
  time+=3_600_000;
  assert.equal(sweep.request(),true);
  assert.equal(sweep.accept(target),true);
  assert.equal(sweep.accept(target),false);
  sweep.complete(true);
  time+=59_999;
  assert.equal(sweep.request(),false);
  time++;
  assert.equal(sweep.request(),true);
  assert.equal(sweep.accept(target),true);
  sweep.complete();
  sweep.activity();
  time+=6*3_600_000-1;
  assert.equal(sweep.request(),false);
  time+=15*60_000+1;
  assert.equal(sweep.request(),true);
  assert.equal(sweep.accept(target),true);
  // Failed preparation retains the one-hour retry deadline.
  sweep.activity();
  time+=3_599_999;
  assert.equal(sweep.request(),false);
  time++;
  assert.equal(sweep.request(),true);
});
test("manual update permissions never authorize a background install or vice versa",async()=>{
  let calls=0;
  const unused=async()=>{calls++;throw Error("unexpected call");};
  const base={...options(),approve:unused,prepare:unused,withoutPrompt:async()=>true,ownerWebUpdate:async()=>true};
  const version=message().version;
  assert.deepEqual(await updateGate(base).automatic(version),{ok:false,code:"update_unsupported"});
  assert.deepEqual(await updateGate({...base,automatic:async()=>false}).automatic(version),{ok:false,code:"update_unavailable"});
  const auto={...options(),approve:async()=>false,automatic:async()=>true,prepare:unused};
  assert.deepEqual(await updateGate(auto).handle(message()),{ok:false,code:"update_declined"});
  assert.deepEqual(await updateGate(auto).handle({...message(),automatic:true}),{ok:false,code:"update_unsupported"});
  assert.deepEqual(await updateGate({...auto,site:{...site,gateway:"https://example.invalid"}}).automatic(version),
    {ok:false,code:"update_unsupported"});
  for(const invalid of ["0.4.35","0.4.34","0.4.36-beta","latest","1.0.0 ",null,{version}])
    assert.deepEqual(await updateGate(auto).automatic(invalid),{ok:false,code:"update_unsupported"});
  assert.equal(calls,0);
});
for(const team of [false,true])test(`automatic ${team?"team":"personal"} updates recheck consent, session and work before activation`,async()=>{
  for(const state of ["success","busy","activity","withdrawn","connection","invalid","declined","approval","incompatible"]){
    let downloads=0,installs=0,disposed=0,prompts=0;
    const gate=updateGate({...options(),automatic:async()=>state!=="declined" && (!downloads || state!=="withdrawn"),
      teamApproval:team?async()=>!downloads || state!=="approval":undefined,
      active:()=>!downloads || state!=="connection",busy:()=>state==="busy" || (!!downloads && state==="activity"),
      approve:async()=>{prompts++;return true;},
      prepare:async()=>{
        downloads++;
        if(state==="invalid")throw Error("invalid signature");
        return {supportsOwnerTeamUpdate:state!=="incompatible",activate:()=>{installs++;return async()=>{};},dispose:async()=>{disposed++;}};
      }});
    const result=await gate.automatic(message().version);
    const success=state==="success" || (!team && ["approval","incompatible"].includes(state));
    assert.equal(result.ok,success,state);
    assert.equal(prompts,0);
    assert.equal(downloads,Number(!["busy","declined"].includes(state)));
    assert.equal(installs,Number(success));
    assert.equal(disposed,Number(!success && !!downloads && state!=="invalid"));
  }
});
test("public npm signature fixture binds package, version and integrity before unpacking",async()=>{
  const version="0.4.34";
  const dist={tarball:"https://registry.npmjs.org/@0ps/mcp/-/mcp-0.4.34.tgz",
    integrity:"sha512-1ubEMgpLWpqJRlwaSpbg9/PCEbb08hODiKKi4THFCedW+KjDJ70VuKj2enYIb5Paz6D0vT7GQABJowGO1y8Xog==",
    signatures:[{keyid:"SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U",
      sig:"MEUCIHOmcWPxglKbLFalbHFxoO6bWoK3+2nLccAmG3tbAmqWAiEAqkf//Gclr+0RIMCf2XMxpsgCCpWCGKzC2TdncG1aur8="}]};
  const meta={version,name:"@0ps/mcp",dist};
  assert.equal(signedIntegrity(meta,version),dist.integrity);
  for(const patch of [{name:"other"},{version:"0.4.35"},{deprecated:"old"},{dist:{...dist,signatures:[]}},
    {dist:{...dist,integrity:dist.integrity.replace("1ub","2ub")}},{dist:{...dist,tarball:gateway}}])
    assert.throws(()=>signedIntegrity({...meta,...patch},version));
  assert.throws(()=>releaseFiles(Buffer.from("bad"),dist.integrity,version),/integrity/);
  let count=0;
  await assert.rejects(downloadRelease(version,new AbortController().signal,async (_url,init)=>{
    assert.equal(init?.redirect,"error");
    count++;
    return new Response(JSON.stringify({...meta,dist:{...dist,tarball:gateway}}));
  }),/metadata/);
  assert.equal(count,1);
});
const compiled=fileURLToPath(new URL("../src/",import.meta.url));
const npx="_npx/ab12/node_modules/@0ps/mcp/dist";
async function fixture(t: import("node:test").TestContext){
  const dir=await realpath(await mkdtemp(join(tmpdir(),"0ps-handoff-")));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,"config.json");
  await writeFile(config,"untouched");
  const entry=(name:string)=>join(dir,name,"agent.js");
  const modulePath=(name:string)=>join(dir,name,"permissions.js");
  const install=async(name:string,version:string)=>{
    const folder=join(dir,name);
    await mkdir(folder,{recursive:true});
    await writeFile(entry(name),Buffer.concat([await readFile(join(compiled,"agent.js")),Buffer.from("\n// old copy\n")]));
    await writeFile(join(folder,"cli.js"),await readFile(join(compiled,"cli.js")));
    await writeFile(modulePath(name),'export const AGENT_VERSION = "' + version + '";\n');
    if(name==="startup-app" || name==="cli-app"){
      await writeFile(join(folder,"package.json"),'{"type":"module"}\n');
      const parser=join(folder,"node_modules/typescript");
      await mkdir(join(parser,"lib"),{recursive:true});
      for(const name of ["lib/typescript.js","LICENSE.txt","ThirdPartyNoticeText.txt","package.json"])
        await writeFile(join(parser,name),"obsolete parser");
    }
  };
  const prepare=async()=>prepareManagedUpdates(config,join(compiled,"agent.js"),AGENT_VERSION,
    await mkdtemp(join(dir,".manual-")));
  return {dir,config,entry,modulePath,install,prepare};
}

const managed=["app","startup-app","cli-app"];
for (const running of [...managed,npx])
test("handoff from "+running+" refreshes all managed copies without touching npx or config",async t=>{
  const {dir,config,entry,modulePath,install}=await fixture(t);
  const modules=new Map<string,Buffer>();
  for(const file of await readdir(compiled))if(file.endsWith(".js"))modules.set(file,await readFile(join(compiled,file)));
  await assert.rejects(writeModules(join(dir,"modules"),new Map([["../config.json",Buffer.from("bad")]])),/module/);
  await install("app","0.4.34"); // CLI cp(dist, app) before the manifest was added.
  await install("startup-app","0.4.20-startup.1");
  await install("cli-app","0.4.35");
  await install(npx,"0.4.34");
  const cached=await readFile(entry(npx));
  const candidate=await prepareModules({entry:entry(running),config,gateway},AGENT_VERSION,modules,new AbortController().signal);
  assert.match(await readFile(modulePath("app"),"utf8"),/0\.4\.34/);
  assert.match(await readFile(modulePath("startup-app"),"utf8"),/startup\.1/);
  assert.match(await readFile(modulePath("cli-app"),"utf8"),/0\.4\.35/);
  assert.equal(candidate.supportsOwnerTeamUpdate,true);
  assert.equal(typeof candidate.activate(),"function");
  await candidate.dispose();
  for(const name of managed){
    assert.deepEqual(await readFile(entry(name)),modules.get("agent.js"));
    assert.deepEqual(await readFile(modulePath(name)),modules.get("permissions.js"));
    assert.equal(await readFile(join(dir,name,"package.json"),"utf8"),'{"type":"module"}\n');
    assert.deepEqual(await readFile(join(dir,name,"node_modules/typescript/lib/typescript.js")),
      await readFile(createRequire(import.meta.url).resolve("typescript")));
  }
  assert.deepEqual(await readFile(entry(npx)),cached);
  assert.equal(await readFile(config,"utf8"),"untouched");
  assert.ok(!(await readdir(dir)).some(name=>name.startsWith(".0ps-")));
});

test("no installation is created, downgraded or refreshed when already current",async t=>{
  const {dir,install,prepare,entry}=await fixture(t);
  const empty=await prepare();
  assert.deepEqual(empty.entries,[]);
  empty.activate();
  assert.deepEqual((await readdir(dir)).filter(name=>managed.includes(name)),[]);
  await install("app","99.1.0");
  await install("startup-app",AGENT_VERSION);
  const plan=await prepare();
  assert.deepEqual(plan.entries,[]);
  plan.activate();
  for(const name of ["app","startup-app"])assert.match(await readFile(entry(name),"utf8"),/old copy/);
});

test("CLI-only setup refreshes an existing command without pairing or touching either service",async t=>{
  const {dir,config,entry,install,modulePath}=await fixture(t);
  await rm(config);
  for(const name of managed)await install(name,"0.4.35");
  const refresh=async()=>prepareManagedUpdates(config,join(compiled,"agent.js"),AGENT_VERSION,
    await mkdtemp(join(dir,".manual-")),entry("cli-app"),"cli-app");
  const plan=await refresh();
  assert.deepEqual(plan.entries,[entry("cli-app")]);
  plan.activate();
  assert.deepEqual(await readFile(modulePath("cli-app")),await readFile(join(compiled,"permissions.js")));
  assert.deepEqual((await refresh()).entries,[]);
  assert.ok(!fs.existsSync(config));
  for(const name of ["app","startup-app"])assert.match(await readFile(entry(name),"utf8"),/old copy/);
});

test("CLI-only setup rejects missing, mismatched, newer and unrecognized installations",async t=>{
  const {dir,config,entry,install,modulePath}=await fixture(t);
  const refresh=async(required?:string)=>prepareManagedUpdates(config,join(compiled,"agent.js"),AGENT_VERSION,
    await mkdtemp(join(dir,".manual-")),required,"cli-app");
  await assert.rejects(refresh(),/installation/);
  await assert.rejects(refresh(entry("app")),/installation/);
  const cli=entry("cli-app");
  await assert.rejects(refresh(cli),/unrecognized/);
  await install("cli-app","99.1.0");
  await assert.rejects(refresh(cli),/downgrade/);
  await writeFile(modulePath("cli-app"),'export const AGENT_VERSION = "0.4.35";\n');
  const plan=await refresh(cli);
  const extra=join(dir,"cli-app","notes.js");
  await writeFile(extra,"user data");
  assert.throws(()=>plan.activate(),/changed/);
  await assert.rejects(refresh(cli),/unrecognized/);
  assert.equal(await readFile(extra,"utf8"),"user data");
  assert.match(await readFile(cli,"utf8"),/old copy/);
});

test("removing a local command requires an independent byte-identical release",async t=>{
  const {dir,config,entry,install}=await fixture(t);
  const source=join(compiled,"agent.js"), cli=entry("cli-app");
  const remove=()=>removeCliApp(config,source,AGENT_VERSION);
  const matches=()=>matchesCliApp(config,source,AGENT_VERSION);
  assert.equal(matches(),false);
  assert.equal(remove(),true);
  await install("app","0.4.35");
  await stageStartupAgent(source,cli);
  assert.equal(matches(),true);
  assert.equal(matchesCliApp(config,cli,AGENT_VERSION),false);
  assert.equal(removeCliApp(config,cli,AGENT_VERSION),false);
  assert.equal(removeCliApp(config,source,"99.0.0"),false);
  const extra=join(dir,"cli-app","notes.js");
  await writeFile(extra,"unrelated content");
  assert.equal(matches(),false);
  assert.equal(remove(),false);
  assert.equal(await readFile(extra,"utf8"),"unrelated content");
  await rm(extra);
  for(const name of ["agent.js","package.json","node_modules/typescript/LICENSE.txt"]){
    const target=join(dir,"cli-app",name), original=await readFile(target);
    await writeFile(target,Buffer.concat([original,Buffer.from("\n")]));
    assert.equal(matches(),false);
    assert.equal(remove(),false);
    await writeFile(target,original);
  }
  assert.equal(remove(),true);
  assert.deepEqual((await readdir(dir)).sort(),["app","config.json"]);
  assert.equal(await readFile(config,"utf8"),"untouched");
});

test("linked copies are never removed", {skip:process.platform==="win32"},async t=>{
  const {dir,config,entry}=await fixture(t);
  const source=join(compiled,"agent.js");
  await stageStartupAgent(source,entry("startup-app"));
  await symlink(join(dir,"startup-app"),join(dir,"cli-app"),"dir");
  assert.equal(removeCliApp(config,source,AGENT_VERSION),false);
  assert.deepEqual(await readFile(entry("cli-app")),await readFile(source));
});

test("unknown releases, unrelated directories and mixed content stay untouched",async t=>{
  const {dir,config,entry,install,prepare}=await fixture(t);
  await install("app","0.4.20-other.1");
  await install("startup-app","0.4.31");
  await writeFile(join(dir,"startup-app","notes.js"),"user data");
  assert.deepEqual((await prepare()).entries,[]);
  await rm(join(dir,"startup-app","notes.js"));
  await writeFile(entry("startup-app"),"unrelated file");
  assert.deepEqual((await prepare()).entries,[]);
  await assert.rejects(prepareManagedUpdates(config,join(compiled,"agent.js"),AGENT_VERSION,
    await mkdtemp(join(dir,".manual-")),entry("startup-app")),/unrecognized/);
  assert.equal(await readFile(entry("startup-app"),"utf8"),"unrelated file");
});

test("links and changed targets cannot redirect a staged update", {skip:process.platform==="win32"},async t=>{
  const {dir,config,entry,install,prepare}=await fixture(t);
  await install("other","0.4.34");
  await symlink(join(dir,"other"),join(dir,"app"),"dir");
  await install("startup-app","0.4.31");
  const plan=await prepare();
  assert.deepEqual(plan.entries,[entry("startup-app")]);
  await rm(entry("startup-app"));
  await symlink(entry("other"),entry("startup-app"));
  assert.throws(()=>plan.activate(),/changed/);
  assert.deepEqual((await prepare()).entries,[]);
  assert.match(await readFile(entry("other"),"utf8"),/old copy/);
  await rm(config);
  await symlink(entry("other"),config);
  await assert.rejects(prepare(),/unsafe config path/);
  const linked=join(dir,"alias");
  await symlink(dirname(config),linked,"dir");
  await assert.rejects(prepareManagedUpdates(join(linked,"config.json"),join(compiled,"agent.js"),
    AGENT_VERSION,join(linked,"work")),/unsafe/);
});

test("failure installing the terminal command restores all original trees",async t=>{
  const {dir,entry,install,prepare}=await fixture(t);
  await install("app","0.4.34");
  await install("startup-app","0.4.31");
  await install("cli-app","0.4.35");
  const plan=await prepare();
  assert.equal(plan.entries.length,3);
  const rename=fs.renameSync;
  const mock=t.mock.method(fs,"renameSync",(from:fs.PathLike,to:fs.PathLike)=>{
    if(String(from).endsWith("next-cli-app"))throw Error("third installation failed");
    return rename(from,to);
  });
  try{assert.throws(()=>plan.activate(),/third installation failed/);}
  finally{mock.mock.restore();}
  for(const name of managed)assert.match(await readFile(entry(name),"utf8"),/old copy/);
  assert.equal(await readFile(join(dir,"startup-app","node_modules/typescript/lib/typescript.js"),"utf8"),"obsolete parser");
  assert.ok(!(await readdir(dir)).some(name=>name.startsWith(".0ps-previous-")));
});

test("owner approval setting skips only the additional prompt. Re-check before activation and disallow remote overrides",async()=>{
  for(const mode of ["ask","auto","withdraw","invalid-package"]){
    let active=mode!=="ask",prompts=0,installs=0,disposed=0;
    const gate=updateGate({...options(),withoutPrompt:async()=>active,approve:async()=>{prompts++;return true},
      prepare:async()=>{
        if(mode==="invalid-package")throw Error("invalid signature");
        if(mode==="withdraw")active=false;
        return {activate:()=>{installs++;return async()=>{}},dispose:async()=>{disposed++;}};
      }});
    assert.deepEqual(await gate.handle({...message(),updateWithoutPrompt:true}),{ok:false,code:"update_unsupported"});
    const accepted=await gate.handle(message());
    assert.equal(accepted.ok,mode==="ask"||mode==="auto");
    assert.equal(installs,accepted.ok?1:0);
    assert.equal(prompts,mode==="ask"?1:0);
    assert.equal(disposed,mode==="withdraw"?1:0);
  }
});

test("local update activity mirrors validated states without affecting consent or the handoff",async()=>{
  const stages:string[]=[];
  let busy=true;
  const gate=updateGate({...options(),busy:()=>busy,progress:s=>stages.push(s)});
  await gate.handle({...message(),version:"invalid"});
  assert.deepEqual(stages,[]);
  await gate.handle(message());
  assert.deepEqual(stages,["waiting"]);
  busy=false;
  const result=await gate.handle(message());
  assert.ok(result.ok);
  assert.deepEqual(stages,["waiting","available","approval","installing"]);
  const denial=updateGate({...options(),approve:async()=>false,progress:s=>stages.push(s)});
  assert.deepEqual(await denial.handle(message()),{ok:false,code:"update_declined"});
  assert.deepEqual(stages.slice(-3),["available","approval","declined"]);
  const faulty=updateGate({...options(),approve:async()=>false,progress:()=>{throw Error("closed viewer");}});
  assert.deepEqual(await faulty.handle(message()),{ok:false,code:"update_declined"});
});
