import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, writeFile, symlink, rename, rm, utimes} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {runTool, type ToolContext} from "../src/tools.js";
import {SearchMissCache} from "../src/context.js";
import {AdaptiveSearch, configuredSearch} from "../src/adaptive-search.js";
import {parseReadTasks} from "../src/read-bundle-input.js";

const linux = {skip: process.platform !== "linux"};
const principal = {deviceId:"pc",focusOwner:"alice",focusSession:"conversation",scopes:["read"],
  permissionMode:"read-only" as const,localPermissionMode:"read-only" as const};

test("learning only enabled locally, opt-in and socket-local", () => {
  assert.equal(configuredSearch({}),undefined);
  assert.equal(configuredSearch({LOCALBRIDGE_ADAPTIVE_SEARCH:"0"}),undefined);
  const search=configuredSearch({LOCALBRIDGE_ADAPTIVE_SEARCH:"1"});
  assert.equal(!!search,process.platform==="linux");
  search?.close();
});

test("two observed transitions predict the successor, adapt to drift and retain no literal",()=>{
  const s=new AdaptiveSearch();
  const see=(q:string)=>s.begin("digest",q,false)!.commit("layout",["inode"],0);
  for(const q of ["first","second","first","second","first","second"])see(q);
  assert.ok(s.stats().correct>=1);
  see("first");see("third");
  assert.equal(s.stats().wrong,1);
  assert.equal(s.stats().plans,3);
  s.close();
  assert.equal(s.begin("digest","first",true),undefined);
  assert.equal(s.stats().partitions,0);
});

test("a nine-key cycle protects a likely successor with the same eight-slot budget",()=>{
  const counts=[];
  for(const policy of ["adaptive","lru"] as const) {
    const s=new AdaptiveSearch({policy});
    for(let i=0;i<63;i++){
      const a=s.begin("one",String(i%9),false)!;
      a.commit("layout",Array(512).fill("inode"),a.old?1:0);
    }
    assert.ok(s.stats().plans<=8);
    if(policy==="adaptive")assert.ok(s.stats().protected>0);
    counts.push(s.stats().hits);
  }
  assert.ok(counts[0]>counts[1]);
});

test("plans expire even when repeatedly used, late and disconnected results cannot repopulate",()=>{
  let now=0;
  const s=new AdaptiveSearch({now:()=>now});
  const go=()=>s.begin("one","Alpha",true)!;
  go().commit("layout",["v1"],0);
  now=29000;const t=go();assert.ok(t.old);t.commit("layout",["v1"],1);
  now=30000;assert.equal(go().old,undefined);
  const late=go();s.reset();late.commit("layout",["v1"],0);
  assert.equal(s.stats().plans,0);
  const one=go(),two=go();
  two.commit("layout",["new"],0);one.commit("layout",["old"],0);
  assert.deepEqual(go().old?.misses,["new"]);
  for(let i=0;i<15;i++)s.begin("p"+i,"q",true)!.commit("layout",["v1"],0);
  assert.equal(s.stats().partitions,8);
  const end=go();s.close();end.commit("layout",["late"],0);
  assert.equal(s.stats().plans,0);
});

test("full native results stay equal after changes, duplicate matches, renames and paging", linux, async t=>{
  const root=await mkdtemp(join(tmpdir(),"adaptive-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const s=new AdaptiveSearch();
  const a=join(root,"a.md"),b=join(root,"b.md"),c=join(root,"c.md");
  await writeFile(a,"alpha green");await utimes(a,1700000000,1700000000.0009);await writeFile(b,"zzzzz brown");await utimes(b,1700000000,1700000000);
  await writeFile(join(root,"x.secret.md"),"alpha");await symlink(a,join(root,"link.md"));
  const check=async(args:Record<string,unknown>={}): Promise<{total:number;hiddenSecrets:number}>=>{
    const input={path:root,query:"ALPHA",...args};
    const ref=await runTool("search_file_contents",input,[root],principal);
    const got:any=await runTool("search_file_contents",input,[root],{...principal,adaptiveSearch:s});
    assert.deepEqual(ref,got);return got;
  };
  await check();await check();assert.ok(s.stats().skipped>0);
  await writeFile(b,"alpha brown");await utimes(b,1700000000,1700000000);
  assert.equal((await check({offset:1,limit:1})).total,2);
  await writeFile(a,"alpha blue");await check({focus:["blue","absent"]});
  await rename(b,c);await check();
  await writeFile(b,"alpha newer");assert.equal((await check()).total,3);
  await rm(c);await check({extensions:["md"]});
  await check({modifiedAfter:"2100-01-01T00:00:00.000Z"});
  assert.equal((await check()).hiddenSecrets,1);
});

test("no reuse across grant, principal, session, device, root or platform changes", linux, async t=>{
  const root=await mkdtemp(join(tmpdir(),"adaptive-scopes-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const s=new AdaptiveSearch();
  const dir=join(root,"docs");await mkdir(dir);await writeFile(join(dir,"no.txt"),"other");
  const query=async(extra:ToolContext={},p=dir,dirs=[root])=>runTool("search_file_contents",
    {path:p,query:"alpha"},dirs,{...principal,adaptiveSearch:s,...extra});
  await query();await query();const n=s.stats().skipped;assert.ok(n);
  for(const change of [{focusOwner:undefined},{focusOwner:"bob"},{focusSession:"other"},
     {deviceId:"pc2"},{searchPlatform:"client"},{scopes:["read","write"]},
     {localPermissionMode:"ask" as const}])await query(change);
  await query({},root);await query({},dir,[dir]);
  assert.equal(s.stats().skipped,n);
  await assert.rejects(query({},root,[dir]));
});

test("bundle validates focus, confirms before reading, and isolates its search context",linux,async t=>{
  const root=await mkdtemp(join(tmpdir(),"adaptive-bundle-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const a=join(root,"a.md");
  await writeFile(a,"alpha\n"+"other\n".repeat(120)+"Status ready");
  await writeFile(join(root,"b.md"),"another");
  await writeFile(join(root,"x.secret.md"),"alpha hidden");
  const lookup={tool:"search_file_contents",path:root,query:"alpha",focus:["Status","Team"]};
  const read={tool:"read_file",path:a,limit:1};
  const tasks=[lookup,read];
  for(const f of [[],[""],["a\nb"],["x".repeat(65)],Array(9).fill("a"),Array(2),[1]]) {
    assert.throws(()=>parseReadTasks([{...lookup,focus:f},read]),{code:"BAD_ARGS"});
  }
  assert.throws(()=>parseReadTasks([lookup,{...read,focus:["x"]}]),{code:"BAD_ARGS"});
  for (const query of ["z".repeat(97),"İ".repeat(49)])
    assert.throws(()=>parseReadTasks([{...lookup,query},read]),{code:"BAD_ARGS"});
  const s=new AdaptiveSearch();
  const ctx:ToolContext={...principal,adaptiveSearch:s};
  const go=(c=ctx)=>runTool("read_bundle",{tasks},[root],c) as Promise<any>;
  await assert.rejects(go({...ctx,localPermissionMode:"custom",permissionRules:{read:"ask",write:"deny",shell:"deny"},confirmTool:async tool=>tool!==read.tool}),{code:"PERMISSION_REQUIRED"});
  assert.equal(s.stats().calls,0);
  const first=await go();assert.equal(first.succeeded,2);
  const hit=first.results[0].result.hits[0];
  assert.deepEqual(hit.missing,["Team"]);assert.match(hit.snippet,/Status ready/);
  assert.doesNotMatch(JSON.stringify(first),/alpha hidden/);
  assert.deepEqual(first,await go());assert.equal(s.stats().skipped,1);
  await runTool("search_file_contents",lookup,[root],ctx);
  assert.equal(s.stats().skipped,1);
  const byName:any=await runTool("read_bundle",{tasks:[{tool:"search_files",path:root,pattern:"a.md",focus:["Status"]},read]},[root],ctx);
  assert.equal(byName.results[0].result.hits[0].excerpt,"Status ready");
});

test("size budget adapts to file count and an active partition forgets old transitions",()=>{
  let now=0;
  const s=new AdaptiveSearch({now:()=>now});
  const see=(i:number)=>s.begin("test",String(i),true)!.commit("layout",Array(192).fill("v"),0);
  for(let i=0;i<25;i++)see(i);
  assert.equal(s.stats().plans,21);
  for(const i of [3,4,3,4])see(i);
  now=25_000;see(20);now=30_001;
  const n=s.stats().predictions;
  see(3);
  assert.equal(s.stats().predictions,n);
  assert.equal(s.stats().plans,2);
});

test("focus falls back per file after list changes and still reports a new match",linux,async t=>{
  const root=await mkdtemp(join(tmpdir(),"adaptive-fallback-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let used=0;
  class Counter extends SearchMissCache {
    override has(key:string){const hit=super.has(key);if(hit)used++;return hit;}
  }
  const c={...principal,adaptiveSearch:new AdaptiveSearch(),searchMisses:new Counter()};
  const q=()=>runTool("search_file_contents",{path:root,query:"marker",focus:["Team"]},[root],c) as Promise<any>;
  await writeFile(join(root,"old.md"),"unrelated");
  assert.equal((await q()).total,0);
  await writeFile(join(root,"new.md"),"marker Team A");
  assert.equal((await q()).total,1);
  assert.equal(used,1);
  await writeFile(join(root,"old.md"),"marker Team B");
  assert.equal((await q()).total,2);
});

test("short repeat bursts admit the next new term, singletons stay cheap", () => {
  const simulate=(keys:number[])=>{
    const s=new AdaptiveSearch();
    for (const k of keys) {
      const a=s.begin("partition",String(k),false)!;
      const misses=Array(193).fill("version");
      misses[0]=undefined;
      a.commit("layout",a.track?misses:[],a.old?192:0);
    }
    return s.stats();
  };
  const repeats=simulate(Array.from({length:36},(_,i)=>Math.floor(i/3)));
  assert.equal(repeats.hits,24);assert.equal(repeats.skipped,4608);
  assert.equal(repeats.trials,9);
  const once=Array.from({length:90},(_,i)=>i+3);
  assert.equal(simulate(once).stores,3);
  const drift=simulate([0,1,2,2,2,...once]);
  assert.equal(drift.trials,1);assert.equal(drift.observed,89);
});

test("a trial cannot evict established plans, survive expiry or cross a partition",()=>{
  let now=0;
  const s=new AdaptiveSearch({now:()=>now});
  const go=(k:string,n=193,partition="owner")=>{
    const a=s.begin(partition,k,false)!;
    a.commit("list",a.track?Array(n).fill("v"):[],a.old?n:0);
    return a;
  };
  for(const k of ["a","b","c","c"])go(k);
  for(const k of ["a","b","c"])go(k,193,"other");
  assert.equal(go("x",193,"other").track,false);
  assert.equal(go("grow",4000).track,true);
  assert.equal(s.stats().evictions,0);assert.equal(s.stats().plans,6);
  assert.equal(go("drift").track,false);
  go("b");now=20000;
  for(const k of ["a","b","c"])go(k);
  now=30000;
  assert.equal(go("late").track,false);
  s.reset();
  for(let i=0;i<21;i++){go(String(i));go(String(i));}
  assert.equal(s.stats().plans,21);assert.equal(go("no-room").track,false);
  assert.equal(s.stats().evictions,0);
});

test("numeric ranges are bounded, copied, expire without sliding and reject late work",()=>{
  let now=0;
  const s=new AdaptiveSearch({now:()=>now});
  const use=()=>s.begin("digest","q",true)!.definitions!;
  const a=use();
  const span={kind:"definition" as const,state:"missing" as const,start:0,end:0,lines:[3]};
  for(let i=0;i<65;i++)a.remember(String(i),span);
  assert.equal(s.stats().ranges,64);assert.equal(a.get("0"),undefined);
  span.lines[0]=9;
  assert.deepEqual(a.get("1")?.lines,[3]);
  a.get("1")!.lines.length=0;
  assert.deepEqual(a.get("1")?.lines,[3]);
  a.remember("65",null);
  assert.equal(a.get("2"),undefined);
  assert.deepEqual(a.get("1")?.lines,[3]);
  a.remember("bad",{...span,state:"incomplete"});
  assert.equal(a.get("bad"),undefined);
  now=29999;assert.ok(use().get("1"));
  now=30000;assert.equal(use().get("1"),undefined);
  const first=use(),second=use();first.remember("late",span);
  assert.equal(second.get("late"),undefined);
  s.reset();second.remember("reset",null);assert.equal(s.stats().ranges,0);
  const end=use();s.close();end.remember("closed",span);assert.equal(s.stats().ranges,0);
});

test("definition reuse validates current source, focus, path and caller scope", linux, async t=>{
  const root=await mkdtemp(join(tmpdir(),"ranges-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,"a.ts"),s=new AdaptiveSearch();
  const code="function calculate(){\n const price = 3;\n return price;\n}";
  const write=async (text:string)=>{
    await writeFile(file,text);await utimes(file,1700000000,1700000000);
  };
  await write(code);
  const compare=async (focus=["const price"],ctx:ToolContext={},query="calculate")=>{
    const args={path:root,query,focus,extensions:["ts"]};
    const ref=await runTool("search_file_contents",args,[root],{...principal,...ctx});
    const got:any=await runTool("search_file_contents",args,[root],{...principal,...ctx,adaptiveSearch:s});
    assert.deepEqual(ref,got);return got.hits[0];
  };
  await compare();assert.equal(s.stats().rangeHits,0);
  await compare();assert.equal(s.stats().rangeHits,1);
  for(const ctx of [{focusOwner:undefined},{focusOwner:"b"},{focusSession:"next"},
      {deviceId:"dev"},{scopes:["read","write"]},{searchPlatform:"api"}]) await compare(undefined,ctx);
  await compare(["const price","return"]);await compare(["return","const price"]);
  await compare(undefined,{},"Calculate");assert.equal(s.stats().rangeHits,1);
  await write(code.replace("3","9"));
  assert.match((await compare()).snippet,/9/);assert.equal(s.stats().rangeHits,1);
  await rename(file,join(root,"other.ts"));await compare();assert.equal(s.stats().rangeHits,1);
  await rm(join(root,"other.ts"));await write(code+"\n"+code);
  assert.equal((await compare()).state,"ambiguous");await compare();
  await write("function calculate( {");assert.equal((await compare()).state,"incomplete");
  await compare();assert.equal(s.stats().rangeHits,1);
  await write("calculate();");
  const call=await compare();call.lines[0]=500;
  assert.deepEqual((await compare(["other"])).lines,[1]);
  await write("// calculate price");
  assert.equal((await compare()).scope,"literal");
  assert.equal((await compare(["price"])).scope,"literal");
  assert.equal(s.stats().rangeHits,3);
  await write(code);assert.equal((await compare()).scope,"definition");
  await assert.rejects(runTool("search_file_contents",{path:root,query:"calculate",focus:["price"]},[join(root,"elsewhere")],{...principal,adaptiveSearch:s}));
});
