import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rename, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseArgs } from "../src/cli.js";
import { createPanel } from "../src/project-panel.js";
import { serveProjects } from "../src/project-browser.js";

async function fixture(t:TestContext){
  const dir=await realpath(await mkdtemp(join(tmpdir(),"ops-panel-")));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,"Bilder");
  await mkdir(root);
  const options={demo:false as const,configPath:join(dir,"test.json"),gateway:"http://127.0.0.1:1",
    confirm:async()=>{throw Error("No account connected")}};
  return {root,options};
}

test("projects CLI limits setup to its own options",()=>{
  assert.equal(parseArgs(["projects","demo","--no-browser"]).projectDemo,true);
  assert.ok(!parseArgs(["projects"]).projectDemo);
  for(const args of [["--yes"],["--allow","/tmp"],["demo","--gateway","https://example.org"],["/tmp"]])
    assert.throws(()=>parseArgs(["projects",...args]));
});

test("setup only claims a local folder once, no arbitrary path and no stale selection",async t=>{
  const {root,options}=await fixture(t);
  const p=await createPanel(options,async()=>root);
  t.after(()=>p.close());
  await assert.rejects(p.request({action:"sample"}),/INVALID/);
  const first:any=await p.request({action:"pick"});
  const save={action:"save",key:first.key,name:"Bilder"};
  await assert.rejects(p.request({...save,root}),/INVALID/);
  await p.request({action:"discard"});
  await assert.rejects(p.request(save),/INVALID/);
  const chosen:any=await p.request({action:"pick"});
  await rename(root,root+"-old");
  await mkdir(root);
  await assert.rejects(p.request({...save,key:chosen.key}),/CHANGED/);
  assert.equal((await p.request({action:"state"}) as any).records.length,0);
});

test("private mappings survive local restarts, never connect or request a team without login",async t=>{
  const {root,options}=await fixture(t);
  const p=await createPanel(options,async()=>root);
  const {key}=await p.request({action:"pick"}) as any;
  const save={action:"save",key,name:"Bilder"};
  await assert.rejects(p.request({...save,teamId:"unknown"}),/TEAM/);
  const state:any=await p.request(save);
  const [{id}]=state.records;
  assert.equal(state.source,"LOGIN");
  assert.equal(state.records[0].teamId,undefined);
  await assert.rejects(p.request({action:"pick"}),/PRIVATE_FOLDER/);
  assert.deepEqual((await p.request({action:"state"}) as any).records,state.records);
  assert.ok(!JSON.stringify(state).includes("identity"));
  await assert.rejects(p.request(save),/INVALID/);
  await assert.rejects(p.request({action:"connect",id}),/LOGIN/);
  p.close();
  const other=await createPanel(options,async()=>root);
  t.after(()=>other.close());
  assert.deepEqual((await other.request({action:"state"}) as any).records,state.records);
  assert.deepEqual((await other.request({action:"remove",id}) as any).records,[]);
  await assert.rejects(readFile(options.configPath),{code:"ENOENT"});
});

function api(url:string){
  return (access:string,path:string,input?:any,origin=new URL(url).origin)=>fetch(url+path,{
    method:"POST",headers:{"content-type":"application/json",origin,"x-0ps-project":access},
    body:input?JSON.stringify(input):undefined,
  });
}

test("demo sessions isolate tabs, deny cross-origin requests, stale roles and live pairing",async t=>{
  const server=await serveProjects({demo:true},async()=>{});
  t.after(server.close);
  const post=api(server.url);
  const index=await fetch(server.url);
  assert.equal(index.headers.get("cache-control"),"no-store");
  assert.match(index.headers.get("content-security-policy"),/frame-ancestors 'none'/);
  assert.doesNotMatch(await index.text(),/alex@example|Werkstatt|Medienproduktion/);
  assert.equal((await post("demo","open",undefined,"https://example.org")).status,403);
  assert.equal((await post("demo","action",{action:"state"})).status,403);
  const {access}=await (await post("demo","open")).json() as any;
  const second=await (await post("demo","open")).json() as any;
  assert.notEqual(access,second.access);
  const run=async(action:string,body={})=>await (await post(access,"action",{action,...body})).json() as any;
  const start=await run("state");
  const team=start.account.teams[0];
  assert.equal(start.steps.length,6);
  assert.equal((await post(access,"action",{action:"sample"},"null")).status,403);
  const {key}=await run("sample");
  const data={key,name:"Test",teamId:team.id,limits:{minutes:15,people:[{id:team.members[1].id,role:"developer"}]}};
  assert.equal((await run("save",data)).error,"TEAM");
  data.limits.people[0].role="reader";
  const end=await run("save",data);
  assert.equal(end.steps.length,9);
  assert.equal(end.account.teams[0].projects.at(-1).name,"Test");
  assert.equal((await run("connect",{id:end.records[0].id})).error,"INVALID");
  assert.equal((await (await post(second.access,"action",{action:"state"})).json() as any).steps.length,6);
});

test("local launch ticket is mandatory, single-use and separate from the session",async t=>{
  const {options}=await fixture(t);
  let ticket="";
  const server=await serveProjects(options,async url=>{
    const file=await readFile(new URL(url),"utf8");
    ticket=file.match(/#([\w-]{43})"/)?.[1]||"";
  });
  t.after(server.close);
  const post=api(server.url);
  assert.equal(ticket.length,43);
  assert.equal((await post("demo","open")).status,403);
  const response=await post(ticket,"open");
  assert.equal(response.status,200);
  const {access}=await response.json() as any;
  assert.notEqual(ticket,access);
  assert.equal((await post(ticket,"open")).status,403);
  assert.equal((await post(ticket,"action",{action:"state"})).status,403);
  const state=await (await post(access,"action",{action:"state"})).json() as any;
  assert.deepEqual(state.account.teams,[]);
  assert.equal(state.demo,false);
  assert.equal((await post(ticket,"close")).status,403);
  assert.equal((await post(access,"close")).status,200);
  assert.equal((await post(access,"action",{action:"state"})).status,403);
  assert.doesNotMatch(JSON.stringify(state),/ticket|access|credential|token/i);
});
