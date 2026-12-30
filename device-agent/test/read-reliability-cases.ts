import { test } from "node:test";
import assert from "node:assert/strict";
import { ReadSizeModel, responseBytes } from "../src/read-size.js";
import { AdaptiveReadClient } from "../src/adaptive-reads.js";
import { parseReadTasks } from "../src/read-bundle-input.js";

const big={lines:["ü".repeat(7500)]}, small={lines:["hi"]};
const shape=(limit=3)=>parseReadTasks([
  {tool:"list_directory",path:"/private",limit:10},
  {tool:"get_file_info",path:"confidential.txt"},
  {tool:"read_file",path:"confidential.txt",limit},
]);
function fixture(on=true){
  let now=100;
  const model=new ReadSizeModel(()=>now,on);
  const run=(pattern:string,limit=3)=>{
    const tasks=shape(limit);
    return [...pattern].map(item=>{
      const pred=model.predict(tasks);
      model.learn(tasks,pred,[{}, {}, item==="L"?big:small]);
      return pred[2];
    });
  };
  return {model,run,tick:(n:number)=>{now+=n;}};
}

test("cold start keeps the warning, a repeated conflict needs prior evidence and opt-in",()=>{
  for(const enable of [true,false]){
    const h=fixture(enable);
    const [a,b,c,d,e]=h.run("LLSSS");
    assert.equal(a,undefined);
    assert.equal(b,undefined);
    assert.equal(c?.large,true);
    assert.equal(d?.large,true);
    assert.equal(e?.large,false);
    assert.equal(h.model.stats().falseAlarms,2);
    const next=h.run("LLSS").at(-1)!;
    assert.equal(next.large,!enable);
    if(enable){
      assert.equal(d?.feedback?.confidence,0.5);
      assert.equal(next.feedback?.confidence,1/3);
      assert.equal(next.bytes,responseBytes(small));
      assert.equal(h.model.stats().corrected,1);
      assert.equal(h.model.stats().rawFalseAlarms,4);
      assert.equal(h.model.stats().misses,h.model.stats().rawMisses);
    }else assert.equal("scored" in h.model.stats(),false);
  }
});

test("single short outliers never remove the following correct warning",()=>{
  const h=fixture();
  const seq=h.run("LLLLSLLLSLLLSL");
  assert.equal(seq[5]?.large,true);
  assert.equal(seq[9]?.large,true);
  assert.equal(seq[9]?.feedback?.confidence,2/3);
  assert.equal(seq[13]?.large,true);
  assert.equal(h.model.stats().lostWarnings,0);
  assert.equal(h.model.stats().misses,0);
  assert.equal(h.model.stats().rawMisses,0);
});

test("score the original choice after a revision, keep ties conservative and track squared error",()=>{
  const h=fixture();
  h.run("LLSS");
  const disputed=h.run("LLLSL").at(-1)!;
  assert.equal(disputed.feedback?.confidence,1/3);
  assert.equal(disputed.large,false);
  const tie=h.run("LLSL").at(-1)!;
  assert.equal(tie.feedback?.confidence,0.5);
  assert.equal(tie.large,true);
  const stats=h.model.stats();
  assert.equal(stats.scored,stats.predictions);
  assert.ok(stats.brierSum!>0 && stats.brierSum!<=stats.scored!);
});

test("scores are per profile, bounded, and forget paths, expired observations and sessions",()=>{
  for(const event of ["expire","rewind","reset"]){
    const h=fixture();
    h.run("LLSL".repeat(12));
    const pred=h.run("LLSL").at(-1)!;
    assert.equal(pred.feedback?.seen,8);
    assert.equal(pred.feedback?.confidence,0.9);
    assert.equal(h.run("LLSL",4).at(-1)?.feedback?.seen,0);
    assert.doesNotMatch(JSON.stringify([...(h.model as any).samples]),/private|confidential|ü/);
    if(event==="reset")h.model.reset();else h.tick(event==="expire"?300000:-101);
    assert.equal(h.model.stats().profiles,0);
    assert.equal(h.run("LLSL").at(-1)?.feedback?.seen,0);
  }
});

test("duplicates count once for the next score and the largest payload wins",()=>{
  const m=new ReadSizeModel(()=>0,true);
  const t=shape()[2],tasks=[t,t];
  for(const values of [[big,big],[big,big],[small,small],[small,big],[big,big],[big,big],[small,small]])
    m.learn(tasks,m.predict(tasks),values);
  const p=m.predict(tasks)[0]!;
  assert.equal(p.feedback?.seen,1);
  assert.equal(p.feedback?.confidence,2/3);
  assert.equal(p.large,true);
});

function client(retry=true,calibrate=true,assess=false){
  let data=big,now=0,deny=false;
  const calls:string[]=[];
  const reader=new AdaptiveReadClient({deviceId:"test",policy:"transfer",predictSizes:true,
    calibrateSizes:calibrate,assessPredictability:assess,retryLarge:retry,now:()=>now,supportedTools:shape().map(t=>t.tool),
    invoke:async (name,args)=>{
      calls.push(name);now+=1;
      if(deny)throw Object.assign(new Error("DENIED"),{code:"DENIED"});
      if(name!=="read_bundle")return name==="read_file"?data:{};
      const results=(args.tasks as any[]).map(({tool},index)=>{
        if(tool==="read_file" && data===big)return {tool,index,ok:false,error:{code:"TOO_LARGE"}};
        return {tool,index,ok:true,result:tool==="read_file"?data:{}};
      });
      const succeeded=results.filter(x=>x.ok).length;
      return {ok:true,partial:succeeded<results.length,succeeded,results};
    }});
  async function run(pattern:string){
    for(const c of pattern){
      calls.length=0;data=c==="L"?big:small;
      assert.deepEqual(await reader.read(shape()),[{},{},data]);
    }
    return calls.slice();
  }
  return {reader,run,calls,block:()=>{deny=true;}};
}

test("no calibration without explicit retries and no changes to ordinary size prediction",async()=>{
  for(const h of [client(false,true),client(true,false)]){
    assert.deepEqual(await h.run("LLSS"),["read_bundle","read_file"]);
    assert.equal(h.reader.stats().sizes?.falseAlarms,2);
    assert.equal(h.reader.stats().sizes?.scored,undefined);
  }
});

test("a real failed read or an in-flight reset cannot teach a prediction",async()=>{
  const a=client();await a.run("LLS");
  const before=a.reader.stats().sizes!.scored;
  a.block();
  await assert.rejects(a.run("S"),{code:"DENIED"});
  assert.equal(a.reader.stats().sizes!.scored,before);
  assert.equal(a.reader.stats().retries,0);
  const h=client();await h.run("LLS");
  const pending=h.reader.read(shape());h.reader.reset();
  await assert.rejects(pending,{code:"CONTEXT_CHANGED"});
  assert.equal(h.reader.stats().sizes?.profiles,0);
  h.reader.close();
  await assert.rejects(h.reader.read(shape()),{code:"CLOSED"});
});

test("a repeated decline gets another opportunity to bundle, without any extra probes",async()=>{
  const h=client();
  const first=await h.run("LLLLSS");
  assert.deepEqual(first,["read_bundle","read_file"]);
  assert.deepEqual(await h.run("SLLLSS"),["read_bundle"]);
  assert.equal(h.reader.stats().sizes?.confirmedRecoveries,1);
});

test("a recovery does not shift the next route comparison onto a large response",async()=>{
  const base=client(true,false), learned=client();
  for(const h of [base,learned]){
    await h.run("LLLLLLSSSLLLS");
    const before=h.reader.suggestions();
    const correction=await h.run("S");
    assert.deepEqual(correction,h===base?["read_bundle","read_file"]:["read_bundle"]);
    assert.deepEqual(h.reader.suggestions(),before);
    assert.deepEqual(await h.run("S"),["read_bundle"]);
    assert.deepEqual(await h.run("L"),["list_directory","get_file_info","read_file"]);
    assert.equal(h.reader.stats().retries,0);
  }
  assert.equal(base.reader.stats().calls-learned.reader.stats().calls,1);
});

test("a wrong learned correction counts the retry and restores the size cooldown",async()=>{
  const h=client();
  await h.run("LLLLLLSSSLLLS");
  assert.deepEqual(await h.run("L"),["read_bundle","read_file"]);
  assert.equal(h.reader.stats().sizes?.lostWarnings,1);
  assert.equal(h.reader.stats().retries,1);
  assert.deepEqual(await h.run("S"),["read_bundle","read_file"]);
  assert.deepEqual(await h.run("S"),["list_directory","get_file_info","read_file"]);
});

function sequenceLab(){
  let now=100;
  const model=new ReadSizeModel(()=>now,true,true);
  const read=shape()[2];
  const feed=(pattern:string,tasks=[read])=>{
    for(const symbol of pattern){
      const before=model.predict(tasks);
      model.learn(tasks,before,tasks.map(t=>t.tool==="read_file" && symbol==="L"?big:small));
    }
    return model.predict(tasks).find((_,i)=>tasks[i].tool==="read_file")!;
  };
  return {model,feed,read,tick:(ms:number)=>{now+=ms;}};
}

test("assessment is optional and never lifts the requirement for calibration and retries",async()=>{
  for(const h of [client(),client(false,true,true),client(true,false,true)]){
    await h.run("SSSLLL".repeat(3));
    assert.equal(h.reader.stats().sizes?.predictability,undefined);
  }
  const disabled=new ReadSizeModel(()=>0,false,true);
  assert.equal(disabled.stats().predictability,undefined);
});

test("only completed history drives the forecast, including periods longer than eight",()=>{
  const h=sequenceLab();
  assert.equal(h.feed("SSSLLLSSSLL").assessment?.regime,"learning");
  const next=h.feed("L");
  assert.equal(next.assessment?.regime,"periodic");
  assert.equal(next.assessment?.previousLarge,true);
  assert.equal(next.large,false);
  assert.equal(next.bytes,responseBytes(small));
  const mismatch=h.feed("L");
  assert.notEqual(mismatch.assessment?.regime,"periodic");
  assert.equal(h.model.stats().predictability?.introduced,1);
  h.model.reset();
  const longer=h.feed("SSSSLLLLL".repeat(2));
  assert.equal(longer.assessment?.regime,"periodic");
  assert.equal(longer.large,false);
});

test("dominance, persistence, alternation and uncertainty have distinct fallbacks",()=>{
  const h=sequenceLab();
  for(const [pattern,regime,large] of [
    ["LSSSSSSSSSSS","dominant",false],["SSSSSSLLLLLL","persistent",true],
    ["SLSLSLLSLSLS","alternating",true],["LLSSLSLSSLLS","uncertain",false]
  ] as const){
    h.model.reset();
    const p=h.feed(pattern);
    assert.equal(p.assessment?.regime,regime);
    assert.equal(p.large,large);
    if(regime==="uncertain")assert.equal(p.large,p.assessment?.previousLarge);
  }
});

test("interleaved workflow shapes stay separate, path changes and permutations share evidence",()=>{
  const h=sequenceLab(), a=shape(), b=a.slice(1);
  for(const c of "SL".repeat(6)){
    h.feed(c,a);
    h.feed(c==="L"?"S":"L",b);
  }
  assert.equal(h.feed("",a).large,false);
  assert.equal(h.feed("",b).large,true);
  const renamed=[...a].reverse().map(t=>({...t,path:"/other/new.txt"}));
  assert.equal(h.feed("",renamed).assessment?.regime,"periodic");
  assert.equal(h.feed("",renamed).large,false);
  assert.equal(h.feed("").assessment?.regime,"learning");
});

test("bounded histories count a repeated profile once and expire together with the sample",()=>{
  for(const clock of [-1,300000]){
    const h=sequenceLab();
    const dup=[h.read,h.read];
    for(let i=0;i<6;i++)h.model.learn(dup,h.model.predict(dup),[small,big]);
    assert.equal(h.model.predict(dup)[0]?.assessment?.regime,"learning");
    const stored=(h.model as any).samples.get("read/txt/3/first").workflows;
    assert.deepEqual([...stored.values()][0],Array(6).fill(responseBytes(big)));
    for(let i=1;i<=6;i++)h.feed("LS".repeat(20),[{...shape()[0],limit:i},h.read]);
    assert.equal(stored.size,4);
    for(const [key,values] of stored){
      assert.doesNotMatch(key,/private|confidential|ü/);
      assert.equal(values.length,32);
      assert.ok(values.every(Number.isFinite));
    }
    h.tick(clock);
    assert.equal(h.model.stats().profiles,0);
    assert.equal(h.model.predict([h.read])[0],undefined);
  }
});

test("compare both error directions to the calibrated baseline for every scored result",()=>{
  const h=sequenceLab(), old=new ReadSizeModel(()=>100,true);
  const tasks=[h.read];
  let avoided=0,introduced=0;
  for(const symbol of "SL".repeat(12)+"LS".repeat(9)+"LLLLSSSLSSLLSSL"){
    const a=old.predict(tasks),b=h.model.predict(tasks);
    const large=symbol==="L", values=[large?big:small];
    if(a[0]){
      assert.equal(b[0]?.assessment?.previousLarge,a[0].large);
      if(a[0].large!==b[0]!.large){
        if(b[0]!.large===large)avoided++;
        else introduced++;
      }
    }
    old.learn(tasks,a,values);
    h.model.learn(tasks,b,values);
  }
  const s=h.model.stats(),e=s.predictability!;
  assert.ok(avoided>0 && introduced>0);
  assert.equal(e.avoided,avoided);
  assert.equal(e.introduced,introduced);
  assert.equal(e.previousMisses,old.stats().misses);
  assert.equal(e.previousFalseAlarms,old.stats().falseAlarms);
  assert.equal(s.falseAlarms,s.rawFalseAlarms!-s.corrected!+e.extraAlarms);
  assert.equal(s.misses,s.rawMisses!+s.lostWarnings!-e.caught);
  assert.equal(e.raisedWarnings,e.caught+e.extraAlarms);
  assert.equal(e.learning+e.periodic+e.dominant+e.alternating+e.persistent+e.uncertain,s.predictions);
});

test("actual client separates a predicted large preview, rejects errors and wipes context",async()=>{
  const h=client(true,true,true);
  await h.run("SSSLLL".repeat(2)+"SSS");
  assert.deepEqual(await h.run("L"),["read_bundle","read_file"]);
  const e=h.reader.stats().sizes?.predictability!;
  assert.ok(e.caught>0);
  h.block();
  await assert.rejects(h.run("S"),{code:"DENIED"});
  assert.deepEqual(h.reader.stats().sizes?.predictability,e);
  h.reader.reset();
  assert.equal(h.reader.stats().sizes?.profiles,0);
  assert.deepEqual(h.reader.stats().sizes?.predictability,e);
  const a=client(true,true,true);
  await a.run("SL".repeat(6));
  const pending=a.reader.read(shape());
  a.reader.reset();
  await assert.rejects(pending,{code:"CONTEXT_CHANGED"});
  assert.equal(a.reader.stats().sizes?.profiles,0);
});
