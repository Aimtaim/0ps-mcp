import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createPanel } from "../src/project-panel.js";
import { digest, directoryIdentity, projectFiles, projectReviewUrl, setupReceipt,
  type RecordEntry, type Team } from "../src/project-records.js";

async function fixture(t:TestContext){
  const dir=await realpath(await mkdtemp(join(tmpdir(),"ops-conversion-")));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,"Bilder März"),gateway="http://127.0.0.1:1",configPath=join(dir,"profile.json");
  await mkdir(root);
  const file=join(root,"keep.txt");
  await writeFile(file,"unchanged");
  const session={email:"owner@example.invalid",method:"otp" as const,token:randomUUID(),expiresAt:Date.now()+300_000};
  const storage=join(configPath+".projects",digest(JSON.stringify([gateway,session.email])));
  const files=projectFiles(storage);
  const item:RecordEntry={id:randomUUID(),created:Date.now(),name:"Privater Ordner",root,
    identity:await directoryIdentity(root),privateRole:"developer",privateMinutes:"unlimited"};
  await files.add(item);
  const credential=join(storage,item.id+".credential");
  await writeFile(credential,"private credential",{mode:0o600});
  const team:Team={id:randomUUID(),name:"Test",members:[],projects:[]};
  const account={email:session.email,teams:[team]};
  const draft={name:item.name,teamId:team.id,limits:{minutes:15,people:[]}};
  const unexpected:string[]=[],prompts:string[]=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    if(url!==gateway+"/auth/projects"||init.method!=="GET")unexpected.push(String(url));
    return Response.json(account);
  });
  t.after(()=>assert.deepEqual(unexpected,[]));
  async function start(preferredTeamId=team.id,confirm=async()=>false){
    const panel=await createPanel({demo:false,gateway,session,configPath,preferredTeamId,
      confirm:async message=>{prompts.push(message);return confirm()}},async()=>assert.fail("No picker required"));
    t.after(()=>panel.close());
    return async(action:string,args={})=>await panel.request({action,...args}) as any;
  }
  return {item,account,team,draft,session,files,file,credential,prompts,start,gateway};
}

test("team hint grants nothing, conversion needs a validated explicit team and fresh limits",async t=>{
  const {item,account,team,draft,files,start}=await fixture(t);
  const unavailable=randomUUID(),run=await start(unavailable);
  assert.equal((await run("state")).preferredTeamId,unavailable);
  const id=item.id;
  await assert.rejects(run("prepare-team",{id,root:item.root}),/INVALID/);
  const {key,name,root,state}=await run("prepare-team",{id});
  assert.equal(name,item.name);
  assert.equal(root,item.root);
  assert.equal(state.preferredTeamId,unavailable);
  assert.equal(state.current,"");
  await assert.rejects(run("save",{key,name}),/TEAM/);
  await assert.rejects(run("save",{key,...draft,teamId:unavailable}),/TEAM/);
  await assert.rejects(run("save",{key,...draft,privateRole:"developer"}),/TEAM/);
  await assert.rejects(run("save",{key,...draft,privateSource:id}),/INVALID/);
  await assert.rejects(run("save",{key,...draft,limits:{minutes:15,people:[{id:randomUUID(),role:"reader"}]}}),/TEAM/);
  team.projects.push({id:randomUUID(),name,enabled:true});
  await assert.rejects(run("save",{key,...draft}),/DUPLICATE/);
  team.projects=[];
  account.teams=[];
  await assert.rejects(run("save",{key,...draft}),/TEAM/);
  account.teams=[team];
  await run("discard");
  await assert.rejects(run("save",{key,...draft}),/INVALID/);
  assert.deepEqual(await files.list(),[item]);
});

test("no new picker or inherited rights, original private mapping survives cancellation and restart",async t=>{
  const {item,draft,files,credential,file,prompts,gateway,start}=await fixture(t);
  const run=await start();
  const {key}=await run("prepare-team",{id:item.id});
  const result=await run("save",{...draft,key});
  assert.equal(result.records.length,1);
  const [next]=result.records;
  assert.equal(next.pending,true);
  assert.equal(next.fromPrivate,true);
  assert.equal(next.privateSource,undefined);
  assert.equal(next.privateRole,undefined);
  assert.equal(next.privateMinutes,undefined);
  assert.equal(next.teamId,draft.teamId);
  assert.equal(next.root,item.root);
  assert.deepEqual(next.limits,draft.limits);
  assert.notEqual(next.id,item.id);
  assert.equal(result.review,"");
  assert.equal(result.current,"");
  const saved=(await files.list()).find(row=>row.id===next.id)!;
  const url=new URL(projectReviewUrl(gateway,saved,saved.id));
  const payload=JSON.parse(Buffer.from(url.hash.slice("#projekt=".length),"base64url").toString());
  assert.equal(payload.deviceId,next.id);
  assert.equal(payload.replace,undefined);
  assert.equal(payload.privateSource,undefined);
  assert.ok(!JSON.stringify(payload).includes(item.id));
  await assert.rejects(run("prepare-team",{id:item.id}),/INVALID/);
  await assert.rejects(run("prepare-team",{id:next.id}),/INVALID/);
  await assert.rejects(run("connect",{id:item.id}),/INVALID/);
  await assert.rejects(run("connect",{id:next.id}),/CANCELLED/);
  assert.equal(prompts.length,1);
  assert.match(prompts[0],/Teamgeräte · Test/);
  assert.match(prompts[0],/Nur lesen/);
  const reopened=await start();
  assert.equal((await reopened("state")).records[0].fromPrivate,true);
  const restored=await reopened("remove",{id:next.id});
  assert.equal(restored.records[0].id,item.id);
  assert.deepEqual(await files.list(),[item]);
  assert.equal(await readFile(credential,"utf8"),"private credential");
  assert.equal(await readFile(file,"utf8"),"unchanged");
});

test("only the matching new team receipt retires the private mapping, including after restart",async t=>{
  const {item,team,draft,files,credential,file,start}=await fixture(t);
  const run=await start();
  const {key}=await run("prepare-team",{id:item.id});
  const {records:[next]}=await run("save",{...draft,key,name:"Neuer Teamname"});
  team.projects.push({id:randomUUID(),name:next.name,enabled:true,receipt:setupReceipt({...next,id:item.id})});
  const unmatched=(await run("refresh")).records[0];
  assert.equal(unmatched.setupIssue,"PROJECT_CONFLICT");
  assert.equal(unmatched.pending,true);
  assert.equal((await files.list()).length,2);
  const observer=await start();
  team.projects[0].receipt=setupReceipt(next);
  const again=await start();
  const confirmed=await again("state");
  assert.equal(confirmed.records.length,1);
  assert.equal(confirmed.records[0].projectId,team.projects[0].id);
  assert.equal(confirmed.records[0].pending,undefined);
  assert.equal(confirmed.records[0].fromPrivate,undefined);
  assert.deepEqual((await files.list()).map(p=>p.id),[next.id]);
  await assert.rejects(readFile(credential),{code:"ENOENT"});
  assert.equal(await readFile(file,"utf8"),"unchanged");
  await assert.rejects(run("remove",{id:next.id}));
  assert.equal((await files.list())[0].id,next.id);
  assert.equal((await observer("refresh")).records[0].projectId,team.projects[0].id);
});

test("another window cannot reuse an active or superseded private record, or an abandoned move",async t=>{
  const {item,draft,files,prompts,start}=await fixture(t);
  const first=await start(),second=await start(),before={id:item.id};
  const release=await files.claim(item.id);
  try{await assert.rejects(first("prepare-team",before),/BUSY/)}finally{release()}
  const a=await first("prepare-team",before),b=await second("prepare-team",before);
  const {records:[next]}=await first("save",{...draft,key:a.key});
  await assert.rejects(second("save",{...draft,key:b.key}),/CHANGED/);
  await assert.rejects(second("connect",before),/CHANGED/);
  await assert.rejects(second("remove",before),/CHANGED/);
  const stale=await start();
  const finalize=await files.claim(item.id);
  try{await assert.rejects(first("remove",{id:next.id}),/BUSY/)}finally{finalize()}
  await first("remove",{id:next.id});
  await assert.rejects(stale("connect",{id:next.id}),/TEAM/);
  assert.deepEqual(prompts,[]);
  assert.deepEqual(await files.list(),[item]);
});

test("a new folder at the same path or a changed account cannot replace a private mapping",async t=>{
  const {item,draft,files,start,account,session}=await fixture(t);
  const run=await start();
  account.email="another@example.invalid";
  await assert.rejects(run("prepare-team",{id:item.id}),/LOGIN/);
  account.email=session.email;
  const {key}=await run("prepare-team",{id:item.id});
  await rename(item.root,item.root+" old");
  await mkdir(item.root);
  await assert.rejects(run("save",{key,...draft}),/CHANGED/);
  await assert.rejects(run("prepare-team",{id:item.id}),/CHANGED/);
  assert.deepEqual(await files.list(),[item]);
});

test("two overlapping saves cannot issue two team identities for one private folder",async t=>{
  const {item,draft,files,start}=await fixture(t);
  const runs=await Promise.all([start(),start()]);
  const plans=[await runs[0]("prepare-team",{id:item.id}),await runs[1]("prepare-team",{id:item.id})];
  const results=await Promise.allSettled(runs.map((run,i)=>run("save",{...draft,key:plans[i].key})));
  const staged=(await files.list()).filter(p=>p.teamId);
  assert.ok(staged.length<=1);
  assert.equal(staged.length,results.filter(r=>r.status==="fulfilled").length);
  for(const result of results)if(result.status==="rejected")assert.match(result.reason.message,/BUSY|CHANGED/);
  if(!staged.length)await runs[0]("save",{...draft,key:plans[0].key});
  assert.equal((await files.list()).length,2);
});

test("loss of team access during the terminal prompt prevents any pairing",async t=>{
  const {item,draft,account,start,files}=await fixture(t);
  const run=await start(draft.teamId,async()=>{account.teams=[];return true});
  const {key}=await run("prepare-team",{id:item.id});
  const {records:[next]}=await run("save",{...draft,key});
  await assert.rejects(run("connect",{id:next.id}),/TEAM/);
  await run("remove",{id:next.id});
  assert.deepEqual(await files.list(),[item]);
});
