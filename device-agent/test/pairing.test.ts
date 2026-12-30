import { needsLocalReview } from "../src/terminal-response.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { startDeviceFlow, pollDeviceToken, type FetchFn } from "../src/pairing.js";

const gateway = "https://gateway.example";
const device = { deviceId: "dev-a", name: "Test", os: "linux", scopes: ["read"], allowedDirs: ["/docs"] };
const start = { userCode:"ABCD-2334", deviceCode:"code", verificationUrl:"/device?code=ABCD-2334",
  expectedDeviceId:device.deviceId, intervalSec:5, expiresInSec:600 };
const answer = (value: unknown, status = 200): FetchFn => async (_, init) => {
  assert.equal(init.redirect, "manual");
  return Response.json(value, {status});
};
const poll = (fetchFn: FetchFn) => pollDeviceToken({fetchFn, sleep: async () => {}}, gateway, start);

test("browser link matches the selected gateway and the displayed code", async () => {
  const ok = await startDeviceFlow(answer(start),gateway,device);
  assert.equal(ok.verificationUrl,gateway+start.verificationUrl);
  for (const verificationUrl of ["https://other.example/device?code=ABCD-2334",
    "/device?code=BBBB-CCCC", "//other.example", "/device?code=ABCD-2334&next=other"]) {
    await assert.rejects(startDeviceFlow(answer({...start,verificationUrl}),gateway,device),{code:"bad_response"});
  }
  for (const url of ["http://gateway.example", "https://user@gateway.example", gateway+"?flag"]) {
    await assert.rejects(startDeviceFlow(answer(start),url,device),{code:"gateway"});
  }
  assert.ok((await startDeviceFlow(answer(start),"http://localhost:8080",device)).verificationUrl.startsWith("http://localhost:8080/"));
});

test("pairing never follows redirects or accepts an invalid approval", async () => {
  const approval = {status:"approved",deviceToken:"example",deviceId:"dev-a",scopes:["read"]};
  await assert.rejects(startDeviceFlow(answer(start,307),gateway,device),{code:"redirect"});
  await assert.rejects(startDeviceFlow(answer({},429),gateway,device),{code:"rate_limit"});
  await assert.rejects(poll(answer(approval,307)),{code:"redirect"});
  await assert.rejects(poll(answer(approval,500)),{code:"poll_failed"});
  for (const values of [{deviceId:"dev-b"},{deviceToken:{}},{scopes:[]},{scopes:["unknown"]},
    {permissionMode:"unknown"},{allowedDirs:[null]}]) {
    await assert.rejects(poll(answer({...approval,...values})),{code:"bad_response"});
  }
  await assert.rejects(poll(answer({status:"unexpected-value"})),err =>
    err instanceof Error && !err.message.includes("unexpected-value"));
});

test("polling stops at expiration even if sleep or the next interval is longer", async () => {
  let ms = 0, requests = 0;
  const sleeps:number[]=[];
  await assert.rejects(pollDeviceToken({
    now: () => ms, sleep: async n => { ms+=n; sleeps.push(n); },
    fetchFn: async () => {
      requests++;
      return Response.json({status:"pending",intervalSec:60});
    },
  },gateway,{...start,expiresInSec:8}),{code:"expired"});
  assert.deepEqual(sleeps,[5000,3000]);
  assert.equal(requests,1);
});

test("Pairing progress distinguishes a missing connection from a slow gateway and keeps the original deadline", async () => {
  let now = 1400, calls = 0;
  const progress: [string,number][] = [];
  const delays: number[] = [];
  const approved = await pollDeviceToken({
    startedAt:1000, now:()=>now, sleep:async ms=>{delays.push(ms);now+=ms;},
    onProgress:(state,end)=>progress.push([state,end]),
    fetchFn: async () => {
      if (++calls === 1) throw Error("private server message");
      if (calls === 2) return Response.json({status:"slow_down"},{status:429});
      if (calls === 3) return Response.json({status:"pending"});
      return Response.json({status:"approved",deviceToken:"local",deviceId:"dev-a",scopes:["read"]});
    }
  },gateway,start);
  assert.equal(approved.deviceId,"dev-a");
  assert.deepEqual(delays,[5000,5000,10000,10000]);
  assert.deepEqual(progress,["pending","network","slow","pending"].map(state=>[state,601000]));
});

test("The live confirmation line stays within the terminal and clears on failure and success", async () => {
  const { confirmationLine, withConfirmation } = await import("../src/confirmation.js");
  const env = {LANG:"de_CH.UTF-8",TERM:"xterm-256color"};
  const plain = (value:string)=>value.replace(/\x1b\[[0-9;]*m/g,"");
  for (const lang of ["de","en"] as const) {
    for (const state of ["network","pending","slow"] as const) {
      for (const columns of [32,40,48,65,80,120]) {
        const line = plain(confirmationLine("pair",state,47410,lang,{env,isTty:true,columns}));
        assert.ok(line.length<columns,line);
        assert.match(line,/00:48/);
      }
    }
  }
  const lines:string[]=[];
  const out = {isTTY:true, columns:80, write:(s:string)=>lines.push(s)} as unknown as typeof process.stderr;
  for (const fail of [true,false]) {
    lines.length=0;
    const task = withConfirmation("login","de", async progress => {
      const deadline=Date.now()+125000;
      progress("pending",deadline); progress("pending",deadline);
      progress("network",deadline); progress("pending",deadline);
      if(fail)throw Error("private");
      return 42;
    },out,env);
    if(fail)await assert.rejects(task,/private/);else assert.equal(await task,42);
    assert.equal(lines.length,4);
    assert.match(plain(lines[0]),/Anmeldung.*02:05.*Browser/);
    assert.match(plain(lines[1]),/Netzproblem.*automatisch/);
    assert.equal(lines.at(-1),"\r\x1b[2K");
  }
  for (const opts of [{...env,NO_COLOR:"1"},{...env,OPS_PLAIN:"1"},{TERM:"dumb"}]) {
    lines.length=0;
    await withConfirmation("pair","de",async progress=>{
      for(let i=0;i<40;i++)progress("pending",Date.now()+60000);
      progress("network",Date.now()+50000);
    },out,opts);
    assert.equal(lines.length,2);
    assert.doesNotMatch(lines.join(""),/\x1b|\r|private/);
  }
});

test("Browser approvals keep the reviewed folder list, including a deliberate empty grant", async () => {
  const approved = {status:"approved",deviceToken:"demo",deviceId:"dev-a",scopes:["read"],permissionMode:"bypass"};
  for (const allowedDirs of [[], ["C:\\Daten\\Neue Fotos", "/tmp/Überblick 2026"]]) {
    const grant = await poll(answer({...approved,allowedDirs}));
    assert.deepEqual(grant.allowedDirs, allowedDirs);
    assert.equal(grant.permissionMode,"folder-bypass");
  }
  assert.equal((await poll(answer(approved))).allowedDirs,undefined);
  for (const patch of [
    {deviceToken:"  "},{deviceToken:"demo\n"},{deviceToken:["sample"]},{deviceId:"dev-b"},
    {permissionMode:["ask"]},{permissionMode:"ask\n"},{ownerId:"test\u202e"},
    {allowedDirs:[""]},{allowedDirs:["/demo\u2028folder"]},{allowedDirs:["/demo\x1b"]},
    {allowedDirs:Array(33).fill("/demo")},{allowedDirs:["/".repeat(1025)]},
  ]) {
    await assert.rejects(poll(answer({...approved,...patch})),{code:"bad_response"});
  }
  await assert.rejects(startDeviceFlow(answer({...start,deviceCode:"demo\n"}),gateway,device),{code:"bad_response"});
});

test("Browser may narrow a proposal but new paths, scopes and more permissive modes require local approval", () => {
  const proposed = { permissionMode:"ask" as const, allowedDirs:["/a","/b"], scopes:["read","write"] };
  assert.equal(needsLocalReview(proposed,proposed), false);
  assert.equal(needsLocalReview(proposed,{allowedDirs:[],scopes:["read"],permissionMode:"read-only"}),false);
  assert.equal(needsLocalReview(proposed,{allowedDirs:["/b"]}),false);
  for (const allowedDirs of [["/"],["/b","/c"],["/a/link"]]) assert.ok(needsLocalReview(proposed,{allowedDirs}));
  assert.ok(needsLocalReview(proposed,{scopes:["read","shell"]}));
  for (const mode of ["custom","folder-bypass","system-bypass"] as const)
    assert.ok(needsLocalReview(proposed,{permissionMode:mode}));
  assert.ok(needsLocalReview({...proposed,permissionMode:"read-only"},{permissionMode:"ask"}));
  assert.equal(needsLocalReview({...proposed,permissionMode:"system-bypass"},{permissionMode:"ask"}),false);
});
