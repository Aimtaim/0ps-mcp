import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseArgs } from "../src/cli.js";
import { connectionCheckLines } from "../src/check.js";
import { inspectFolders, versionLabel } from "../src/folder-access.js";
import type { RuntimeProfile } from "../src/folder-runtime.js";
import type { SessionInfo } from "../src/login.js";
import { AGENT_VERSION } from "../src/permissions.js";
import { enableTeam } from "../src/team-setup.js";

const hash = (s:string) => createHash("sha256").update(s).digest("hex");
async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "0ps-view-")));
  const original = process.env.LB_GATEWAY;
  delete process.env.LB_GATEWAY;
  t.after(async () => {
    if (original !== undefined) process.env.LB_GATEWAY = original;
    else delete process.env.LB_GATEWAY;
    await rm(root, {recursive:true, force:true});
  });
  const shared = join(root, "Demo"), child = join(shared, "Web"), sibling = join(root, "Demo2");
  for (const path of [shared, child, sibling]) await mkdir(path);
  const cfg: RuntimeProfile & {session:SessionInfo} = {
    deviceId:"workstation", name:"Work", token:"device-private", gateway:"https://gateway.example",
    allowedDirs:[shared, sibling], permissionMode:"ask", scopes:["read","write"],
    session:{email:"user@example.org",method:"otp",token:"session-private",expiresAt:Date.now()+120000},
  };
  enableTeam(cfg,shared);
  const runtime = { version:AGENT_VERSION, folderSession:randomUUID(), interactive:true, matches:true };
  const member = { team:"Studio", project:"Website", member:"A••• · ab121212", role:"developer", expiresAt:Date.now()+60000 };
  const snap = {
    kind:"folder-access-v1",deviceId:cfg.deviceId,online:true,agentVersion:runtime.version,
    folderSession:runtime.folderSession,mode:"ask",grant:{scopes:["read","write"],roots:[hash(shared),hash(sibling)]},
    team:{receipt:hash(JSON.stringify([cfg.deviceId,shared,cfg.teamEpoch])),members:[member]},
  };
  const requests: Request[] = [];
  async function inspect(path?:string, response:unknown=snap, status=200) {
    const result = await inspectFolders(cfg,path,"de",{isTty:false,columns:95},async()=>runtime,async (url,init)=>{
      requests.push(new Request(url,init));
      return Response.json(response,{status});
    });
    assert.doesNotMatch(result.text,/session-private|device-private|user@example|\x1b|\u202E|INJECTED/);
    return result;
  }
  return {cfg, shared, child, sibling, root, snap, runtime, member, requests, inspect};
}

test("folders check takes one optional path and rejects mutations, hostile paths and extra arguments", () => {
  const args=parseArgs(["folders","check","my folder","--config","profile","--lang","en"],"de");
  assert.equal(args.foldersCheck,true);
  assert.equal(args.folderPath,"my folder");
  assert.equal(parseArgs(["folders","check"]).folderPath,undefined);
  assert.equal(parseArgs(["folders","check","--help"]).helpTopic,"folders");
  for (const bad of [["--yes"],["--allow","."],["--gateway","a"],["a","b"],[""],["\x1b[2J"]])
    assert.throws(()=>parseArgs(["folders","check",...bad]));
});

test("live check sends only session and device identifier, respects exact team inheritance and prefix siblings",async t=>{
  const {cfg,child,shared,sibling,inspect,requests}=await fixture(t);
  const result=await inspect(child);
  assert.equal(result.verified,true);
  assert.match(result.text,/Profil bestätigt/);
  assert.match(result.text,/geerbt[\s\S]*Shell gesperrt[\s\S]*Studio · Website · A••• · ab121212[\s\S]*Schreiben mit Bestätigung · bis/);
  assert.doesNotMatch((await inspect(sibling)).text,/Studio|geerbt/);
  const request=requests[0];
  assert.equal(request.url,cfg.gateway+"/auth/projects");
  assert.equal(request.method,"GET");
  assert.equal(request.redirect,"error");
  assert.equal(request.body,null);
  assert.equal(request.headers.get("authorization"),"Bearer session-private");
  assert.equal(request.headers.get("x-0ps-folder-device"),cfg.deviceId);
  request.headers.forEach(value => {
    assert.ok(![cfg.token,cfg.teamEpoch,shared,hash(shared),child,hash(child)].some(v=>value.includes(v)));
  });
});

test("unconfirmed team folders lead to the device guide, active grants to management",async t=>{
  const {inspect,snap,shared}=await fixture(t);
  const missing=await inspect(shared,{...snap,team:undefined});
  assert.equal(missing.verified,false);
  assert.match(missing.text,/lokal ausgewählt[\s\S]*Assistenten[\s\S]*npx @0ps\/mcp@latest team/);
  assert.doesNotMatch(missing.text,/open team|Studio/);
  assert.match((await inspect(shared)).text,/Studio[\s\S]*npx @0ps\/mcp open team/);
  snap.team.members[0].expiresAt=Date.now()-1;
  assert.match((await inspect(shared)).text,/Keine aktiven Mitgliedsfreigaben[\s\S]*Anfragen und Freigaben[\s\S]*mcp@latest team/);
  const blocked=await inspect(shared,{...snap,grant:undefined,team:undefined});
  assert.match(blocked.text,/open devices/);
  assert.doesNotMatch(blocked.text,/mcp@latest team/);
});

test("expiry, read-only membership, local custom rules and headless agents can only narrow team access",async t=>{
  const {cfg,child,inspect,snap,runtime,member}=await fixture(t);
  snap.team.members.push({...member,member:"Old",expiresAt:Date.now()-1000});
  member.role="reader";
  const reader=await inspect(child);
  assert.match(reader.text,/Studio[\s\S]*Lesen erlaubt · Schreiben gesperrt/);
  assert.doesNotMatch(reader.text,/Old/);
  member.role="developer";
  runtime.interactive=false;
  assert.match((await inspect(child)).text,/ohne interaktives Terminal[\s\S]*Studio[\s\S]*Schreiben gesperrt/);
  runtime.interactive=true;
  snap.mode=cfg.permissionMode="custom";
  cfg.permissionRules={read:"deny",write:"allow",shell:"deny"};
  assert.match((await inspect(child)).text,/Studio[\s\S]*Lesen gesperrt · Schreiben gesperrt/);
  snap.team.members=[];
  assert.match((await inspect(child)).text,/Keine aktiven Mitgliedsfreigaben/);
});

test("blocked team paths, unknown subgrants, missing folders and system-wide access are explicit",async t=>{
  const {shared,root,child,cfg,inspect,snap}=await fixture(t);
  const dot=join(shared,".private");
  await mkdir(dot);
  assert.match((await inspect(dot)).text,/Team gesperrt/);
  const missing=await inspect(join(shared,"missing"));
  assert.equal(missing.verified,false);
  const personal={...snap,team:undefined,grant:{scopes:["read"],roots:[hash(child)]}};
  delete cfg.teamFolder;
  delete cfg.teamEpoch;
  const unconfirmed=await inspect(shared,personal);
  assert.match(unconfirmed.text,/Keine passende Gateway/);
  assert.equal(unconfirmed.verified,false);
  assert.match((await inspect(child,personal)).text,/Lesen erlaubt · Schreiben gesperrt/);
  assert.match((await inspect(child,{...personal,grant:{scopes:["read"],roots:[]}})).text,/Lesen gesperrt/);
  assert.match((await inspect(child,{...personal,grant:{scopes:["read"],roots:null}})).text,/Lesen erlaubt/);
  cfg.permissionMode="system-bypass";
  assert.match((await inspect(root,{...personal,mode:cfg.permissionMode,grant:{scopes:["system-read"],roots:[]}})).text,/Lesen systemweit/);
});

test("never mark another device, session, mode, project, expired grant or malformed reply as verified",async t=>{
  const {snap,child,runtime,inspect}=await fixture(t);
  for (const patch of [
    {deviceId:"other"},{online:false},{folderSession:randomUUID()},{mode:"read-only"},{agentVersion:"0.4.48"},
    {agentVersion:"0.4.49\x1b[2J"},{grant:{...snap.grant,expiresAt:Date.now()-1}},
    {team:{...snap.team,receipt:hash("old")}}, {team:{...snap.team,members:[null]}},
    {team:{...snap.team,members:[{...snap.team.members[0],project:"INJECTED\u202E"}]}},
  ]) {
    const reply=await inspect(child,{...snap,...patch});
    assert.equal(reply.verified,false);
    assert.doesNotMatch(reply.text,/Profil bestätigt|Studio/);
  }
  runtime.matches=false;
  assert.equal((await inspect(child)).verified,false);
});

test("sign-in and saved gateway are mandatory, unexpected or offline responses produce only safe hints",async t=>{
  const {cfg,requests,inspect}=await fixture(t);
  process.env.LB_GATEWAY="https://other.example";
  assert.match((await inspect()).text,/LB_GATEWAY/);
  delete process.env.LB_GATEWAY;
  cfg.session.expiresAt=Date.now()-1;
  assert.match((await inspect()).text,/mcp login/);
  assert.equal(requests.length,0);
  cfg.session.expiresAt=Date.now()+120000;
  for (const status of [200,401,403,404,503]) {
    const reply=await inspect(undefined,{email:"user@example.org",error:"INJECTED"},status);
    assert.equal(reply.verified,false);
    assert.match(reply.text,/Ungeprüft[\s\S]*npx @0ps\/mcp/);
  }
  const reply=await inspectFolders(cfg,undefined,"en",{isTty:false},async()=>undefined,async()=>{throw Error("INJECTED");});
  assert.match(reply.text,/Unverified[\s\S]*mcp check/);
  assert.doesNotMatch(reply.text,/INJECTED/);
});

test("versions compare numeric components and check points to a live check only on a mismatch",()=>{
  assert.match(versionLabel("0.4.8","de"),/Agent älter/);
  assert.match(versionLabel("42.0.0","en"),/older CLI/);
  const input={gateway:"https://gateway.example",gatewayOk:true,paired:true,runningPid:123,mode:"ask",
    loginEmail:null,deviceName:"Work",rawSet:false};
  const output=(version:string,matches=true)=>connectionCheckLines({...input,runtime:{version,matches}},"de",{isTty:false}).join("\n");
  assert.match(output("0.4.8"),/Agent 0\.4\.8[\s\S]*mcp folders check/);
  assert.match(output(AGENT_VERSION,false),/Profil weicht ab/);
  assert.doesNotMatch(output(AGENT_VERSION),/folders check/);
});

test("a verified denial never looks like a green grant, shell permissions only apply to the starting directory", async t=>{
  const {cfg,inspect,snap,shared}=await fixture(t);
  delete cfg.teamFolder;
  delete cfg.teamEpoch;
  const denied=await inspect(shared,{...snap,grant:undefined,team:undefined});
  assert.equal(denied.verified,true);
  assert.match(denied.text,/Keine gültige Gerätefreigabe[\s\S]*open devices/);
  assert.doesNotMatch(denied.text,/Profil bestätigt/);
  const shell=await inspect(shared,{...snap,team:undefined,grant:{scopes:["shell"],roots:null}});
  assert.match(shell.text,/Startverzeichnis/);
});

test("login guidance distinguishes an expired session, keeps the command selectable and hides the path", async t => {
  const {cfg, child} = await fixture(t);
  cfg.session.expiresAt = Date.now() - 100;
  const fail = async (): Promise<never> => assert.fail("No live lookup with an expired session");
  const style = {isTty:true, columns:38, env:{LANG:"de_CH.UTF-8"}};
  const expired = await inspectFolders(cfg, child, "de", style, fail, fail);
  assert.equal(expired.verified, false);
  assert.match(expired.text, /Sitzung abgelaufen[\s\S]*Nächster Schritt[\s\S]*\x1b\[[\d;]+mnpx @0ps\/mcp login\x1b\[0m\n/);
  assert.ok(!expired.text.includes(child));
  assert.ok(expired.text.replace(/\x1b\[[\d;]+m/g, "").split("\n").every(row=>row.length <= style.columns));
  const plain = await inspectFolders({...cfg,session:undefined}, child, "en",
    {...style, env:{NO_COLOR:"1", LANG:"en_US.UTF-8"}}, fail, fail);
  assert.match(plain.text, /Sign-in required[\s\S]*npx @0ps\/mcp login/);
  assert.doesNotMatch(plain.text, /expired|\x1b|device-private|session-private/i);
});
