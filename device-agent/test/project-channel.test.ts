import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { projectCall, type ProjectIO } from "../src/project-channel.js";
import {
  accountProjects, checkDraft, directoryIdentity, projectFiles, projectReviewUrl, setupReceipt, verifyFolder,
  type Account, type Draft, type Limits, type RecordEntry, type Team,
} from "../src/project-records.js";

const gateway = "https://gateway.invalid", email = "owner@example.invalid";
const reader = randomUUID(), developer = randomUUID(), teamId = randomUUID();
const team: Team = {
  id: teamId, name: "Werkstatt",
  members: [
    {id:reader,name:"L••• · "+reader.slice(0,8),role:"reader"},
    {id:developer,name:"D••• · "+developer.slice(0,8),role:"developer"},
  ],
  projects:[{id:randomUUID(),name:"Handbuch",enabled:false}],
};
const limits: Limits = {minutes:15, people:[{id:reader,role:"reader"},{id:developer,role:"developer"}]};
const draft: Draft = {name:"Übersicht & Planung",teamId,limits};

async function setup(t: TestContext, shared = true) {
  const dir = await realpath(await mkdtemp(join(tmpdir(),"ops-project-")));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const root = join(dir,"Planung");
  await mkdir(root);
  await writeFile(join(root,"Notiz.txt"),"intern\nzweite Zeile");
  const item: RecordEntry = {
    ...(shared ? draft : {name:"Privat"}),
    id:randomUUID(), root, identity:await directoryIdentity(root), created:Date.now(),
  };
  const steps: string[][] = [], prompts: {question:string;deadline:number}[] = [];
  const ctx: ProjectIO = {
    item, email, epoch:randomUUID(), active:()=>true, verifyWrite:async()=>true,
    log:(action,target,status,by)=>{steps.push([action,target,status,by]);},
    confirm:async(question,deadline)=>{prompts.push({question,deadline}); return true;},
  };
  const args = (op:string, path:string, extra: Record<string,unknown> = {}) => ({
    teamId, root, teamEpoch:ctx.epoch, op, actor:"person@example.invalid", memberId:developer,accessId:randomUUID(),
    role:"developer", expiresAt:Date.now()+30_000, input:{path,...extra},
  });
  const run = (input:Record<string,unknown>) => projectCall(ctx,"team_file",input);
  return {dir,root,item,ctx,args,run,steps,prompts};
}

test("private projects only read the selected folder and log relative steps",async t=>{
  const {ctx,root,dir,steps,prompts} = await setup(t,false);
  const grant = {allowedDirs:[root],grantScopes:["read","write","shell"],permissionMode:"system-bypass"};
  const run = (op:string,path:string,extra={})=>projectCall(ctx,op,{...grant,path,...extra});
  await writeFile(join(dir,"outside.txt"),"outside");
  const list = await run("list_directory",".");
  assert.ok("entries" in list);
  assert.deepEqual(list.entries.map(e=>e.name),["Notiz.txt"]);
  const read = await run("read_file",join(root,"Notiz.txt"),{offset:1,limit:1});
  assert.ok("lines" in read);
  assert.deepEqual(read.lines,["zweite Zeile"]);
  assert.equal(read.path,"Notiz.txt");
  const info = await run("get_file_info","Notiz.txt");
  assert.ok("type" in info && info.type==="file");
  assert.equal(steps.length,3);
  for(const op of ["write_file","create_directory","edit_file","execute_command","team_file","plan_run"]){
    await assert.rejects(run(op,"neu",{content:"ignored"}));
  }
  for(const path of ["../outside.txt",join(dir,"outside.txt"),".hidden","x\n.txt"]){
    await assert.rejects(run("read_file",path));
  }
  await assert.rejects(run("read_file","Notiz.txt",{grantScopes:["system-read"]}));
  await assert.rejects(run("read_file","Notiz.txt",{allowedDirs:[dir]}));
  ctx.active=()=>false;
  await assert.rejects(run("read_file","Notiz.txt"));
  assert.equal(prompts.length,0);
  assert.ok(steps.slice(3).every(([, ,status])=>status==="Abgelehnt"));
  assert.ok(!JSON.stringify(steps).includes(dir));
  assert.doesNotMatch(JSON.stringify(steps),/zweite Zeile|@|outside/);
  assert.deepEqual(await readdir(root),["Notiz.txt"]);
});

test("private writes require local opt-in, a single-folder ask grant and a new approval per change",async t=>{
  const {ctx,root,dir,item,prompts,steps} = await setup(t,false);
  const grant={permissionMode:"ask",allowedDirs:[root],grantScopes:["read","write"]};
  const run=(op:string,path:string,extra={})=>projectCall(ctx,op,{...grant,path,...extra});
  await assert.rejects(run("create_directory","Entwurf"));
  item.privateRole="reader";
  await assert.rejects(run("create_directory","Entwurf",{role:"developer"}));
  item.privateRole="developer";
  item.privateMinutes="unlimited";
  for(const patch of [
    {permissionMode:undefined},{permissionMode:"system-bypass"},{allowedDirs:[root,dir]},
    {grantScopes:["read"]},{grantScopes:["write"]},{grantScopes:["read","write","shell"]},
  ])await assert.rejects(run("create_directory","Entwurf",patch));
  for(const op of ["execute_command","team_file","delete_file","plan_run"]){
    await assert.rejects(run(op,"Notiz.txt"));
  }
  await assert.rejects(run("create_directory",join(dir,"Outside")));
  assert.equal(prompts.length,0);
  await run("create_directory","Entwurf");
  const path="Entwurf/Notiz.txt";
  const created=await run("write_file",join(root,path),{content:"Entwurf"});
  assert.ok("sha256" in created);
  await run("edit_file",path,{expectedSha256:created.sha256,oldText:"Entwurf",newText:"Text"});
  assert.equal(prompts.length,3);
  assert.ok(prompts.every(p=>p.question.includes("Meine Geräte · Ordner")&&!p.question.includes(dir)));
  ctx.confirm=async()=>false;
  await assert.rejects(run("write_file","Nein.txt",{content:"Nein",approved:true}));
  assert.deepEqual(steps.slice(-2).map(s=>s[2]),["Bestätigung nötig","Abgelehnt"]);
  assert.equal(await readFile(join(root,path),"utf8"),"Text");
  assert.deepEqual((await readdir(root)).sort(),["Entwurf","Notiz.txt"]);
  assert.ok(!JSON.stringify(steps).includes(dir));
});

test("private calls respect the original deadline, including during a prompt",async t=>{
  const {ctx,root,item,prompts}=await setup(t,false);
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  item.privateRole="developer";
  item.privateMinutes=1;
  const grant={permissionMode:"ask",allowedDirs:[root],grantScopes:["read","write"]};
  const read=()=>projectCall(ctx,"read_file",{...grant,path:"Notiz.txt",expiresAt:now+30000});
  const write=()=>projectCall(ctx,"write_file",{...grant,path:"Neu.txt",content:"Text",expiresAt:now+30000});
  for(const invalid of [undefined,NaN,now,now-1,now+0.5,now+60001]){
    ctx.expiresAt=invalid;
    await assert.rejects(read());
    await assert.rejects(write());
  }
  assert.equal(prompts.length,0);
  ctx.expiresAt=now+60000;
  await read();
  await projectCall(ctx,"create_directory",{...grant,path:"Entwurf"});
  assert.equal(prompts.at(-1).deadline,now+30000);
  now+=55000;
  let offered=0;
  ctx.confirm=async(_,deadline)=>{offered=deadline;now+=5000;return true};
  await assert.rejects(write());
  assert.equal(offered,ctx.expiresAt);
  assert.equal(now,ctx.expiresAt);
  await assert.rejects(read());
  await assert.rejects(write());
  assert.deepEqual((await readdir(root)).sort(),["Entwurf","Notiz.txt"]);
});

test("team request must match the local team, current epoch, root, membership and role",async t=>{
  const {args,run,ctx,dir,root,steps,prompts} = await setup(t);
  const read = {...args("read_file","Notiz.txt"),memberId:reader,role:"reader"};
  const result = await run(read);
  assert.ok("lines" in result && result.lines[0]==="intern");
  assert.deepEqual(steps,[["Datei lesen","Notiz.txt","Erledigt","Team · "+reader.slice(0,8)]]);
  for(const patch of [
    {teamId:randomUUID()},{teamEpoch:randomUUID()},{memberId:randomUUID()},
    {root:dir},{expiresAt:Date.now()-1},{actor:""},{op:"execute_command"},
  ]) await assert.rejects(run({...read,...patch}));
  await assert.rejects(projectCall(ctx,"read_file",read));
  const write = args("write_file","Neu.txt",{content:"ignored"});
  await assert.rejects(run({...write,memberId:reader}));
  await assert.rejects(run({...write,role:"reader"}));
  await assert.rejects(run(args("read_file",join(root,"Notiz.txt"))));
  ctx.active=()=>false;
  await assert.rejects(run(write));
  assert.ok(steps.slice(1).every(([, ,status])=>status==="Abgelehnt"));
  assert.equal(prompts.length,0);
  assert.deepEqual(await readdir(root),["Notiz.txt"]);
});

test("team writes require fresh confirmation and keep the file unchanged on a stale edit",async t=>{
  const {args,run,root,prompts,steps,ctx} = await setup(t);
  await run(args("create_directory","Entwurf"));
  const path = "Entwurf/Text.txt";
  const request = args("write_file",path,{content:"Original"});
  const created = await run(request);
  assert.ok("sha256" in created);
  assert.equal(prompts[1].deadline,request.expiresAt);
  assert.ok(prompts[1].question.includes(path));
  const change = args("edit_file",path,{oldText:"Original",newText:"Bearbeitet",expectedSha256:created.sha256});
  await run(change);
  assert.equal(await readFile(join(root,path),"utf8"),"Bearbeitet");
  assert.equal(prompts.length,3);
  assert.deepEqual(steps.map(s=>s[2]),Array(3).fill(["Bestätigung nötig","Erledigt"]).flat());
  await assert.rejects(run(change),{code:"CONFLICT"});
  ctx.confirm=async()=>false;
  await assert.rejects(run(args("write_file","Nein.txt",{content:"Abgelehnt"})));
  assert.deepEqual(steps.slice(-2).map(s=>s[2]),["Bestätigung nötig","Abgelehnt"]);
  assert.doesNotMatch(JSON.stringify(steps),/Original|Bearbeitet|@/);
  assert.equal(await readFile(join(root,path),"utf8"),"Bearbeitet");
  assert.deepEqual((await readdir(root)).sort(),["Entwurf","Notiz.txt"]);
});

test("disconnect or folder replacement while confirming a team write cancels it",async t=>{
  const {root,dir,args,run,ctx,item} = await setup(t);
  const request = args("write_file","Neu.txt",{content:"draft"});
  let online=true;
  ctx.active=()=>online;
  ctx.confirm=async()=>{online=false; return true;};
  await assert.rejects(run(request));
  online=true;
  const old = join(dir,"Old");
  ctx.confirm=async()=>{await rename(root,old); await mkdir(root); return true;};
  await assert.rejects(run(request));
  await assert.rejects(verifyFolder(item),{message:"CHANGED"});
  await assert.rejects(run(args("list_directory",".")));
  assert.deepEqual(await readdir(root),[]);
  assert.deepEqual(await readdir(old),["Notiz.txt"]);
});

test("review URL binds the chosen team, folder digest and limits without leaking the folder",async t=>{
  const {root,item} = await setup(t);
  const url = new URL(projectReviewUrl(gateway,item,item.id));
  assert.equal(url.origin,gateway);
  assert.equal(url.pathname,"/teams");
  assert.deepEqual(Object.fromEntries(url.searchParams),{team:teamId,view:"add",device:item.id,einrichtung:"1"});
  assert.match(url.hash,/^#projekt=[A-Za-z0-9_-]+$/);
  const payload = JSON.parse(Buffer.from(url.hash.slice("#projekt=".length),"base64url").toString("utf8"));
  assert.deepEqual(payload,{...draft,deviceId:item.id,rootHash:createHash("sha256").update(root).digest("hex")});
  assert.ok(!url.search.includes(reader) && !url.search.includes(developer));
  assert.throws(()=>projectReviewUrl(gateway,{...item,teamId:undefined,limits:undefined},item.id));
  assert.throws(()=>projectReviewUrl(gateway,item,"not-a-device"));
  assert.throws(()=>projectReviewUrl(gateway,item,randomUUID()),{message:"INVALID"});
});

test("local limits may narrow a team role but cannot promote, duplicate or transfer a membership",()=>{
  assert.deepEqual(checkDraft({name:"  Privat  "},[]),{name:"Privat"});
  assert.deepEqual(checkDraft(draft,[team]),draft);
  const reduced: Draft = {...draft,limits:{minutes:60,people:[{id:developer,role:"reader"}]}};
  assert.deepEqual(checkDraft(reduced,[team]),reduced);
  for(const invalid of [
    {...draft,limits:undefined},{...draft,teamId:undefined},{...draft,teamId:randomUUID()},
    {...draft,limits:{minutes:15,people:[{id:reader,role:"developer"}]}},
    {...draft,limits:{minutes:15,people:[{id:randomUUID(),role:"reader"}]}},
    {...draft,limits:{minutes:15,people:[limits.people[0],limits.people[0]]}},
    {...draft,limits:{minutes:52_560_001,people:[]}},
    {name:"/private/path"},{name:"mail@example.invalid"},{name:""},
  ]) assert.throws(()=>checkDraft(invalid as Draft,[team]));
});

test("project durations accept only whole minutes within bounds or explicit unlimited",()=>{
  for(const minutes of [1,999,52_560_000,"unlimited"] as const){
    const privateDraft:Draft={name:"Test",privateRole:"reader",privateMinutes:minutes};
    const shared:Draft={...draft,limits:{minutes,people:[{id:reader,role:"reader",minutes}]}};
    assert.deepEqual(checkDraft(privateDraft,[]),privateDraft);
    assert.deepEqual(checkDraft(shared,[team]),shared);
  }
  for(const minutes of [0,-1,1.5,52_560_001,NaN,Infinity,"1","UNLIMITED",true,null,[],{}]){
    for(const bad of [
      {name:"Privat",privateMinutes:minutes},
      {...draft,limits:{...limits,minutes}},
      {...draft,limits:{...limits,people:[{id:reader,role:"reader",minutes}]}},
    ])assert.throws(()=>checkDraft(bad as Draft,[team]));
  }
  for(const bad of [
    {name:"Privat",privateRole:"owner"},{name:"Privat",privateRole:null},
    {...draft,privateRole:"reader"},{...draft,privateMinutes:"unlimited"},
  ])assert.throws(()=>checkDraft(bad as Draft,[team]));
});

test("private rights and personalised team durations persist and bind the exact review receipt",async t=>{
  const {dir,item}=await setup(t,false);
  const files=projectFiles(join(dir,"records"));
  await assert.rejects(files.add({...item,privateMinutes:0}));
  await files.add(item);
  assert.deepEqual(await files.list(),[item]);
  await files.remove(item.id);
  item.privateRole="developer";
  item.privateMinutes=125;
  await files.add(item);
  assert.deepEqual(await files.list(),[item]);
  const shared:RecordEntry={...item,...draft,id:randomUUID(),privateRole:undefined,privateMinutes:undefined};
  const hash=(minutes:number|"unlimited",...override:(number|"unlimited")[])=>createHash("sha256")
    .update(JSON.stringify([teamId,shared.id,shared.root,minutes,[[reader,"reader"],[developer,"developer",...override]]]))
    .digest("hex");
  assert.equal(setupReceipt(shared),hash(15));
  for(const [minutes,override] of [[15,"unlimited"],["unlimited",1],[15,75]] as const){
    shared.limits={minutes,people:[limits.people[0],{...limits.people[1],minutes:override}]};
    await files.add(shared);
    const restored=(await files.list()).find(e=>e.id===shared.id);
    assert.ok(restored);
    assert.deepEqual(restored.limits,shared.limits);
    assert.ok(!("privateRole" in restored)&&!("privateMinutes" in restored));
    assert.equal(setupReceipt(restored),hash(minutes,override));
    assert.notEqual(setupReceipt(restored),hash(minutes));
    const url=new URL(projectReviewUrl(gateway,restored,restored.id));
    const payload=JSON.parse(Buffer.from(url.hash.slice("#projekt=".length),"base64url").toString("utf8"));
    assert.deepEqual(payload.limits,shared.limits);
    await files.remove(shared.id);
  }
});

test("local project records round-trip and reject foreign identifiers and linked folders",async t=>{
  const {dir,item,root} = await setup(t);
  const store = join(dir,"records"), files = projectFiles(store);
  assert.deepEqual(await files.list(),[]);
  await files.add(item);
  await assert.rejects(files.add({...item,name:"Überschrieben"}));
  assert.deepEqual(await readdir(store),[item.id+".json"]);
  assert.deepEqual(await files.list(),[item]);
  await assert.rejects(files.remove("../Planung/Notiz"),{message:"INVALID"});
  if(process.platform!=="win32"){
    assert.equal((await lstat(join(store,item.id+".json"))).mode & 0o077,0);
    const alias = join(dir,"Alias");
    await symlink(root,alias);
    await assert.rejects(directoryIdentity(alias));
    await chmod(store,0o755);
    await assert.rejects(files.list(),{message:"STORE"});
    await chmod(store,0o700);
  }
  await files.remove(item.id);
  assert.deepEqual(await files.list(),[]);
  assert.deepEqual(await readdir(root),["Notiz.txt"]);
});

test("removing a paired project clears exactly its local credential and preserves user files",async t=>{
  const {dir,item,root} = await setup(t);
  const store = join(dir,"records"), files = projectFiles(store);
  const credential = join(store,item.id+".credential");
  const other = join(store,randomUUID()+".credential");
  await files.add(item);
  await writeFile(credential,"project fixture",{mode:0o600});
  await writeFile(other,"unrelated fixture",{mode:0o600});
  await files.remove(item.id);
  await assert.rejects(lstat(credential),{code:"ENOENT"});
  assert.deepEqual(await files.list(),[]);
  assert.equal(await readFile(other,"utf8"),"unrelated fixture");
  assert.equal(await readFile(join(root,"Notiz.txt"),"utf8"),"intern\nzweite Zeile");
});

test("account lookup stays bound to the signed-in email and discards unrecognised response fields",async()=>{
  const session = {email,token:randomUUID(),method:"otp" as const,expiresAt:Date.now()+60_000};
  const account: Account = {email,teams:[team]};
  let calls=0;
  const request:typeof fetch=async(url,init)=>{
    calls++;
    assert.equal(url,gateway+"/auth/projects");
    assert.equal(init.method,"GET");
    assert.equal(init.redirect,"error");
    assert.equal(new Headers(init.headers).get("authorization"),"Bearer "+session.token);
    return Response.json({email,teams:[{...team,deviceId:"ignored",members:team.members.map(m=>({...m,email}))}]});
  };
  assert.deepEqual(await accountProjects(gateway,session,request),account);
  await assert.rejects(accountProjects(gateway,{...session,expiresAt:0},request),{message:"LOGIN"});
  assert.equal(calls,1);
  const load=(data: unknown)=>accountProjects(gateway,session,async()=>Response.json(data));
  await assert.rejects(load({...account,email:"other@example.invalid"}),{message:"LOGIN"});
  await assert.rejects(load({email,teams:[team,team]}));
  await assert.rejects(load({email,teams:[{...team,members:[{...team.members[0],name:email}]}]}));
  await assert.rejects(load({email,teams:[{...team,projects:[{...team.projects[0],enabled:1}]}]}));
  await assert.rejects(accountProjects(gateway,session,async()=>new Response("",{status:401})),{message:"LOGIN"});
  await assert.rejects(accountProjects(gateway,session,async()=>new Response("",{status:404})),{message:"OFFLINE"});
});
