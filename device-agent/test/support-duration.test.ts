import {test} from "node:test";
import assert from "node:assert/strict";
import {setImmediate as tick} from "node:timers/promises";
import {parseArgs} from "../src/cli.js";
import {runSupportSession,validateChosenSupportSettings,validSupportSettings} from "../src/support.js";

const settings={durationMinutes:0,accessMode:"verify" as const,permission:"read" as const,areas:[]};
const helper="helper@example.org";
const code="ABCD-EFGH-JKLM";

test("manual end requires an explicit zero and per-operation confirmation",async()=>{
  for(const input of ["", " ", "-0","00","0.0","0x0"])
    assert.throws(()=>parseArgs(["support","--duration",input]));
  assert.equal(parseArgs(["support","--duration","0"]).supportDuration,0);
  assert.equal(validSupportSettings(settings,"diagnose","slow"),true);
  for(const durationMinutes of [undefined,null,"",false,"0"] as any[])
    assert.equal(validSupportSettings({...settings,durationMinutes},"diagnose","slow"),false);
  assert.equal(validSupportSettings({...settings,accessMode:"bypass"},"diagnose","slow"),false);
  const context={known:[],candidates:[],current:process.cwd(),lang:"de" as const,diagnoseMode:false};
  const result=await validateChosenSupportSettings({...settings,kind:"diagnose",purpose:"internet"},context);
  assert.equal(result.purpose,"internet");
  assert.equal(result.kind,"diagnose");
  assert.equal(typeof await validateChosenSupportSettings({...settings,kind:"guest"},
    {...context,diagnoseMode:true}),"string","switching to files requires a folder");
});

test("only a live verified session can renew, without granting any individual request",async t=>{
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  let heartbeat:()=>void;
  t.mock.method(globalThis,"setInterval",(callback:()=>void,ms:number)=>{
    assert.equal(ms,60_000);
    heartbeat=callback;
    return undefined;
  });
  const frames:any[]=[],questions:string[]=[],output:string[]=[];
  const stop=new AbortController();
  let receive:(text:string)=>void;
  let closed=0;
  const session=runSupportSession([],"de",{
    signal:stop.signal,print:value=>output.push(value),
    ask:async message=>{questions.push(message);return questions.length===1?"ja":"nein";},
  },async(url,text)=>{
    assert.match(url,/duration=0&access=verify/);
    receive=text;
    return {send:m=>{frames.push(m);},close:()=>{closed++;}};
  },"slow",settings);
  t.after(()=>stop.abort());
  const send=(msg:object)=>receive(JSON.stringify({expiresAt:now+300_000,...msg}));
  await tick();
  send({...settings,type:"code",code});
  send({...settings,type:"claim",helper});
  await tick();
  assert.equal(frames.length,1);
  assert.deepEqual(frames.at(0),{type:"accept"});
  send({...settings,type:"active",helper});
  assert.match(output.join("\n"),/Support aktiv bis zum Beenden/);
  for(let n=0;n<10;n++){
    now+=60_000;
    heartbeat();
    assert.deepEqual(frames.at(-1),{type:"renew"});
    send({type:"renewed"});
  }
  send({type:"tool",requestId:"test",op:"health_check",input:{}});
  await tick();
  assert.equal(questions.length,2);
  assert.match(questions[1],/30 Sekunden/);
  assert.equal(frames.at(-1).error.code,"PERMISSION_REQUIRED");
  now+=60_000;
  heartbeat();
  now+=60_000;
  heartbeat();
  assert.equal(await session,1);
  assert.equal(closed,1);
  const count=frames.length;
  send({type:"renewed"});
  send({type:"tool",requestId:"test2",op:"health_check",input:{}});
  assert.equal(frames.length,count);
});
