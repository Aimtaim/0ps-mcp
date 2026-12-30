import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ownerUpdatePreference, bindOwnerTeamUpdate, folderRuntime, recordFolderRuntime, type RuntimeProfile } from "../src/folder-runtime.js";
import { enableTeam, teamHello } from "../src/team-setup.js";
import { AGENT_VERSION, DEFAULT_PERMISSION_RULES } from "../src/permissions.js";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "0ps-folder-runtime-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const config = join(dir, "private-profile.json");
  const lock = join(dir, "agent.lock");
  const profile: RuntimeProfile = { deviceId: randomUUID(), name: "private@example.com",
    gateway: "https://private.test", token: "local-credential", allowedDirs: [join(dir, "private-files")],
    scopes: ["read", "write"], permissionMode: "custom" };
  const session = randomUUID();
  await writeFile(lock, String(process.pid) + "\n", {mode: 0o600});
  const publish = () => recordFolderRuntime(config, profile, session, true);
  const read = (changes: Partial<RuntimeProfile> = {}) => folderRuntime(config, {...profile,...changes}, process.pid);
  const sidecar = async () => {
    const files = (await readdir(dir)).filter(f => f !== "agent.lock");
    assert.equal(files.length, 1);
    return join(dir, files[0]);
  };
  return { config, lock, profile, session, publish, read, sidecar };
}

test("owner update stays bound to the saved device, token, approval, access settings and original directory", async t => {
  const { config, profile, session, read } = await fixture(t);
  await mkdir(profile.allowedDirs[0]);
  const folder = await realpath(profile.allowedDirs[0]);
  profile.allowedDirs = [folder];
  enableTeam(profile, folder);
  const save = (patch: Partial<RuntimeProfile> = {}) =>
    writeFile(config, JSON.stringify({...profile,...patch}), {mode:0o600});
  await save();
  assert.equal(await bindOwnerTeamUpdate(config,profile,undefined),undefined);
  const approval = await bindOwnerTeamUpdate(config, profile, await teamHello(profile));
  assert.ok(approval);
  assert.ok(await approval());
  await recordFolderRuntime(config,profile,session,true,true);
  assert.equal((await read())?.ownerTeamUpdate,true);
  for(const patch of [{deviceId:randomUUID()},{token:"changed"},{teamEpoch:randomUUID()},
    {teamFolder:undefined},{allowedDirs:[]},{scopes:["read"]},{gateway:"https://different.invalid"},
    {permissionMode:"read-only" as const}]){
    await save(patch);
    assert.equal(await approval(),false);
    assert.equal(await bindOwnerTeamUpdate(config,profile,await teamHello(profile)),undefined);
  }
  await save();
  assert.ok(await approval());
  await rename(folder,folder+"-old");
  await mkdir(folder);
  assert.equal(await approval(),false);
});

test("runtime is private, preserves the lock and compares only access settings", async t => {
  const { profile, config, lock, session, publish, read, sidecar } = await fixture(t);
  assert.equal(await read(), undefined);
  await publish();
  assert.deepEqual(await read(), {version: AGENT_VERSION, interactive: true, folderSession: session, matches: true});
  assert.equal(await readFile(lock,"utf8"), String(process.pid) + "\n");
  const path = await sidecar();
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
  const text = await readFile(path, "utf8");
  for (const item of [config,profile.deviceId,profile.name,profile.token,profile.gateway,...profile.allowedDirs])
    assert.ok(!text.includes(item));
  assert.ok((await read({name:"Renamed", scopes:["write","read"], permissionRules:DEFAULT_PERMISSION_RULES}))?.matches);
  for (const changes of [
    {allowedDirs:[]}, {token:"changed"}, {gateway:"https://other.test"}, {teamFolder:profile.allowedDirs[0]},
    {teamEpoch:randomUUID()}, {permissionMode:"read-only" as const}, {scopes:["read"]},
    {permissionRules:{...DEFAULT_PERMISSION_RULES,write:"deny" as const}},
  ]) assert.equal((await read(changes))?.matches, false);
  assert.equal(await read({deviceId:randomUUID()}), undefined);
  assert.equal(await folderRuntime(config + "2",profile,process.pid), undefined);
});

test("PID alone cannot identify an agent after lock replacement or reuse", async t => {
  const {config, profile, lock, publish, read} = await fixture(t);
  await publish();
  assert.equal(await folderRuntime(config,profile,null), undefined);
  assert.equal(await folderRuntime(config,profile,process.pid+1), undefined);
  await utimes(lock, new Date(0), new Date(0));
  assert.equal(await read(), undefined);
  await publish();
  assert.ok((await read())?.matches);
  await writeFile(lock, String(process.pid+1));
  await publish();
  assert.equal(await read(), undefined);
  await rm(lock);
  await publish();
  assert.equal(await read(), undefined);
});

test("overlapping welcomes and mode changes persist the last valid snapshot", async t => {
  const {config, profile, publish, read} = await fixture(t);
  const last = randomUUID();
  const first = publish();
  profile.permissionMode = "read-only";
  const second = recordFolderRuntime(config,profile,last,false);
  profile.permissionMode = "ask";
  await Promise.all([first,second]);
  await recordFolderRuntime(config,profile,"not-a-session",true);
  assert.deepEqual(await read(), {version:AGENT_VERSION,interactive:false,folderSession:last,matches:false});
  assert.equal((await read({permissionMode:"read-only"}))?.matches,true);
});

test("unknown data, invalid versions, links and non-private records are never trusted or replaced", async t => {
  const {config, publish, read, sidecar} = await fixture(t);
  await publish();
  const path = await sidecar();
  const record = JSON.parse(await readFile(path, "utf8"));
  for (const text of ["other file", "x".repeat(1025), JSON.stringify({...record, version:"1.0.3\x1b[2J"}),
      JSON.stringify({...record, folderSession:"invalid"})]) {
    await writeFile(path, text);
    await publish();
    assert.equal(await read(), undefined);
    assert.equal(await readFile(path, "utf8"), text);
  }
  await writeFile(path, JSON.stringify(record));
  await link(path, config);
  await publish();
  assert.equal(await read(), undefined);
  assert.equal((await stat(path)).nlink,2);
  if (process.platform === "win32") return;
  await rm(path);
  await symlink(config,path);
  await publish();
  assert.equal(await read(), undefined);
  await rm(path);
  await publish();
  await chmod(path,0o644);
  await publish();
  assert.equal(await read(),undefined);
  assert.equal((await stat(path)).mode & 0o777,0o644);
});

test("only an unset valid pairing can use web verification, including after an explicit ask or damaged record",async t=>{
  const {profile,config}=await fixture(t);
  const save=(overrides={})=>writeFile(config,JSON.stringify({...profile,...overrides}),{mode:0o600});
  await save();
  const policy=await ownerUpdatePreference(config,profile);
  assert.equal(await policy.mode(),"web");
  assert.equal(await policy.enabled(),false);
  await save({token:"changed"});
  assert.equal(await policy.mode(),"ask");
  await save();
  const ask=()=>policy.set(false,()=>true,async()=>assert.fail("no local prompt for ask"));
  assert.deepEqual(await ask(),{ok:true,enabled:false});
  const again=await ownerUpdatePreference(config,profile);
  assert.equal(await again.mode(),"ask");
  const dir=dirname(config);
  const file=join(dir,(await readdir(dir)).find(name=>name.startsWith(".0ps-update-")));
  const record=JSON.parse(await readFile(file,"utf8"));
  assert.equal(record.enabled,false);
  for(const contents of ["invalid",JSON.stringify({...record,enabled:true,scope:"a".repeat(64)})]){
    await writeFile(file,contents);
    assert.equal(await policy.mode(),"ask");
  }
});
test("automatic installation requires explicit local consent, persists per pairing and can be withdrawn remotely",async t=>{
  const {profile,config}=await fixture(t);
  const save=async()=>writeFile(config,JSON.stringify(profile),{mode:0o600});
  await save();
  const policy=await ownerUpdatePreference(config,profile);
  assert.ok(policy);
  assert.equal(await policy.enabled(),false);
  let asks=0;
  const yes=async()=>{asks++;return true};
  for(const answer of [false,null]){
    assert.equal((await policy.set(true,()=>true,async()=>answer)).ok,false);
    assert.equal(await policy.enabled(),false);
  }
  assert.equal((await policy.set(true,()=>false,yes)).ok,false);
  assert.deepEqual(await policy.set(true,()=>true,yes),{ok:true,enabled:true});
  const again=await ownerUpdatePreference(config,profile);
  assert.equal(await again.enabled(),true);
  assert.equal(await again.mode(),"auto");
  assert.deepEqual(await again.set(false,()=>true,yes),{ok:true,enabled:false});
  assert.equal(asks,1);
  assert.equal(await policy.enabled(),false);
  await policy.set(true,()=>true,yes);
  profile.token="repaired";
  await save();
  assert.equal(await policy.enabled(),false);
  assert.equal(await (await ownerUpdatePreference(config,profile)).enabled(),false);
  const files=await readdir(join(config,".."));
  const file=join(config,"..",files.find(f=>f.startsWith(".0ps-update-")));
  const data=await readFile(file,"utf8");
  assert.doesNotMatch(data,/private-files|local-credential|repaired|@/);
  if(process.platform!=="win32")assert.equal((await stat(file)).mode&0o777,0o600);
});

for(const legacy of [false,true])test(`background consent is independent from ${legacy?"legacy":"web"} manual updates`,async t=>{
  const {config,profile}=await fixture(t);
  await writeFile(config,JSON.stringify(profile),{mode:0o600});
  const policy=await ownerUpdatePreference(config,profile);
  const active=()=>true;
  if(legacy)assert.ok((await policy.set(true,active,async()=>true)).ok);
  const mode=legacy?"auto":"web";
  assert.equal(await policy.automatic(),false);
  assert.equal((await policy.setAutomatic(true,()=>false)).ok,false);
  assert.deepEqual(await policy.setAutomatic(true,active),{ok:true,enabled:true});
  const next=await ownerUpdatePreference(config,profile);
  assert.equal(await next.automatic(),true);
  assert.equal(await next.mode(),mode);
  assert.deepEqual(await next.setAutomatic(false,active),{ok:true,enabled:false});
  assert.equal(await policy.automatic(),false);
  assert.equal(await policy.mode(),mode);
  assert.ok((await policy.setAutomatic(true,active)).ok);
  assert.ok((await policy.set(false,active,async()=>assert.fail("unexpected prompt"))).ok);
  assert.equal(await next.automatic(),false);
  assert.equal(await next.mode(),"ask");
  assert.equal((await next.setAutomatic(true,active)).ok,false);
  assert.equal(await next.mode(),"ask");
  assert.ok((await policy.set(true,active,async()=>true)).ok);
  assert.equal(await next.automatic(),false);
});
test("automatic consent is scoped and revocation clears a dormant record",async t=>{
  const {config,profile}=await fixture(t);
  const save=()=>writeFile(config,JSON.stringify(profile),{mode:0o600});
  await save();
  const original=await ownerUpdatePreference(config,profile);
  assert.ok((await original.setAutomatic(true,()=>true)).ok);
  const firstToken=profile.token;
  profile.token="other";
  await save();
  assert.equal(await original.automatic(),false);
  const current=await ownerUpdatePreference(config,profile);
  assert.equal(await current.automatic(),false);
  assert.equal(await current.mode(),"ask");
  assert.equal((await current.setAutomatic(true,()=>true)).ok,false);
  assert.ok((await current.setAutomatic(false,()=>true)).ok);
  profile.token=firstToken;
  await save();
  assert.equal(await original.automatic(),false);
});
test("automatic checks fail closed on a malformed or deleted consent record",async t=>{
  const {config,profile}=await fixture(t);
  await writeFile(config,JSON.stringify(profile),{mode:0o600});
  const policy=await ownerUpdatePreference(config,profile);
  assert.ok((await policy.setAutomatic(true,()=>true)).ok);
  const dir=dirname(config);
  const file=join(dir,(await readdir(dir)).find(name=>name.startsWith(".0ps-update-")));
  const record=JSON.parse(await readFile(file,"utf8"));
  for(const patch of [{automatic:1},{web:false},{web:undefined},{enabled:true}]){
    await writeFile(file,JSON.stringify({...record,...patch}));
    assert.equal(await policy.automatic(),false);
    assert.equal(await policy.mode(),"ask");
  }
  await rm(file);
  assert.equal(await policy.automatic(),false);
  assert.equal(await policy.mode(),"web");
});
test("remote revocation also clears dormant consent from a different access profile",async t=>{
  const {config,profile}=await fixture(t);
  const save=()=>writeFile(config,JSON.stringify(profile),{mode:0o600});
  await save();
  const original=await ownerUpdatePreference(config,profile);
  assert.ok((await original.set(true,()=>true,async()=>true)).ok);
  profile.permissionMode="read-only";
  await save();
  const current=await ownerUpdatePreference(config,profile);
  assert.equal(await current.enabled(),false);
  assert.deepEqual(await current.set(false,()=>true,async()=>assert.fail("unexpected prompt")),{ok:true,enabled:false});
  profile.permissionMode="custom";
  await save();
  assert.equal(await original.enabled(),false);
});

for(const team of [false,true])test(`live mode changes rebind ${team?"team":"personal"} updates without restoring consent`,async t=>{
  const {config,profile}=await fixture(t);
  if(team){
    await mkdir(profile.allowedDirs[0]);
    const folder=await realpath(profile.allowedDirs[0]);
    profile.allowedDirs=[folder];
    enableTeam(profile,folder);
  }
  const save=()=>writeFile(config,JSON.stringify(profile),{mode:0o600});
  await save();
  const check=team ? await bindOwnerTeamUpdate(config,profile,await teamHello(profile)) : undefined;
  const initial=await ownerUpdatePreference(config,profile,check);
  assert.ok((await initial.set(true,()=>true,async()=>true)).ok);
  assert.ok((await initial.setAutomatic(true,()=>true)).ok);
  assert.equal(await initial.automatic(),true);
  profile.permissionMode="read-only";
  assert.equal(await initial.automatic(),false);
  assert.equal(await initial.enabled(),false);
  assert.equal(await ownerUpdatePreference(config,profile,check,()=>true),undefined);
  await save();
  assert.equal(await ownerUpdatePreference(config,profile,check,()=>false),undefined);
  const rebound=await ownerUpdatePreference(config,profile,check,()=>true);
  assert.ok(rebound);
  assert.equal(await rebound.enabled(),false);
  assert.equal(await rebound.mode(),"ask");
  profile.permissionMode="custom";
  await save();
  assert.equal(await initial.enabled(),false);
  const restored=await ownerUpdatePreference(config,profile,check,()=>true);
  assert.equal(await restored.automatic(),false);
  assert.equal((await restored.set(true,()=>true,async()=>false)).ok,false);
  assert.deepEqual(await restored.set(true,()=>true,async()=>true),{ok:true,enabled:true});
  assert.equal(await restored.enabled(),true);
});

test("an approval cannot survive a changed profile, a changed team directory or a disconnected device",async t=>{
  const {config,profile}=await fixture(t);
  await mkdir(profile.allowedDirs[0]);
  const folder=await realpath(profile.allowedDirs[0]);
  profile.allowedDirs=[folder];enableTeam(profile,folder);
  await writeFile(config,JSON.stringify(profile),{mode:0o600});
  assert.equal(await ownerUpdatePreference(config,profile),undefined);
  const policy=await ownerUpdatePreference(config,profile,await bindOwnerTeamUpdate(config,profile,await teamHello(profile)));
  assert.ok(policy);
  assert.equal(await policy.mode(),"web");
  let live=true;
  assert.equal((await policy.set(true,()=>live,async()=>{live=false;return true})).ok,false);
  assert.equal(await policy.enabled(),false);
  assert.equal((await policy.set(true,()=>true,async()=>true)).ok,true);
  assert.equal(await policy.enabled(),true);
  assert.ok((await policy.setAutomatic(true,()=>true)).ok);
  await rename(folder,folder+"-old");await mkdir(folder);
  assert.equal(await policy.automatic(),false);
  assert.equal(await policy.enabled(),false);
  const next=await ownerUpdatePreference(config,profile,await bindOwnerTeamUpdate(config,profile,await teamHello(profile)));
  assert.equal(await next.enabled(),false);
  assert.equal(await next.mode(),"ask");
});
