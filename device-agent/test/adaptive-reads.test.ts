import { test } from "node:test";
import assert from "node:assert/strict";
import { AdaptiveReadClient } from "../src/adaptive-reads.js";
import { ReadSequenceHistory } from "../src/read-sequence-history.js";
import { runTool } from "../src/tools.js";

const names=["get_file_info","read_file"];
const tasks=(path="a")=>[{tool:names[0],path},{tool:names[1],path,limit:2}];
const defaults={deviceId:"pc",supportedTools:names};
const frequentReads=[{tools:names,count:2}];
function mock(calls:string[]){
  return async (tool:string,args:Record<string,unknown>)=>{
    calls.push(tool);
    assert.equal(args.deviceId,"pc");
    if(tool!=="read_bundle")return {tool,path:args.path};
    const results=(args.tasks as ReturnType<typeof tasks>).map(({tool,path},index)=>
      ({index,tool,ok:true,result:{tool,path}}));
    return {ok:true,partial:false,succeeded:results.length,results};
  };
}

test("learn ordered names only, expire, reset and reject use after close",async()=>{
  let now=100;
  const calls:string[]=[];
  const c=new AdaptiveReadClient({...defaults,invoke:mock(calls),now:()=>now});
  await c.read(tasks("secret"));
  assert.deepEqual(c.suggestions(),[]);
  await c.read(tasks("a"));
  assert.deepEqual(c.suggestions(names[0]),frequentReads);
  assert.deepEqual(c.suggestions(names[1]),[]);
  assert.deepEqual(await c.read(tasks("new")),names.map(tool=>({tool,path:"new"})));
  assert.deepEqual(calls,[...names,...names,"read_bundle"]);
  await c.read(tasks().reverse());
  assert.deepEqual(calls.slice(-2),[...names].reverse());
  now+=300000;
  assert.equal(c.stats().patterns,0);
  await c.read(tasks());
  assert.equal(c.stats().patterns,1);
  c.reset();
  assert.equal(c.stats().patterns,0);
  c.close();
  await assert.rejects(c.read(tasks()),{code:"CLOSED"});
});

test("successful single observations through capabilities seed only an explicit matching group",async()=>{
  const history=new ReadSequenceHistory();
  for (const tool of [...names,...names])history.begin("scope",tool)(true);
  const ctx={frequentReads:history.suggestions("scope")};
  const caps=await runTool("get_capabilities",{},[],ctx) as typeof ctx;
  const calls:string[]=[];
  const c=new AdaptiveReadClient({...defaults,frequentReads:caps.frequentReads,invoke:mock(calls)});
  assert.deepEqual(calls,[]);
  await c.read(tasks().reverse());
  await c.read(tasks("other"));
  assert.deepEqual(calls,[names[1],names[0],"read_bundle"]);
});

test("validate all inputs, constrain device support and require focus capability",async()=>{
  const calls:string[]=[];
  const c=new AdaptiveReadClient({...defaults,policy:"always",supportedTools:["search_files",names[0]],invoke:mock(calls)});
  for(const bad of [{tool:"write_file",path:"a"},{...tasks()[1],grantScopes:["read"]},{...tasks()[1],deviceId:"b"}])
    await assert.rejects(c.read([tasks()[0],bad]),{code:"BAD_ARGS"});
  assert.deepEqual(calls,[]);
  await c.read(tasks());
  await c.read([tasks()[0],{tool:"search_files",path:".",pattern:"*.ts",focus:["hello"]}]);
  assert.deepEqual(calls,[...names,names[0],"search_files"]);
});

test("large UTF-8 results prevent bundling and small responses enable recovery",async()=>{
  const calls:string[]=[];let large=true;
  const c=new AdaptiveReadClient({...defaults,invoke:async(t,a)=>{
    const r=await mock(calls)(t,a);
    return large && t===names[1]?{data:"ü".repeat(6300)}:r;
  }});
  for(let i=0;i<4;i++)await c.read(tasks());
  assert.equal(c.stats().avoidedLarge,4);
  assert.equal(c.stats().patterns,0);
  large=false;
  for(let i=0;i<3;i++)await c.read(tasks());
  assert.deepEqual(calls.slice(8),[...names,...names,"read_bundle"]);
});

test("retry only the oversized item, only with opt-in, and forget that pattern",async()=>{
  for(const retryLarge of [false,true]){
    const calls:string[]=[];
    const c=new AdaptiveReadClient({...defaults,frequentReads,retryLarge,invoke:async t=>{
      calls.push(t);
      if(t!=="read_bundle")return {b:2};
      return {ok:true,partial:true,succeeded:1,results:[
        {index:0,tool:names[0],ok:true,result:{a:1}},
        {index:1,tool:names[1],ok:false,error:{code:"TOO_LARGE"}}]};
    }});
    if(retryLarge)assert.deepEqual(await c.read(tasks()),[{a:1},{b:2}]);
    else await assert.rejects(c.read(tasks()),{code:"TOO_LARGE"});
    assert.deepEqual(calls,retryLarge?["read_bundle",names[1]]:["read_bundle"]);
    assert.equal(c.stats().patterns,0);
  }
});

test("no retries after denial, invalid envelope or transport errors",async()=>{
  for(const failure of ["DENIED","BAD_RESULT","TRANSPORT"]){
    const c=new AdaptiveReadClient({...defaults,frequentReads,retryLarge:true,invoke:async()=>{
      if(failure==="TRANSPORT")throw Object.assign(Error(),{code:failure});
      return {ok:false,partial:false,succeeded:0,results:[
        {index:0,tool:names[0],ok:false,error:{code:"TOO_LARGE"}},
        {index:failure==="BAD_RESULT"?0:1,tool:names[1],ok:false,error:{code:"DENIED"}}]};
    }});
    await assert.rejects(c.read(tasks()),{code:failure});
    assert.equal(c.stats().calls,1);
    assert.equal(c.stats().patterns,0);
  }
});

test("reset prevents a late response being learned or used in a different context",async()=>{
  const c=new AdaptiveReadClient({...defaults,policy:"serial",invoke:mock([])});
  const pending=c.read(tasks());
  c.reset();
  await assert.rejects(pending,{code:"CONTEXT_CHANGED"});
  assert.equal(c.stats().calls,1);
  assert.equal(c.stats().patterns,0);
});
