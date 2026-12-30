import "./read-payoff-cases.js";
import "./read-reliability-cases.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AdaptiveReadClient } from "../src/adaptive-reads.js";
import { ReadStrategy } from "../src/read-strategy.js";
import { parseReadTasks } from "../src/read-bundle-input.js";

const tasks=(path="demo.txt")=>[
  {tool:"list_directory",path:".",limit:12},
  {tool:"get_file_info",path},
  {tool:"read_file",path,limit:3},
];
function ordered(order:string,items:unknown[]=tasks()){
  return parseReadTasks([...order].map(s=>items[Number(s)]));
}
function lab(){
  let now=0;
  const h=new ReadStrategy(()=>now,true);
  function run(order:string,fast="bundle",items:unknown[]=tasks(),supported=true){
    const plan=h.plan(ordered(order,items),supported,false);
    now+=plan.mode===fast?10:80;
    h.finish(plan,true,false,items.length);
    return plan;
  }
  function train(order="012",fast="bundle",items:unknown[]=tasks()){
    for(let i=0;i<6;i++)run(order,fast,items);
  }
  return {h,run,train,tick:(ms:number)=>{now+=ms;}};
}

test("first new permutation borrows one decision without copying observations",()=>{
  const {h,run,train}=lab();
  train();
  assert.equal(h.stats().transfers,0);
  const first=run("210","bundle",tasks("fresh.txt"));
  assert.equal(first.mode,"bundle");
  assert.equal(first.state.samples.bundle.ms.length,1);
  assert.equal(first.state.samples.parallel.ms.length,0);
  assert.equal(h.stats().transfers,1);
  assert.equal(h.stats().redirected,1);
  assert.equal(run("210","bundle",tasks("third.txt")).mode,"parallel");
  assert.equal(h.stats().transfers,1);
  assert.ok(!JSON.stringify(first.state).includes("fresh.txt"));
  assert.ok(!first.key.includes("fresh.txt"));
});

test("new paths alone were already known and three samples cannot prime a neighbour",()=>{
  const {h,run}=lab();
  for(let i=0;i<3;i++)run("012","bundle",tasks(i+".txt"));
  assert.equal(run("021").mode,"parallel");
  assert.equal(h.stats().transfers,0);
  for(let i=3;i<10;i++)run("012","bundle",tasks(i+".txt"));
  assert.equal(h.stats().transfers,0);
  assert.equal(h.stats().groups,2);
});

test("unsupported tasks, different format, target relationships and limits stay apart",()=>{
  const {h,train,run}=lab();
  train();
  const other=tasks();
  other[1].path="unrelated.txt";
  const large=tasks();
  large[2].limit=90;
  for(const items of [other,large,tasks("demo.pdf"),tasks("demo.unknown"),[tasks()[0],tasks()[2],tasks()[2]]]){
    assert.equal(run("210","bundle",items).prior,undefined);
  }
  assert.equal(run("120","bundle",tasks(),false).mode,"parallel");
  assert.equal(h.stats().transfers,0);
  for(const t of ["search_files","search_file_contents"]){
    const items=[...tasks().slice(0,2),{tool:t,path:".",focus:["term"],
      ...(t==="search_files"?{pattern:"*.md"}:{query:"term"})}];
    train("012","bundle",items);
    assert.equal(run("210","bundle",items).prior,undefined);
  }
});

test("opposite evidence wins locally, conflicting neighbours abstain",()=>{
  const {h,train,run}=lab();
  train("012","parallel");
  const p=run("021","parallel");
  assert.equal(p.mode,"parallel");
  assert.equal(h.stats().transfers,1);
  assert.equal(h.stats().redirected,0);
  train("021","bundle");
  assert.equal(run("120").prior,undefined);
  assert.equal(run("021").mode,"bundle");
});

test("a denial, a size surprise or a severe slowdown removes the recommendation",()=>{
  for(const reason of ["error","large","slow"]){
    const {h,train,tick}=lab();
    train();
    const late=h.plan(ordered("120"),true,false);
    const p=h.plan(ordered("210"),true,false);
    assert.equal(p.mode,"bundle");
    tick(reason==="slow"?500:12);
    h.finish(p,reason!=="error",reason==="large",3);
    h.finish(late,true,false,3);
    assert.equal(h.stats().withdrawals,1);
    const next=h.plan(ordered("102"),true,reason==="large");
    assert.equal(next.prior,undefined);
    assert.equal(next.mode,"parallel");
  }
});

test("hints expire, cannot cross instances, reset or a clock reversal",()=>{
  for(const event of ["reset","expire","reverse"]){
    const {h,train,run,tick}=lab();
    train();
    assert.equal(lab().run("210").prior,undefined);
    const late=h.plan(ordered("012"),true,false);
    if(event==="reset")h.reset();
    else tick(event==="expire"?300000:-10000);
    h.finish(late,true,false,3);
    assert.equal(run("210").prior,undefined);
  }
});

test("recompute covering index and preserve exact order and edited text after transfer",async()=>{
  let now=0,revision=1;
  const window=(offset:number,limit:number)=>({tool:"read_file",path:"letter.txt",offset,limit});
  const input=[window(0,60),window(1,5),window(7,12)];
  const get=(a:any)=>{const lines=Array.from({length:9},(_,i)=>revision+"-"+i);
    return {path:a.path,totalLines:lines.length,offset:a.offset,lines:lines.slice(a.offset,a.offset+a.limit)};};
  const client=new AdaptiveReadClient({deviceId:"pc",policy:"transfer",now:()=>now,supportedTools:["read_file"],
    invoke:async(name,args)=>{
      if(name==="read_file"){now+=10;return get(args);}
      now+=35;
      const results=(args.tasks as any[]).map((a,index)=>({index,ok:true,tool:a.tool,result:get(a)}));
      return {ok:true,partial:false,succeeded:results.length,results};
    }});
  for(let i=0;i<6;i++)await client.read(input);
  revision=2;
  const r=ordered("210",input);
  assert.deepEqual(await client.read(r),r.map(get));
  assert.equal(client.stats().strategies?.transfers,1);
  const before=client.stats().calls;
  await assert.rejects(client.read([...input,{tool:"write_file",path:"x"}]),{code:"BAD_ARGS"});
  assert.equal(client.stats().calls,before);
  client.close();
  await assert.rejects(client.read(r),{code:"CLOSED"});
});

test("no size retry after mixed failure on a transferred bundle",async()=>{
  let now=0,bad=false;
  const c=new AdaptiveReadClient({deviceId:"pc",policy:"transfer",retryLarge:true,now:()=>now,
    supportedTools:tasks().map(t=>t.tool),invoke:async(name,args)=>{
      if(name!=="read_bundle"){now+=10;return {ok:true};}
      now+=5;
      const results=(args.tasks as any[]).map((t,index)=>bad
        ? {index,tool:t.tool,ok:false,error:{code:index===1?"DENIED":"TOO_LARGE"}}
        : {index,tool:t.tool,ok:true,result:{ok:true}});
      return {ok:!bad,partial:false,succeeded:bad?0:3,results};
    }});
  for(let i=0;i<6;i++)await c.read(tasks());
  const before=c.stats().calls;
  bad=true;
  await assert.rejects(c.read(ordered("210")),{code:"DENIED"});
  assert.equal(c.stats().calls,before+1);
  assert.equal(c.stats().retries,0);
  assert.equal(c.stats().strategies?.withdrawals,1);
  assert.equal(c.stats().strategies?.groups,0);
});

const gateway={pairs:12,bundleMs:300,parallelMs:414,pairedGainMs:105.5,singleMs:433};

test("gateway start requires transfer, explicit size recovery and a supported group",async()=>{
  async function first(policy:"transfer"|"learned",retryLarge:boolean,supportedTools:string[]){
    const calls:string[]=[];
    const c=new AdaptiveReadClient({deviceId:"pc",policy,retryLarge,supportedTools,
      gatewayProfile:gateway,invoke:async(name,args)=>{
        assert.equal(args.deviceId,"pc");
        calls.push(name);
        if(name!=="read_bundle")return {ok:true};
        const results=(args.tasks as any[]).map(({tool},index)=>({index,tool,ok:true,result:{ok:true}}));
        return {ok:true,partial:false,succeeded:results.length,results};
      }});
    assert.equal((await c.read(tasks())).length,3);
    return calls;
  }
  const tools=tasks().map(t=>t.tool);
  assert.deepEqual(await first("transfer",true,tools),["read_bundle"]);
  assert.deepEqual(await first("transfer",false,tools),tools);
  assert.deepEqual(await first("learned",true,tools),tools);
  assert.deepEqual(await first("transfer",true,tools.slice(1)),tools);
});

test("incomplete, noisy or contradictory gateway evidence cannot promote the first read",()=>{
  for(const change of [{pairs:5},{singleMs:NaN},{parallelMs:Infinity},{bundleMs:-10},
    {pairedGainMs:0},{pairedGainMs:20},{bundleMs:400},{bundleMs:460}]){
    const h=new ReadStrategy(()=>0,true,false,{...gateway,...change});
    assert.equal(h.plan(ordered("012"),true,false).mode,"parallel");
  }
  const h=new ReadStrategy(()=>0,true,false,gateway);
  assert.equal(h.plan(ordered("012",tasks("a.pdf")),true,false).mode,"parallel");
  const nested=[{tool:"read_file",path:"a.md",limit:7},{tool:"read_file",path:"a.md",offset:2,limit:2}];
  assert.equal(h.plan(ordered("01",nested),true,false).mode,"reuse");
  assert.equal(h.stats().gatewayStarts,0);
});

test("bounded gateway starts give way to measured local and transferred evidence",()=>{
  let now=0;
  const input={...gateway};
  const h=new ReadStrategy(()=>now,true,false,input);
  input.pairedGainMs=-1;
  function run(ms:number,order="012"){
    const p=h.plan(ordered(order,tasks("private-example.txt")),true,false);
    now+=ms;
    h.finish(p,true,false,3);
    assert.ok(!JSON.stringify(p).includes("private-example"));
    return p.mode;
  }
  assert.deepEqual([run(300),run(310),run(290),run(120),run(130),run(100)],
    ["bundle","bundle","bundle","parallel","parallel","parallel"]);
  assert.equal(run(110,"210"),"parallel");
  assert.equal(h.stats().transfers,1);
  assert.equal(h.stats().gatewayStarts,3);
  now+=300000;
  assert.equal(run(600),"bundle");
  assert.equal(run(130),"parallel");
});

test("a size surprise blocks optimistic starts until the expected retry cost falls",()=>{
  let now=0;
  const h=new ReadStrategy(()=>now,true,false,gateway);
  function run(large=false){
    const p=h.plan(ordered("012"),true,false);
    now+=large?750:300;
    h.finish(p,true,large,3);
    return p.mode;
  }
  assert.equal(run(true),"bundle");
  assert.deepEqual([run(),run()],["parallel","parallel"]);
  // One retry per 3 or 4 groups costs more than 105.5 ms. One per 5 costs less.
  assert.deepEqual([run(),run(),run()],["parallel","parallel","bundle"]);
  assert.equal(h.stats().gatewayRiskSkips,2);
});

test("count-specific profiles isolate weak signals and respect size-model recovery",()=>{
  let now=0;
  const h=new ReadStrategy(()=>now,true,true,{2:{...gateway,pairedGainMs:-11},3:gateway});
  assert.equal(h.plan(ordered("12"),true,false).mode,"parallel");
  assert.equal(h.plan(ordered("0121"),true,false).mode,"parallel");
  const p=h.plan(ordered("012"),true,false);
  assert.equal(p.mode,"bundle");
  now+=600;
  h.finish(p,true,true,3);
  h.finishSplit(ordered("012"),false);
  h.finishSplit(ordered("012"),true);
  h.finishSplit(ordered("012"),true);
  // Two small splits end the cooldown without counting as timing samples.
  const direct=h.plan(ordered("012"),true,false);
  assert.equal(direct.mode,"parallel");
  now+=420;
  h.finish(direct,true,false,3);
  assert.equal(h.plan(ordered("012"),true,true).mode,"bundle");
  assert.equal(h.stats().gatewayRiskSkips,0);
});

test("gateway resolves conflicting bundle observations before a long recheck interval",()=>{
  let now=0;
  const h=new ReadStrategy(()=>now,true,true,gateway);
  const steps=ordered("012");
  const observed=[976,697,373,484,360,365].map((elapsed,i)=>{
    const p=h.plan(steps,true,i>=2);
    now+=elapsed;
    h.finish(p,true,false,3);
    return p.mode;
  });
  assert.deepEqual(observed,["bundle","parallel","bundle","parallel","bundle","bundle"]);
  const other=[...steps,{tool:"read_file" as const,path:"second.txt",limit:2}];
  assert.equal(new ReadStrategy(()=>0,true,true,gateway).plan(other,true,false).mode,"parallel");
  other[3].limit=1;
  assert.equal(new ReadStrategy(()=>0,true,true,gateway).plan(other,true,false).mode,"bundle");
});

function workflowLab(enabled=true,profile=gateway) {
  let now=0;
  const h=new ReadStrategy(()=>now,true,true,profile,enabled);
  function run(ms:number,opts:{supported?:boolean;large?:boolean;success?:boolean}={}){
    const plan=h.plan(ordered("012"),opts.supported??true,false);
    now+=ms;
    h.finish(plan,opts.success??true,opts.large??false,3);
    return plan.mode;
  }
  return {h,run};
}

test("stable groups use six requests before the first check and twelve before the next",()=>{
  const {h,run}=workflowLab();
  for(let i=0;i<6;i++)assert.equal(run(300),"bundle");
  assert.equal(h.stats().deferredComparisons,3);
  assert.equal(h.stats().parallel,0);
  assert.equal(run(510),"parallel");
  for(let i=0;i<12;i++)assert.equal(run(300),"bundle");
  assert.equal(run(490),"parallel");
  assert.equal(run(310),"bundle");
});

test("one moderate spike is tolerated but two slow groups in three trigger an early check",()=>{
  const {run}=workflowLab();
  for(const ms of [300,300,300,620,300,610])assert.equal(run(ms),"bundle");
  // A faster alternative gets a second sample, then wins on local timings.
  for(const ms of [150,160,155])assert.equal(run(ms),"parallel");
  const severe=workflowLab();
  assert.equal(severe.run(900),"bundle");
  assert.equal(severe.run(300),"parallel");
});

test("workflow comparisons still honour size, failure, reset and capability boundaries",()=>{
  const {h,run}=workflowLab();
  assert.equal(run(510,{large:true}),"bundle");
  for(let i=0;i<4;i++)assert.equal(run(330),"parallel");
  assert.equal(h.stats().deferredComparisons,0);
  run(100,{success:false});
  assert.equal(h.stats().groups,0);
  for(let i=0;i<6;i++)assert.equal(run(300),"bundle");
  h.reset();
  assert.equal(run(300),"bundle");
  assert.equal(run(300,{supported:false}),"parallel");
});

test("a disabled workflow or weak profile keeps ordinary exploration",()=>{
  const off=workflowLab(false);
  for(let i=0;i<3;i++)assert.equal(off.run(310),"bundle");
  assert.equal(off.run(430),"parallel");
  assert.equal(off.h.stats().deferredComparisons,undefined);
  const weak=workflowLab(true,{...gateway,pairedGainMs:5});
  assert.equal(weak.run(410),"parallel");
  assert.equal(weak.run(300),"bundle");
  assert.equal(weak.run(410),"parallel");
  assert.equal(weak.h.stats().deferredComparisons,0);
});

test("workflow total measures a full group, including a targeted retry and mixed routes",async()=>{
  let now=0;
  const big={lines:["x".repeat(15000)]},small={ok:true},calls:string[]=[];
  const c=new AdaptiveReadClient({deviceId:"pc",policy:"transfer",retryLarge:true,predictSizes:true,
    optimizeWorkflow:true,gatewayProfile:gateway,now:()=>now,supportedTools:tasks().map(t=>t.tool),
    invoke:async (name,args)=>{
      calls.push(name);
      if(name==="read_bundle"){
        now+=200;
        const list=args.tasks as any[];
        const missing=list.length===3;
        const results=list.map(({tool},index)=>tool==="read_file"
          ? {index,tool,ok:false,error:{code:"TOO_LARGE"}}
          : {index,tool,ok:true,result:small});
        return {ok:true,partial:missing,succeeded:2,results};
      }
      if(name==="read_file"){now+=300;return big;}
      return small;
    }});
  const input=tasks();
  assert.deepEqual(await c.read(input),[small,small,big]);
  assert.deepEqual(calls,["read_bundle","read_file"]);
  assert.deepEqual(c.stats().workflow,{completed:1,totalMs:500});
  assert.equal(c.stats().retries,1);
  await c.read(input);
  assert.deepEqual(c.stats().workflow,{completed:2,totalMs:800});
  await c.read(input);
  assert.equal(c.stats().sizes?.splits,1);
  assert.deepEqual(c.stats().workflow,{completed:3,totalMs:1300});
  const copy=c.stats().workflow!;
  copy.totalMs=0;
  assert.equal(c.stats().workflow?.totalMs,1300);
  assert.equal(JSON.stringify(c.stats()).includes("demo.txt"),false);
});

test("rejected or invalid reads never train the completion counter",async()=>{
  let now=0;
  const c=new AdaptiveReadClient({deviceId:"pc",policy:"transfer",retryLarge:true,
    optimizeWorkflow:true,gatewayProfile:gateway,now:()=>now,supportedTools:tasks().map(t=>t.tool),
    invoke:async(name,args)=>{
      assert.equal(name,"read_bundle");
      now+=500;
      return {ok:false,partial:false,succeeded:0,results:(args.tasks as any[]).map(({tool},index)=>
        ({index,tool,ok:false,error:{code:index===1?"DENIED":"TOO_LARGE"}}))};
    }});
  await assert.rejects(c.read(tasks()),{code:"DENIED"});
  await assert.rejects(c.read([{tool:"write_file",path:"demo.txt"},tasks()[0]]),{code:"BAD_ARGS"});
  assert.deepEqual(c.stats().workflow,{completed:0,totalMs:0});
  assert.equal(c.stats().calls,1);
  assert.equal(c.stats().retries,0);
  assert.equal(c.stats().strategies?.groups,0);
  assert.equal(c.stats().failures,1);
});

test("a severe spike overrides a favourable two-sample midpoint",()=>{
  const {run}=workflowLab();
  assert.equal(run(20),"bundle");
  assert.equal(run(840),"bundle");
  assert.equal(run(420),"parallel");
});

function quotaLab(options:Partial<ConstructorParameters<typeof AdaptiveReadClient>[0]>={}){
  const calls:string[]=[];
  let now=0;
  const flags={large:false,denied:false};
  const value=(tool:string)=>({tool,text:flags.large && tool==="read_file"?"x".repeat(15000):"small"});
  const client=new AdaptiveReadClient({deviceId:"pc",policy:"transfer",retryLarge:true,
    predictSizes:true,preferFewerWrites:true,now:()=>now,
    supportedTools:[...tasks().map(t=>t.tool),"search_file_contents"],bundleFocus:true,
    invoke:async(name,args)=>{
      assert.equal(args.deviceId,"pc");
      now+=name==="read_bundle"?400:50;
      if(name!=="read_bundle"){calls.push(name);return value(name);}
      const steps=args.tasks as {tool:string}[];
      calls.push(steps.map(s=>s.tool).join("+"));
      const results=steps.map(({tool},index)=>{
        const code=flags.denied && tool==="get_file_info"?"DENIED":
          flags.large && tool==="read_file"?"TOO_LARGE":undefined;
        return code?{index,tool,ok:false,error:{code}}:{index,tool,ok:true,result:value(tool)};
      });
      const succeeded=results.filter(r=>r.ok).length;
      return {ok:succeeded>0,partial:succeeded>0 && succeeded<results.length,succeeded,results};
    },...options});
  return {client,calls,flags,value};
}

test("quota preference requires explicit recovery, predictions, transfer and bundle support",async()=>{
  const tools=tasks().map(t=>t.tool);
  for(const setting of [{preferFewerWrites:false},{predictSizes:false},{retryLarge:false},
      {policy:"learned" as const},{supportedTools:tools.slice(1)}]){
    const {client,calls}=quotaLab(setting);
    await client.read(tasks());
    assert.deepEqual(calls,tools);
  }
  const {client,calls}=quotaLab({gatewayProfile:{...gateway,pairedGainMs:-10}});
  for(let i=0;i<30;i++)await client.read(tasks("case-"+i+".txt"));
  assert.deepEqual(calls,Array(30).fill(tools.join("+")));
  assert.equal(client.stats().calls,30);
});

test("quota mode preserves the size cooldown and learns a split without extra probes",async()=>{
  const {client,flags,calls,value}=quotaLab({gatewayProfile:gateway});
  const names=tasks().map(t=>t.tool);
  flags.large=true;
  for(let i=0;i<3;i++){
    assert.deepEqual(await client.read(tasks(i+".txt")),names.map(value));
  }
  assert.deepEqual(calls,[names.join("+"),"read_file",...names,names.slice(0,2).join("+"),"read_file"]);
  assert.equal(client.stats().retries,1);
  assert.equal(client.stats().sizes?.splits,1);
  // A search prevents splitting. Keep a known oversized read outside a bundle.
  calls.length=0;
  await client.read([{tool:"search_file_contents",query:"term",path:".",focus:["term"],limit:1},tasks()[2]]);
  assert.deepEqual(calls,["search_file_contents","read_file"]);
  client.reset();
  flags.large=false;
  calls.length=0;
  await client.read(tasks());
  assert.deepEqual(calls,[names.join("+")]);
});

test("quota mode cannot bypass a denial by retrying another failed item",async()=>{
  const {client,calls,flags}=quotaLab();
  flags.large=flags.denied=true;
  await assert.rejects(client.read(ordered("210")),{code:"DENIED"});
  assert.deepEqual(calls,["read_file+get_file_info+list_directory"]);
  assert.equal(client.stats().retries,0);
  assert.equal(client.stats().sizes?.profiles,0);
  assert.equal(client.stats().strategies?.groups,0);
});

test("quota mode repeatedly reuses only the requested covering range",async()=>{
  const path="demo.txt",calls:string[]=[];
  const {client}=quotaLab({invoke:async(name,args)=>{
    calls.push(name);
    assert.deepEqual(args,{deviceId:"pc",path,offset:2,limit:3});
    return {path,totalLines:6,offset:2,lines:["c","d","e"]};
  }});
  for(let i=0;i<4;i++){
    const results=await client.read([{tool:"read_file",path,offset:3,limit:1},
      {tool:"read_file",path,offset:2,limit:3}]);
    assert.deepEqual(results,[{path,totalLines:6,offset:3,lines:["d"]},
      {path,totalLines:6,offset:2,lines:["c","d","e"]}]);
  }
  assert.deepEqual(calls,Array(4).fill("read_file"));
  assert.equal(client.stats().strategies?.projected,4);
});

test("write preference can coexist with workflow timing and calibrated predictions",async()=>{
  const {client,calls}=quotaLab({gatewayProfile:gateway,calibrateSizes:true,optimizeWorkflow:true});
  for(let j=0;j<15;j++)await client.read(tasks("file"+j+".txt"));
  assert.equal(calls.length,15);
  assert.equal(client.stats().workflow?.completed,15);
  assert.equal(client.stats().sizes?.splits,0);
});
