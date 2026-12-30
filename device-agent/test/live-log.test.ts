import { EventEmitter } from "node:events";
import { stripVTControlCharacters as plain } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import { failedState, resultState, LiveHistory, LiveLog } from "../src/live-log.js";
import { parseArgs, CliError } from "../src/cli.js";

const env = { TERM:"xterm-256color", COLORTERM:"truecolor", LANG:"de_CH.UTF-8" };
const output = () => Object.assign(new EventEmitter(),{
  isTTY:true, columns:90, rows:30, writableNeedDrain:false, writes:[] as string[],
  write(s: string) { this.writes.push(s); return true; },
});

test("Frames use exactly the available cells including borders, with ASCII and UTF-8", () => {
  for (const lang of ["de","en"] as const) {
    const h = new LiveHistory(lang);
    for (let n=0;n<7;n++) h.begin("search_file_contents",0)("denied",n*10000);
    for (const columns of [19,20,24,32,38,39,42,43,54,55,77,125]) for (const rows of [4,5,9,13,14,26,27,43]) {
      for (const OPS_LIVE of ["ascii","1"]) {
        const frame = plain(h.frame(columns,rows,{...env,OPS_LIVE}));
        if (rows < 5 || columns < 20) { assert.equal(frame,""); continue; }
        const lines = frame.split("\n");
        assert.equal(lines.length,columns < 39 || rows<14 ? 2+Math.min(3,rows-4) : rows >= 27 ? 7 : 5);
        assert.ok(lines.every(line=>[...line].length===Math.min(76,columns-1)),frame);
        if (OPS_LIVE==="ascii") assert.doesNotMatch(frame,/[^\x20-\x7e\n]/);
        assert.match(frame,lang==="de"?/Abgelehnt/:/Denied/);
      }
    }
  }
});

test("Only allowlisted labels and fixed outcomes reach the bounded window", () => {
  const h = new LiveHistory("de");
  const finish = h.begin("read_file",500);
  h.begin("\x1b[2Jprivate.txt\n\u202e")("failed");
  h.begin("team_file")("denied");
  h.begin("device_recovery")("ok");
  h.begin("constructor")("failed");
  const show = () => plain(h.frame(90,30,env));
  assert.match(show(),/1 aktiv/);
  assert.match(show(),/5 Aufrufe · 1 OK · 1 abgelehnt · 2 Fehler/);
  assert.doesNotMatch(show(),/private|constructor|\u202e/);
  assert.match(show(),/team_file.*Abgelehnt/);
  h.begin("git_diff")("ok");
  finish("ok",530);
  finish("failed");
  assert.match(show(),/read_file.*30 ms.*OK/);
  assert.doesNotMatch(show(),/ aktiv/);
  for(let i=0;i<100;i++) h.begin("get_task_status")("running");
  assert.match(show(),/106 Aufrufe/);
  assert.match(show(),/get_task_status x100/);
  h.begin("get_task_status")("failed");
  assert.match(show(),/get_task_status .*Fehler/);
  assert.match(show(),/read_file/);
});

test("One connection owns its clock and totals, including grouped polls and delayed completions", () => {
  const h = new LiveHistory("de",false,1000);
  const finish = h.begin("write_file",2000);
  for (let i=0;i<12;i++) h.begin("health_check",2100+i)("ok",2190+i);
  const frame = (now:number)=>plain(h.frame(90,36,env,now,"details"));
  assert.match(frame(66000), /1 aktiv · 01:05/);
  assert.match(frame(66000), /#13\s+[\d:]+  Lesen\s+health_check x12/);
  finish("denied",68000);
  finish("ok",70000);
  h.begin("read_bundle")("partial");
  h.begin("execute_command")("timeout");
  const text=frame(3602000);
  assert.match(text,/Bereit · 01:00:01/);
  assert.match(text,/15 Aufrufe · 12 OK · 1 abgelehnt · 1 Fehler · 1 teilweise/);
  assert.match(text,/Schreiben\s+write_file/);
  assert.match(text,/Befehl\s+execute_command/);
  assert.match(plain(new LiveHistory("de",true,0).frame(90,36,env,1000)),/00:01[\s\S]*0 Aufrufe/);
});

test("Detailed, compact and off modes respect widths, terminal limits and the explicit command", () => {
  for (const lang of ["de","en"] as const) {
    for (const cmd of [[],["connect"],["run"],["team"]]) {
      assert.equal(parseArgs([...cmd,"--live","details"],lang).live,"details");
      assert.equal(parseArgs([...cmd,"--live=off"],lang).live,"off");
    }
    for (const args of [["status","--live","off"],["team","off","--live","off"],["--live"],
      ["--live","--mode","ask"],["--live=off","--live","details"],["install","--live","compact"],["--live","raw"]])
      assert.throws(()=>parseArgs(args,lang),CliError);
    const h = new LiveHistory(lang,false,0);
    for(let n=0;n<10;n++) h.begin("read_multiple_files",n)("denied",n+30);
    for(const cols of [39,43,54,55,64,65,73,74,80,95,150]) for(const rows of [14,27,31]) {
      const data=plain(h.frame(cols,rows,{WT_SESSION:"test"},12345,"details"));
      const lines=data.split("\n");
      assert.equal(lines.length,rows===14?5:rows===27?7:10);
      assert.ok(lines.every(line=>line.length===Math.min(cols-1,94)),data);
      assert.ok(data.startsWith("╭"));
      assert.doesNotMatch(plain(h.frame(cols,rows,{WT_SESSION:"test",LANG:"C"},12345,"details")),/[^\x20-\x7e\n]/);
    }
  }
  const out=output();
  const log=new LiveLog("en",true,out,{...env,OPS_LIVE:"details"},"off");
  log.open(false);
  assert.equal(out.writes.length,0);
  log.close();
});

test("Only the clock header refreshes, approval holds notices and timer until input ends", async t => {
  const out=output();
  const log=new LiveLog("de",true,out,env);
  t.after(()=>log.close());
  log.open(false);
  await wait(1150);
  assert.match(plain(out.writes.at(-1)!), /Bereit · 00:01/);
  assert.doesNotMatch(plain(out.writes.at(-1)!),/Gateway|Aufrufe/);
  await log.during(async()=>{
    assert.match(out.writes.at(-1)!,/Warte auf Freigabe/);
    const before=out.writes.length;
    log.notice("Browser-Anmeldung angefragt");
    log.notice("Browser-Anmeldung angefragt");
    log.begin("list_directory")!("ok");
    await wait(1100);
    assert.equal(out.writes.length,before);
  },true);
  assert.equal(out.writes.filter(s=>s.includes("Browser-Anmeldung")).length,1);
  await wait(160);
  assert.match(plain(out.writes.at(-1)!),/list_directory/);
});

test("Resolved error results, partial bundles and delayed commands are distinct", () => {
  assert.equal(resultState({ok:false,code:"FORBIDDEN"}),"denied");
  assert.equal(resultState({status:"done",exitCode:1}),"failed");
  assert.equal(resultState({status:"running",exitCode:null}),"running");
  assert.equal(resultState({status:"cancelled",exitCode:15}),"stopped");
  assert.equal(resultState({status:"timeout",exitCode:1}),"timeout");
  assert.equal(resultState({partial:true,ok:true}),"partial");
  assert.equal(resultState({status:"empty"}),"ok");
  assert.equal(resultState({status:"error"}),"failed");
  assert.equal(failedState("PERMISSION_REQUIRED"),"denied");
  assert.equal(failedState("BAD_REQUEST\nPRIVATE"),"failed");
});

test("No frame or listener on services, pipes, no-colour and quiet terminals", () => {
  for (const flags of [{OPS_LIVE:"0"},{CI:"1"},{OPS_PLAIN:"1"},{NO_COLOR:""},{TERM:"dumb"},{FORCE_COLOR:"0"}]) {
    const out=output();
    const log=new LiveLog("de",true,out,{...env,...flags});
    log.open(false);
    assert.equal(log.begin("read_file"),undefined);
    assert.equal(out.listenerCount("resize"),0);
    assert.deepEqual(out.writes,[]);
  }
  for (const interactive of [false,true]) {
    const out=output();
    out.isTTY=!interactive;
    new LiveLog("en",interactive,out,env).open(false);
    assert.equal(out.writes.length,0);
  }
});

test("Bursts coalesce, resize during approval is silent, and old callbacks cannot paint", async t => {
  const out=output();
  const log=new LiveLog("de",true,out,env);
  t.after(()=>log.close());
  log.open(true);
  assert.match(plain(out.writes[0]),/Wieder online/);
  for(let i=0;i<200;i++) log.begin("read_file")!("ok");
  await wait(145);
  assert.equal(out.writes.length,2);
  assert.match(out.writes[1],/^\r\x1b\[2A/);
  assert.doesNotMatch(plain(out.writes[1]),/Live-Protokoll/);
  assert.match(plain(out.writes[1]),/200 Aufrufe/);
  await log.during(async()=>{
    const count = out.writes.length;
    out.columns=43;
    out.emit("resize");
    log.begin("get_file_info")!("ok");
    await wait(190);
    assert.equal(out.writes.length,count);
  });
  await wait(140);
  assert.doesNotMatch(out.writes.at(-1)!,/\x1b\[\d+A/);
  assert.match(plain(out.writes.at(-1)!),/get_file_info/);
  const finish=log.begin("git_status")!;
  const count=out.writes.length;
  log.close();
  finish("ok");
  await wait(140);
  assert.equal(out.writes.length,count);
  assert.equal(out.listenerCount("resize"),0);
});
