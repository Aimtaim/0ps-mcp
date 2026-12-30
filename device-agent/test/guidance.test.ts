import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runningSystemdUnit, SYSTEMD_UNIT } from "../src/service.js";
import { failureText, runningAdvice } from "../src/guidance.js";
import { LoginError } from "../src/login.js";
import { PairingError } from "../src/pairing.js";
import { UPDATE_COMMAND } from "../src/cli.js";

const plain = { isTty:false, columns:32, env:{} };
const linesOf = (text: string) => text.split("\n").map(s => s.trim());

test("Only a matching MainPID can identify a service. Probes are read-only.", async () => {
  const calls: string[] = [];
  const runner = async (cmd: string, args: string[]) => {
    calls.push([cmd, ...args].join(" "));
    return { stdout: args.at(-1) === SYSTEMD_UNIT ? "123\n" : "0\n" };
  };
  for (const pid of [0, -1, NaN, 1.5]) assert.equal(await runningSystemdUnit(pid, "linux", runner), undefined);
  for (const os of ["win32","darwin"]) assert.equal(await runningSystemdUnit(123, os, runner), undefined);
  assert.equal(calls.length, 0);
  assert.equal(await runningSystemdUnit(123, "linux", runner), SYSTEMD_UNIT);
  assert.equal(await runningSystemdUnit(12, "linux", runner), undefined);
  assert.equal(await runningSystemdUnit(42, "linux", async () => {throw Error("no bus");}), undefined);
  assert.ok(calls.every(cmd => /^systemctl --user show --property=MainPID --value localbridge(-agent)?\.service$/.test(cmd)));
});

test("Team, team off and manual update give separate copyable actions, no destructive fallbacks", () => {
  for (const lang of ["de","en"] as const) {
    for (const action of ["team","team off","update"] as const) {
      const retry = action === "update" ? UPDATE_COMMAND : "npx @0ps/mcp " + action;
      const open = action === "update" ? "npx @0ps/mcp open devices" : "npx @0ps/mcp open team";
      const message = runningAdvice(action, 42, SYSTEMD_UNIT, lang, "linux", plain);
      const lines = linesOf(message);
      assert.deepEqual(lines.filter(s => /^(systemctl |npx )/.test(s)), [
        open, ...(action==="team" ? ["npx @0ps/mcp projects"] : []), "systemctl --user stop localbridge.service", retry, "systemctl --user start localbridge.service",
      ]);
      assert.match(message, lang === "de" ? /\[Fehler\][\s\S]*Zurück zum Hintergrunddienst/ : /\[Error\][\s\S]*Return to the background service/);
      assert.doesNotMatch(message, /uninstall|kill|--yes|unpair|\x1b|sudo/);
      const other = runningAdvice(action,42,"unrelated.service",lang,"linux",plain);
      assert.doesNotMatch(other,/systemctl|unrelated/);
      assert.match(other,lang === "de" ? /Strg\+C/ : /Ctrl\+C/);
      assert.ok(linesOf(other).includes("npx @0ps/mcp status"));
      assert.ok(linesOf(other).includes(retry));
    }
  }
});

test("A team service without browser support only offers the matching systemd service instructions",()=>{
  const text=runningAdvice("update",42,SYSTEMD_UNIT,"de","linux",{...plain,canWebUpdate:false});
  assert.doesNotMatch(text,/open devices|Dashboard|Aufgabenplanung/);
  assert.deepEqual(linesOf(text).filter(s=>/^(systemctl |npx )/.test(s)),[
    "systemctl --user stop localbridge.service", UPDATE_COMMAND, "systemctl --user start localbridge.service",
  ]);
});

test("Account, pairing, storage and connection failures never replay server-supplied data", () => {
  const secret = "secret-token\n\x1b[31mFAKE --yes";
  for (const lang of ["de","en"] as const) {
    for (const [err, next] of [
      [new LoginError("otp_invalid",secret,401),"login"], [new LoginError("expired",secret),"login"],
      [new LoginError("conflict",secret),"open devices"], [new LoginError("login_failed",secret,503),"check"],
      [new LoginError("login_failed",secret,429),"login"], [new LoginError("STORAGE_UNAVAILABLE",secret,503),"check"],
      [new PairingError("expired",secret),"team"], [new PairingError("consumed",secret),"team"],
      [new PairingError("denied",secret),"team"], [new PairingError("revoked",secret),"open devices"],
      [new PairingError("redirect",secret),"check"], [new PairingError("bad_response",secret),"check"],
      [new Error(secret, {cause: {code:"ECONNREFUSED"}}),"check"],
      [Object.assign(Error(secret),{code:"EACCES"}),"status"],
      [Object.assign(Error(secret),{code:"ENOSPC"}),"status"], [Error(secret),"doctor"],
    ] as const) {
      const text = failureText(err, "team", lang, plain);
      assert.doesNotMatch(text, /secret-token|FAKE|--yes|\x1b/);
      assert.match(text, lang === "de" ? /Nächster Schritt/ : /Next step/);
      assert.deepEqual(linesOf(text).filter(line => line.startsWith("npx ")), ["npx @0ps/mcp " + next]);
    }
  }
});

test("Real CLI with a running service keeps the profile, prints the browser option and never stops a process", {skip:process.platform !== "linux"}, t => {
  const home = mkdtempSync(join(tmpdir(),"ops-guidance-"));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const dir = join(home,"localbridge");
  mkdirSync(dir);
  const config = join(dir,"config.json");
  const saved = JSON.stringify({deviceId:"demo", name:"demo", language:"de", token:"fake-private",
    scopes:["read"],allowedDirs:[home],gateway:"https://gateway.example"});
  writeFileSync(config,saved);
  writeFileSync(join(dir,"agent.lock"), String(process.pid));
  writeFileSync(join(home,"systemctl"), [
    "#!/bin/sh",
    'case "$*" in',
    '  "--user show --property=MainPID --value localbridge.service") echo ' + process.pid + ";;",
    '  "--user show --property=MainPID --value localbridge-agent.service") echo 0;;',
    '  *) echo "$*" >> "$HOME/unexpected"; exit 1;;',
    "esac",
  ].join("\n"),{mode:0o700});
  const cli = (...args:string[]) => spawnSync(process.execPath,
    [fileURLToPath(new URL("../src/agent.js",import.meta.url)),...args], {
      encoding:"utf8", cwd:home, timeout:5000, env:{HOME:home,XDG_CONFIG_HOME:home,PATH:home,NO_COLOR:"1",OPS_NO_UPDATE_CHECK:"1"},
    });
  for (const args of [["team"],["team","off"],["team","--allow","some-private-folder"]]) {
    const result = cli(...args);
    assert.equal(result.status,1);
    assert.equal(result.stdout,"");
    assert.match(result.stderr,/Team-Freigabe unverändert/);
    assert.match(result.stderr,/npx @0ps\/mcp open team[\s\S]*systemctl --user stop localbridge.service\n  npx @0ps\/mcp team/);
    assert.doesNotMatch(result.stderr,/fake-private|some-private-folder|\x1b/);
  }
  assert.equal(cli("open","team","--no-browser").stdout.trim(),"https://gateway.example/teams");
  const email=cli("--email","private@example.invalid");
  assert.equal(email.status,1);
  assert.ok(linesOf(email.stderr).includes("npx @0ps/mcp login"));
  assert.doesNotMatch(email.stderr,/private@/);
  const runningScope=cli("connect","--scope","read");
  assert.equal(runningScope.status,1);
  assert.ok(linesOf(runningScope.stderr).includes("npx @0ps/mcp open devices"));
  assert.equal(cli("run").status,0);
  for (const args of [["connect","--allow","private-folder"], ["run","--mode","read-only"],
    ["--name","private-device"]]) {
    const result=cli(...args);
    assert.equal(result.status,1);
    assert.match(result.stderr,/Einstellungen\s+unverändert/);
    assert.deepEqual(linesOf(result.stderr).filter(line=>line.startsWith("npx ")),["npx @0ps/mcp status"]);
    assert.doesNotMatch(result.stderr,/private-|private@|kill|unpair/);
  }
  assert.ok(!existsSync(join(home,"unexpected")));
  assert.equal(readFileSync(config,"utf8"),saved);
  assert.equal(readFileSync(join(dir,"agent.lock"),"utf8"),String(process.pid));
  for (const [args,command] of [
    [["stauts"],"npx @0ps/mcp status"], [["teams"],"npx @0ps/mcp open team"],
    [["team","other"],"npx @0ps/mcp team --help"], [["login","--email"],"npx @0ps/mcp login --help"],
    [["support","--access=token123"],"npx @0ps/mcp support --help"],
    [["--unknown=token123"],"npx @0ps/mcp help"], [["--config","--name","token123"],"npx @0ps/mcp help"],
  ] as const) {
    const bad = cli(...args,"--lang","de");
    assert.equal(bad.status,2);
    assert.match(bad.stderr,/^\s*\[Fehler\][\s\S]*Nächster Schritt/);
    assert.ok(linesOf(bad.stderr).includes(command),bad.stderr);
    assert.doesNotMatch(bad.stderr,/token123|fake-private|\x1b/);
  }
  assert.ok(linesOf(cli("update","--yes").stderr).includes(UPDATE_COMMAND));
  rmSync(join(dir,"agent.lock"));
  const scope=cli("run","--scope","read");
  assert.equal(scope.status,1);
  assert.match(scope.stderr,/--scope gilt nur beim Koppeln/);
  const missingFolder=cli("run","--allow",join(home,"private-path"));
  assert.equal(missingFolder.status,1);
  assert.ok(linesOf(missingFolder.stderr).includes("npx @0ps/mcp run --help"));
  assert.doesNotMatch(missingFolder.stderr,/private-path/);
  assert.ok(linesOf(scope.stderr).includes("npx @0ps/mcp open devices"));
  assert.equal(readFileSync(config,"utf8"),saved);
  writeFileSync(config,"{bad-json");
  assert.equal(cli("team","--help").status,0);
  assert.equal(cli("status","--lang","en").status,1);
  assert.match(cli("status","--lang","de").stderr, /JSON-Format/);
  assert.equal(readFileSync(config,"utf8"),"{bad-json");
});

test("check probes the API and session concurrently, never trusts a landing page, and honours the disabled update check", t => {
  const home=mkdtempSync(join(tmpdir(),"ops-check-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const config=join(home,"device.json");
  const saved=JSON.stringify({deviceId:"local",token:"local-token",gateway:"https://gateway.invalid",
    session:{email:"stale@example.invalid",token:"test-session",method:"otp"}});
  writeFileSync(config,saved);
  const mock=join(home,"mock.mjs");
  writeFileSync(mock,[
    'let release;',
    'const both = new Promise(resolve=>{release=resolve});',
    'const calls = [];',
    'globalThis.fetch = async (url,init)=>{',
    '  calls.push(url);',
    '  if (calls.length === 2) release();',
    '  await both;',
    '  if (url === "https://gateway.invalid/health" && !init.headers.authorization)',
    '    return process.env.HTML ? new Response("<h1>private</h1>") : Response.json({ok:true});',
    '  if (url === "https://gateway.invalid/auth/session" && init.headers.authorization === "Bearer test-session")',
    '    return Response.json({email:"current@example.invalid",method:"otp"});',
    '  throw new Error("unexpected request");',
    '};',
    'process.on("exit",()=>{ if(calls.length!==2) process.exitCode=99; });',
  ].join("\n"));
  for(const html of ["","1"]){
    const result=spawnSync(process.execPath,["--import",pathToFileURL(mock).href,
      fileURLToPath(new URL("../src/agent.js",import.meta.url)),"check","--config",config,"--lang","de"],{
      encoding:"utf8",timeout:7000,env:{HOME:home,XDG_CONFIG_HOME:home,NO_COLOR:"1",OPS_NO_UPDATE_CHECK:"1",HTML:html},
    });
    assert.equal(result.status,html?1:0,result.stderr);
    assert.match(result.stdout,/current@example\.invalid/);
    assert.match(result.stdout,html?/keine gültige Antwort auf \/health[\s\S]*npx @0ps\/mcp status/:/\[ok\]\s+Gateway:\s+erreichbar/);
    assert.doesNotMatch(result.stdout+result.stderr,/stale|private|test-session|local-token|\x1b/);
  }
  assert.equal(readFileSync(config,"utf8"),saved);
});

function isolatedAuthCli(t: TestContext) {
  const home=mkdtempSync(join(tmpdir(),"ops-auth-output-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const config=join(home,"profile.json");
  const mock=join(home,"mock.mjs");
  // Fail the child even if the CLI catches an unexpected request.
  writeFileSync(mock,[
    'const reply=process.env.REPLY;',
    'let calls=0,unexpected=false;',
    'globalThis.fetch=async(url,init)=>{',
    '  calls++;',
    '  if(url!=="https://gateway.invalid/auth/logout" || init.method!=="POST" ||',
    '      init.headers.authorization!=="Bearer session-fixture" || init.redirect!=="manual")unexpected=true;',
    '  if(reply==="html")return new Response("<html>private-response</html>");',
    '  if(reply==="offline")throw Error("private-response");',
    '  return Response.json({ok:true,revoked:reply==="confirmed"});',
    '};',
    'process.on("exit",()=>{ if(unexpected||calls!==(reply==="none"?0:1))process.exitCode=99; });',
  ].join("\n"));
  function run(reply: "none"|"html"|"offline"|"unconfirmed"|"confirmed", ...args: string[]) {
    const result=spawnSync(process.execPath,["--import",pathToFileURL(mock).href,
      fileURLToPath(new URL("../src/agent.js",import.meta.url)),...args,"--config",config,"--lang","de"],{
      encoding:"utf8",cwd:home,timeout:7000,
      env:{HOME:home,XDG_CONFIG_HOME:home,PATH:home,NO_COLOR:"1",OPS_NO_UPDATE_CHECK:"1",REPLY:reply},
    });
    assert.ifError(result.error);
    assert.notEqual(result.status,null);
    assert.notEqual(result.status,99,"Unexpected gateway request or missing logout request");
    assert.doesNotMatch(result.stdout+result.stderr,/session-fixture|device-fixture|private-response|private@example\.invalid|\x1b/);
    return result;
  }
  return {home,config,run};
}

test("Redirected login and initial pairing stop before making a request and give a safe retry command", t=>{
  const {home,config,run}=isolatedAuthCli(t);
  const profile=JSON.stringify({deviceId:"fixture",gateway:"https://gateway.invalid"});
  writeFileSync(config,profile);
  for (const [args,command] of [
    [["login","--email","private@example.invalid"],"npx @0ps/mcp login"],
    [["connect","--allow",home,"--mode","read-only","--no-browser"],"npx @0ps/mcp --no-browser"],
  ] as const) {
    const result=run("none",...args);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/Terminal/);
    assert.ok(linesOf(result.stderr).includes(command),result.stderr);
    assert.equal(readFileSync(config,"utf8"),profile);
  }
  for (const [page,path] of [["devices","/geraete"],["sessions","/einstellungen/sitzungen"]]) {
    const result=run("none","open",page,"--no-browser");
    assert.equal(result.status,0);
    assert.equal(result.stdout.trim(),"https://gateway.invalid"+path);
  }
  assert.equal(readFileSync(config,"utf8"),profile);
});

test("Logout removes only the local session and reports whether the gateway confirmed revocation", t=>{
  const {home,config,run}=isolatedAuthCli(t);
  for(const reply of ["html","offline","unconfirmed","confirmed"] as const) {
    writeFileSync(config,JSON.stringify({deviceId:"fixture",gateway:"https://gateway.invalid",
      token:"device-fixture",allowedDirs:[home],scopes:["read"],
      session:{token:"session-fixture",email:"private@example.invalid",method:"otp",expiresAt:Date.now()+60000}}));
    const result=run(reply,"logout");
    const saved=JSON.parse(readFileSync(config,"utf8"));
    assert.equal(saved.session,undefined);
    assert.equal(saved.token,"device-fixture");
    assert.equal(saved.deviceId,"fixture");
    assert.deepEqual(saved.allowedDirs,[home]);
    assert.deepEqual(saved.scopes,["read"]);
    if(reply==="confirmed"){
      assert.equal(result.status,0);
      assert.match(result.stdout,/\[OK\]/);
    } else {
      assert.equal(result.status,1);
      assert.doesNotMatch(result.stdout+result.stderr,/\[OK\]/);
      assert.ok(linesOf(result.stdout).includes("npx @0ps/mcp open sessions"),result.stdout);
    }
  }
});

test("CLI separates local login details, session errors and actionable updates", {skip:process.platform !== "linux"}, t=>{
  const home=mkdtempSync(join(tmpdir(),"ops-check-session-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const dir=join(home,"localbridge");
  mkdirSync(dir);
  const lock=join(dir,"agent.lock");
  const config=join(dir,"config.json");
  const saved=JSON.stringify({name:"test-device",deviceId:"local",token:"device-fixture",permissionMode:"read-only",
    gateway:"https://gateway.0ps.ch",session:{email:"stored@example.invalid",token:"session-fixture",method:"otp",expiresAt:Date.now()+3600000}});
  writeFileSync(config,saved);
  writeFileSync(lock,String(process.pid));
  const mock=join(home,"mock.mjs");
  writeFileSync(mock,[
    'globalThis.fetch = async (url,init)=>{',
    '  if (url === "https://registry.npmjs.org/@0ps%2Fmcp/latest") return Response.json({version:"99.0.0"});',
    '  if (url === "https://gateway.0ps.ch/health") return Response.json({ok:true});',
    '  if (url === "https://gateway.0ps.ch/auth/session") return Response.json({message:"remote-private"}, {status:Number(process.env.SESSION_STATUS)});',
    '  process.exit(99);',
    '};',
  ].join("\n"));
  function cli(command:string, status:number, update:boolean) {
    const result=spawnSync(process.execPath,["--import",pathToFileURL(mock).href,
      fileURLToPath(new URL("../src/agent.js",import.meta.url)),command,"--lang","de"],{
      encoding:"utf8",timeout:9000,env:{HOME:home,XDG_CONFIG_HOME:home,PATH:home,NO_COLOR:"1",
        OPS_NO_UPDATE_CHECK:update ? "" : "1",SESSION_STATUS:String(status)},
    });
    assert.equal(result.status,command==="check" && status===404 ? 1 : 0,result.stderr);
    assert.doesNotMatch(result.stderr+result.stdout,/remote-private|session-fixture|device-fixture|\x1b/);
    if (command==="check") assert.doesNotMatch(result.stdout,/stored@example/);
    assert.equal(readFileSync(config,"utf8"),saved);
    return result.stdout;
  }
  const expired=cli("check",401,false);
  assert.match(expired,/\[i\]\s+Login:.*abgelaufen/);
  assert.match(expired,/Optional .*Erneut anmelden[\s\S]*npx @0ps\/mcp login/);
  const unsupported=cli("check",404,true);
  assert.match(unsupported,/unterstützt keine Terminal-Anmeldung/);
  assert.deepEqual(linesOf(unsupported).filter(l=>l.startsWith("npx ")),["npx @0ps/mcp status"]);
  const local=cli("status",401,false);
  assert.match(local,/lokal gespeichert,\s+ungeprüft/);
  assert.doesNotMatch(local,/gültig bis/);
  for (const running of [true,false]) {
    if (!running) rmSync(lock);
    for (const command of ["status","check"]) {
      const text=cli(command,401,true);
      assert.match(text,/99\.0\.0 verfügbar/);
      assert.deepEqual(linesOf(text).filter(l=>l.startsWith("npx ")),[running ? "npx @0ps/mcp open devices" : UPDATE_COMMAND]);
    }
  }
});
