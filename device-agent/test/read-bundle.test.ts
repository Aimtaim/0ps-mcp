
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HELLO_READ_FEATURES, runTool, type ToolContext } from "../src/tools.js";
import { runReadBundle } from "../src/read-bundle.js";
import { parseReadTasks } from "../src/read-bundle-input.js";
import { toolCategory } from "../src/permissions.js";

const task = {tool:"read_file",path:"note.md"};
const run = (tasks:unknown, dir:string, ctx:ToolContext={scopes:["read"],permissionMode:"read-only"}) =>
  runTool("read_bundle",{tasks},[dir],ctx) as Promise<Awaited<ReturnType<typeof runReadBundle>>>;

test("mixed reads match the five ordinary tools in order with one scan per bundle", async t => {
  const dir=await mkdtemp(join(tmpdir(),"bridge-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"note.md");
  await writeFile(path,"first\nsecond\nthird\n");
  for (const scan of [{tool:"search_file_contents",query:"SECOND"},{tool:"search_files",pattern:"*.md"}]) {
    const tasks=[{tool:"list_directory",path:dir},{...scan,path:dir,extensions:["md"]},
      {tool:"get_file_info",path},{tool:"read_file",path,offset:1,limit:1},{tool:"read_file",path,limit:2}];
    const b=await run(tasks,dir);
    assert.equal(b.succeeded,5); assert.equal(b.partial,false);
    for (const [i,{tool,...args}] of parseReadTasks(tasks).entries()) {
      const result=await runTool(tool,args,[dir],{scopes:["read"]});
      assert.deepEqual(b.results[i],{index:i,tool,ok:true,result});
    }
  }
  assert.equal(toolCategory("read_bundle"),"read");
});
test("validate the complete bundle first, no nested or privileged fields",async()=>{
  let reads=0;
  for (const bad of [{tool:"read_bundle",tasks:[task,task]}, {tool:"execute_command",command:"echo test"},
    {tool:"write_file"}, {tool:"get_task_status"}, {deviceId:"other"},{allowedDirs:["/"]},{grantScopes:["system-read"]},
    {permissionMode:"system-bypass"},{_verlaufMeta:{}},{encoding:"base64"},{limit:0},{offset:1.1},
    {tool:"get_file_info",limit:1},{tool:"search_files",pattern:"x",extensions:["md","../txt"]},
    {tool:"search_file_contents",query:""},{limit:101},{path:"\n"}]) {
    await assert.rejects(runReadBundle([task,{...task,...bad}],{scopes:["read"]},async()=>reads++),{code:"BAD_ARGS"});
  }
  assert.equal(reads,0);
  for(const invalid of [[],[task],Array(6).fill(task),[{...task,tool:"search_files",pattern:"a"},{...task,tool:"search_file_contents",query:"b"}]]) {
    assert.throws(()=>parseReadTasks(invalid),{code:"BAD_ARGS"});
  }
});
test("missing grants, deny and declined confirmation stop all reads",async()=>{
  let reads=0;
  const tasks=[task,{tool:"get_file_info",path:"second.md"}];
  const go=(ctx:ToolContext)=>runReadBundle(tasks,ctx,async()=>reads++);
  await assert.rejects(go({scopes:["write"]}),{code:"FORBIDDEN"});
  await assert.rejects(go({scopes:["system-read"],permissionMode:"system-bypass",localPermissionMode:"ask"}),{code:"FORBIDDEN"});
  const ctx:ToolContext={scopes:["read"],localPermissionMode:"custom",permissionMode:"system-bypass",
    permissionRules:{read:"deny",write:"deny",shell:"deny"}};
  await assert.rejects(go(ctx),{code:"PERMISSION_DENIED"});
  ctx.permissionRules!.read="ask";
  await assert.rejects(go(ctx),{code:"PERMISSION_REQUIRED"});
  const prompts:string[]=[];
  ctx.confirmTool=async (tool,args)=>{prompts.push(tool+":"+args.path);return prompts.length<2;};
  await assert.rejects(go(ctx),{code:"PERMISSION_REQUIRED"});
  assert.deepEqual(prompts,["read_file:note.md","get_file_info:second.md"]);
  assert.equal(reads,0);
});
test("per-item errors, secrets, symlink escapes, output budget and all failed",async t=>{
  const root=await mkdtemp(join(tmpdir(),"bridge-private-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {mkdir}=await import("node:fs/promises");
  const dir=join(root,"allowed");await mkdir(dir);
  const paths=["ok.md","profile.secret.md","large.txt","link","missing"].map(n=>join(dir,n));
  await writeFile(paths[0],"public");await writeFile(paths[1],"hidden_marker");
  await writeFile(paths[2],"x".repeat(15000));await writeFile(join(root,"outside"),"hidden_marker");
  await symlink(join(root,"outside"),paths[3]);
  const tasks=paths.map(path=>({...task,path}));
  const b=await run(tasks,dir);
  assert.equal(b.partial,true);assert.equal(b.succeeded,1);
  assert.equal(b.results[0].ok,true);assert.equal(b.results[2].ok,false);
  assert.doesNotMatch(JSON.stringify(b),/hidden_marker|x{40}/);
  assert.equal((await run(tasks.slice(1),dir)).ok,false);
  const denied=await run(tasks.slice(0,2),dir,{permissionMode:"system-bypass",scopes:["read","system-read","system-secrets"]});
  assert.equal(denied.succeeded,1);
});


const gitTasks = [{tool:"git_status",cwd:"/repo"},{tool:"git_diff",cwd:"/repo",stat:true},
  {tool:"git_log",cwd:"/repo"}];
test("new bundle reads require precise, bounded inputs and all local approvals", async()=>{
  const { describeAction }=await import("../src/permissions.js");
  assert.match(describeAction("git_diff",gitTasks[1]),/cwd=\/repo stat=true/);
  assert.deepEqual(parseReadTasks(gitTasks).map(t=>t.limit),[4000,4000,3]);
  const [status,diff,log]=gitTasks;
  for(const bad of [{...status,path:"x"},{...status,cwd:" "},{...log,limit:11},{...diff,stat:false},
    {tool:"git_diff",cwd:"/repo"},{...diff,staged:"true"},{...status,limit:999},{...diff,limit:8001},
    {...log,stat:true},{...status,bundleDeadline:1},{tool:"get_environment",name:"other"},
    {tool:"get_system_resources",path:"/tmp"},{tool:"classify_document",path:"x",limit:10},
    {tool:"parser_status",offset:0},{tool:"health_check",connection:{}}]) {
    assert.throws(()=>parseReadTasks([task,bad]),{code:"BAD_ARGS"});
  }
  for(const item of [...gitTasks,{tool:"classify_document",path:"x"},{tool:"health_check"}])
    assert.throws(()=>parseReadTasks([item,item]),{code:"BAD_ARGS"});
  let calls=0, confirmations=0;
  await assert.rejects(runReadBundle(gitTasks,{scopes:["read"],permissionMode:"custom",
    permissionRules:{read:"ask",write:"deny",shell:"deny"},confirmTool:async()=>++confirmations<3},
    async()=>++calls),{code:"PERMISSION_REQUIRED"});
  assert.equal(confirmations,3);assert.equal(calls,0);
});

test("simultaneous Git bundles share three slots, preserve order and isolate errors",async()=>{
  let active=0,peak=0;
  const go=()=>runReadBundle(gitTasks,{scopes:["read","system-secrets","shell"],permissionMode:"read-only"},
    async (tool,args,ctx)=>{
      assert.equal(args.cwd,"/repo");
      assert.deepEqual(ctx.scopes,["read"]);assert.ok(ctx.bundleDeadline);
      peak=Math.max(peak,++active);
      await new Promise(r=>setTimeout(r,tool==="git_status"?10:1));
      active--;
      if(tool==="git_diff")throw Object.assign(new Error("private"),{code:"TIMEOUT"});
      return {tool};
    });
  const all=await Promise.all([go(),go(),go()]);
  assert.equal(peak,3);assert.equal(active,0);
  for(const b of all) {
    assert.equal(b.partial,true);assert.equal(b.succeeded,2);
    assert.deepEqual(b.results.map(x=>x.tool),gitTasks.map(x=>x.tool));
    assert.deepEqual(b.results[1],{index:1,tool:"git_diff",ok:false,error:{code:"TIMEOUT"}});
  }
});

test("diagnostics preserve device metadata, mark unhealthy paths and advertise bundle support",async t=>{
  const root=await mkdtemp(join(tmpdir(),"bridge-diag-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const b=await run([{tool:"get_environment"},{tool:"health_check"}],join(root,"missing"),
    {scopes:["read"],permissionMode:"read-only",name:"test",deviceId:"x"});
  assert.equal(b.partial,true);
  const env=b.results[0].result as any;
  assert.equal(env.name,"test");assert.equal(env.deviceId,"x");
  const health=b.results[1];
  assert.ok("error" in health && health.error.code==="UNHEALTHY");
  assert.equal((health.result as any).allowedDirs[0].accessible,false);
  const caps=await runTool("get_capabilities",{},[root]) as any;
  assert.ok(caps.features.bundleTools.includes("git_diff"));
  assert.equal(caps.features.bundleTools.length,13);
  assert.deepEqual(HELLO_READ_FEATURES, {
    readBundle: caps.tools.includes("read_bundle"),
    scopedFocus: caps.features.scopedFocus,
    sourceSearch: caps.features.sourceSearch,
    bundleFocus: caps.features.bundleFocus,
    bundleTools: caps.features.bundleTools,
  });
  assert.ok(HELLO_READ_FEATURES.readBundle && HELLO_READ_FEATURES.bundleFocus);
});

test("a preview and classification share one unchanged extraction per call, and recheck after changes",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"bridge-doc-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"invoice.md");
  await writeFile(path,"Total 12");
  const tasks=[{tool:"classify_document",path},{tool:"read_file",path,limit:1}];
  const snapshots:unknown[]=[];
  const go=(change=false)=>runReadBundle(tasks,{scopes:["read"],permissionMode:"read-only"},
    async (tool,args,ctx)=>{
      if(change && tool==="read_file") await writeFile(path,"Total 155");
      const r=await runTool(tool,args,[dir],ctx);
      snapshots.push(ctx.bundleDocument?.value);
      return r;
    });
  assert.equal((await go()).succeeded,2);
  assert.ok(snapshots[0]);assert.equal(snapshots[0],snapshots[1]);
  const b=await go(true);
  assert.equal(b.succeeded,2);assert.notEqual(snapshots[2],snapshots[0]);assert.notEqual(snapshots[2],snapshots[3]);
  assert.deepEqual((b.results[1].result as any).lines,["Total 155"]);
  const {truncate}=await import("node:fs/promises");
  await truncate(path,20_000_001);
  const large=await run(tasks,dir);
  assert.ok(large.results.every(x=>"error" in x && x.error.code==="TOO_LARGE"));
});

test("Git bundle enforces repository root and does not disclose patch text",async t=>{
  const {execFileSync}=await import("node:child_process");
  const {mkdir}=await import("node:fs/promises");
  const cwd=await mkdtemp(join(tmpdir(),"bridge-git-"));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const sub=join(cwd,"sub");await mkdir(sub);
  const git=(...args:string[])=>execFileSync("git",["-c","core.hooksPath=/dev/null",...args],
    {cwd,stdio:"ignore",env:{PATH:process.env.PATH,HOME:cwd,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null"}});
  git("init","-q");
  await writeFile(join(sub,"note.md"),"nonpublic fixture\n");
  git("add","--","sub/note.md");
  const tasks=[{tool:"git_diff",cwd:sub,stat:true,staged:true},{tool:"git_status",cwd:sub}];
  const ok=await run(tasks,cwd);
  assert.equal(ok.succeeded,2);
  assert.match((ok.results[0].result as any).output,/note.md/);
  assert.doesNotMatch(JSON.stringify(ok),/nonpublic fixture/);
  assert.equal((await run(tasks,sub)).succeeded,0);
});
