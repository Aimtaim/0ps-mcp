import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runTool, type ToolContext } from "../src/tools.js";
import { configureRecovery, listRecovery, recoveryRoot } from "../src/recovery-store.js";
import { handleRecovery } from "../src/recovery.js";
import { recoveryCode, recoveryQuestion } from "../src/startup-handler.js";
import { decryptRawPayload } from "../src/verlauf-crypto.js";

const deviceId = "fixture-device";
const hash = (data: string) => createHash("sha256").update(data).digest("hex");
const opts = {enabled:true, days:7, maxMiB:10};
async function fixture(t:TestContext, enabled=true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "0ps-changes-")));
  const docs=join(root,"docs"), trashDir=join(root,"trash"), path=join(docs,"a.txt");
  await mkdir(docs);
  const env = {
    LOCALBRIDGE_CONFIG_DIR:join(root,"config"), LOCALBRIDGE_VERLAUF_PASSWORT:"only-fixture-data",
    LOCALBRIDGE_VERLAUF_PASSWORT_FILE:join(root,"password"), LOCALBRIDGE_VERLAUF_SALT_FILE:join(root,"salt"),
  };
  const original = {...process.env};
  Object.assign(process.env,env);
  t.after(async () => {
    for (const k in env) if (original[k] === undefined) delete process.env[k]; else process.env[k]=original[k];
    await rm(root,{recursive:true,force:true});
  });
  const dirs=[docs], ctx:ToolContext={scopes:["read","write"], permissionMode:"folder-bypass",
    recoveryDevice:deviceId,recoveryDirs:dirs,trashDir};
  if (enabled) await configureRecovery(deviceId,opts);
  const call = (tool:string,args:Record<string,unknown>,extra:ToolContext={}) =>
    runTool(tool,args,dirs,{...ctx,...extra}) as Promise<any>;
  const recover = (action:string,ids:string[],confirm=async (_:string,_preview?:string)=>true) =>
    handleRecovery({action,ids,allowedDirs:dirs},{deviceId,allowedDirs:dirs,active:()=>true,confirm,canWrite:true,trashDir});
  return {root,docs,path,call,recover};
}

test("read-only proposals and optimistic conflicts before and during a prompt", async t => {
  const {path,call}=await fixture(t);
  await writeFile(path,"first");
  const edit = {path,oldText:"first",newText:"second"};
  const info=await call("get_file_info",{path,proposal:{tool:"edit_file", ...edit}});
  assert.equal(info.sha256,hash("first"));
  assert.match(info.preview,/first/);
  assert.match(info.preview,/second/);
  assert.equal(await readFile(path,"utf8"),"first");
  assert.equal((await call("read_file",{path})).sha256,info.sha256);
  assert.equal((await call("get_file_info",{path,hash:true})).sha256,info.sha256);
  await assert.rejects(call("edit_file",{...edit,expectedSha256:info.sha256},{
    confirmation:"Ask",confirmTool:async (_,__,reason)=>{
      assert.ok(reason.includes(info.preview)); await writeFile(path,"third"); return true;
    }
  }),{code:"CONFLICT"});
  await assert.rejects(call("write_file",{path,content:"stale",overwrite:true,expectedSha256:info.sha256}),{code:"CONFLICT"});
  assert.equal(await readFile(path,"utf8"),"third");
  assert.deepEqual(await listRecovery(deviceId),[]);
});

test("restoration follows append, overwrite, copy, move and delete in reverse order", async t=>{
  const {docs,path,call,recover}=await fixture(t);
  await writeFile(path,"base"); await chmod(path,0o640);
  const target=join(docs,"target"), other=join(docs,"other");
  await writeFile(target,"previous");
  await writeFile(other,"to replace");
  const append=await call("write_file",{path,content:"!",append:true});
  assert.equal(append.recovery,"saved");assert.equal(append.writtenBytes,1);
  const args={source:path,destination:target,overwrite:true};
  const p=await call("get_file_info",{path,proposal:{...args,tool:"copy_file"}});
  assert.equal(p.destinationSha256,hash("previous"));
  await assert.rejects(call("copy_file",{...args,expectedDestinationSha256:hash("other")}),{code:"CONFLICT"});
  const copy=await call("copy_file",{...args,expectedSha256:p.sha256,expectedDestinationSha256:p.destinationSha256});
  assert.equal(copy.verified,true);
  await call("move_file",{source:target,destination:other,overwrite:true});
  await call("delete_file",{path:other,confirm:true});
  const records=await listRecovery(deviceId);
  assert.deepEqual(records.map(r=>r.tool),["delete_file","move_file","copy_file","write_file"]);
  for (const {id} of records) assert.equal((await recover("restore",[id])).ok,true);
  assert.equal(await readFile(other,"utf8"),"to replace");
  assert.equal(await readFile(target,"utf8"),"previous");
  assert.equal(await readFile(path,"utf8"),"base");
  if(process.platform!=="win32")assert.equal((await stat(path)).mode&0o777,0o640);
});

test("no hidden client opt-in, no journal access via tools and fail closed when storage fails", async t=>{
  const {root,path,call}=await fixture(t,false);
  const result=await call("write_file",{path,content:"private",recoveryDevice:deviceId,enabled:true});
  assert.equal(result.recovery,"disabled");
  await assert.rejects(lstat(recoveryRoot()),{code:"ENOENT"});
  await configureRecovery(deviceId,opts);
  const elevated:ToolContext={permissionMode:"system-bypass",scopes:["system-read","system-write","system-secrets"]};
  await assert.rejects(runTool("list_directory",{path:recoveryRoot()},[root],elevated),{code:"FORBIDDEN"});
  await assert.rejects(runTool("write_file",{path:join(recoveryRoot(),"x"),content:"x"},[root],elevated),{code:"FORBIDDEN"});
  await assert.rejects(call("edit_file",{path,allowedDirs:[],oldText:"private",newText:"bad"}),{code:"FORBIDDEN"});
  await assert.rejects(call("delete_file",{path,confirm:true},{confirmation:"Ask",confirmTool:async()=>false}),{code:"PERMISSION_REQUIRED"});
  delete process.env.LOCALBRIDGE_VERLAUF_PASSWORT;
  await assert.rejects(call("write_file",{path,content:"bad",overwrite:true}),{code:"PASSWORD_MISSING"});
  assert.equal(await readFile(path,"utf8"),"private");
});

test("a plan run through the tool runner is held to the mode of the device", async t=>{
  const {docs,path,call}=await fixture(t);
  await writeFile(path,"before");
  const enc=await call("plan_encrypt",{title:"Modes",approvalMode:"once",steps:[
    {tool:"write_file",args:{path,content:"after",overwrite:true}},
  ]});
  const asked:string[]=[];
  const run=(modes:ToolContext)=>call("plan_run",{blob:enc.blob,approvalMode:"once",planApproved:true,currentStep:0,
    grantScopes:["read","write"],allowedDirs:[docs]},
    {confirmTool:async tool=>{asked.push(tool);return false;},...modes});
  // The call names a mode without questions. A device that asks still asks, and the no stands.
  assert.equal((await run({permissionMode:"folder-bypass",localPermissionMode:"ask"})).status,"failed");
  assert.deepEqual(asked,["write_file"]);
  // A device that only reads refuses without a question.
  assert.equal((await run({permissionMode:"folder-bypass",localPermissionMode:"read-only"})).status,"failed");
  assert.deepEqual(asked,["write_file"]);
  assert.equal(await readFile(path,"utf8"),"before");
  // Device and call agree on a mode without questions.
  assert.equal((await run({permissionMode:"folder-bypass",localPermissionMode:"folder-bypass"})).status,"completed");
  assert.deepEqual(asked,["write_file"]);
  assert.equal(await readFile(path,"utf8"),"after");
});

test("plan confirmations use actual preview, restore group requires local approval and matches desktop code", async t=>{
  const {docs,path,call,recover}=await fixture(t);
  const enc=await call("plan_encrypt",{title:"Example",approvalMode:"once",steps:[
    {tool:"write_file",args:{path,content:"first",recoveryGroup:"injected"}},
    {tool:"edit_file",args:{path,oldText:"first",newText:"final"}},
  ]});
  const prompts:string[]=[];
  const done=await call("plan_run",{blob:enc.blob,approvalMode:"once",planApproved:true,currentStep:0,
    recoveryGroup:"real-plan",grantScopes:["write","read"],allowedDirs:[docs]},
    {permissionMode:"ask",confirmTool:async (_,__,reason)=>{prompts.push(reason);return true;}});
  assert.equal(done.status,"completed");assert.equal(prompts.length,2);
  assert.ok(prompts[1].includes("final"));
  const records=await listRecovery(deviceId);
  assert.equal(records.length,2);assert.ok(records.every(r=>r.group==="real-plan"));
  const ids=records.map(r=>r.id);
  const view=await recover("preview",ids);
  const {preview}=await decryptRawPayload<{preview:string}>(view.blob as string);
  assert.ok(!JSON.stringify(view).includes(path));
  await assert.rejects(recover("restore",ids,async()=>false),{code:"PERMISSION_DENIED"});
  assert.equal(await readFile(path,"utf8"),"final");
  let confirmed=0;
  await recover("restore",ids,async (_,actual)=>{
    assert.equal(actual,preview);
    const code=recoveryCode(actual);
    assert.equal(code,hash(preview).slice(0,8).toUpperCase());
    const label=recoveryQuestion({action:"restore",ids},true,actual);
    assert.ok(label.includes(code)&&!label.includes(path));
    confirmed++;
    return true;
  });
  assert.equal(confirmed,1);
  await assert.rejects(lstat(path),{code:"ENOENT"});
  await assert.rejects(call("plan_encrypt",{steps:[{tool:"device_recovery",args:{action:"list"}}]}),{code:"BAD_ARGS"});
});

test("only one of two parallel approvals can commit the same version",async t=>{
  const {path,call}=await fixture(t);
  await writeFile(path,"first");
  let ready=0, release:()=>void;
  const waiting=new Promise<void>(resolve=>{release=resolve;});
  const ctx={confirmation:"Ask",confirmTool:async()=>{if(++ready===2)release();await waiting;return true;}};
  const results=await Promise.allSettled(["one","two"].map(content=>
    call("write_file",{path,content,expectedSha256:hash("first"),overwrite:true},ctx)));
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results.find(r=>r.status==="rejected")?.reason.code,"CONFLICT");
  assert.equal((await listRecovery(deviceId)).length,1);
});
