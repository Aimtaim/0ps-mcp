import { test } from "node:test";
import assert from "node:assert/strict";
import { AdaptiveReadClient } from "../src/adaptive-reads.js";
import { ReadSizeModel, responseBytes, splitReads } from "../src/read-size.js";
import { parseReadTasks } from "../src/read-bundle-input.js";

const group=(limit=6,name="confidential.txt")=>parseReadTasks([
  {tool:"list_directory",path:"/private",limit:15},
  {tool:"get_file_info",path:name},
  {tool:"read_file",path:name,offset:0,limit},
]);
const large={lines:["ü".repeat(7500)]};

test("UTF-8 JSON including escaping, astral and unpaired characters, exact size boundary",()=>{
  for(const v of [large,"\n\t😺\u0001\ud800",{"ä":"\\\""}])
    assert.equal(responseBytes(v),Buffer.byteLength(JSON.stringify(v)));
  for(const size of [12287,12288,12289]){
    const model=new ReadSizeModel(()=>0),tasks=group();
    const val={lines:["x".repeat(size-responseBytes({lines:[""]}))]};
    for(let i=0;i<2;i++)model.learn(tasks,model.predict(tasks),[{},{},val]);
    assert.equal(model.predict(tasks)[2]!.bytes,size);
    assert.equal(model.predict(tasks)[2]!.large,size>12288);
  }
});

test("two independent samples, no paths or contents, separate offsets, limits, formats and sessions",()=>{
  let now=10;
  const model=new ReadSizeModel(()=>now);
  const tasks=group(),t=tasks[2],many=[t,t,t];
  model.learn(many,model.predict(many),[large,large,large]);
  assert.equal(model.predict(tasks)[2],undefined);
  model.learn(tasks,model.predict(tasks),[{},{},large]);
  assert.equal(model.predict(group(6,"new.TXT"))[2]!.large,true);
  for(const x of [group(3)[2],group(6,"demo.md")[2],{...t,offset:1},group(6,"demo.xyz")[2]])
    assert.equal(model.predict([x])[0],undefined);
  assert.doesNotMatch(JSON.stringify([...(model as any).samples]),/private|confidential|ü/);
  assert.equal(new ReadSizeModel(()=>now).predict(tasks)[2],undefined);
  now+=300000;
  assert.equal(model.stats().profiles,0);
  model.learn(tasks,model.predict(tasks),[{},{},large]);now--;
  assert.equal(model.stats().profiles,0);
  for(let i=1;i<=100;i++){
    const r=group(i);
    model.learn(r,model.predict(r),[{},{},large]);
  }
  assert.equal(model.stats().profiles,64);
  model.reset();
  assert.equal(model.stats().profiles,0);
});

test("moving median handles isolated anomalies and drops old evidence",()=>{
  const model=new ReadSizeModel(()=>0),t=group();
  for(const [value,expected] of [[{},undefined],[large,false],[large,true],[{},true],[{},false]] as const){
    model.learn(t,model.predict(t),[{},{},value]);
    assert.equal(model.predict(t)[2]?.large,expected);
  }
  const pred=[{bytes:14000,large:true},{bytes:10,large:false}];
  assert.equal(splitReads([t[2],t[2]],pred),undefined);
  assert.equal(splitReads([t[2],{tool:"search_files",pattern:"*",path:"."}],pred),undefined);
  assert.deepEqual(splitReads([t[2],t[1]],pred),[]);
});

function lab(enabled=true,retry=true,supported=true){
  let now=1,body=large,issue="";
  const events:string[]=[];
  const client=new AdaptiveReadClient({deviceId:"test",policy:"transfer",predictSizes:enabled,
    retryLarge:retry,now:()=>now,supportedTools:supported?group().map(t=>t.tool):[],
    invoke:async(tool,args)=>{
      events.push(tool);
      if(tool!=="read_bundle"){
        if(issue==="status" && tool==="read_file")return {status:"error"};
        if(issue==="denied" && tool==="read_file")throw Object.assign(Error("denied"),{code:"DENIED"});
        now+=10;
        return tool==="read_file"?body:{tool};
      }
      now+=5;
      const results=(args.tasks as any[]).map(({tool},i)=>{
        const result=tool==="read_file"?body:{tool};
        if(issue==="index" && i===1)return {index:0,tool,ok:true,result};
        if(issue==="mixed" || issue==="status" || issue==="denied" || issue==="retry" && i===0 || responseBytes(result)>12288)
          return {index:i,tool,ok:false,error:{code:issue==="mixed" && i===1?"DENIED":"TOO_LARGE"}};
        return {index:i,tool,ok:true,result};
      });
      const succeeded=results.filter(r=>r.ok).length;
      return {ok:succeeded>0,succeeded,partial:succeeded>0 && succeeded<results.length,results};
    }});
  return {client,events,set:(x:typeof large)=>{body=x;},issue:(s:string)=>{issue=s;},
    async train(){for(let i=0;i<2;i++)await client.read(group());events.length=0;}};
}

test("large preview dispatched with the two small tasks, order preserved, no stale content",async()=>{
  const h=lab();await h.train();
  const next={lines:["new version"]};h.set(next);
  const [a,b,c]=group(6,"new.txt");
  assert.deepEqual(await h.client.read([c,b,a]),[next,{tool:b.tool},{tool:a.tool}]);
  assert.deepEqual(h.events,["read_bundle","read_file"]);
  assert.equal(h.client.stats().sizes?.falseAlarms,1);
  await h.client.read(group());
  await h.client.read(group());
  assert.equal(h.client.stats().sizes?.splits,2);
  h.client.reset();
  assert.equal(h.client.stats().sizes?.profiles,0);
  h.client.close();
  await assert.rejects(h.client.read(group()),{code:"CLOSED"});
});

test("a retry targets the original index, and only after the complete split succeeds",async()=>{
  for(const issue of ["mixed","index","denied","status","retry","off"]){
    const h=lab(true,issue!=="off");await h.train();
    h.issue(issue==="off"?"retry":issue);
    const [a,b,c]=group(),p=h.client.read([c,b,a]);
    if(issue==="retry"){
      assert.deepEqual(await p,[large,{tool:b.tool},{tool:a.tool}]);
      assert.deepEqual(h.events,["read_bundle","read_file","get_file_info"]);
    }else{
      await assert.rejects(p,{code:issue==="off"?"TOO_LARGE":(issue==="index" || issue==="status")?"BAD_RESULT":"DENIED"});
      assert.deepEqual(h.events,["read_bundle","read_file"]);
      assert.equal(h.client.stats().sizes?.predictions,0);
    }
  }
});

test("normal transfer and unsupported clients retain their original route",async()=>{
  for(const h of [lab(false),lab(true,true,false)]){
    await h.train();await h.client.read(group());
    assert.deepEqual(h.events,["list_directory","get_file_info","read_file"]);
    assert.equal(h.client.stats().sizes?.profiles??0,0);
  }
});

test("in-flight results cannot restore profiles after reset",async()=>{
  const h=lab();await h.train();
  const p=h.client.read(group());
  h.client.reset();
  await assert.rejects(p,{code:"CONTEXT_CHANGED"});
  assert.equal(h.client.stats().sizes?.profiles,0);
});

test("split responses discharge an existing cooldown without a second recovery delay",async()=>{
  const h=lab();await h.train();
  h.set({lines:["tiny"]});
  await h.client.read(group());
  await h.client.read(group());
  assert.equal(h.client.stats().sizes?.falseAlarms,2);
  h.events.length=0;
  await h.client.read(group());
  assert.deepEqual(h.events,["read_bundle"]);
});

test("a too-large window does not suppress a known small one with the same coarse limit class",async()=>{
  const h=lab();
  h.set({lines:["short"]});
  for(let i=0;i<6;i++)await h.client.read(group(3));
  h.set(large);await h.client.read(group(6));
  h.events.length=0;
  h.set({lines:["short"]});await h.client.read(group(3));
  assert.deepEqual(h.events,["read_bundle"]);
  assert.equal(h.client.stats().strategies?.groups,2);
});
