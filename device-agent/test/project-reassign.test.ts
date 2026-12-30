import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createPanel } from "../src/project-panel.js";
import { digest, directoryIdentity, linkedProject, projectFiles, projectReviewUrl, setupReceipt,
  type AccountProject, type RecordEntry, type Team } from "../src/project-records.js";
import { projectPage } from "../src/project-view.js";

async function setup(t:TestContext){
  const dir=await realpath(await mkdtemp(join(tmpdir(),"ops-team-reassign-")));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,"Ordner");
  await mkdir(root);
  const session={email:"own@example.invalid",token:randomUUID(),method:"otp" as const,expiresAt:Date.now()+120_000};
  const gateway="http://127.0.0.1:1",configPath=join(dir,"test.json");
  const storage=join(configPath+".projects",digest(JSON.stringify([gateway,session.email])));
  const files=projectFiles(storage);
  const member=randomUUID(),joined=randomUUID(),teamId=randomUUID(),projectId=randomUUID();
  const item:RecordEntry={name:"Portal",id:randomUUID(),teamId,root,created:Date.now(),
    identity:await directoryIdentity(root),limits:{minutes:25,people:[{id:member,role:"developer",minutes:35}]}};
  await files.add(item);
  const credential=join(storage,item.id+".credential");
  await writeFile(credential,"old",{mode:0o600});
  const project:AccountProject={id:projectId,name:item.name,enabled:false,receipt:setupReceipt(item),
    terms:[{id:joined,mode:"auto",minutes:20,role:"reader"}]};
  const team:Team={id:teamId,name:"Team",members:[
    {id:member,name:"L",role:"developer"},{id:joined,name:"N",role:"developer"}],
    projects:[project,...Array.from({length:9},()=>({id:randomUUID(),name:"Buch",enabled:true}))]};
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(url,gateway+"/auth/projects");
    assert.equal(init.method,"GET");
    return Response.json({email:session.email,teams:[team]});
  });
  const prompts:string[]=[];
  const start=async()=>{
    const panel=await createPanel({demo:false,gateway,session,configPath,
      confirm:async(message)=>{prompts.push(message);return false}});
    t.after(()=>panel.close());
    return async(action:string,data={})=>await panel.request({action,...data}) as any;
  };
  const draft={name:item.name,teamId,limits:{minutes:45,people:[{id:joined,role:"reader",minutes:20}]}};
  return {start,project,item,team,member,joined,files,gateway,draft,prompts,credential};
}

test("update keeps the team and folder locked, verifies limits on save and never trusts form replacement IDs",async t=>{
  const {start,item,project,draft,joined,files}=await setup(t);
  const run=await start(),id=item.id;
  project.enabled=true;
  await assert.rejects(run("reassign",{id}),/TEAM/);
  project.enabled=false;
  const {key}=await run("reassign",{id});
  const save={...draft,key};
  await assert.rejects(run("save",{...save,name:"Fremd"}),/TEAM/);
  await assert.rejects(run("save",{key,name:item.name}),/TEAM/);
  await assert.rejects(run("save",{...save,replace:{projectId:randomUUID(),deviceId:id}}),/INVALID/);
  await assert.rejects(run("save",{...save,limits:{minutes:20,people:[{id:joined,role:"developer"}]}}),/TEAM/);
  project.restricted=[joined];delete project.terms;
  await assert.rejects(run("save",save),/TEAM/);
  project.restricted=[];
  project.id=randomUUID();
  await assert.rejects(run("save",save),/TEAM/);
  await run("discard");
  await assert.rejects(run("save",save),/INVALID/);
  assert.deepEqual(await files.list(),[item]);
});

test("a first team can be loaded without losing the chosen folder, never selecting a team implicitly",async t=>{
  const team:Team={id:randomUUID(),name:"Team",members:[],projects:[]};
  const teams:Team[]=[];
  const origin="http://127.0.0.1:41711";
  const account=async()=>({email:"alex@example.invalid",teams:structuredClone(teams)});
  const panel=await createPanel({demo:true,preview:{origin,account,initial:[],attach:async()=>()=>{}}});
  t.after(()=>panel.close());
  const run=async(action:string,data={})=>await panel.request({action,...data}) as any;
  assert.equal((await run("state")).teamSetup,origin+"/teams?view=create");
  const {key,root}=await run("sample");
  teams.push(team);
  const after=await run("refresh");
  assert.equal(after.teamSetup,origin+"/teams");
  assert.equal(after.records.length,0);
  assert.equal(after.current,"");
  const {records:[record]}=await run("save",{key,name:"Kunde",teamId:team.id,limits:{minutes:15,people:[]}});
  assert.equal(record.root,root);
  assert.equal(record.teamId,team.id);
  assert.equal(team.projects.length,0);
});

test("project titles use the same comparison as the portal before saving or pairing",async t=>{
  const panel=await createPanel({demo:true});
  t.after(()=>panel.close());
  const run=async(action:string,data={})=>await panel.request({action,...data}) as any;
  const {account:{teams:[team]}}=await run("state");
  const {key}=await run("sample");
  const data={key,teamId:team.id,limits:{minutes:15,people:[]}};
  await assert.rejects(run("save",{...data,name:"Ｋｕｎｄｅｎｐｏｒｔａｌ"}),/DUPLICATE/);
  await assert.rejects(run("save",{...data,name:"\ufe0f"}),/NAME/);
  const state=await run("save",{...data,name:"Straße  West"});
  assert.equal(state.records[0].name,"Straße  West");
  const next=await run("sample");
  await assert.rejects(run("save",{key:next.key,name:"STRASSE West"}),/DUPLICATE/);
  assert.equal((await run("state")).current,"");
});

test("new credential is independent and the previous mapping survives cancellation and local restart",async t=>{
  const {start,item,project,draft,files,credential,gateway,prompts}=await setup(t);
  const run=await start(),id=item.id;
  const {key}=await run("reassign",{id});
  const result=await run("save",{...draft,key});
  assert.equal(result.records.length,1);
  const [staged]=result.records;
  assert.equal(staged.pending,true);
  assert.notEqual(staged.id,id);
  assert.equal(staged.root,item.root);
  assert.match(staged.members,/view=members/);
  const next=(await files.list()).find(e=>e.id===staged.id);
  const url=new URL(projectReviewUrl(gateway,next,next.id));
  const payload=JSON.parse(Buffer.from(url.hash.slice("#projekt=".length),"base64url").toString("utf8"));
  assert.deepEqual(payload.replace,{projectId:project.id,deviceId:id});
  assert.equal(payload.deviceId,staged.id);
  assert.equal(payload.rootHash,digest(item.root));
  assert.equal(payload.root,undefined);
  assert.deepEqual(payload.limits,draft.limits);
  await assert.rejects(run("connect",{id}),/INVALID/);
  await assert.rejects(run("connect",{id:staged.id}),/CANCELLED/);
  assert.equal(prompts.length,1);
  assert.match(prompts[0],/neuen Teamrechte/);
  const reopened=await start();
  assert.equal((await reopened("state")).records[0].pending,true);
  const rolledBack=await reopened("remove",{id:staged.id});
  assert.equal(rolledBack.records[0].id,id);
  assert.deepEqual(await files.list(),[item]);
  assert.equal(await readFile(credential,"utf8"),"old");
});

test("only the new receipt for the original project retires the old pairing, even in a team at capacity",async t=>{
  const {start,item,project,draft,files,credential,team}=await setup(t);
  const run=await start();
  const {key}=await run("reassign",{id:item.id});
  const {records:[next]}=await run("save",{...draft,key});
  const projectId=project.id;
  project.receipt=setupReceipt(next);
  project.id=randomUUID();
  assert.equal((await run("refresh")).records[0].pending,true);
  await assert.rejects(run("connect",{id:next.id}),/TEAM/);
  assert.equal((await files.list()).length,2);
  project.id=projectId;
  const updated=await run("refresh");
  assert.equal(updated.records[0].projectId,projectId);
  assert.ok(!updated.records[0].pending);
  assert.equal((await files.list()).length,1);
  assert.equal(team.projects.length,10);
  await assert.rejects(readFile(credential),{code:"ENOENT"});
  const again=await start();
  assert.equal((await again("reassign",{id:next.id})).state.records[0].id,next.id);
});

test("a departed UUID may be stripped from the receipt, but a name or a new membership never inherits rights",async t=>{
  const {team,project,item,joined}=await setup(t);
  project.receipt=setupReceipt({...item,limits:{...item.limits,people:[]}});
  assert.equal(linkedProject(item,team),undefined);
  team.members.shift();
  assert.equal(linkedProject(item,team)?.id,project.id);
  project.receipt=setupReceipt({...item,limits:{...item.limits,people:[{id:joined,role:"developer",minutes:35}]}});
  assert.equal(linkedProject(item,team),undefined);
  project.receipt=setupReceipt(item);
  team.projects[1].receipt=project.receipt;
  assert.equal(linkedProject(item,team),undefined);
});

test("demo invitations use only the exact loopback preview, and never appear in live setup",()=>{
  const old=process.env.OPS_INVITATION_DEMO_URL;
  try{
    process.env.OPS_INVITATION_DEMO_URL="http://127.0.0.1:41218/teams";
    assert.match(projectPage("abc",true),/href="http:\/\/127\.0\.0\.1:41218\/teams"/);
    assert.ok(!projectPage("abc",false).includes("127.0.0.1:41218"));
    for(const bad of ["https://example.invalid/teams","http://127.0.0.1:66500/teams","http://127.0.0.1:1/teams?evil"]){
      process.env.OPS_INVITATION_DEMO_URL=bad;
      assert.ok(!projectPage("abc",true).includes(bad));
    }
  }finally{
    if(old===undefined)delete process.env.OPS_INVITATION_DEMO_URL;
    else process.env.OPS_INVITATION_DEMO_URL=old;
  }
});

test("a second local window cannot replace the old mapping or reconnect an abandoned draft",async t=>{
  const {start,item,draft,prompts}=await setup(t);
  const first=await start(),second=await start();
  const before={id:item.id};
  const a=await first("reassign",before),b=await second("reassign",before);
  const {records:[next]}=await first("save",{...draft,key:a.key});
  await assert.rejects(second("save",{...draft,key:b.key}),/TEAM/);
  await assert.rejects(second("connect",before),/TEAM/);
  await assert.rejects(second("remove",before),/TEAM/);
  const third=await start();
  await first("remove",{id:next.id});
  await assert.rejects(third("connect",{id:next.id}),/TEAM/);
  assert.deepEqual(prompts,[]);
});

test("demo replaces local limits without adding another project and stays disconnected",async t=>{
  const panel=await createPanel({demo:true});
  t.after(()=>panel.close());
  const run=async(action:string,data={})=>await panel.request({action,...data}) as any;
  const {account:{teams:[team]}}=await run("state");
  const draft={name:"Seeblick",teamId:team.id,limits:{minutes:15,people:[]}};
  const {key}=await run("sample");
  const {records:[item]}=await run("save",{...draft,key});
  const {key:edit}=await run("reassign",{id:item.id});
  const result=await run("save",{...draft,key:edit,limits:{minutes:30,people:[{id:team.members[0].id,role:"developer"}]}});
  assert.equal(result.account.teams[0].projects.length,3);
  assert.equal(result.records.length,2);
  assert.equal(result.current,"");
  assert.equal(result.records[0].projectId,item.projectId);
  assert.notEqual(result.records[0].id,item.id);
  assert.equal(result.records[0].limits.people[0].role,"developer");
});

test("linked preview shares only confirmed sample mappings and never opens a real picker",async t=>{
  const team:Team={id:randomUUID(),name:"Werkstatt",projects:[],members:[]};
  let active:RecordEntry|undefined;
  const preview={
    origin:"http://127.0.0.1:40123",initial:[],
    account:async()=>({email:"alex@example.invalid",teams:structuredClone([team])}),
    attach:async(record:RecordEntry)=>{active=record;return ()=>{active=undefined}}
  };
  const noPicker=async()=>{throw Error("picker was opened")};
  await assert.rejects(createPanel({demo:true,preview:{...preview,origin:"https://example.invalid"}},noPicker),/INVALID/);
  const panel=await createPanel({demo:true,preview},noPicker);
  t.after(()=>panel.close());
  const run=async(action:string,data={})=>await panel.request({action,...data}) as any;
  await assert.rejects(run("pick"),/INVALID/);
  const first=await run("sample");
  const {records:[personal]}=await run("save",{key:first.key,name:"Mein Projekt"});
  await assert.rejects(run("connect",{id:personal.id}),/INVALID/);
  assert.equal(active,undefined);
  const {key}=await run("sample");
  const {records:[item]}=await run("save",{key,name:"Atelier",teamId:team.id,limits:{minutes:45,people:[]}});
  assert.equal(team.projects.length,0);
  const {review,synced}=await run("connect",{id:item.id});
  assert.equal(synced,false);
  assert.equal(new URL(review).origin,preview.origin);
  assert.equal(active.id,item.id);
  assert.equal(active.root,"/Beispiel/Seeblick 2");
  assert.ok(!JSON.stringify(active).includes(personal.name));
  team.projects.push({id:randomUUID(),name:item.name,enabled:true,receipt:digest("wrong")});
  const conflict=await run("refresh");
  assert.equal(conflict.synced,false);
  assert.equal(conflict.review,"");
  assert.equal(conflict.portal,"");
  assert.equal(conflict.records[0].setupIssue,"PROJECT_CONFLICT");
  team.projects[0].name="Different project";
  assert.match((await run("refresh")).review,/#projekt=/);
  team.projects[0].name=item.name;
  team.projects[0].receipt=setupReceipt(active);
  const result=await run("refresh");
  assert.equal(result.synced,true);
  assert.equal(result.records[0].setupIssue,undefined);
  assert.equal(result.review,"");
  assert.equal(result.records[0].projectId,team.projects[0].id);
  assert.equal((await run("stop",{id:item.id})).current,"");
  assert.equal(active,undefined);
});
