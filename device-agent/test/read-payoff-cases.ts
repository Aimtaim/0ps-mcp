import {test} from "node:test";
import assert from "node:assert/strict";
import { ReadPayoff } from "../src/read-payoff.js";
import { AdaptiveReadClient } from "../src/adaptive-reads.js";

function simulation(){
  let now=0;
  const engine=new ReadPayoff();
  function next(compact:number,parallel:number,proposed:"parallel"|"bundle"="bundle",calls=1){
    const ticket=engine.begin("family","bundle",proposed,now,false)!;
    const start=now, single=ticket.route==="parallel";
    now+=single?parallel:compact;
    engine.finish(ticket,true,start,now,single?3:calls,single?0:calls-1);
    return ticket.route;
  }
  return {engine,next,stats:()=>engine.stats(now)};
}

test("repeated losses withdraw the bundle, and automatic rechecks restore it",()=>{
  const s=simulation();
  for(let i=0;i<8;i++)s.next(800,300,i%2?"bundle":"parallel");
  assert.equal(s.stats().withdrawals,1);
  assert.equal(s.next(150,300),"parallel");
  for(let i=0;i<32;i++)s.next(150,300);
  assert.equal(s.stats().restorations,1);
  assert.ok(s.stats().rechecks>=2);
  assert.equal(s.next(150,300,"parallel"),"bundle");
  assert.equal(s.stats().switches,1);
});

test("a previously good route can lose its lead while in use",()=>{
  const s=simulation();
  for(let i=0;i<8;i++)s.next(200,400,i%2?"bundle":"parallel");
  assert.equal(s.stats().winners.compact,1);
  assert.equal(s.next(1200,400),"bundle");
  assert.equal(s.next(1200,400),"bundle");
  assert.equal(s.next(1200,400),"parallel");
  assert.equal(s.stats().withdrawals,1);
});

test("after a costly size retry, recheck an eligible bundle before the long timeout",()=>{
  const s=simulation();
  for(let i=0;i<4;i++)s.next(950,400,i%2?"bundle":"parallel",2);
  assert.equal(s.stats().withdrawals,1);
  // The fourth request was already the first eligible parallel group.
  assert.equal(s.stats().parallel.groups,2);
  assert.equal(s.next(300,400),"parallel");
  assert.equal(s.next(300,400),"bundle");
  assert.equal(s.next(300,400),"bundle");
  assert.equal(s.stats().restorations,1);
});

test("a single cold outlier gets a confirming read before a suspension",()=>{
  const s=simulation();
  s.next(300,400,"parallel");
  s.next(300,400);
  s.next(3000,400);
  s.next(300,400,"parallel");
  assert.equal(s.stats().withdrawals,0);
  assert.equal(s.next(300,400),"bundle");
  assert.equal(s.stats().winners.compact,1);
});

test("in a close race compare actual calls including retries",()=>{
  for(const calls of [1,4]){
    const s=simulation();
    for(let i=0;i<8;i++)s.next(405,400,i%2?"bundle":"parallel",calls);
    const v=s.stats();
    assert.equal(v.winners.compact,calls===1?1:0);
    assert.equal(v.bundle.calls,v.bundle.groups*calls);
    assert.equal(v.bundle.retries,v.bundle.groups*(calls-1));
  }
});

test("the same time gap matters more if only one call is saved",()=>{
  for(const calls of [1,2]){
    const s=simulation();
    for(let i=0;i<8;i++)s.next(460,400,i%2?"bundle":"parallel",calls);
    assert.equal(s.stats().winners.compact,calls===1?1:0);
  }
});

test("overlap, abort, reset, expiry and eviction cannot restore stale evidence",()=>{
  const e=new ReadPayoff(), begin=(key="A")=>e.begin(key,"bundle","parallel",0,false)!;
  const a=begin(),b=begin();
  e.finish(a,true,0,50,3,0);e.finish(b,true,0,55,3,0);
  assert.equal(e.stats(55).overlaps,2);
  assert.equal(a.state.parallel.recent.length,0);
  const c=begin(),d=begin();
  e.finish(c,false,0,70,1,0);e.finish(d,true,0,90,3,0);
  assert.equal(e.stats(90).profiles,0);
  assert.equal(e.stats(90).failures,1);
  const old=begin();e.reset();
  const live=begin();
  e.finish(old,true,0,100,3,0);
  assert.equal(live.state.runs,0);
  for(let k=0;k<65;k++)begin(String(k));
  assert.equal(e.stats(0).profiles,64);
  e.finish(live,true,0,100,3,0);
  assert.equal(live.state.runs,0);
  assert.equal(e.stats(300000).profiles,0);
  begin();
  assert.equal(e.stats(-1).profiles,0);
  const q=begin();
  e.finish(q,true,20,10,3,0);
  assert.equal(e.stats(10).invalidTimes,1);
});

const tools=["list_directory","get_file_info","read_file"];
const tasks=(p="/private/example.txt")=>[
  {tool:"list_directory",path:"/private",limit:5},
  {tool:"get_file_info",path:p},{tool:"read_file",path:p,limit:3}
];
type Settings=Partial<ConstructorParameters<typeof AdaptiveReadClient>[0]>;
function fixture(settings:Settings={}){
  let now=0;
  const log:string[]=[];
  const data={big:false,denied:false};
  const values=(t:string)=>({tool:t,lines:[data.big&&t==="read_file"?"X".repeat(13500):"hello"]});
  const client=new AdaptiveReadClient({policy:"transfer",deviceId:"fixture",supportedTools:tools,
    retryLarge:true,predictSizes:true,calibrateSizes:true,assessPredictability:true,
    evaluateOptimizations:true,now:()=>now,
    invoke:async(tool,args)=>{
      assert.equal(args.deviceId,"fixture");
      if(tool!=="read_bundle"){
        log.push(tool);now+=120;
        return values(tool);
      }
      const items=args.tasks as {tool:string}[];
      log.push("bundle"+items.length);now+=250;
      const results=items.map(({tool},index)=>{
        const code=tool==="get_file_info"&&data.denied?"DENIED":
          tool==="read_file"&&data.big?"TOO_LARGE":undefined;
        return code?{index,tool,ok:false,error:{code}}:{index,tool,ok:true,result:values(tool)};
      });
      const succeeded=results.filter(r=>r.ok).length;
      return {ok:succeeded>0,succeeded,partial:succeeded>0 && succeeded<items.length,results};
    },...settings});
  async function run(big=false,reverse=false){
    data.big=big;log.length=0;
    const input=reverse?tasks().reverse():tasks();
    const result=await client.read(input);
    assert.deepEqual(result,input.map(t=>values(t.tool)));
    return log.slice();
  }
  return {client,run,log,data};
}

test("evaluation requires explicit transfer, size learning, recovery and supported tasks",async()=>{
  for(const opts of [{evaluateOptimizations:false},{predictSizes:false},{policy:"adaptive" as const},{retryLarge:false}]){
    const f=fixture(opts);
    await f.run();
    assert.equal(f.client.stats().evaluation,undefined);
  }
  const f=fixture({supportedTools:tools.slice(1)});
  assert.deepEqual(await f.run(),tools);
  assert.equal(f.client.stats().evaluation?.profiles,0);
});

test("no extra probes or path retention, measured duration and per-call counters include retries",async()=>{
  const f=fixture({preferFewerWrites:true});
  assert.deepEqual(await f.run(true),["bundle3","read_file"]);
  const s=f.client.stats();
  assert.deepEqual(s.evaluation?.bundle,{groups:1,calls:2,retries:1,ms:370});
  const studies=[...(f.client as any).payoff.studies];
  assert.doesNotMatch(JSON.stringify(studies),/private|example|hello|XXXX/);
  assert.equal(s.calls,2);
  const v=fixture({preferFewerWrites:true});
  for(let i=0;i<35;i++)assert.deepEqual(await v.run(),["bundle3"]);
  assert.equal(v.client.stats().calls,35);
});

test("a denied group does not train, retry, or silently fall back to another route",async()=>{
  const f=fixture({preferFewerWrites:true});
  f.data.denied=true;
  await assert.rejects(f.run(true),{code:"DENIED"});
  assert.deepEqual(f.log,["bundle3"]);
  assert.equal(f.client.stats().evaluation?.profiles,0);
  assert.equal(f.client.stats().evaluation?.failures,1);
  assert.equal(f.client.stats().retries,0);
});

test("a size cooldown permits only partial or direct reads, then releases a new permutation",async()=>{
  const profile={pairs:18,bundleMs:300,parallelMs:480,pairedGainMs:100,singleMs:400};
  const f=fixture({preferFewerWrites:true,gatewayProfile:profile});
  await f.run();await f.run();
  assert.deepEqual(await f.run(true),["bundle3","read_file"]);
  assert.ok(!(await f.run(false,true)).includes("bundle3"));
  for(let i=0;i<10;i++)await f.run(false,true);
  assert.deepEqual(f.log,["bundle3"]);
  const g=fixture({preferFewerWrites:true,gatewayProfile:profile});
  await g.run();await g.run();await g.run(true);
  for(let i=0;i<2;i++)assert.ok(!(await g.run()).includes("bundle3"));
  // Full parallel completions can keep the gateway's five-sample
  // oversize window alive beyond the two mandatory safe reads.
  for(let i=0;i<3;i++)await g.run();
  assert.deepEqual(await g.run(),["bundle3"]);
});

test("distinct windows and split routes do not bias full-bundle measurements",async()=>{
  const f=fixture({preferFewerWrites:true});
  await f.run(true);await f.run(true);
  const initial=f.client.stats().evaluation!;
  for(let i=0;i<4;i++)assert.deepEqual(await f.run(true),["bundle2","read_file"]);
  const after=f.client.stats().evaluation!;
  assert.deepEqual(initial.bundle,after.bundle);
  assert.equal(after.split.groups-initial.split.groups,4);
  const other=tasks();other[2].limit=6;
  await f.client.read(other);
  assert.ok(f.client.stats().evaluation!.profiles>after.profiles);
  const pending=f.client.read(tasks());f.client.reset();
  await assert.rejects(pending,{code:"CONTEXT_CHANGED"});
  assert.equal(f.client.stats().evaluation!.profiles,0);
});
