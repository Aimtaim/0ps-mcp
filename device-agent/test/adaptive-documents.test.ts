import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, rm, rename, symlink, utimes, truncate, unlink } from "node:fs/promises";
import { AdaptiveDocuments, configuredDocuments } from "../src/adaptive-documents.js";
import { runTool, type ToolContext } from "../src/tools.js";
import type { ExtractResult } from "../src/documents.js";

const parsed = (text:string):ExtractResult => ({text,method:"pdftotext",status:"ok"});
async function fixture(t:TestContext) {
  const dir=await mkdtemp(join(tmpdir(),"ops-docs-"));
  const path=join(dir,"a.pdf");
  await writeFile(path,"fixture");
  const cache=new AdaptiveDocuments();
  t.after(async()=>{cache.close();await rm(dir,{recursive:true,force:true});});
  return {dir,path,cache};
}

test("a frequently used document survives an unrelated scan under the same budget",async t=>{
  const {dir,cache,path}=await fixture(t);
  const lru=new AdaptiveDocuments({policy:"lru"});t.after(()=>lru.close());
  const get=(c:AdaptiveDocuments,p:string)=>c.extract("a",p,async()=>parsed("fixture"));
  for(const c of [cache,lru]) {await get(c,path);await get(c,path);}
  for(let i=0;i<12;i++) {
    const p=join(dir,i+".pdf");await writeFile(p,"other");
    for(const c of [cache,lru]) await get(c,p);
  }
  for(const c of [cache,lru]) {
    await get(c,path);
    assert.ok(c.stats().entries<=8);
    assert.ok(c.stats().bytes<=2*1024*1024);
  }
  assert.equal(cache.stats().hits,2);
  assert.equal(lru.stats().hits,1);
  assert.ok(cache.stats().declined>0);
});

test("rewrites, replacement and mid-extraction changes never seed stale text", async t=>{
  const {dir,path,cache}=await fixture(t);
  const get=(value:string)=>cache.extract("a",path,async()=>parsed(value));
  await utimes(path,1700000000,1700000000);
  await get("first");
  await new Promise(resolve=>setTimeout(resolve,15));
  await writeFile(path,"updated");
  await utimes(path,1700000000,1700000000);
  assert.equal((await get("second")).text,"second");
  const other=join(dir,"b.pdf");await writeFile(other,"updated");
  await rename(other,path);
  assert.equal((await get("third")).text,"third");
  cache.reset();
  await cache.extract("a",path,async()=>{await writeFile(path,"updated again");return parsed("temporary");});
  assert.equal(cache.stats().entries,0);
  assert.equal((await get("after")).text,"after");
  assert.equal(cache.stats().hits,0);
});

test("failures, secret paths, oversized content, non-candidates and invalidation during parsing",async t=>{
  const {cache,path,dir}=await fixture(t);
  const secret=join(dir,"a.secret.pdf");await writeFile(secret,"private");
  const link=join(dir,"link.pdf");await symlink(path,link);
  for(const p of [secret,link,join(dir,"small.txt")]) await cache.extract("a",p,async()=>parsed("bypass"));
  await cache.extract("",path,async()=>parsed("no owner"));
  for(const status of ["empty","error","parser_unavailable","ocr_unavailable","unsupported"] as const)
    await cache.extract("a",path,async()=>({text:"x",method:"none",status}));
  await cache.extract("a",path,async()=>parsed("x".repeat(1_048_577)));
  await truncate(path,20_000_001);
  await cache.extract("a",path,async()=>parsed("too large"));
  assert.equal(cache.stats().entries,0);
  await writeFile(path,"a");
  for(const action of ["reset","close"] as const){
    await cache.extract("a",path,async()=>{cache[action]();return parsed("in flight");});
    assert.equal(cache.stats().entries,0);
  }
  await cache.extract("a",path,async()=>parsed("inactive"));
  assert.equal(cache.stats().bytes,0);
  assert.equal(configuredDocuments({LOCALBRIDGE_ADAPTIVE_DOCUMENTS:"0"}),undefined);
});

test("non-sliding expiry and bounded memory even with many distinct documents",async t=>{
  const {path,dir}=await fixture(t);let now=1;
  const c=new AdaptiveDocuments({now:()=>now});t.after(()=>c.close());
  const load=async()=>parsed("original");
  await c.extract("a",path,load);now+=29_999;
  const result=await c.extract("a",path,load);
  result.text="caller mutation";
  assert.equal((await c.extract("a",path,load)).text,"original");
  now++;
  assert.equal(c.stats().bytes,0);
  assert.equal(c.stats().history,0);
  assert.equal(c.stats().expired,1);
  for(let i=0;i<72;i++){
    const p=join(dir,i+".pdf");await writeFile(p,"x");
    const large=async()=>parsed("界".repeat(390_000));
    await c.extract("a",p,large);await c.extract("a",p,large);
    assert.ok(c.stats().bytes<=2*1024*1024);
    assert.ok(c.stats().history<=64);
    assert.ok(c.stats().entries<=1);
  }
  now+=30_000;
  assert.equal(c.stats().bytes,0);
  assert.equal(c.stats().history,0);
});

// Minimal uncompressed Office fixture, parsed by the normal local ZIP reader.
function docx(s:string) {
  const name=Buffer.from("word/document.xml"),body=Buffer.from("<w:t>"+s+"</w:t>");
  const first=Buffer.alloc(30);first.writeUInt32LE(0x04034b50);first.writeUInt16LE(name.length,26);
  const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt32LE(body.length,20);
  central.writeUInt16LE(name.length,28);
  const tail=Buffer.alloc(22);tail.writeUInt32LE(0x06054b50);tail.writeUInt16LE(1,10);
  tail.writeUInt32LE(first.length+name.length+body.length,16);
  return Buffer.concat([first,name,body,central,name,tail]);
}

test("read, classify, batch and bundle share only the extraction and still check each permission",async t=>{
  const {dir,cache}=await fixture(t);
  const path=join(dir,"sample.docx");
  await writeFile(path,docx("Invoice 1234"));
  const ctx:ToolContext={documentReuse:cache,documentOwner:"a".repeat(64),deviceId:"dev",
    permissionMode:"read-only",scopes:["read"],focusSession:"s",searchPlatform:"mcp"};
  const tasks=[{tool:"classify_document",path},{tool:"read_file",path,offset:1,limit:3}];
  const first=await runTool("read_bundle",{tasks},[dir],ctx) as any;
  assert.equal(first.succeeded,2);assert.equal(first.results[1].result.excerpt,"nvo");
  assert.equal(cache.stats().hits,0);assert.equal(cache.stats().stores,1);
  const second=await runTool("read_multiple_files",{paths:[path]},[dir],ctx) as any;
  assert.equal(second.files[0].excerpt,"Invoice 1234");
  await runTool("classify_document",{path},[dir],ctx);
  assert.equal(cache.stats().hits,2);
  await assert.rejects(runTool("read_file",{path},[join(dir,"outside")],ctx),{code:"FORBIDDEN"});
  await assert.rejects(runTool("read_bundle",{tasks},[dir],{...ctx,permissionMode:"custom",
    permissionRules:{read:"ask",write:"deny",shell:"deny"},confirmTool:async()=>false}),{code:"PERMISSION_REQUIRED"});
  for(const changes of [{documentOwner:"b".repeat(64)},{focusSession:"t"},{searchPlatform:"cli"},
    {deviceId:"new"},{scopes:["read","write"]},{localPermissionMode:"ask" as const},
    {permissionMode:"folder-bypass" as const},{documentOwner:undefined},{documentOwner:"bad"}]) {
    await runTool("read_file",{path,documentOwner:ctx.documentOwner},[dir],{...ctx,...changes});
  }
  await runTool("read_file",{path},[dir,dir],ctx);
  assert.equal(cache.stats().hits,2);
  await unlink(path);
  await assert.rejects(runTool("read_file",{path},[dir],ctx));
  assert.equal(cache.stats().hits,2);
  assert.doesNotMatch(JSON.stringify(cache.stats()),/Invoice|sample|\.docx/);
});

test("six rotating documents get six hits without pressure",async t=>{
  const {dir,cache}=await fixture(t);
  for(let i=0;i<6;i++)await writeFile(join(dir,i+".pdf"),"note");
  for(let i=0;i<12;i++)await cache.extract("a",join(dir,(i%6)+".pdf"),async()=>parsed("test"));
  assert.equal(cache.stats().hits,6);
  assert.equal(cache.stats().stores,6);
});

test("a new repeat displaces a cold document before a frequent one",async t=>{
  const {dir,cache}=await fixture(t);
  const get=(i:number)=>cache.extract("a",join(dir,i+".pdf"),async()=>parsed("text-"+i));
  for(let i=0;i<9;i++) await writeFile(join(dir,i+".pdf"),"note");
  await get(0);await get(0);
  for(let i=1;i<8;i++)await get(i);
  assert.equal(cache.stats().entries,8);
  await get(8);
  assert.equal(cache.stats().declined,1);
  await get(8);
  assert.equal(cache.stats().evictions,1);
  const hits=cache.stats().hits;
  await get(8);await get(0);
  assert.equal(cache.stats().hits,hits+2);
  await get(1);
  assert.equal(cache.stats().hits,hits+2);
});

test("unsupported file versions cannot activate the cache",async t=>{
  const {path,cache}=await fixture(t);
  await utimes(path,0,0);
  await cache.extract("u",path,async()=>parsed("first"));
  const second=await cache.extract("u",path,async()=>parsed("second"));
  assert.equal(second.text,"second");
  assert.equal(cache.stats().entries,0);
});

test("after successive revisions skip storage until the new version repeats",async t=>{
  const {path,cache}=await fixture(t);
  for(const content of ["a","bb","ccc","dddd","eeeee"]){
    await writeFile(path,content);
    const result=await cache.extract("p",path,async()=>parsed(content));
    assert.equal(result.text,content);
  }
  assert.equal(cache.stats().volatile,3);
  assert.equal(cache.stats().stores,2);
  assert.equal(cache.stats().entries,0);
  await cache.extract("p",path,async()=>parsed("eeeee"));
  const last=await cache.extract("p",path,async()=>parsed("not needed"));
  assert.equal(last.text,"eeeee");
  assert.equal(cache.stats().hits,1);
});

test("long streams bypass retention after capacity and recover on repeat",async t=>{
  const {dir,cache}=await fixture(t);
  const {lstat}=await import("node:fs/promises");
  const read=async(i:number,partition="p")=>{
    const p=join(dir,i+".pdf");
    const hint=await lstat(p,{bigint:true});
    return cache.extract(partition,p,async()=>parsed("item-"+i),hint);
  };
  for(let i=0;i<24;i++){
    await writeFile(join(dir,i+".pdf"),"file"+i);
    assert.equal((await read(i)).text,"item-"+i);
  }
  assert.equal(cache.stats().probes,8);
  assert.equal(cache.stats().stores,8);
  assert.equal(cache.stats().scans,16);
  assert.equal(cache.stats().hits,0);
  await read(23);
  assert.equal(cache.stats().stores,9);
  assert.equal((await read(23)).text,"item-23");
  assert.equal(cache.stats().hits,1);
  for(let i=0;i<10;i++)await read(2,"other-"+i);
  assert.equal(cache.stats().hits,1);
  assert.ok(cache.stats().windows<=8);
});

test("a full second pass still hits all eight files and scan history expires",async t=>{
  const {dir}=await fixture(t);
  let now=0;
  const cache=new AdaptiveDocuments({now:()=>now});t.after(()=>cache.close());
  const get=async(i:number)=>{
    const p=join(dir,i+".pdf");
    return cache.extract("test",p,async()=>parsed("item-"+i));
  };
  for(let i=0;i<12;i++)await writeFile(join(dir,i+".pdf"),"fixture");
  for(let i=0;i<16;i++)await get(i%8);
  assert.equal(cache.stats().hits,8);
  now=30_001;
  assert.equal(cache.stats().windows,0);assert.equal(cache.stats().entries,0);
  for(let i=0;i<10;i++)await get(i);
  assert.equal(cache.stats().scans,2);
  cache.reset();assert.equal(cache.stats().windows,0);
  await get(11);assert.equal(cache.stats().entries,1);
});

test("an apparent hit must re-open the file, and hints cannot seed changed bytes",async t=>{
  const {path,cache}=await fixture(t);
  const {lstat}=await import("node:fs/promises");
  const hint=await lstat(path,{bigint:true});
  await cache.extract("p",path,async()=>parsed("before"),hint);
  await writeFile(path,"new contents");
  const next=await cache.extract("p",path,async()=>parsed("after"),hint);
  assert.equal(next.text,"after");
  assert.equal(cache.stats().hits,0);
  const latestHint=await lstat(path,{bigint:true});
  await unlink(path);
  await assert.rejects(cache.extract("p",path,async()=>{throw new Error("gone");},latestHint),/gone/);
  assert.equal(cache.stats().hits,0);
  assert.equal(cache.stats().probes,4);
});

test("after a scan recognition shortens the next trial until a verified hit",async t=>{
  const {dir,cache}=await fixture(t);
  const load=async(i:number,partition="a")=>cache.extract(partition,join(dir,i+".pdf"),async()=>parsed("item-"+i));
  for(let i=0;i<24;i++)await writeFile(join(dir,i+".pdf"),"input");
  for(let i=0;i<9;i++)await load(i);
  assert.equal(cache.stats().scans,1);
  await load(8); // A repeated path ends the stream, without a proven hit yet.
  for(let i=9;i<14;i++)await load(i);
  assert.equal(cache.stats().scans,2);
  for(let i=0;i<6;i++)await load(i,"different");
  assert.equal(cache.stats().scans,2);
  await load(7);await load(7);
  assert.ok(cache.stats().hits>=1);
  for(let i=14;i<21;i++)await load(i);
  assert.equal(cache.stats().scans,2);
});

test("PDF extraction launches the configured executable once and preserves error states",
  {skip:process.platform!=="linux"}, async t=>{
    const {path,dir}=await fixture(t);
    const {extractText}=await import("../src/documents.js");
    const {readFile}=await import("node:fs/promises");
    const old=process.env.LOCALBRIDGE_PDFTOTEXT;
    t.after(()=>{
      if(old===undefined)delete process.env.LOCALBRIDGE_PDFTOTEXT;
      else process.env.LOCALBRIDGE_PDFTOTEXT=old;
    });
    const executable=join(dir,"test-parser");
    process.env.LOCALBRIDGE_PDFTOTEXT=executable;
    const missing=await extractText(path);
    assert.equal(missing.status,"parser_unavailable");
    await writeFile(executable,'#!/bin/sh\necho "$1" >> "$0.calls"\necho "Invoice 1234 complete fixture text"\n',{mode:0o700});
    const got=await extractText(path);
    assert.equal(got.status,"ok");assert.equal(got.text,"Invoice 1234 complete fixture text");
    assert.equal(await readFile(executable+".calls","utf8"),"-layout\n");
    await writeFile(executable,'#!/bin/sh\nexit 7\n');
    const failed=await extractText(path);
    assert.equal(failed.method,"pdftotext");assert.equal(failed.status,"error");
  });
