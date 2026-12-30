import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { startupHandler, startupQuestion, stageStartupAgent } from "../src/startup-handler.js";
import type { startupPreference } from "../src/startup-preference.js";

const spec = { nodePath:"/usr/bin/node",agentPath:"/example/agent.js",gateway:"https://gateway.invalid",configPath:"/example/config.json" };
const simulated: typeof startupPreference = async (action,_,approve) => {
  if(action==="status")return {ok:true,enabled:false};
  return await approve()?{ok:true,enabled:action==="enable"}:{ok:false,code:"startup_declined"};
};
test("private startup handler rejects unknown actions, disconnected sessions and concurrent changes", async()=>{
  let active=false, count=0;
  let answer:(value:boolean)=>void;
  const pending=new Promise<boolean>(r=>{ answer=r; });
  const handle=startupHandler({spec,active:()=>active,approve:async()=>{ count++;return pending; }},simulated);
  assert.equal((await handle("enable")).ok,false);
  active=true;
  assert.equal((await handle({action:"enable"})).ok,false);
  assert.equal((await handle("install")).ok,false);
  assert.deepEqual(await handle("status"),{ok:true,enabled:false});
  assert.equal(count,0);
  const inFlight=handle("enable");
  assert.deepEqual(await handle("disable"),{ok:false,code:"BUSY"});
  active=false;
  answer!(true);
  assert.deepEqual(await inFlight,{ok:false,code:"startup_declined"});
  assert.equal(count,1);
});
test("on-device consent is mandatory even without a desktop, never requested for status",async()=>{
  for(const answer of [true,false,null]){
    const choices:string[]=[];
    const handler=startupHandler({spec,active:()=>true,approve:async a=>{choices.push(a);return answer;}},simulated);
    for(const action of ["status","enable","disable"]){
      const reply=await handler(action);
      if(action==="status" || answer===true)assert.deepEqual(reply,{ok:true,enabled:action==="enable"});
      else assert.deepEqual(reply,{ok:false,code:answer===null?"startup_interactive":"startup_declined"});
    }
    assert.deepEqual(choices,["enable","disable"]);
  }
  for(const de of [true,false])assert.notEqual(startupQuestion("enable",de),startupQuestion("disable",de));
});
for(const source of ["_npx","cli-app"])
test(source+" stages only local compiled JS after consent and never overwrites an existing installation",async t=>{
  const home=await mkdtemp(join(tmpdir(),"0ps-startup-test-"));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const src=source==="_npx"?join(home,source,"0ps","dist"):join(home,source),target=join(home,"startup-app");
  await mkdir(src,{recursive:true});
  await writeFile(join(src,"agent.js"),"// stub");
  await writeFile(join(src,"extra.txt"),"skip this");
  let consent=false;
  const handler=startupHandler({
    spec:{...spec,configPath:join(home,"profile.json"),agentPath:join(src,"agent.js")},
    active:()=>true,approve:async()=>consent,
  },async (action,spec,approve)=>{
    assert.equal(spec.agentPath,join(target,"agent.js"));
    return simulated(action,spec,approve);
  });
  assert.deepEqual(await handler("status"),{ok:true,enabled:false});
  assert.equal((await handler("enable")).ok,false);
  assert.deepEqual(await readdir(home),[source]);
  consent=true;
  assert.equal((await handler("enable")).ok,true);
  assert.deepEqual(await handler("disable"),{ok:true,enabled:false});
  assert.deepEqual((await readdir(target)).sort(),["agent.js","package.json"]);
  assert.equal((await handler("enable")).ok,true);
  await writeFile(join(src,"code-scope.js"),"// parser consumer");
  const parserEntry=join(home,"parser-copy","agent.js");
  await stageStartupAgent(join(src,"agent.js"),parserEntry);
  const localRequire=createRequire(parserEntry);
  assert.ok(localRequire.resolve("typescript").startsWith(join(home,"parser-copy","node_modules")));
  assert.equal(typeof localRequire("typescript").createSourceFile,"function");
  await writeFile(join(target,"agent.js"),"// another installation");
  assert.deepEqual(await handler("enable"),{ok:false,code:"startup_install_required"});
  assert.equal(await readFile(join(target,"agent.js"),"utf8"),"// another installation");
});

test("the team profile must still match at the end of the local startup prompt",async()=>{
  let valid=true,asked=0;
  const handler=startupHandler({spec,active:()=>true,verifyTeam:async()=>valid,approve:async()=>{
    asked++;valid=false;return true;
  }},simulated);
  assert.deepEqual(await handler("enable"),{ok:false,code:"startup_declined"});
  assert.deepEqual(await handler("disable"),{ok:false,code:"startup_conflict"});
  assert.equal(asked,1);
});
