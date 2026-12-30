import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { LiveHistory, LiveLog } from "../src/live-log.js";
import { serveActivity, readActivity } from "../src/live-watch.js";

const env={TERM:"xterm-256color",LANG:"de_CH.UTF-8"};
const frame=(h:LiveHistory,now=8000)=>plain(h.frame(96,40,env,now,"details"));

test("A service with no terminal keeps activity for a read-only viewer",()=>{
  const history=new LiveHistory("de",false,1000);
  const silent=new LiveLog("de",false,process.stderr,env,"off",history);
  silent.open(false);
  assert.equal(silent.enabled,false);
  const task=silent.begin("execute_command")!;
  task.background(2000);
  const queued=silent.begin("write_file")!;
  queued.queued(); queued.queued();
  assert.match(frame(history),/1 aktiv · 1 wartet/);
  assert.match(frame(history),/write_file.*Wartet/);
  assert.match(frame(history),/execute_command.*6\.0 s.*Aktiv/);
  const viewer=new LiveHistory("en");
  assert.ok(viewer.restore(JSON.parse(JSON.stringify(history.snapshot()))));
  assert.match(frame(viewer),/1 active · 1 queued/);
  assert.match(frame(viewer),/write_file.*Queued/);
  queued.started(); queued.started();
  assert.match(frame(history),/2 aktiv/);
  history.approval(true);
  assert.match(frame(history),/Warte auf Freigabe/);
  history.approval(false);
  queued("denied",7000);
  for (let i=0;i<24;i++) history.begin("read_file",4000+i)("ok",4100+i);
  assert.match(frame(history),/execute_command.*6\.0 s.*Aktiv/);
  assert.equal(history.snapshot().entries.length,27);
  silent.close();
  history.offline();
  assert.match(frame(history),/Offline/);
  history.online(true,9000);
  assert.match(frame(history,10000),/Wieder online/);
  assert.match(frame(history,10000),/execute_command.*8\.0 s.*Aktiv/);
  task("ok",11000); task("failed",12000);
  assert.match(frame(history,12000),/execute_command.*9\.0 s.*OK/);
  assert.match(frame(history,12000),/Bereit.*\n[\s\S]*1 Aufruf · 1 OK/);
});

test("Local snapshots accept a fixed vocabulary and reject invalid or oversized data atomically",()=>{
  const source=new LiveHistory("de",false,1000);
  source.begin("private.txt\n\u001b[2J",2000)("denied",3000);
  const snap=source.snapshot();
  assert.doesNotMatch(JSON.stringify(snap),/private|2J/);
  const viewer=new LiveHistory("en");
  assert.ok(viewer.restore(snap));
  const before=frame(viewer);
  assert.match(before,/Request.*Denied/);
  for (const f of [null,[],{...snap,count:-1},{...snap,queue:1},{...snap,started:Infinity},
    {...snap,entries:Array(101).fill(snap.entries[0])},
    ...[{label:"private.txt"},{state:"constructor"},{label:"\u001b[2J"},{state:"__proto__"},
      {at:NaN},{ms:"1"},{repeats:-1},{sequence:"id"}].map(extra=>({...snap,entries:[{...snap.entries[0],...extra}]}))]) {
    assert.equal(viewer.restore(f),false);
    assert.equal(frame(viewer),before);
  }
});

test("Bounded widths with multiple active and queued commands, confirmations and both locales",()=>{
  for (const lang of ["de","en"] as const) {
    const h=new LiveHistory(lang,false,1000);
    for(let i=0;i<12;i++) h.begin("execute_command",2000).background(3000);
    for(let i=0;i<17;i++) h.begin("write_file",4000).queued();
    for(const approval of [false,true]) {
      if(approval) h.approval(true);
      for (const width of [39,40,43,55,65,74,100]) {
        const text=plain(h.frame(width,40,{...env,OPS_LIVE:"ascii"},5000,"details"));
        assert.ok(text.split("\n").every(row=>row.length===Math.min(width-1,94)),text);
        assert.doesNotMatch(text,/[^\x20-\x7e\n]/);
      }
    }
  }
});

test("Local IPC accepts only the paired profile, supports two viewers and releases both independently",
  {timeout:8000},async t=>{
    const profile={deviceId:"fixture-device",token:"fixture-token-"+process.pid};
    const source=new LiveHistory("de");
    const feed=serveActivity(profile,source);
    const a=new AbortController(), b=new AbortController();
    t.after(()=>{a.abort(); b.abort(); feed.close();});
    await wait(50);
    const one=new LiveHistory("de"), two=new LiveHistory("en");
    const wrong=await readActivity({...profile,token:"different"},process.pid,one,a.signal);
    assert.equal(wrong,"unavailable");
    assert.equal(await readActivity({deviceId:profile.deviceId},process.pid,one,a.signal),"unavailable");
    source.begin("health_check")("ok");
    const first=readActivity(profile,process.pid,one,a.signal);
    const second=readActivity(profile,process.pid,two,b.signal);
    const until=async (fn:()=>boolean)=>{
      for(let i=0;i<60 && !fn();i++) await wait(25);
      assert.ok(fn(),"expected an IPC snapshot");
    };
    await until(()=>frame(one).includes("health_check") && frame(two).includes("health_check"));
    source.approval(true);
    await until(()=>frame(one).includes("Warte auf Freigabe") && frame(two).includes("Waiting for approval"));
    a.abort();
    assert.equal(await first,"stopped");
    source.approval(false);
    source.begin("get_file_info")("ok");
    await until(()=>frame(two).includes("get_file_info"));
    assert.doesNotMatch(frame(one),/get_file_info/);
    feed.close();
    assert.equal(await second,"ended");
    assert.equal(await readActivity(profile,process.pid,one,b.signal),"unavailable");
  });
