import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { resolveGateway, checkGatewayForAccount } from "../src/cli.js";
import { startGoogleTerminal, startOtp, pollGoogleSession, pairWithSession } from "../src/login.js";
import { AGENT_VERSION } from "../src/permissions.js";

test("Only approved local HTTP or HTTPS gateways, no credentials on a change of gateway", () => {
  for (const address of ["http://example.org","https://example.org?x","https://x@y","https://x#bad",
    "https://a\nb","http://127.1:5050","file:///tmp/test"]) {
    assert.throws(()=>resolveGateway(address,{}));
  }
  assert.equal(resolveGateway("http://127.0.0.1:1234/",{}),"http://127.0.0.1:1234");
  assert.equal(resolveGateway("https://gateway.0ps.ch/mcp",{}),"https://gateway.0ps.ch");
  assert.throws(()=>checkGatewayForAccount("https://other.example","https://gateway.0ps.ch"));
  assert.doesNotThrow(()=>checkGatewayForAccount("https://gateway.0ps.ch"));
});

test("Login stays with the configured site, even on a redirect or mismatched device",async()=>{
  const base="https://gateway.example";
  await assert.rejects(startOtp(async(_,init)=>{
    assert.equal(init.redirect,"manual");
    return Response.redirect("https://other.example",307);
  },base,"guest@example.org"),{code:"redirect"});
  for(const authUrl of ["https://other.example/auth/google?terminalFlow=test",
    "/auth/google?terminalFlow=abc&other=1","/other"]) {
    await assert.rejects(startGoogleTerminal(async()=>Response.json({flowToken:"test",authUrl}),base),
      {code:"bad_response"});
  }
  await assert.rejects(pairWithSession(async()=>Response.json({deviceId:"other",deviceToken:"test"}),base,"test",
    {deviceId:"pc",name:"PC",os:"linux",allowedDirs:["/tmp"],scopes:["read"]}),{code:"bad_response"});
});

test("Packaged commands require consent, don't mix accounts, and leave unreadable files intact",t=>{
  const home=mkdtempSync(join(tmpdir(),"ops-setup-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const config=join(home,"config.json");
  const codex=join(home,".codex");
  mkdirSync(codex);
  const cli=(...args:string[])=>spawnSync(process.execPath,
    [fileURLToPath(new URL("../src/agent.js",import.meta.url)),...args,"--config",config,"--lang","de"],{
    timeout:5000,cwd:home,encoding:"utf8",env:{PATH:process.env.PATH,HOME:home,USERPROFILE:home,
      CODEX_HOME:codex,XDG_CONFIG_HOME:home,NO_COLOR:"1",SystemRoot:process.env.SystemRoot},
  });
  assert.equal(cli("--version").stdout.trim(),"0ps "+AGENT_VERSION);
  assert.equal(cli("bind","codex").status,1);
  assert.ok(!existsSync(join(codex,"config.toml")));
  assert.equal(cli("bind","claude","--yes").status,0);
  assert.ok(!existsSync(join(codex,"config.toml")));
  assert.equal(cli("bind","chatgpt","--yes").status,0);
  assert.equal(cli("bind","codex","--yes").status,0);
  const stored=readFileSync(join(codex,"config.toml"),"utf8");
  assert.equal(stored.match(/mcp_servers\.0ps/g)?.length,1);
  assert.ok(stored.includes("https://gateway.0ps.ch/mcp"));
  assert.ok(!existsSync(config));
  writeFileSync(config,"{broken");
  assert.equal(cli("connect").status,1);
  assert.equal(readFileSync(config,"utf8"),"{broken");
  writeFileSync(config,JSON.stringify({deviceId:"pc",token:"fake-private",gateway:"https://gateway.example"}));
  const blocked=cli("connect","--gateway","https://other.example");
  assert.equal(blocked.status,1);
  assert.doesNotMatch(blocked.stderr,/fake-private/);
  assert.match(blocked.stderr,/--config/);
});

test("Google approval stops at expiry without one more request", async () => {
  let clock = 0;
  let calls = 0;
  await assert.rejects(pollGoogleSession({
    now:()=>clock, sleep:async ms=>{clock+=ms;},
    fetchFn:async()=>{calls++;return Response.json({status:"expired"});},
  },"https://gateway.example",{flowToken:"test",authUrl:"https://gateway.example/auth/google?terminalFlow=abc",expiresInSec:1,intervalSec:5}),{code:"expired"});
  assert.equal(calls,0);
  assert.equal(clock,1000);
});

import { realpathSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { helpText, parseArgs } from "../src/cli.js";
import { createHash, randomUUID } from "node:crypto";
import { approvedTeamFolder, chooseConnection, confirmTeamFolder, disableTeam, enableTeam, teamGuide, teamHello, teamSetupUrl, teamNextSteps } from "../src/team-setup.js";

test("Private is the default, choice appears only on first interactive connect", async () => {
  const never = async () => assert.fail("unexpected prompt");
  assert.equal(await chooseConnection("connect", true, true, "de", async message => {
    assert.match(message, /Eigene Geräte/);
    assert.match(message, /Teamgeräte/);
    return "";
  }), "private");
  assert.equal(await chooseConnection("connect", true, true, "en", async () => "2"), "team");
  assert.equal(await chooseConnection("connect", false, true, "de", never), "private");
  assert.equal(await chooseConnection("connect", true, false, "de", never), "private");
  assert.equal(await chooseConnection("run", true, true, "de", never), "private");
  assert.equal(await chooseConnection("team", false, true, "de", never), "team");
  await assert.rejects(chooseConnection("connect", true, true, "de", async () => "unknown"));
  assert.equal(parseArgs(["team"]).command, "team");
  assert.equal(parseArgs(["team", "off"]).teamOff, true);
  assert.throws(() => parseArgs(["team", "other"]));
  for (const lang of ["de", "en"] as const) assert.match(helpText(lang), /0ps team off/);
  assert.equal(teamSetupUrl("https://gateway.example/mcp", "pc-1"), "https://gateway.example/teams?device=pc-1");
  assert.throws(() => teamSetupUrl("https://bad.example?token=secret", "pc-1"));
  assert.throws(() => teamSetupUrl("https://gateway.example", "pc-1&foo=bar"));
});

test("new connection labels and earlier responses select the same setup path", async () => {
  for (const lang of ["de", "en"] as const) {
    for (const input of ["", "1", "Eigene Geräte", "eigene geraete", "Meine Geräte", "meine geraete", "My devices", "Privat", "private"])
      assert.equal(await chooseConnection("connect",true,true,lang,async()=>input), "private");
    for (const input of ["2", "Teamgeräte", "Teamgeraete", "Team devices", " Team "])
      assert.equal(await chooseConnection("connect",true,true,lang,async()=>input), "team");
    await assert.rejects(chooseConnection("connect",true,true,lang,async()=>"team devices extra"));
  }
});

test("project setup is available on fresh and signed-in profiles, never with device-specific options", async () => {
  for (const lang of ["de", "en"] as const) {
    for (const support of [true, false]) {
      assert.equal(await chooseConnection("connect", true, true, lang, async menu => {
        assert.match(menu, support ? /4\) Proje/ : /P\) Proje/);
        if (!support) assert.doesNotMatch(menu,/4\)/);
        assert.equal(menu.includes("3) Support"), support);
        return support ? "4" : "p";
      }, support), "projects");
    }
    await assert.rejects(chooseConnection("connect", true, true, lang, async menu => {
      assert.doesNotMatch(menu, /4\)/);
      return "4";
    }, true, false));
    assert.match(helpText(lang, {}, "projects"), /npx @0ps\/mcp projects/);
  }
});

test("Team onboarding matches the browser steps and labels the private default", async () => {
  for (const lang of ["de","en"] as const) {
    const de = lang === "de";
    assert.equal(await chooseConnection("connect",true,true,lang,async menu => {
      assert.match(menu,/0ps/);
      assert.match(menu,de ? /Enter für Eigene Geräte/ : /Enter for My devices/);
      assert.match(menu,de ? /1\) Eigene Geräte[\s\S]+2\) Teamgeräte[\s\S]+3\) Support/
        : /1\) My devices[\s\S]+2\) Team devices[\s\S]+3\) Support/);
      assert.doesNotMatch(menu,/privat/i);
      return "2";
    }),"team");
    const steps = teamNextSteps(lang).replace(/\s+/g," ");
    assert.match(steps,de ? /1\).*Team erstellen.*2\).*Projekt hinzufügen.*3\).*Anfragen und Freigaben/
      : /1\).*Create team.*2\).*Add project.*3\).*Requests and access/);
  }
});

test("Team guide uses the device link, keeps the exact folder local and separates the agent terminal from the access check", () => {
  const url = teamSetupUrl("https://gateway.example", "pc");
  const folder = "/Demo/Two  spaces\u202e";
  for (const lang of ["de", "en"] as const) {
    const de = lang === "de";
    const fresh = teamGuide(lang,folder,url,false,true);
    assert.ok(fresh.includes("/Demo/Two  spaces"));
    assert.equal(fresh.split("\n").filter(line => line.includes("https://")).join(""),url);
    assert.doesNotMatch(fresh,/\u202e/);
    assert.match(fresh.replace(/\s+/g," "), de
      ? /Terminal für den Agenten offen.*Auswählen.*Projekt zuordnen.*Zugriff prüfen.*zweiten Terminal/
      : /terminal open for the agent.*Select.*Link project.*Review access.*second terminal/);
    assert.match(fresh,/npx @0ps\/mcp login[\s\S]*npx @0ps\/mcp folders check/);
    const running = teamGuide(lang,folder,url,true,false);
    assert.match(running.replace(/\s+/g," "),de ? /läuft bereits.*ändert keine Rechte/ : /already running.*permissions unchanged/);
    assert.match(running,/npx @0ps\/mcp folders check/);
    assert.doesNotMatch(running,/mcp login|zweiten Terminal|second terminal/);
  }
});

test("Team opt-in needs local consent and one previously approved project on paired devices", async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "ops-team-")));
  t.after(() => rmSync(base, {recursive:true,force:true}));
  const first = join(base, "first"), second = join(base, "second"), hidden = join(base, ".hidden");
  for (const dir of [first, second, hidden]) mkdirSync(dir);
  const yes = async () => "j";
  const same = (path: string) => path;
  const approve = (paths: string[], existing?: string[]) => confirmTeamFolder(paths, existing, true, "de", yes, same);
  assert.equal(await approve([first]), first);
  await assert.rejects(confirmTeamFolder([first],undefined,true,"de",async prompt => {
    assert.ok(prompt.split("\n").includes(first));
    assert.match(prompt,/pro Mitglied/);
    assert.match(prompt,/Dateiänderung/);
    assert.match(prompt,/\[j\/N\]/);
    return "";
  },same),/abgebrochen/);
  assert.equal(await approve([], [first]), first);
  assert.equal(await approve([second], [first,second]), second);
  const answers = ["2", "yes"];
  assert.equal(await confirmTeamFolder([], [first,second], true, "en", async () => answers.shift()!, same), second);
  await assert.rejects(approve([first], [second]));
  await assert.rejects(approve([first,second]));
  await assert.rejects(approve([homedir()]));
  await assert.rejects(approve([hidden]));
  if (process.platform !== "win32") {
    const link = join(base, "alias");
    symlinkSync(first, link);
    await assert.rejects(approve([link]));
    await assert.rejects(approve(["/"]));
  }
  await assert.rejects(confirmTeamFolder([first], undefined, false, "de", yes, same));
  await assert.rejects(confirmTeamFolder([first], undefined, true, "de", async () => "", same));
  assert.equal(await approvedTeamFolder(first, [first], ["read"]), first);
  assert.equal(await approvedTeamFolder(first, [second], ["read"]), undefined);
  assert.equal(await approvedTeamFolder(first, [first], ["system-read"]), undefined);
});

test("Team command cannot opt in without a terminal, team off keeps the private pairing", t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ops-team-")));
  t.after(() => rmSync(home, {recursive:true,force:true}));
  const config = join(home,"config.json"), project = join(home, "project");
  mkdirSync(project);
  const cli = (...args:string[]) => spawnSync(process.execPath,
    [fileURLToPath(new URL("../src/agent.js",import.meta.url)),...args,"--config",config,"--lang","de","--no-browser"],{
    timeout:5000, cwd:home, encoding:"utf8",env:{PATH:process.env.PATH,HOME:home,USERPROFILE:home,
      XDG_CONFIG_HOME:home,NO_COLOR:"1",SystemRoot:process.env.SystemRoot},
  });
  assert.equal(cli("team","--allow",project,"--yes").status, 1);
  assert.ok(!existsSync(config));
  const initial = {deviceId:"pc",name:"dev",token:"fake-private",allowedDirs:[project],permissionMode:"read-only",
    scopes:["read"],gateway:"https://gateway.example",language:"de"};
  writeFileSync(config,JSON.stringify(initial));
  assert.equal(cli("team","--yes").status,1);
  assert.deepEqual(JSON.parse(readFileSync(config,"utf8")),initial);
  writeFileSync(config,JSON.stringify({...initial,teamFolder:project,teamEpoch:randomUUID()}));
  const lock = join(home, "agent.lock");
  writeFileSync(lock, String(process.pid));
  const running = cli("team");
  assert.equal(running.status, 0);
  assert.match(running.stderr, /https:\/\/gateway.example\/teams\?device=pc/);
  assert.match(running.stderr.replace(/\s+/g," "),/Agent läuft bereits.*Auswählen.*Projekt hinzufügen.*Anfragen und Freigaben.*npx @0ps\/mcp folders check/);
  assert.doesNotMatch(running.stderr + running.stdout, /fake-private|Zugriff jetzt prüfen|\x1b/);
  assert.equal(cli("team","--allow",project).status,0);
  const change=cli("team","--allow",join(home,"second"));
  assert.equal(change.status, 1);
  assert.match(change.stderr,/Team-Ordner wechseln[\s\S]*npx @0ps\/mcp team off\n  npx @0ps\/mcp team\n/);
  assert.equal(cli("team","off").status, 1);
  assert.equal(JSON.parse(readFileSync(config,"utf8")).teamFolder,project);
  rmSync(lock);
  const paired=readFileSync(config,"utf8");
  rmSync(project,{recursive:true});
  for(const args of [["run"],[],["team"]]){
    const blocked=cli(...args);
    assert.equal(blocked.status,1);
    assert.match(blocked.stderr,/Teamordner nicht verfügbar/);
    assert.equal(readFileSync(config,"utf8"),paired);
    assert.ok(!existsSync(lock));
  }
  assert.equal(cli("team","off").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(config,"utf8")),initial);
});

test("Team hello signals only the approved path digest and a fresh local activation ID", async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "ops-team-")));
  t.after(() => rmSync(base, {recursive:true,force:true}));
  const project = join(base, "Überblick");
  mkdirSync(project);
  const config = { token: "fixture", allowedDirs: [project], scopes: ["read"] };
  assert.equal(await teamHello(config), undefined);
  assert.equal(await teamHello({...config, teamFolder:project}), undefined);
  enableTeam(config, project);
  const first = await teamHello(config);
  assert.ok(first);
  assert.deepEqual(Object.keys(first).sort(), ["teamEpoch","teamRootHash"]);
  assert.equal(first.teamRootHash, createHash("sha256").update(project,"utf8").digest("hex"));
  assert.match(first.teamEpoch, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.deepEqual(await teamHello(JSON.parse(JSON.stringify(config))), first);
  assert.equal(await teamHello({...config, teamEpoch:"broken"}), undefined);
  assert.equal(await teamHello({...config, token:undefined}), undefined);
  assert.equal(await teamHello({...config, scopes:["system-read"]}), undefined);
  assert.equal(await teamHello({...config, allowedDirs:[base]}), undefined);
  disableTeam(config);
  assert.equal(await teamHello(config), undefined);
  assert.ok(!("teamEpoch" in config) && !("teamFolder" in config));
  enableTeam(config, project);
  const second = await teamHello(config);
  assert.ok(second);
  assert.equal(second.teamRootHash, first.teamRootHash);
  assert.notEqual(second.teamEpoch, first.teamEpoch);
  rmSync(project, {recursive:true});
  assert.equal(await teamHello(config), undefined);
});

test("Session pairing accepts older partial replies and narrower grants, never broader ones",async()=>{
  const payload={deviceId:"test-device",name:"Test",os:"linux",allowedDirs:["/Sites/Test Projekt","/Bilder"],scopes:["read","write"]};
  const pair=(value:unknown)=>pairWithSession(async()=>Response.json(value),"https://gw","demo",payload);
  const reply={deviceToken:"local"};
  const older=await pair(reply);
  assert.equal(older.deviceToken,"local");
  assert.equal(older.allowedDirs,undefined);
  const narrower=await pair({...reply,deviceId:payload.deviceId,scopes:["read"],permissionMode:"read-only",allowedDirs:[payload.allowedDirs[0]]});
  assert.deepEqual(narrower.allowedDirs,[payload.allowedDirs[0]]);
  assert.deepEqual(narrower.scopes,["read"]);
  assert.deepEqual((await pair({...reply,allowedDirs:[]})).allowedDirs,[]);
  for (const patch of [
    {deviceToken:3},{deviceToken:{}},{deviceToken:"  "},{deviceToken:"a\r\nb"},{ownerId:["a@example.test"]},
    {deviceId:"elsewhere"},{scopes:["shell"]},{scopes:["other"]},{scopes:[]},{scopes:"read"},
    {allowedDirs:[null]},{allowedDirs:["/new"]},{allowedDirs:"/Bilder"},{allowedDirs:["/Bilder\u202e"]},
    {permissionMode:{mode:"ask"}},{permissionMode:"other"},{permissionMode:"system-bypass"},
  ]) await assert.rejects(pair({...reply,...patch}),{code:"bad_response"});
});

test("Terminal credentials and account metadata must have the expected JSON types",async()=>{
  const {verifyOtp,getSession}=await import("../src/login.js");
  const gateway="https://gw",email="test@example.org";
  const response=(value:unknown)=>async()=>Response.json(value);
  const session={email,sessionToken:"local"};
  const verify=(body:unknown)=>verifyOtp(response(body),gateway,"demo",email,"123456");
  assert.deepEqual(await verify(session),{email,token:"local",method:"otp",expiresAt:0});
  for (const bad of ["","  ",42,["demo"],{},"demo\n","demo\u202e"]) {
    await assert.rejects(startOtp(response({challengeId:bad}),gateway,email),{code:"bad_response"});
    await assert.rejects(verify({...session,sessionToken:bad}),{code:"bad_response"});
    await assert.rejects(startGoogleTerminal(response({flowToken:bad,authUrl:"/auth/google?terminalFlow=public"}),gateway),{code:"bad_response"});
  }
  for(const bad of [null, [], {...session,method:["otp"]},{...session,expiresAt:["12"]},{...session,expiresAt:-10},{...session,email:"t\u202e@example.org"}]) {
    await assert.rejects(getSession(response(bad),gateway,"local"),{code:"bad_response"});
    await assert.rejects(verify(bad),{code:"bad_response"});
  }
});

test("API error details stay out of error objects and ambiguous replies do not confirm logout or removal",async()=>{
  const {getSession,logoutSession,unpairDevice,LoginError}=await import("../src/login.js");
  const base="https://gateway.example";
  const value="private-data";
  const malformed=async()=>({ok:true,status:200,json(){throw new SyntaxError(value);}});
  await assert.rejects(getSession(malformed,base,"local"),
    e=>e instanceof LoginError && e.code==="bad_response" && !e.message.includes(value));
  for (const [status,expected] of [[403,"login_failed"],[429,"rate_limit"]] as const) {
    const error=async()=>Response.json({code:value,error:value,message:value},{status});
    for(const run of [
      ()=>startOtp(error,base,"demo@example.org"),
      ()=>getSession(error,base,"local"),
      ()=>pairWithSession(error,base,"local",{deviceId:"demo",name:"Test",os:"linux",allowedDirs:[],scopes:["read"]}),
    ]) await assert.rejects(run(),e=>e instanceof LoginError && e.code===expected && e.status===status && !e.message.includes(value));
  }
  for(const data of [{},{ok:false},{ok:"true"},null]) {
    const response=async()=>Response.json(data);
    assert.equal(await logoutSession(response,base,"local"),false);
    assert.equal(await unpairDevice(response,base,"local","demo"),"unavailable");
  }
  assert.equal(await logoutSession(async()=>Response.json({ok:true,revoked:false}),base,"local"),false);
  assert.equal(await logoutSession(async()=>Response.json({ok:true}),base,"local"),false);
  assert.equal(await unpairDevice(async()=>Response.json({ok:true,revoked:false}),base,"local","demo"),"unavailable");
  assert.equal(await unpairDevice(async()=>Response.json({ok:true,deviceId:"other"}),base,"local","demo"),"unavailable");
});

test("Only a plain interactive login or connection can offer terminal extras", async () => {
  const { canOfferSetup } = await import("../src/terminal-setup.js");
  const { parseArgs } = await import("../src/cli.js");
  for (const argv of [[],["login"],["connect","--lang","de"]]) {
    const opts = parseArgs(argv);
    assert.equal(canOfferSetup(opts,true,{}),true);
    assert.equal(canOfferSetup(opts,false,{}),false);
    for (const env of [{CI:"true"},{SSH_TTY:"tty"},{TERM:"dumb"},{SUDO_USER:"user"},{OPS_PLAIN:"1"}])
      assert.equal(canOfferSetup(opts,true,env),false);
  }
  for (const argv of [["run"],["team"],["login","--email","user@example.org"],["--config","private"],
    ["--allow","."],["support"],["install"],["status"],["check"],["help"],["folders"],["--yes"]])
    assert.equal(canOfferSetup(parseArgs(argv),true,{}),false);
});

test("A declined or cancelled setup never creates a command or changes pairing", async t => {
  const { terminalSetup } = await import("../src/terminal-setup.js");
  const home=mkdtempSync(join(tmpdir(),"ops-local-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const config=join(home,"config.json");
  writeFileSync(config,'{"name":"fixture"}');
  const options = {location:{home,config,pathEnv:""},source:"",version:AGENT_VERSION,
    lang:"de" as const,style:{isTty:false},action:"offer" as const,running:()=>false,show:()=>{}};
  const cancel = async ():Promise<string>=>{throw Error("cancelled")};
  await assert.rejects(terminalSetup({...options,ask:cancel}),/cancelled/);
  let prompts = 0;
  const ask = async ()=>{prompts++;return ""};
  await terminalSetup({...options,ask});
  await terminalSetup({...options,ask});
  assert.equal(prompts,1);
  await terminalSetup({...options,ask,action:"setup"});
  assert.equal(prompts,2);
  assert.equal(readFileSync(config,"utf8"),'{"name":"fixture"}');
  assert.equal(existsSync(join(home,".local","bin")),false);
  assert.equal(existsSync(join(home,"cli-app")),false);
});

test("A local launcher uses its own modules, migrates only the exact old shortcut and keeps foreign files",async t=>{
  if (process.platform==="win32") return t.skip("POSIX launcher");
  const {commandPlan,hasLocalCommand,installCommand,removeCommand}=await import("../src/local-command.js");
  const {shimContent}=await import("../src/cli.js");
  const {chmodSync,symlinkSync,unlinkSync}=await import("node:fs");
  const home=mkdtempSync(join(tmpdir(),"ops user's test-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const bin=join(home,".local","bin"), config=join(home,"profile","config.json"), location={home,config,pathEnv:bin};
  const source=fileURLToPath(new URL("../src/agent.js",import.meta.url));
  mkdirSync(bin,{recursive:true,mode:0o700});
  const launch=async()=>installCommand(location,commandPlan(location),source,AGENT_VERSION,false,()=>false);
  const shim=join(bin,"0ps");
  writeFileSync(shim,shimContent()+"# changed\n",{mode:0o700});
  await assert.rejects(launch);
  assert.equal(readFileSync(shim,"utf8"),shimContent()+"# changed\n");
  unlinkSync(shim);
  symlinkSync(source,shim);
  await assert.rejects(launch);
  unlinkSync(shim);
  writeFileSync(shim,shimContent(),{mode:0o700});
  assert.equal(commandPlan(location).action,"legacy");
  await launch();
  assert.equal(hasLocalCommand(location),true);
  assert.equal(commandPlan(location).action,"ours");
  assert.doesNotMatch(readFileSync(shim,"utf8"),/npx/);
  assert.equal(existsSync(config),false);
  assert.equal(existsSync(join(home,"profile","app")),false);
  const result=spawnSync(shim,["--version"],{encoding:"utf8",env:{...process.env,HOME:home}});
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.trim(),"0ps "+AGENT_VERSION);
  await launch();
  const extra=join(home,"profile","cli-app","foreign.txt");
  writeFileSync(extra,"untouched");
  await assert.rejects(launch);
  assert.equal(removeCommand(location,commandPlan(location),source,AGENT_VERSION),false);
  assert.equal(readFileSync(extra,"utf8"),"untouched");
  unlinkSync(extra);
  assert.equal(removeCommand(location,commandPlan(location),source,AGENT_VERSION),true);
  assert.equal(existsSync(join(home,"profile","cli-app")),false);
  writeFileSync(join(home,"0ps"),"foreign");chmodSync(join(home,"0ps"),0o700);
  assert.equal(commandPlan({...location,pathEnv:home}).collision,true);
  const stale=commandPlan(location);
  writeFileSync(shim,"foreign");
  await assert.rejects(installCommand(location,stale,source,AGENT_VERSION,false,()=>false));
  assert.equal(readFileSync(shim,"utf8"),"foreign");
});
