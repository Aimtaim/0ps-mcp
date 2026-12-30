// Upstream of MCP. Construct one client for one login, device and workflow
// context. Learn only structural features, timings and optional byte counts.
import { BUNDLE_TOOLS, parseReadTasks, type ReadTask } from "./read-bundle-input.js";

import { ReadStrategy, projectRead, type GatewayReadProfile } from "./read-strategy.js";

import { ReadSizeModel, canSplitReads, splitReads } from "./read-size.js";
import { ReadPayoff } from "./read-payoff.js";

type Policy = "transfer" | "learned" | "adaptive" | "serial" | "parallel" | "always";
type Options = {
  deviceId:string;
  invoke:(tool:string,args:Record<string,unknown>)=>Promise<unknown>;
  supportedTools:readonly string[]; // Intersection of gateway and device read_bundle support.
  policy?:Policy;
  /** Optional aggregate start values for transfer with targeted size recovery. */
  gatewayProfile?:GatewayReadProfile;
  /** Prefer one supported request for short groups when quota is scarce. */
  preferFewerWrites?:boolean;
  /** Fewer forced comparisons on repeated, consistently fast groups. */
  optimizeWorkflow?:boolean;
  retryLarge?:boolean;
  predictSizes?:boolean; // opt in alongside policy: "transfer"
  calibrateSizes?:boolean; // opt in with predictSizes and authorised size retries
  assessPredictability?:boolean; // additionally assess completed workflows
  evaluateOptimizations?:boolean; // review measured calls and end-to-end duration
  bundleFocus?:boolean;
  frequentReads?:readonly {tools:readonly string[];count:number}[];
  now?:()=>number;
};
type Pattern = {names:string[]; successes:number; expires:number};
const TTL = 300_000;
const keyOf = (names:readonly string[])=>names.join("/");
function fault(code:string) { return Object.assign(new Error(code),{code}); }
function successful(r:any) {
  return r.ok!==false && (r.status===undefined || r.status==="ok" || r.status==="empty");
}
function fits(value:unknown) {
  const json=JSON.stringify(value);
  if (!json || json.length>12288) return false;
  // Count UTF-8 without relying on a Node-specific Buffer in client adapters.
  let bytes=0;
  for (const c of json) {
    const n=c.codePointAt(0)!;
    bytes+=n<128 ? 1 : n<2048 ? 2 : n<65536 ? 3 : 4;
    if(bytes>12288)return false;
  }
  return true;
}

export class AdaptiveReadClient {
  private readonly memory=new Map<string,Pattern>();
  private readonly now:()=>number;
  private readonly deviceId:string;
  private readonly invoke:Options["invoke"];
  private readonly supported:Set<string>;
  private readonly policy:Policy;
  private readonly retryLarge:boolean;
  private readonly focus:boolean;
  private readonly strategy?:ReadStrategy;
  private readonly preferFewerWrites:boolean;
  private readonly workflow?:{completed:number;totalMs:number};
  private readonly sizes?:ReadSizeModel;
  private readonly payoff?:ReadPayoff;
  private splits=0;
  private generation=0;
  private closed=false;
  private counters={runs:0,calls:0,bundles:0,retries:0,avoidedLarge:0,failures:0};
  constructor(options:Options) {
    if(!options.deviceId || typeof options.invoke!=="function") throw fault("BAD_ARGS");
    this.now=options.now ?? Date.now;
    this.deviceId=options.deviceId;
    this.invoke=options.invoke;
    this.supported=new Set(options.supportedTools);
    this.policy=options.policy ?? "adaptive";
    this.preferFewerWrites=this.policy==="transfer" && options.preferFewerWrites===true &&
      options.retryLarge===true && options.predictSizes===true;
    // The opt-in learned policy allows one requested range to act as a
    // snapshot for smaller ranges in this call. Legacy policies are unchanged.
    if(this.policy==="transfer" && options.optimizeWorkflow===true &&
       options.retryLarge===true && options.gatewayProfile)this.workflow={completed:0,totalMs:0};
    if(this.policy==="learned" || this.policy==="transfer")
      this.strategy=new ReadStrategy(options.now ?? (()=>globalThis.performance?.now?.() ?? Date.now()),
        this.policy==="transfer",this.policy==="transfer" && options.predictSizes===true,
        options.retryLarge===true?options.gatewayProfile:undefined,!!this.workflow);
    if(this.policy==="transfer" && options.predictSizes===true)this.sizes=new ReadSizeModel(
      this.now,options.calibrateSizes===true && options.retryLarge===true,
      options.assessPredictability===true);
    this.retryLarge=options.retryLarge===true;
    if(this.sizes && this.retryLarge && options.evaluateOptimizations===true)
      this.payoff=new ReadPayoff();
    this.focus=options.bundleFocus===true;
    for(const hint of (options.frequentReads??[]).slice(0,3)) {
      if(!Number.isSafeInteger(hint.count) || hint.count<2 || !Array.isArray(hint.tools) ||
         hint.tools.length<2 || hint.tools.length>5 ||
         !hint.tools.every(n=>BUNDLE_TOOLS.includes(n as ReadTask["tool"]))) continue;
      this.record([...hint.tools],2);
    }
  }
  reset() { this.payoff?.reset();this.sizes?.reset();this.strategy?.reset();this.memory.clear();this.generation++; }
  close() { this.closed=true;this.reset(); }
  stats() { this.expire();return {...this.counters,patterns:this.memory.size,
    ...(this.payoff?{evaluation:this.payoff.stats(this.now())}:{}),
    ...(this.workflow?{workflow:{...this.workflow}}:{}),
    ...(this.sizes?{sizes:{...this.sizes.stats(),splits:this.splits}}:{}),...(this.strategy?{strategies:this.strategy.stats()}:{})}; }
  private expire() {
    const at=this.now();
    for(const [k,v] of this.memory) if(at>=v.expires || at<v.expires-TTL)this.memory.delete(k);
  }
  private record(names:string[],successes:number) {
    const key=keyOf(names);
    this.expire();
    const expires=this.memory.get(key)?.expires ?? this.now()+TTL;
    this.memory.delete(key);
    if(this.memory.size>=64)this.memory.delete(this.memory.keys().next().value!);
    this.memory.set(key,{names,successes:Math.min(32,successes),expires});
  }
  suggestions(first?:string) {
    this.expire();
    return [...this.memory.values()].filter(v=>v.successes>=2 && (!first || v.names[0]===first))
      .sort((a,b)=>b.successes-a.successes)
      .slice(0,3).map(v=>({tools:[...v.names],count:v.successes}));
  }

  // Every step must be known and independent before dispatch. All modes use
  // the same normalized read_bundle defaults (including explicit limits).
  async read(input:unknown):Promise<unknown[]> {
    if(this.closed)throw fault("CLOSED");
    const started=(this.workflow || this.payoff)?this.now():0;
    const tasks=parseReadTasks(input);
    const generation=this.generation;
    const names=tasks.map(t=>t.tool);
    const key=keyOf(names);
    this.expire();
    const known=this.memory.get(key);
    const supported=tasks.every(t=>this.supported.has(t.tool) && (!t.focus || this.focus));
    const prior=supported?this.sizes?.predict(tasks):undefined;
    let split=prior && splitReads(tasks,prior);
    // Only isolate a correction that actually replaced a size split.
    const recovered=!!prior && prior.every(p=>p && !p.large) &&
      prior.some(p=>p?.feedback?.rawLarge) && canSplitReads(tasks);
    // An independent search can prevent splitting. A predicted oversized
    // companion should still prevent a whole bundle in quota mode.
    const knownLarge=this.preferFewerWrites && prior?.some(p=>p?.large);
    let plan=split?undefined:this.strategy?.plan(tasks,supported && !knownLarge,
      (known?.successes??0)>=2,recovered,this.preferFewerWrites);
    const review=this.payoff && prior && canSplitReads(tasks) ?
      this.strategy!.review(this.payoff,tasks,plan,split,
        tasks.map((_,i)=>i).filter(i=>tasks[i].tool!=="read_file" && prior[i] && !prior[i]!.large),
        started,this.preferFewerWrites):undefined;
    if(review){plan=review.plan;split=review.split;}
    let calls=0,retries=0;
    const bundle=plan ? plan.mode==="bundle" : supported && (this.policy==="always" ||
      (this.policy==="adaptive" && (known?.successes??0)>=2));
    const dispatch=async(tool:string,args:Record<string,unknown>)=>{
      if(generation!==this.generation)throw fault("CONTEXT_CHANGED");
      this.counters.calls++;
      calls++;
      const data=await this.invoke(tool,{...args,deviceId:this.deviceId});
      if(generation!==this.generation)throw fault("CONTEXT_CHANGED");
      if(!data || typeof data!=="object" || (data as any).isError===true)throw fault("BAD_RESULT");
      return data;
    };
    const single=({tool,...args}:ReadTask)=>dispatch(tool,args);
    this.counters.runs++;
    try {
      let results:unknown[]=[];
      let large=false;
      if(plan?.mode==="reuse"){
        results=projectRead(tasks,plan.source,await single(tasks[plan.source]));
      }else if(bundle || split?.length){
        const indices=split??tasks.map((_,i)=>i);
        const group=indices.map(i=>tasks[i]);
        const direct=split?tasks.map((_,i)=>i).filter(i=>!indices.includes(i)):[];
        if(split)this.splits++;
        this.counters.bundles++;
        // Wait for every independent direct read before authorising a retry.
        const [answer]=await Promise.all([
          dispatch("read_bundle",{tasks:group}),
          ...direct.map(async i=>{results[i]=await single(tasks[i]);})
        ]) as any;
        const items=answer.results;
        if(!Array.isArray(items)||items.length!==group.length)throw fault("BAD_RESULT");
        // Validate the entire envelope before permitting even one size retry.
        const missing:number[]=[];
        for(let j=0;j<group.length;j++){
          const i=indices[j],item=items[j];
          if(!item || item.index!==j || item.tool!==names[i])throw fault("BAD_RESULT");
          if(item.ok===true && item.result && typeof item.result==="object")results[i]=item.result;
          else if(item.ok===false && item.error?.code==="TOO_LARGE" && this.retryLarge)missing.push(i);
          else throw fault(item.ok===false && /^[A-Z_]{1,40}$/.test(item.error?.code) ? item.error.code : "BAD_RESULT");
        }
        const succeeded=group.length-missing.length;
        if(answer.succeeded!==succeeded || answer.ok!==(succeeded>0) ||
           answer.partial!==(succeeded>0 && missing.length>0))throw fault("BAD_RESULT");
        if(split && missing.length && !results.every(successful))throw fault("BAD_RESULT");
        for(const i of missing){
          large=true;
          this.counters.retries++;
          retries++;
          results[i]=await single(tasks[i]);
        }
      } else if(this.policy==="serial"){
        for(const t of tasks)results.push(await single(t));
      } else {
        if(split)this.splits++;
        results=await Promise.all(tasks.map(single));
      }
      if(generation!==this.generation)throw fault("CONTEXT_CHANGED");
      if(plan || prior){
        const success=results.every(successful);
        if(success && prior)this.sizes!.learn(tasks,prior,results);
        if(!plan){
          if(success)this.strategy!.finishSplit(tasks,!large && results.every(fits));
        }else{
          if(!bundle && !results.every(fits)){large=true;this.counters.avoidedLarge++;}
          this.strategy!.finish(plan,success,large,tasks.length);
          if(!success || large)this.memory.delete(key);
          else if(!recovered)this.record(names,(known?.successes??0)+1);
        }
        // Include split reads and all authorised retries in the end-to-end
        // metric, never in the timing history of an unrelated route.
        const ended=(review || this.workflow)?this.now():0;
        if(review)this.payoff!.finish(review.ticket,success,started,ended,calls,retries);
        if(this.workflow && success){
          const elapsed=ended-started;
          if(Number.isFinite(elapsed) && elapsed>=0){
            this.workflow.completed++;
            this.workflow.totalMs+=elapsed;
          }
        }
      }else if(this.policy==="adaptive"){
        const ok=results.every(r=>(r as any)?.ok!==false);
        if(!bundle && !results.every(fits)){large=true;this.counters.avoidedLarge++;}
        if(!ok || large)this.memory.delete(key);
        else this.record(names,(known?.successes??0)+1);
      }
      return results;
    } catch(error){
      if(this.generation===generation){
        if(review)this.payoff!.finish(review.ticket,false,started,this.now(),calls,retries);
        if(plan)this.strategy!.finish(plan,false,false,0);
        this.memory.delete(key);
      }
      this.counters.failures++;
      throw error;
    }
  }
}
