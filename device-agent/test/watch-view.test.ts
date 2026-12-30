import {test} from "node:test";
import assert from "node:assert/strict";
import {stripVTControlCharacters as plain} from "node:util";
import {LiveHistory,WatchView,redraw} from "../src/live-log.js";
import type {WatchAction} from "../src/watch-controls.js";

const env={TERM:"xterm-256color",LANG:"de_CH.UTF-8"};
function fixture() {
  const h=new LiveHistory("de",false,0);
  for(let i=0;i<115;i++) h.begin("read_file",i*10)("ok",i*10+1);
  h.begin("write_file",2000)("denied",2010);
  h.begin("get_file_info",2100)("failed",2140);
  h.begin("read_bundle",2200)("partial",2220);
  h.begin("execute_command",2300)("timeout",2340);
  h.begin("git_status",2400)("ok",2430);
  const view=new WatchView("de","details");
  const frame=(now=3000)=>plain(view.frame(h,96,40,env,now));
  const press=(...actions:WatchAction[])=>actions.forEach(k=>view.action(k,h,3000));
  return {h,view,frame,press};
}

test("A 100-row window survives reconnects. Pause and scrolling keep a fixed local copy.",()=>{
  const {h,frame,press}=fixture();
  assert.equal(h.snapshot().entries.length,100);
  assert.match(frame(),/#120\s+/);
  press({type:"older"});
  assert.doesNotMatch(frame(),/#120\s+/);
  assert.match(frame(),/Pause/);
  press({type:"newer"});
  assert.match(frame(),/#120\s+/);
  for(let i=0;i<124;i++) press({type:"older"});
  const first=frame();
  assert.match(first,/#21\s+/);
  assert.doesNotMatch(first,/#20\s+/);
  for(let i=0;i<101;i++) h.begin("git_diff",3100+i)("ok",3200+i);
  h.offline(3300);
  h.online(true,3600);
  h.latency(43);
  assert.equal(frame(6000),first);
  press({type:"pause"});
  assert.match(frame(6000),/Wieder online/);
  assert.match(frame(6000),/Ping 43 ms.*1x neu verbunden/);
  assert.match(h.summary(6000),/00:06.*1 × neu verbunden[\s\S]*221 Aufrufe · 217 OK · 1 abgelehnt · 2 Fehler[\s\S]*1 teilweise/);
});

test("Issue filter, local tool substring search, backspace and reset do not mutate the shared data",()=>{
  const {h,frame,press}=fixture();
  const before=h.snapshot();
  press({type:"filter"});
  assert.match(frame(),/Nur Probleme/);
  for (const s of ["write_file","get_file_info","read_bundle","execute_command"]) assert.ok(frame().includes(s));
  assert.doesNotMatch(frame(),/read_file|git_status/);
  press({type:"search"});
  for(const ch of "filex") press({type:"char",value:ch});
  assert.match(frame(),/Keine Treffer/);
  press({type:"backspace"},{type:"char",value:"\x1b[2J"},{type:"submit"});
  assert.match(frame(),/write_file/);
  assert.doesNotMatch(frame(),/execute_command|read_file|\[2J/);
  press({type:"filter"});
  assert.match(frame(),/read_file/);
  press({type:"help"});
  assert.match(frame(),/Leertaste/);
  press({type:"live"},{type:"details"});
  assert.match(frame(),/git_status/);
  assert.doesNotMatch(frame(),/#120|Pause|Nur Probleme/);
  assert.deepEqual(h.snapshot(),before);
});

test("Short and narrow windows preserve errors. Every frame fits in the last free row and column.",()=>{
  const {h}=fixture();
  for(const width of [20,23,32,38,39,43,45,51,65,74,80,96]) for(const rows of [5,6,10,13,14,25,35]) {
    for(const opts of [{},{watch:true},{watch:true,help:true},{watch:true,editing:true,query:"get_file_info"}]) {
      const out=plain(h.frame(width,rows,{...env,OPS_LIVE:"ascii"},3000,"details",opts));
      const lines=out.split("\n");
      assert.ok(lines.length<rows && lines.every(l=>l.length===Math.min(94,width-1)),[width,rows,out].join(" "));
      assert.doesNotMatch(out,/[^\x20-\x7e\n]/);
      const footer=opts.watch && (rows<14 || width<39) ? -2 : -1;
      if (!opts.help) assert.match(lines.at(footer)!,/2(?: Fehler| Fehl\.|!)/);
    }
  }
});

test("A five-row terminal keeps the latest result when long jobs are pinned",()=>{
  const h=new LiveHistory("de",false,0);
  for(let i=0;i<3;i++) h.begin("execute_command",i).background(i);
  for(let i=0;i<105;i++) h.begin("read_file",100+i)("ok",110+i);
  h.begin("write_file",1000)("denied",1010);
  const copy=new LiveHistory("de");
  assert.ok(copy.restore(h.snapshot()));
  for(const source of [h,copy]) for(const cols of [20,80]) for(const rows of [5,6,7]) {
    for(const style of [{WT_SESSION:"test"},{OPS_LIVE:"ascii"}]) {
      const out=plain(source.frame(cols,rows,style,2000,"details",{watch:true}));
      const lines=out.split("\n");
      assert.equal(lines.length,rows-1);
      assert.match(lines[rows-4],/write_f.*Abgelehnt/);
      assert.doesNotMatch(out,/read_file/);
      assert.equal(lines.filter(l=>l.includes("Aktiv")).length,rows-5);
    }
  }
});

test("ASCII borders are independent of the live panel colour depth",()=>{
  const h=new LiveHistory("de",false,0);
  const frame=(style:NodeJS.ProcessEnv)=>h.frame(80,25,{...style,OPS_LIVE:"ascii"},1000,"details",{watch:true});
  const wt=frame({WT_SESSION:"test"});
  assert.match(wt,/\x1b\[38;2;160;148;183m/);
  assert.match(plain(wt),/^\+- Live-Protokoll/);
  assert.doesNotMatch(plain(wt),/[^\x20-\x7e\n]/);
  const basic=frame({TERM:"vt100"});
  assert.doesNotMatch(basic,/38;2;/);
  assert.equal(plain(basic),plain(wt));
  assert.match(frame({TERM:"xterm-256color"}),/\x1b\[38;5;146m/);
  const depth=process.stderr.getColorDepth?.({}) ?? process.stdout.getColorDepth?.({}) ?? 1;
  if(process.platform==="win32" && depth>=24) assert.equal(frame({}),wt);
});

test("Only known access and update states and unambiguous latency enter the viewer",()=>{
  const {h}=fixture();
  h.permission("read-only",3100);
  h.setUpdate("available",3200);
  h.setUpdate("approval",3300);
  h.latency(24.8); h.latency(-10); h.latency(Infinity);
  const viewer=new LiveHistory("de");
  const snap=h.snapshot();
  assert.equal(viewer.restore(snap),true);
  const text=plain(viewer.frame(96,35,env,5000,"details"));
  assert.match(text,/Rechte · Nur lesen/);
  assert.match(text,/Update braucht Bestätigung.*Ping 25 ms/);
  for(const changes of [{updating:"private"},{rtt:1e12},{reconnects:-1},{totals:{calls:"id"}}])
    assert.equal(viewer.restore({...snap,...changes}),false);
  const run=h.begin("execute_command",4000);
  h.setUpdate("waiting",4400);
  assert.equal(h.snapshot().updating,"waiting");
  run("ok",4900);
  assert.equal(h.snapshot().updating,"available");
  h.offline(5000); h.latency(333);
  assert.equal(h.snapshot().rtt,undefined);
});

test("Repeated status polls group in short bursts but preserve later checks and errors",()=>{
  const h=new LiveHistory("en",false,0);
  for(let i=0;i<30;i++) h.begin("get_system_resources",i)("ok",i+1);
  h.begin("get_system_resources",5200)("ok",5210);
  h.begin("get_system_resources",5300)("denied",5310);
  h.begin("get_system_resources",5400)("ok",5410);
  const text=plain(h.frame(95,40,env,5500,"details"));
  assert.match(text,/get_system_resources x30/);
  assert.equal(text.match(/get_system_resources/g)?.length,4);
  assert.match(text,/33 calls · 32 OK · 1 denied/);
});

test("Delta writes skip unchanged rows, clear shortened rows, and preserve the cursor below a growing or shrinking frame",()=>{
  const rows:string[]=[];
  let row=0;
  // Model an interactive screen with a protected line of preceding output.
  let previous:string[]=[];
  for (const next of [["header","unchanged","footer"],["header2","unchanged","footer2"],
    ["header2","unchanged","footer2"],["h","unchanged","middle","more","f"],["h"],[],["again"]]) {
    const bytes=redraw(previous,next);
    if (next[1]==="unchanged" && previous[1]==="unchanged") assert.doesNotMatch(bytes,/unchanged/);
    if (JSON.stringify(previous)===JSON.stringify(next)) assert.equal(bytes,"");
    for(const part of bytes.match(/\x1b\[\d*[ABK]|\r|\n|[^\x1b\r\n]+/g)??[]) {
      if (part==="\r") continue;
      if (part==="\n") { row++; continue; }
      if (part.startsWith("\x1b[")) {
        if(part.endsWith("K")) { if(!next[row-1]) rows[row]=""; continue; }
        row+=Number(part.slice(2,-1))*(part.endsWith("A")?-1:1);
      } else rows[row]=part;
      assert.ok(row>=1);
    }
    assert.equal(row,next.length+1);
    assert.deepEqual(rows.slice(1).filter(Boolean),next);
    previous=next;
    if (!next.length) row=0;
  }
});

test("A 100-entry snapshot pins a running command and shows its final state only once",()=>{
  const h=new LiveHistory("de",false,0);
  const run=h.begin("execute_command",200);
  run.background(250);
  for(let i=0;i<125;i++) h.begin("read_file",i+300)("ok",i+320);
  const viewer=new LiveHistory("en");
  assert.ok(viewer.restore(h.snapshot()));
  assert.match(plain(viewer.frame(95,40,env,3000)),/execute_command.*2.8 s.*Active/);
  run("ok",3600);
  const events=h.snapshot().entries;
  assert.equal(events.filter(e=>e.label==="execute_command").length,1);
  assert.equal(events.at(-1)?.ms,3350);
  assert.equal(events.length,100);
});
