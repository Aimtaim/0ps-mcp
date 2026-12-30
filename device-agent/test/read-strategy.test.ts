import { test } from "node:test";
import assert from "node:assert/strict";
import { AdaptiveReadClient } from "../src/adaptive-reads.js";
import { ReadStrategy } from "../src/read-strategy.js";
import { parseReadTasks } from "../src/read-bundle-input.js";

const path="/reports/demo.txt";
const read=(offset:number,limit:number,file=path)=>({tool:"read_file",path:file,offset,limit});
const nested=[read(3,2),read(1,10),read(8,2)];
const simple=[{tool:"get_file_info",path},read(0,3)];
const opts={deviceId:"pc",policy:"learned" as const,supportedTools:["read_file","get_file_info"]};
const data=["a","b","c","d","e",""];
const lines=(a:any,values=data)=>{
  const offset=Math.min(a.offset??0,values.length);
  return {path:a.path,totalLines:values.length,offset,lines:values.slice(offset,offset+a.limit)};
};
function envelope(tasks:any[],fn=(a:any):any=>lines(a)){
  const results=tasks.map((a,i)=>({tool:a.tool,index:i,ok:true,result:fn(a)}));
  return {ok:true,partial:false,succeeded:results.length,results};
}

test("reuse an actual containing window in requested order and clamp at EOF",async()=>{
  const called:any[]=[];
  const c=new AdaptiveReadClient({...opts,invoke:async(name,args)=>{
    called.push({name,...args});
    return lines(args);
  }});
  const result=await c.read(nested) as any[];
  assert.deepEqual(called,[{name:"read_file",deviceId:"pc",path,offset:1,limit:10}]);
  assert.deepEqual(result,nested.map(t=>lines(t)));
  result[1].lines[2]="mutated";
  assert.equal(result[0].lines[0],"d");
  assert.equal(c.stats().strategies?.projected,2);
  assert.equal(JSON.stringify(c.stats()).includes(path),false);
});

test("excerpt windows preserve UTF-16 offsets, EOF, method and detail",async()=>{
  const s="☀🌊über🦊";
  const tasks=[read(1,2,"a.pdf"),read(0,30,"a.pdf"),read(15,1,"a.pdf")];
  const excerpt=(a:any)=>({path:a.path,totalChars:s.length,method:"pdftotext",status:"ok",
    detail:null,offset:Math.min(s.length,a.offset),excerpt:s.slice(a.offset,a.offset+a.limit)});
  const c=new AdaptiveReadClient({...opts,invoke:async(_,a)=>excerpt(a)});
  assert.deepEqual(await c.read(tasks),tasks.map(excerpt));
  assert.equal(c.stats().calls,1);
});

test("no widening, cross-file projection, mixed tool shortcut or bypass of validation",async()=>{
  for(const tasks of [[read(0,5),read(3,5)],[read(0,5),read(1,3,"other")],simple]){
    const c=new AdaptiveReadClient({...opts,invoke:async(_,a)=>lines(a)});
    await assert.rejects(c.read([...tasks,{tool:"write_file",path}]),{code:"BAD_ARGS"});
    assert.equal(c.stats().calls,0);
    await c.read(tasks);
    assert.equal(c.stats().calls,2);
    assert.equal(c.stats().strategies?.reuse,0);
  }
});

test("malformed snapshots, denied access and parser errors do not prime the learner",async()=>{
  for(const change of [{offset:0},{lines:["short"]},{lines:["b","c","d","e",null]},
    {totalLines:-1},{otherBody:"parent data"},{isError:true}]){
    const c=new AdaptiveReadClient({...opts,retryLarge:true,invoke:async(_,a)=>({...lines(a),...change})});
    await assert.rejects(c.read(nested),{code:"BAD_RESULT"});
    assert.equal(c.stats().calls,1);
    assert.equal(c.stats().strategies?.groups,0);
  }
  const denied=new AdaptiveReadClient({...opts,invoke:async()=>{throw Object.assign(Error(),{code:"DENIED"});}});
  await assert.rejects(denied.read(nested),{code:"DENIED"});
  assert.equal(denied.stats().calls,1);
  const failed=new AdaptiveReadClient({...opts,invoke:async()=>({path,method:"pdf",status:"parser_unavailable",
    detail:"not installed",totalChars:0,offset:0,excerpt:""})});
  const result=await failed.read(nested) as any[];
  assert.equal(result[0].status,"parser_unavailable");
  assert.equal(failed.stats().strategies?.groups,0);
});

test("each group is a fresh read, including after equal-sized changes and during reset",async()=>{
  let edited=false;
  const c=new AdaptiveReadClient({...opts,invoke:async(name,a)=>{
    const get=(t:any)=>lines(t,edited?data.map(x=>x.toUpperCase()):data);
    return name==="read_bundle"?envelope(a.tasks as any[],get):get(a);
  }});
  for(let i=0;i<10;i++){
    edited=!!(i%2);
    const [r]=await c.read(nested) as any[];
    assert.equal(r.lines[0],edited?"D":"d");
  }
  const pending=c.read(nested);
  c.reset();
  await assert.rejects(pending,{code:"CONTEXT_CHANGED"});
  assert.equal(c.stats().strategies?.groups,0);
  c.close();
  await assert.rejects(c.read(nested),{code:"CLOSED"});
});

test("wall time, not the sum of parallel calls, determines a winner",async()=>{
  for(const slow of ["parallel","bundle"]){
    let time=1;
    const c=new AdaptiveReadClient({...opts,now:()=>time,invoke:async(name,a)=>{
      if(name==="read_bundle"){time+=slow==="bundle"?80:10;return envelope(a.tasks as any[]);}
      if(name==="read_file")time+=slow==="parallel"?80:10;
      return lines(a);
    }});
    for(let i=0;i<10;i++)await c.read(simple);
    const counts=c.stats().strategies!;
    assert.equal(counts[slow],2);
    assert.equal(counts[slow==="parallel"?"bundle":"parallel"],8);
    assert.equal(c.stats().calls,counts.parallel*2+counts.bundle);
  }
});

test("timing adapts after a phase change and reduces the influence of an isolated spike",()=>{
  let t=10;
  const learner=new ReadStrategy(()=>t);
  const tasks=parseReadTasks(nested);
  function run(fast:string,spike=false){
    const plan=learner.plan(tasks,true,false);
    t+=spike?15000:plan.mode===fast?10:90;
    learner.finish(plan,true,false,3);
    return plan.mode;
  }
  for(let i=0;i<11;i++)run("reuse");
  assert.equal(run("reuse",true),"reuse");
  const next=Array.from({length:35},()=>run("bundle"));
  assert.ok(next.slice(-10).filter(m=>m==="bundle").length>=7);
  assert.ok(!next.includes("parallel"));
  assert.equal(learner.stats().parallel,0);
  t+=300_000;
  assert.equal(learner.stats().groups,0);
  run("reuse");t=0;
  assert.equal(learner.stats().groups,0);
});

test("size retry is charged to the bundle, then two small reads are needed before a new trial",async()=>{
  let time=0,large=true;
  const c=new AdaptiveReadClient({...opts,now:()=>time,retryLarge:true,invoke:async(name,a)=>{
    if(name==="read_bundle"){
      time+=15;
      if(large)return {ok:true,partial:true,succeeded:1,results:[
        {index:0,tool:"get_file_info",ok:true,result:{size:14000}},
        {index:1,tool:"read_file",ok:false,error:{code:"TOO_LARGE"}}]};
      return envelope(a.tasks as any[]);
    }
    if(name==="read_file")time+=15;
    return lines(a);
  }});
  await c.read(simple);
  await c.read(simple);
  assert.equal(c.stats().retries,1);
  large=false;
  await c.read(simple);await c.read(simple);
  assert.equal(c.stats().bundles,1);
  await c.read(simple);
  assert.equal(c.stats().bundles,2);
  for(let i=0;i<4;i++)await c.read(simple);
  assert.equal(c.stats().bundles,2);
});

test("bounded structural history, no bundle trials for unsupported tools",()=>{
  let now=2;
  const learner=new ReadStrategy(()=>now);
  for(let i=0;i<80;i++){
    const tasks=parseReadTasks(Array.from({length:5},(_,j)=>read(j*100,[1,20,70][Math.floor(i/3**j)%3])));
    const trial=learner.plan(tasks,false,false);
    assert.equal(trial.mode,"parallel");
    now++;
    learner.finish(trial,true,false,tasks.length);
  }
  assert.equal(learner.stats().groups,64);
});

test("a slower route is reconsidered without launching an extra probe",()=>{
  let now=0;
  const learner=new ReadStrategy(()=>now);
  const modes=[];
  for(let i=0;i<30;i++){
    const p=learner.plan(parseReadTasks(simple),true,false);
    modes.push(p.mode);
    now+=p.mode==="bundle"?15:60;
    learner.finish(p,true,false,2);
  }
  assert.equal(modes.slice(0,20).filter(x=>x==="parallel").length,2);
  assert.equal(modes.slice(20).filter(x=>x==="parallel").length,1);
});

test("covered ranges exclude redundant parallel calls even during learning",()=>{
  const h=new ReadStrategy(()=>0);
  for(let i=0;i<45;i++){
    const p=h.plan(parseReadTasks(nested),true,false);
    assert.notEqual(p.mode,"parallel");
    h.finish(p,true,false,3);
  }
  const s=h.stats();
  assert.equal(s.reuse+s.bundle,45);
  assert.ok(s.reuse>s.bundle && s.bundle>=3);
});
