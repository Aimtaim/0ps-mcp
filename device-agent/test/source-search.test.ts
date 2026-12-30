import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, symlink, rename, mkdir, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runTool, type ToolContext } from "../src/tools.js";
import { SearchMissCache } from "../src/context.js";
import { AdaptiveSearch } from "../src/adaptive-search.js";
import { selectContext } from "../src/scope.js";

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), "ops-source-"));
  t.after(() => rm(base,{recursive:true,force:true}));
  const root = join(base, "allowed");
  await mkdir(root);
  const ctx: ToolContext = {deviceId:"test", scopes:["read"], localPermissionMode:"read-only",
    permissionMode:"read-only", focusOwner:"a", focusSession:"one"};
  const run = (tool:string, args:Record<string,unknown>, extra:ToolContext = {}) =>
    runTool(tool, args, [root], {...ctx,...extra}) as Promise<any>;
  const search = (args:Record<string,unknown>, extra:ToolContext = {}) =>
    run("search_file_contents", {path:root,query:"AtlasMarker991",...args}, extra);
  return {root, base, search, run};
}

test("explicit source extensions work in plain and bundled queries, ordinary discovery stays document-only", async t => {
  const {root,run,search} = await fixture(t);
  const extensions = ["ts","tsx","js","jsx","mjs","cjs","mts","cts","py","go","rs","css"];
  for (const ext of [...extensions,"md"]) await writeFile(join(root,"example."+ext),"AtlasMarker991\n");
  for (const args of [{},{extensions:[]}]) assert.equal((await search(args)).total,1);
  const plain = await search({extensions:[...extensions,"md"]});
  assert.equal(plain.total,13);
  assert.deepEqual(plain.errors,[]);
  for (const hit of plain.hits) {
    assert.equal(hit.snippet.trim(),"AtlasMarker991");
    assert.equal(Object.hasOwn(hit,"scope"),false);
  }
  const page = await search({extensions:[".TS","js","go"],offset:1,limit:1});
  assert.equal(page.total,3);
  assert.ok(page.truncated);
  assert.equal(page.hits[0].path,join(root,"example.js"));
  const bundle = await run("read_bundle",{tasks:[
    {tool:"search_file_contents",path:root,query:"AtlasMarker991",extensions,limit:12},
    {tool:"read_file",path:join(root,"example.ts"),limit:1}]});
  assert.equal(bundle.succeeded,2);
  assert.equal(bundle.results[0].result.hits.length,12);
  const caps=await run("get_capabilities",{});
  assert.ok(caps.features.sourceSearch && caps.features.scopedFocus);
});

test("malformed sources report per-file errors and never hide a valid neighbour", async t=>{
  const {root,base,search} = await fixture(t);
  await writeFile(join(root,"bad.ts"),Buffer.from([0xfe,0xff]));
  await writeFile(join(root,"binary.ts"),"AtlasMarker991\0");
  await writeFile(join(root,"valid.TS"),"AtlasMarker991");
  await writeFile(join(root,"fixture.secret.ts"),"AtlasMarker991");
  await writeFile(join(base,"outside.ts"),"AtlasMarker991");
  if(process.platform!=="win32")await symlink(join(base,"outside.ts"),join(root,"outside.ts"));
  const args={extensions:["ts"]};
  const cache = new SearchMissCache();
  for(let i=0;i<2;i++){
    const found=await search({...args,focus:["other"]},{searchMisses:cache});
    assert.equal(found.total,1);
    assert.equal(found.hits[0].path,join(root,"valid.TS"));
    assert.equal(found.errors.length,2);
    assert.ok(found.errors.every((e:any)=>e.status==="error"));
    assert.equal(found.hiddenSecrets,1);
    assert.equal(cache.size,0);
  }
  await assert.rejects(search({...args,path:base}));
});

test("one selector handles name, batch, content and bundle with exact line provenance", async t=>{
  const {root,run,search}=await fixture(t);
  const file=join(root,"query.ts");
  const text=["const call = resolveTimeout();","function legacy() { const timeoutMs = 9999; }",
    "export function resolveTimeout() {","  const timeoutMs = 2400;","  return timeoutMs;","}"].join("\n");
  await writeFile(file,text);
  const query="resolveTimeout", focus=["const timeoutMs"],terms=[query,...focus];
  const args={query,focus,extensions:["ts"]};
  const hit=(await search(args)).hits[0];
  assert.equal(hit.state,"ok");
  assert.equal(hit.scope,"definition");
  assert.deepEqual(hit.lines,[3,4]);
  assert.match(hit.snippet,/2400/);
  assert.doesNotMatch(hit.snippet,/9999|call/);
  const batch=await run("read_multiple_files",{paths:[file],focus:terms});
  const names=await run("search_files",{path:root,pattern:"*.ts",focus:terms});
  assert.deepEqual(batch.files,names.hits);
  assert.equal(batch.files[0].excerpt,hit.snippet);
  assert.deepEqual(batch.files[0].lines,hit.lines);
  const bundle=await run("read_bundle",{tasks:[{tool:"search_file_contents",path:root,...args},
    {tool:"get_file_info",path:file}]});
  assert.equal(bundle.succeeded,2);
  assert.deepEqual(bundle.results[0].result.hits,[hit]);
});

test("ambiguous and missing fields are not silently merged, line windows stay bounded", async()=>{
  const ticket="## Ticket 420\nTeam: Blau\n",other="## Ticket 410\nTeam: Rot\nStatus: fertig\n";
  const ask=(source:string)=>selectContext("case.md",source,["Team:","Status:"],"Ticket 420");
  const absent=await ask(ticket+other);
  assert.equal(absent.state,"missing");
  assert.deepEqual(absent.missing,["Status:"]);
  assert.doesNotMatch(absent.snippet,/fertig/);
  for(const doc of [ticket+ticket,ticket+"Team: Gelb\n"]) {
    const conflict=await ask(doc);
    assert.equal(conflict.state,"ambiguous");
    assert.equal(conflict.snippet,"");
  }
  const none=await selectContext("case.md",other,["Ticket 420","Team:"]);
  assert.equal(none.state,"missing");
  assert.equal(none.snippet,"");
  const literal=await selectContext("data.py","İ\n# Hi\n"+("a".repeat(2000))+"end",["hi","end"],"",32);
  assert.equal(literal.scope,"literal");
  assert.deepEqual(literal.lines,[2,3]);
  assert.ok(literal.truncated && literal.snippet.length<=32);
});

test("a confirmed negative is reused, namespace and version changes force rechecks", {skip:process.platform!=="linux"}, async t=>{
  const {root,search}=await fixture(t);
  const path=join(root,"current.ts");
  const stamp=new Date("2026-01-01T00:00:00Z");
  await writeFile(path,"// AtlasMarker990");
  await utimes(path,stamp,stamp);
  const adaptiveSearch=new AdaptiveSearch(), searchMisses=new SearchMissCache();
  const go=(owner="alice")=>search({extensions:["ts"],focus:["Status"]},
    {adaptiveSearch,searchMisses,focusOwner:owner});
  assert.equal((await go()).total,0);
  assert.equal((await go()).total,0);
  assert.equal(adaptiveSearch.stats().skipped,1);
  await go("bob");
  assert.equal(adaptiveSearch.stats().skipped,1);
  await writeFile(path,"// AtlasMarker991");
  await utimes(path,stamp,stamp);
  assert.equal((await go()).total,1);
  const replacement=join(root,"replacement.ts");
  await writeFile(replacement,"// AtlasMarker990");
  await rename(replacement,path);
  assert.equal((await go()).total,0);
});

test("symbol definitions precede call sites on page one, even with limit 1", async t=>{
  const {root,search}=await fixture(t);
  const files=["import { tick } from './z'; tick();","function tick() { const time = 42; }"];
  for (const [i,f] of files.entries()) await writeFile(join(root,i?"z.ts":"a.ts"),f);
  const args={query:"tick",extensions:["ts"],focus:["const time"],limit:1};
  const first=await search(args);
  assert.equal(first.hits[0].path,join(root,"z.ts"));
  assert.equal(first.total,2);
  assert.ok(first.truncated);
  const second=await search({...args,offset:1});
  assert.equal(second.hits[0].path,join(root,"a.ts"));
  assert.equal(second.hits[0].state,"missing");
  assert.equal(second.truncated,false);
  const plain=await search({query:"tick",extensions:["ts"],limit:1});
  assert.equal(plain.hits[0].path,join(root,"a.ts"));
  await writeFile(join(root,"y.ts"),"function tick() { const time = 0; }");
  assert.equal((await search(args)).multipleDefinitions,true);
});

test("ranking stays bounded and pages never repeat or lose a file", async t=>{
  const {root,search}=await fixture(t);
  for(let i=0;i<36;i++)await writeFile(join(root,String(i).padStart(2,"0")+".ts"),
    i===31 || i===34 ? "function tick(){ const time = 1; }" : "tick();");
  const args={query:"tick",extensions:["ts"],focus:["const time"]};
  const all=await search({...args,limit:36});
  assert.equal(all.rankedPrefix,32);
  assert.equal(all.hits[0].path,join(root,"31.ts"));
  const pages=[];
  for(const offset of [0,10,20,30])pages.push(...(await search({...args,offset,limit:10})).hits);
  assert.deepEqual(pages,all.hits);
  assert.equal(new Set(pages.map(h=>h.path)).size,36);
});
