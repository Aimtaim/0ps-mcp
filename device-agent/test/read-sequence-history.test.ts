import { test } from "node:test";
import assert from "node:assert/strict";
import { ReadSequenceHistory } from "../src/read-sequence-history.js";

const info="get_file_info", read="read_file", classify="classify_document";
function feed(h:ReadSequenceHistory,...names:string[]) {
  for (const name of names) h.begin("scope",name)(true);
}

test("suggest only repeated successful pairs and triples in the same scope",()=>{
  const h = new ReadSequenceHistory();
  feed(h,info,classify,read);
  assert.deepEqual(h.suggestions("scope"),[]);
  feed(h,info,classify,read);
  const result=h.suggestions("scope");
  assert.deepEqual(result,[
    {tools:[info,classify,read],count:2},
    {tools:[info,classify],count:2},
    {tools:[classify,read],count:2},
  ]);
  result[0].tools.pop();
  assert.equal(h.suggestions("scope")[0].tools.length,3);
  for (const name of [info,read,info,read]) h.begin(undefined,name)(true);
  assert.deepEqual(h.suggestions(undefined),[]);
  assert.deepEqual(h.suggestions("other"),[]);
});

test("declines, unsupported tools, idle time and overlapping requests break adjacency",()=>{
  let now=0;
  const h=new ReadSequenceHistory(()=>now);
  for(let i=0;i<3;i++){
    feed(h,info,"write_file",read,"read_bundle",info);
    h.begin("scope",classify)(false);
    feed(h,read,"get_capabilities",info);
    now+=20_001;
    feed(h,read,"get_permissions",info);
    const a=h.begin("scope",classify), b=h.begin("scope",read);
    b(true); b(true); a(true);
    feed(h,read,"get_capabilities",info);
    const slow=h.begin("scope",read);
    now+=20_001;slow(true);
  }
  assert.deepEqual(h.suggestions("scope"),[]);
  feed(h,info,read,info,read);
  assert.deepEqual(h.suggestions("scope"),[{tools:[info,read],count:2}]);
});

test("do not suggest duplicate names or two scans in a single bundle",()=>{
  const h=new ReadSequenceHistory();
  for(let i=0;i<3;i++){
    feed(h,read,read,"get_capabilities","search_files","search_file_contents","get_capabilities");
    feed(h,"search_files",info,"search_file_contents","get_capabilities");
  }
  assert.deepEqual(h.suggestions("scope"),[
    {tools:["search_files",info],count:3},
    {tools:[info,"search_file_contents"],count:3},
  ]);
});

test("bounded non-sliding observations, reset during flight and close",()=>{
  let now=1;
  const h=new ReadSequenceHistory(()=>now);
  for(let i=0;i<45;i++) feed(h,info,read);
  assert.equal(h.suggestions("scope")[0].count,32);
  now+=300_000;
  assert.deepEqual(h.suggestions("scope"),[]);
  const late=h.begin("scope",info);
  h.reset();
  feed(h,info,read);
  late(true);feed(h,read);
  assert.deepEqual(h.suggestions("scope"),[]);
  h.close();
  feed(h,info,read,info,read);
  assert.deepEqual(h.suggestions("scope"),[]);
});

test("recent alternatives suppress stale pairs and triples regardless of earlier counts",()=>{
  const h=new ReadSequenceHistory();
  const workflow=(...names:string[])=>feed(h,...names,"get_capabilities");
  for(let i=0;i<6;i++)workflow(info,read,classify);
  assert.equal(h.suggestions("scope")[0].count,6);
  workflow(info,classify);
  assert.equal(h.suggestions("scope").some(x=>x.tools[0]===info),false);
  workflow(info,classify);
  assert.deepEqual(h.suggestions("scope").filter(x=>x.tools[0]===info),[{tools:[info,classify],count:2}]);
  h.reset();
  for(let i=0;i<6;i++){workflow(info,read);workflow(info,classify);}
  assert.deepEqual(h.suggestions("scope"),[]);
  h.reset();
  for(let i=0;i<5;i++)workflow(info,read,classify);
  workflow(info,read,"list_directory");
  assert.deepEqual(h.suggestions("scope").filter(x=>x.tools.length===3),[]);
});
