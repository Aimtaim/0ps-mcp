import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configureRecovery, listRecovery, loadRecovery, prepareRecovery, pruneRecovery, recoveryRoot, recoverySettings,
  type RecoveryChange,
} from "../src/recovery-store.js";

const device="synthetic-pc", options={enabled:true,days:7,maxMiB:1};
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const storeDir=(id=device)=>join(recoveryRoot(),hash(id));
const entries=async()=> (await readdir(storeDir())).filter(f=>f.endsWith(".raw"));
const change=(path:string,value="private contents"):RecoveryChange=>({
  path, before:Buffer.from(value).toString("base64"), mode:0o640, afterSha256:hash("new text"),
});
async function fixture(t:TestContext) {
  const dir=await mkdtemp(join(tmpdir(),"0ps-recovery-"));
  const env={
    LOCALBRIDGE_CONFIG_DIR:dir,
    LOCALBRIDGE_VERLAUF_PASSWORT:"fixture-only",
    LOCALBRIDGE_VERLAUF_PASSWORT_FILE:join(dir,"no-file"),
    LOCALBRIDGE_VERLAUF_SALT_FILE:join(dir,"synthetic-salt"),
  };
  const previous=Object.keys(env).map(k=>[k,process.env[k]]);
  Object.assign(process.env,env);
  t.after(async()=>{
    for(const [key,value] of previous) {
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
    await rm(dir,{force:true,recursive:true});
  });
  return join(dir,"personal-note.txt");
}

test("off by default, validated opt-in on one device and no plaintext fallback",async t=>{
  const path=await fixture(t);
  const off={enabled:false,days:7,maxMiB:100};
  assert.deepEqual(await recoverySettings(device),off);
  assert.equal(await prepareRecovery(device,"edit_file",[change(path)]),null);
  await assert.rejects(lstat(recoveryRoot()),{code:"ENOENT"});
  for(const patch of [{days:0},{days:91},{days:2.5},{maxMiB:0},{maxMiB:1025},{maxMiB:NaN},{enabled:1}]) {
    await assert.rejects(configureRecovery(device,{...options,...patch} as typeof options),{code:"BAD_ARGS"});
  }
  delete process.env.LOCALBRIDGE_VERLAUF_PASSWORT;
  await assert.rejects(configureRecovery(device,options),{code:"PASSWORD_MISSING"});
  process.env.LOCALBRIDGE_VERLAUF_PASSWORT="fixture-only";
  await configureRecovery(device,options);
  assert.deepEqual(await recoverySettings(device),options);
  assert.deepEqual(await recoverySettings("different"),off);
  delete process.env.LOCALBRIDGE_VERLAUF_PASSWORT;
  await assert.rejects(prepareRecovery(device,"edit_file",[change(path)]),{code:"PASSWORD_MISSING"});
  assert.deepEqual(await readdir(storeDir()),["settings.json"]);
  await configureRecovery(device,off);
  assert.equal(await prepareRecovery(device,"edit_file",[change(path)]),null);
});

test("only committed encrypted snapshots are listed, and remain available after opt-out",async t=>{
  const path=await fixture(t);
  await configureRecovery(device,options);
  const a=await prepareRecovery(device,"write_file",[change(path)]);
  assert.ok(a);
  assert.deepEqual(await listRecovery(device),[]);
  await assert.rejects(loadRecovery(device,a.id),{code:"NOT_FOUND"});
  await a.abort(); await a.abort();
  assert.deepEqual(await readdir(storeDir()),["settings.json"]);
  const changes=[{...change(path),afterSha256:null},{...change(path+".moved"),before:null}];
  const job=await prepareRecovery(device,"move_file",changes,"test-project");
  assert.ok(job);
  await job.commit(); await job.commit();
  const files=await entries();
  assert.equal(files.length,1);
  const file=join(storeDir(),files[0]);
  const raw=await readFile(file,"utf8");
  for (const value of ["personal-note","private contents",change(path).before,"test-project","move_file",device]) {
    assert.ok(!raw.includes(value));
  }
  if(process.platform!=="win32"){
    for(const dir of [recoveryRoot(),storeDir()]) assert.equal((await lstat(dir)).mode&0o777,0o700);
    for(const f of [file,join(storeDir(),"settings.json")]) assert.equal((await lstat(f)).mode&0o777,0o600);
  }
  await configureRecovery(device,{...options,enabled:false});
  const record=await loadRecovery(device,job.id);
  assert.deepEqual(record.changes,changes);
  assert.deepEqual(await listRecovery(device),[{id:job.id,ts:record.ts,tool:"move_file",group:"test-project",paths:[path,path+".moved"]}]);
  await assert.rejects(loadRecovery("different",job.id),{code:"NOT_FOUND"});
  await assert.rejects(loadRecovery(device,"../settings.json"),{code:"NOT_FOUND"});
  process.env.LOCALBRIDGE_VERLAUF_PASSWORT="other fixture";
  await assert.rejects(loadRecovery(device,job.id),{code:"DECRYPT_FAILED"});
});

test("encrypted quota includes pending writes and never evicts them",async t=>{
  const path=await fixture(t);
  await configureRecovery(device,options);
  const large=[change(path,"a".repeat(350_000))];
  const jobs=await Promise.allSettled([prepareRecovery(device,"edit_file",large),prepareRecovery(device,"edit_file",large)]);
  assert.equal(jobs[0].status,"fulfilled");
  assert.equal(jobs[1].status,"rejected");
  if(jobs[0].status!=="fulfilled" || jobs[1].status!=="rejected")return;
  assert.equal(jobs[1].reason.code,"RECOVERY_LIMIT");
  await jobs[0].value.commit();
  await assert.rejects(prepareRecovery(device,"edit_file",[change(path,"a".repeat(600_000))]),{code:"RECOVERY_LIMIT"});
  assert.equal((await listRecovery(device))[0].id,jobs[0].value.id);
  const next=await prepareRecovery(device,"write_file",large);
  await next.commit();
  assert.deepEqual((await listRecovery(device)).map(r=>r.id),[next.id]);
  assert.ok((await lstat(join(storeDir(),(await entries())[0]))).size<1024*1024);
});

test("retention authenticates ownership before deleting and ignores unrelated files",async t=>{
  const path=await fixture(t);
  await configureRecovery(device,options);
  await configureRecovery("second",options);
  const old=await prepareRecovery(device,"edit_file",[change(path)]);
  await old.commit();
  const [key]=await entries();
  const wrong=join(storeDir("second"),key),unrelated=join(storeDir(),"ordinary-file.raw");
  await copyFile(join(storeDir(),key),wrong);
  await writeFile(unrelated,"unrelated");
  await assert.rejects(loadRecovery("second",old.id),{code:"RECOVERY_INVALID"});
  const now=Date.now();
  t.mock.method(Date,"now",()=>now+8*86400000);
  await pruneRecovery(device);
  assert.deepEqual(await entries(),["ordinary-file.raw"]);
  assert.deepEqual(await listRecovery(device),[]);
  assert.equal(await readFile(unrelated,"utf8"),"unrelated");
  await assert.rejects(listRecovery("second"),{code:"RECOVERY_INVALID"});
  assert.ok((await lstat(wrong)).isFile());
});

test("rejects invalid snapshots, malformed settings and symlinks",async t=>{
  const path=await fixture(t);
  await configureRecovery(device,options);
  for (const patch of [{path:"../other"},{mode:-1},{before:"bad-data"},{afterSha256:"invalid"}]){
    await assert.rejects(prepareRecovery(device,"write_file",[{...change(path),...patch}]),{code:"RECOVERY_INVALID"});
  }
  const config=join(storeDir(),"settings.json");
  await writeFile(config,"broken");
  await assert.rejects(prepareRecovery(device,"write_file",[change(path)]),{code:"RECOVERY_INVALID"});
  if(process.platform==="win32")return;
  await rm(config);
  await writeFile(path,JSON.stringify(options),{mode:0o600});
  await symlink(path,config);
  await assert.rejects(recoverySettings(device),{code:"RECOVERY_INVALID"});
  await rm(storeDir(),{recursive:true});
  const other=path+"-directory";
  await mkdir(other,{mode:0o700});
  await symlink(other,storeDir());
  await assert.rejects(configureRecovery(device,options),{code:"RECOVERY_INVALID"});
  assert.deepEqual(await readdir(other),[]);
  await rm(storeDir());
  await chmod(recoveryRoot(),0o755);
  await assert.rejects(recoverySettings(device),{code:"RECOVERY_INVALID"});
});
