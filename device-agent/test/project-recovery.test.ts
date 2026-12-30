import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createPanel } from "../src/project-panel.js";
import { accountProjects, digest, directoryIdentity, projectFiles, setupReceipt, type RecordEntry, type Team } from "../src/project-records.js";

async function fixture(t:TestContext,withCredential=true){
  const dir=await realpath(await mkdtemp(join(tmpdir(),"ops-folder-reuse-")));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,"Sonstiges"),configPath=join(dir,"config.json");
  await mkdir(root);
  await writeFile(join(root,"Notiz.txt"),"behalten");
  const session={method:"otp" as const,token:randomUUID(),email:"owner@example.invalid",expiresAt:Date.now()+120_000};
  const gateway="http://127.0.0.1:1";
  const storage=join(configPath+".projects",digest(JSON.stringify([gateway,session.email])));
  const team:Team={id:randomUUID(),name:"Test",members:[],projects:[]};
  const id=randomUUID(),item:RecordEntry={id,name:"Sonstiges",teamId:team.id,root,identity:await directoryIdentity(root),
    limits:{minutes:"unlimited",people:[]},created:Date.now()};
  const files=projectFiles(storage);
  await files.add(item);
  const credential=join(storage,id+".credential");
  if(withCredential)await writeFile(credential,"stale",{mode:0o600});
  const phases={activeFolderIds:[] as string[],revokedFolderIds:withCredential?[id]:[],linkedFolderIds:[] as string[]};
  let legacy=false,offline=false;
  const headers:Headers[]=[],unexpected:string[]=[],prompts:string[]=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    if(url!==gateway+"/auth/projects"||init.method!=="GET")unexpected.push(String(url));
    headers.push(new Headers(init.headers));
    if(offline)throw Error("offline");
    return Response.json({email:session.email,teams:[team],...(!legacy?phases:{})});
  });
  t.after(()=>assert.deepEqual(unexpected,[]));
  const open=async()=>{
    const panel=await createPanel({demo:false,preferredTeamId:team.id,session,gateway,configPath,
      confirm:async q=>{prompts.push(q);return false}},async()=>root);
    t.after(()=>panel.close());
    return async(action:string,data={})=>await panel.request({action,...data}) as any;
  };
  return {open,session,team,id,item,files,credential,root,phases,headers,prompts,legacy:()=>{legacy=true},offline:()=>{offline=true}};
}

test("a removed folder can be configured again with a new identity, no inherited rights or implicit pairing",async t=>{
  const {open,team,id,item,files,credential,root,headers,prompts}=await fixture(t);
  const run=await open();
  const picked=await run("pick");
  assert.equal(picked.existing,id);
  assert.equal(picked.state.records[0].folderStatus,"revoked");
  assert.equal(picked.state.account.folders,undefined);
  assert.equal(headers[0].get("x-0ps-folder-ids"),id);
  assert.equal(headers[0].get("x-0ps-folder-state"),"1");
  await assert.rejects(run("connect",{id}),/REVOKED/);
  await assert.rejects(run("restart",{id,root}),/INVALID/);
  assert.deepEqual(await files.list(),[item]);
  const restarted=await run("restart",{id});
  assert.equal(restarted.root,root);
  assert.equal(restarted.state.records.length,0);
  assert.equal(restarted.limits,undefined);
  await assert.rejects(readFile(credential),{code:"ENOENT"});
  const result=await run("save",{key:restarted.key,name:item.name,teamId:team.id,limits:{minutes:15,people:[]}});
  const next=result.records[0];
  assert.notEqual(next.id,id);
  assert.equal(next.folderStatus,"draft");
  assert.equal(next.teamId,team.id);
  assert.deepEqual(next.limits,{minutes:15,people:[]});
  assert.equal(result.current,"");
  assert.equal(prompts.length,0);
  assert.equal(await readFile(join(root,"Notiz.txt"),"utf8"),"behalten");
  await assert.rejects(run("connect",{id:next.id}),/CANCELLED/);
  assert.equal(prompts.length,1);
});

test("a new directory at a revoked path requires an explicit removal and fresh native selection",async t=>{
  const {open,id,root,files,item}=await fixture(t);
  const run=await open();
  await rename(root,root+"-old");
  await mkdir(root);
  assert.equal((await run("pick")).existing,id);
  await assert.rejects(run("restart",{id}),/CHANGED/);
  assert.deepEqual(await files.list(),[item]);
  await run("remove",{id});
  const picked=await run("pick");
  assert.equal(picked.root,root);
  const next=await run("save",{key:picked.key,name:item.name});
  assert.notEqual(next.records[0].id,id);
  assert.notEqual((await files.list())[0].identity,item.identity);
  assert.equal(await readFile(join(root+"-old","Notiz.txt"),"utf8"),"behalten");
});

test("existing local team drafts can be continued or explicitly removed before selecting the same folder",async t=>{
  const {open,id,root,files,prompts}=await fixture(t,false);
  const run=await open(),second=await open();
  const picked=await run("pick");
  assert.equal(picked.existing,id);
  assert.equal(picked.state.records[0].folderStatus,"draft");
  await assert.rejects(run("connect",{id}),/CANCELLED/);
  assert.equal(prompts.length,1);
  assert.deepEqual((await run("remove",{id})).records,[]);
  assert.equal((await second("pick")).root,root);
  assert.equal((await files.list()).length,0);
});

test("restarting checks the lock and a fresh owner snapshot, not a stale view or name",async t=>{
  const {open,id,phases,files,credential,item,team}=await fixture(t);
  const run=await open();
  const release=await files.claim(id);
  try{await assert.rejects(run("restart",{id}),/BUSY/)}finally{release()}
  phases.activeFolderIds=[id];
  await assert.rejects(run("remove",{id}),/IN_ACCOUNT/);
  phases.revokedFolderIds=[];
  await assert.rejects(run("restart",{id}),/IN_ACCOUNT/);
  phases.activeFolderIds=[];
  phases.linkedFolderIds=[id];
  await assert.rejects(run("restart",{id}),/IN_ACCOUNT/);
  phases.linkedFolderIds=[];
  await assert.rejects(run("restart",{id}),/IN_ACCOUNT/);
  phases.revokedFolderIds=[id];
  team.projects=[{id:randomUUID(),name:item.name,enabled:false,receipt:setupReceipt(item)}];
  await assert.rejects(run("restart",{id}),/IN_ACCOUNT/);
  assert.equal(await readFile(credential,"utf8"),"stale");
  assert.deepEqual(await files.list(),[item]);
});

test("legacy and unavailable account snapshots do not invalidate a saved pairing",async t=>{
  const {open,id,files,credential,item,offline,legacy}=await fixture(t);
  const run=await open();
  legacy();
  await assert.rejects(run("restart",{id}),/IN_ACCOUNT/);
  assert.equal((await run("state")).records[0].folderStatus,"unknown");
  offline();
  await assert.rejects(run("remove",{id}),/OFFLINE/);
  assert.deepEqual(await files.list(),[item]);
  assert.equal(await readFile(credential,"utf8"),"stale");
});

test("only bounded local IDs are queried and unrelated or contradictory statuses are ignored",async()=>{
  const session={method:"otp" as const,token:randomUUID(),email:"owner@example.invalid",expiresAt:Date.now()+100000};
  const ids=Array.from({length:65},()=>randomUUID());
  for(const lists of [{revokedFolderIds:[ids[59]]},{revokedFolderIds:[ids[1]],activeFolderIds:[ids[1]]}]){
    const reply=await accountProjects("http://127.0.0.1:1",session,async(_,options)=>{
      const headers=new Headers(options.headers);
      assert.equal(headers.get("x-0ps-folder-ids"),ids.slice(0,50).join(","));
      return Response.json({email:session.email,teams:[],activeFolderIds:[],linkedFolderIds:[],...lists});
    },["not-a-folder",ids[0],...ids]);
    assert.equal(reply.folders,undefined);
  }
});

test("a revoked pairing with an offline team assignment must be unlinked first, even with a matching receipt",async t=>{
  const {open,id,team,item,files,phases,prompts,credential}=await fixture(t);
  team.projects=[{id:randomUUID(),name:item.name,enabled:false,receipt:setupReceipt(item)}];
  phases.linkedFolderIds=[id];
  const run=await open();
  const state=await run("state");
  assert.equal(state.records[0].folderStatus,"revoked-linked");
  assert.equal(state.records[0].teamProjects,"http://127.0.0.1:1/teams?team="+team.id+"&view=projects");
  assert.equal(state.records[0].projectId,undefined);
  assert.equal(state.synced,false);
  for(const action of ["connect","reassign"])await assert.rejects(run(action,{id}),/REVOKED_LINKED/);
  for(const action of ["remove","restart"])await assert.rejects(run(action,{id}),/IN_ACCOUNT/);
  assert.deepEqual(await files.list(),[item]);
  assert.equal(await readFile(credential,"utf8"),"stale");
  assert.equal(prompts.length,0);
  team.projects=[];
  assert.equal((await run("refresh")).records[0].folderStatus,"revoked-linked");
  phases.linkedFolderIds=[];
  assert.equal((await run("refresh")).records[0].folderStatus,"revoked");
  assert.equal((await run("restart",{id})).state.records.length,0);
});

test("offline project references do not invalidate other folders' statuses",async()=>{
  const session={method:"otp" as const,token:randomUUID(),email:"owner@example.invalid",expiresAt:Date.now()+100000};
  const first=randomUUID(),second=randomUUID(),third=randomUUID();
  const folders={revokedFolderIds:[first,second],activeFolderIds:[third],linkedFolderIds:[first]};
  const reply=await accountProjects("http://127.0.0.1:1",session,async()=>{
    return Response.json({email:session.email,teams:[],...folders});
  },[first,second,third]);
  assert.deepEqual(reply.folders,folders);
});
