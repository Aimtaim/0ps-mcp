import type { ReadTask } from "./read-bundle-input.js";
import type { ReadPayoff } from "./read-payoff.js";

/** Aggregate durations from one compatible gateway, in milliseconds.
 * These are full round trips. The worker and device are already included. */
type GatewayTimings = Readonly<{
  pairs:number; bundleMs:number; parallelMs:number; pairedGainMs:number; singleMs:number;
}>;

export type GatewayReadProfile = GatewayTimings | Readonly<Partial<Record<2|3|4|5,GatewayTimings>>>;

function snapshot(p?:GatewayTimings):GatewayTimings|undefined {
  if(!p)return;
  const {pairs,bundleMs,parallelMs,pairedGainMs,singleMs}=p;
  if(!Number.isSafeInteger(pairs)||pairs<6||
      ![bundleMs,parallelMs,singleMs].every(n=>Number.isFinite(n)&&n>0&&n<=120000)||
      !Number.isFinite(pairedGainMs)||Math.abs(pairedGainMs)>120000)return;
  return {pairs,bundleMs,parallelMs,pairedGainMs,singleMs};
}

function byCount(input?:GatewayReadProfile) {
  if(!input || typeof input!=="object")return;
  const result=new Map<number,GatewayTimings>();
  for(const n of [2,3,4,5] as const){
    const sample=snapshot("pairs" in input?input:input[n]);
    if(sample)result.set(n,sample);
  }
  return result.size?result:undefined;
}

// Apply the prior only to short reads on the five production bundle tools.
// A line count does not guarantee a byte limit. The client must explicitly
// allow a targeted TOO_LARGE follow-up before using this start policy.
function shortWorkflow(tasks:ReadTask[]):boolean {
  // The calibration covers one preview and at most one single-line
  // companion. Let the existing size learner handle multiple previews.
  const reads=tasks.filter(t=>t.tool==="read_file");
  if(reads.length>2 || reads.filter(t=>t.limit! > 1).length>1)return false;
  return tasks.every(t=>{
    switch(t.tool){
      case "get_file_info":return true;
      case "list_directory":return t.limit! <= 15;
      case "read_file":return t.limit! <= 10 && /\.(?:txt|md|json|csv|[cm]?[jt]sx?)$/i.test(t.path!);
      case "search_file_contents":
      case "search_files":return t.limit! <= 3 && !!t.focus?.length;
      default:return false;
    }
  });
}

type Mode = "parallel" | "bundle" | "reuse";
type Timings = { ms:number[]; last:number };
type State = {
  family?:string; active:number; born:number; runs:number; cooldown:number;
  samples:Record<Mode,Timings>; sizes?:boolean[];
};
type Choice = { prior?:Prior; key:string; state:State; mode:Mode; source:number; start:number; recovered:boolean; allowBundle:boolean };
const lifetime = 300_000;
const fresh = ():Timings=>({ms:[],last:0});
function median(sample:number[]) {
  const sorted=[...sample].sort((a,b)=>a-b);
  const mid=Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2;
}

// Only a range already requested may serve as the common snapshot. Do not
// merge neighbouring ranges, fill gaps or share even one byte across calls.
function coveringRead(tasks:ReadTask[]) {
  if(!tasks.every(t=>t.tool==="read_file" && t.path===tasks[0].path))return -1;
  return tasks.findIndex(t=>tasks.every(other=>
    (t.offset??0)<=(other.offset??0) &&
    (t.offset??0)+t.limit! >= (other.offset??0)+other.limit!));
}

function malformed():never {
  throw Object.assign(new Error("BAD_RESULT"),{code:"BAD_RESULT"});
}

// Reconstruct only the documented fields. Reject unknown/truncated shapes
// instead of exposing an unsliced parent result through extension fields.
export function projectRead(tasks:ReadTask[], source:number, input:unknown):unknown[] {
  const value=input as Record<string,unknown>;
  if(!value || typeof value.path!=="string" || !value.path || source<0 ||
      coveringRead(tasks)!==source)malformed();
  const lines=Array.isArray(value.lines);
  const allowed=lines?["path","totalLines","offset","lines"]:
    ["path","method","status","detail","totalChars","offset","excerpt"];
  if(Object.keys(value).some(k=>!allowed.includes(k)))malformed();
  const total=(lines?value.totalLines:value.totalChars) as number;
  if(!Number.isSafeInteger(total) || total<0)malformed();
  const start=Math.min(total,tasks[source].offset??0);
  const length=Math.min(total-start,tasks[source].limit!);
  if(value.offset!==start)malformed();
  if(lines){
    const data=value.lines as unknown[];
    if(data.length!==length || !Array.from(data).every(s=>typeof s==="string"))malformed();
  }else if(typeof value.excerpt!=="string" || value.excerpt.length!==length ||
    typeof value.method!=="string" || typeof value.status!=="string" ||
    !(value.detail===null || typeof value.detail==="string"))malformed();
  return tasks.map(task=>{
    const offset=Math.min(total,task.offset??0);
    const i=offset-start, j=i+task.limit!;
    return lines
      ? {path:value.path,totalLines:total,offset,lines:(value.lines as string[]).slice(i,j)}
      : {path:value.path,method:value.method,status:value.status,detail:value.detail,
         totalChars:total,offset,excerpt:(value.excerpt as string).slice(i,j)};
  });
}

function bucket(t:ReadTask,windows:boolean) {
  // All components are from a fixed vocabulary. Never keep a path, argument,
  // response, or a reversible description of file content in the learner.
  const size=t.limit===undefined?0:t.limit<=10?1:t.limit<=40?2:3;
  const doc=t.tool==="read_file" && /\.(pdf|docx?|xlsx?|od[ts]|png|jpg|jpeg|webp|tiff?)$/i.test(t.path!);
  // A long row must not put a shorter preview into the same cooldown.
  const window=windows && (t.tool==="read_file" || t.tool==="list_directory")
    ? ":"+t.limit+((t.offset??0)===0?"h":"p") : "";
  return t.tool+size+(doc?"d":"")+window;
}

// An order-independent descriptor of strictly comparable workloads. The
// transient map records which steps use the same target, never its identity
// in the returned key. No free-form input or result is retained.
function familyOf(tasks:ReadTask[], nested:boolean, windows:boolean):string|undefined {
  const groups=new Map<string,string[]>();
  for(const t of tasks){
    if(t.focus || t.tool==="search_files" || t.tool==="search_file_contents")return;
    let label=bucket(t,windows);
    if(t.tool==="read_file" || t.tool==="classify_document"){
      const suffix=/\.(pdf|docx|xlsx|odt|ods|txt|md|json|csv)$/i.exec(t.path!)?.[1];
      if(!suffix)return;
      label+=":"+suffix.toLowerCase();
    }
    if(t.tool==="git_diff" && t.staged)label+=":staged";
    const target=t.path??t.cwd??"";
    const group=groups.get(target)??[];
    group.push(label);
    groups.set(target,group);
  }
  return JSON.stringify([nested,[...groups.values()].map(g=>g.sort().join(",")).sort()]);
}

type Prior = { mode:Mode; expected:number; other:number };
function borrow(states:Iterable<State>,current:State,eligible:Mode[]):Prior|undefined {
  if(!current.family || current.runs || eligible.length!==2 || current.active)return;
  let prior:Prior|undefined;
  for(const donor of states){
    if(donor===current || donor.family!==current.family || donor.active || donor.cooldown)continue;
    const single=eligible.includes("reuse")?"reuse":"parallel";
    const a=donor.samples[single].ms,b=donor.samples.bundle.ms;
    if(a.length<2 || b.length<2)continue;
    const direct=median(a),bundle=median(b);
    if(!(direct>0 && bundle>0))continue;
    // Retain the existing six percent tie-break for fewer calls / less data.
    const mode=single==="reuse" ? (direct<=bundle*1.06?single:"bundle") :
      (bundle<=direct*1.06?"bundle":single);
    if(prior && prior.mode!==mode)return; // conflicting neighbours
    prior={mode,expected:mode===single?direct:bundle,other:mode===single?bundle:direct};
  }
  return prior;
}

// Delay a compulsory comparison only while the observed cost of finishing
// the whole group still supports the gateway's initial choice. A single
// moderate spike is inconclusive. Always put a bound on the delay.
function deferComparison(state:State,profile:GatewayTimings) {
  const {parallel,bundle}=state.samples;
  // Check the prior sooner when no parallel sample exists. This bounds
  // exposure to a silent improvement of the alternative transport.
  const interval=parallel.ms.length?12:6;
  if(!bundle.ms.length || parallel.ms.length>=2 || parallel.last===1 ||
     state.runs-parallel.last>=interval || state.sizes?.some(Boolean))return false;
  const recent=bundle.ms.slice(-3);
  if(recent.at(-1)! > profile.parallelMs*2 ||
     recent.filter(ms=>ms>profile.parallelMs*1.06).length>=2)return false;
  // Confirm a credible lead right away, even if there has only been one
  // parallel comparison. All comparisons execute actual requested work.
  if(parallel.ms.length && parallel.ms[0]*1.06<median(recent))return false;
  return true;
}

export class ReadStrategy {
  private readonly memory=new Map<string,State>();
  private counts={parallel:0,bundle:0,reuse:0,projected:0};
  private readonly transfer:boolean;
  private transfers=0;
  private redirected=0;
  private withdrawals=0;
  private readonly windows:boolean;
  private readonly gateway?:ReadonlyMap<number,GatewayTimings>;
  private seeds=0;
  private riskSkips=0;
  private readonly optimizeWorkflow:boolean;
  private deferred=0;
  constructor(clock:()=>number, transfer=false, windows=false, profile?:GatewayReadProfile,
      optimizeWorkflow=false) {
    this.optimizeWorkflow=optimizeWorkflow;
    if(transfer)this.gateway=byCount(profile);
    this.time=clock;this.transfer=transfer;this.windows=windows;
  }
  private readonly time:()=>number;
  reset(){this.memory.clear();}
  private expire(now:number) {
    for(const [k,v] of this.memory)if(now<v.born || now-v.born>=lifetime)this.memory.delete(k);
  }
  stats(){
    this.expire(this.time());
    return {...this.counts,groups:this.memory.size,
      ...(this.optimizeWorkflow && this.gateway?{deferredComparisons:this.deferred}:{}),
      ...(this.gateway?{gatewayStarts:this.seeds,gatewayRiskSkips:this.riskSkips}:{}),...(this.transfer?{
      transfers:this.transfers,redirected:this.redirected,withdrawals:this.withdrawals
    }:{})};
  }

  private shape(tasks:ReadTask[],supported:boolean) {
    const source=coveringRead(tasks);
    const family=this.transfer && supported ? familyOf(tasks,source>=0,this.windows) : undefined;
    const profile=this.gateway?.get(tasks.length);
    const short=!!profile && shortWorkflow(tasks);
    const key=tasks.map(t=>bucket(t,this.windows)).join("/")+(source>=0?":nested":"")+(family??"")+
      (profile?(short?":small":":standard"):"");
    return {source,family,key,short,profile};
  }

  // After a split, count small results towards an existing cooldown without
  // mixing the split's latency into whole-bundle or parallel observations.
  finishSplit(tasks:ReadTask[],small:boolean) {
    this.expire(this.time());
    const state=this.memory.get(this.shape(tasks,true).key);
    if(state)this.updateCooldown(state,small);
  }

  private updateCooldown(state:State,small:boolean) {
    if(state.cooldown>0){
      state.cooldown=small?state.cooldown-1:2;
      // Two successful small groups observed during a size-based split
      // confirm recovery. Do not penalise the same incident a second time.
      if(!state.cooldown && state.sizes)state.sizes.length=0;
    }
  }

  plan(tasks:ReadTask[], supported:boolean, hint:boolean, recovered=false, preferFewerWrites=false):Choice {
    const start=this.time();
    this.expire(start);
    const {source,family,key,short,profile}=this.shape(tasks,supported);
    let state=this.memory.get(key);
    if(!state)state={family,active:0,born:start,runs:0,cooldown:0,samples:{parallel:fresh(),bundle:fresh(),reuse:fresh()}};
    this.memory.delete(key);
    if(this.memory.size>=64)this.memory.delete(this.memory.keys().next().value!);
    this.memory.set(key,state);
    // Parallel singles include the very same covering request plus strictly
    // redundant reads. Avoid trying that route when one snapshot is sufficient.
    const eligible:Mode[]=[source>=0?"reuse":"parallel"];
    const cooling=!state.runs && !!family && [...this.memory.values()].some(other=>other.family===family && other.cooldown>0);
    // A validated size recovery can end the size-only cooldown one
    // request earlier. Keep gateway risk limits and nested reads intact.
    const early=recovered && !profile && source<0 && !state.active && state.cooldown===1;
    if(supported && (!state.cooldown || early)){
      // An older sequence hint cannot restart a recently oversized family.
      const cautious=cooling;
      if(hint && source<0 && !cautious)eligible.unshift("bundle");
      else eligible.push("bundle");
    }
    const samples=state.samples;
    // Explore on requested work only. Sample each available route twice.
    let mode=eligible.find(m=>!samples[m].ms.length) ??
      eligible.find(m=>samples[m].ms.length===1);
    if(!mode){
      const best=Math.min(...eligible.map(m=>median(samples[m].ms)));
      // Within a small band prefer fewer calls, then smaller payloads.
      mode=(["reuse","bundle","parallel"] as Mode[]).find(m=>
        eligible.includes(m) && median(samples[m].ms)<=best*1.06)!;
      // Delay deliberate rechecks when one route is already clearly faster.
      // Changes in the recent medians can trigger a switch on any round.
      const alternative=eligible.find(m=>m!==mode);
      if(alternative){
        const other=samples[alternative];
        const interval=median(other.ms)>best*1.20 ? 20 : 10;
        if(state.runs-other.last>=interval) mode=alternative;
      }
    }
    // Use a prior for the first decision only. No copied samples, and no
    // new observation until this requested group has completed successfully.
    // One outer call incurs one audit, history and usage settlement.
    // Never skip any of these writes. Minimise calls *before* dispatch.
    // Only use the previously requested covering range or a supported
    // short bundle. The size model has already routed mixed groups.
    const quota=preferFewerWrites && this.transfer;
    const singleCall=quota && source>=0;
    const compact=quota && supported && source<0 && !cooling && !state.cooldown &&
      !state.sizes?.some(Boolean) && shortWorkflow(tasks);
    const prior=family && !singleCall && !compact ? borrow(this.memory.values(),state,eligible) : undefined;
    if(prior){
      this.transfers++;
      if(prior.mode!==mode)this.redirected++;
      mode=prior.mode;
    }
    // Local comparisons and transferred evidence outrank the gateway prior.
    // Require both the paired advantage and the marginal medians to agree.
    // This is a decision rule, never a sample in the client's timing history.
    let allowBundle=eligible.includes("bundle") && !cooling && !state.cooldown;
    if(singleCall)mode="reuse";
    else if(compact)mode="bundle";
    else if(profile && short && supported && source<0 && !state.active && !prior) {
      const benefit=Math.min(profile.pairedGainMs,profile.parallelMs-profile.bundleMs);
      const sizes=state.sizes??[];
      const extra=sizes.length?profile.singleMs*sizes.filter(Boolean).length/sizes.length:0;
      if(cooling || state.cooldown || (extra>0 && extra>=benefit)) {
        allowBundle=false;
        if(mode==="bundle")this.riskSkips++;
        mode="parallel";
      } else if(mode==="parallel" && samples.parallel.ms.length>=2 &&
          samples.bundle.ms.length===2 && benefit>profile.parallelMs*0.06 &&
          Math.min(...samples.bundle.ms)<median(samples.parallel.ms) &&
          Math.max(...samples.bundle.ms)>Math.min(...samples.bundle.ms)*1.5) {
        // A single slow bundle can dominate the midpoint of two samples.
        // Resolve the disagreement once before waiting up to 20 groups.
        mode="bundle";
      } else if(!samples.parallel.ms.length && samples.bundle.ms.length<3 &&
          (!this.optimizeWorkflow || (samples.bundle.ms.at(-1)??0)<=profile.parallelMs*2) &&
          benefit>profile.parallelMs*0.06 && (!samples.bundle.ms.length ||
            median(samples.bundle.ms)<=profile.parallelMs*1.06)) {
        // Three initial starts at most. The optional workflow rule below
        // may subsequently delay the comparison on a stable route.
        this.seeds++;
        mode="bundle";
      }
      if(this.optimizeWorkflow && mode==="parallel" && !cooling && !state.cooldown &&
          benefit>profile.parallelMs*0.06 && deferComparison(state,profile)){
        mode="bundle";
        this.deferred++;
      }
    }
    state.active++;
    this.counts[mode]++;
    return {key,state,mode,source,start,prior,recovered,allowBundle};
  }

  // Review only an eligible route. A predicted large response, cooldown
  // or gateway risk veto must never be turned into a full bundle.
  review(payoff:ReadPayoff,tasks:ReadTask[],plan:Choice|undefined,split:number[]|undefined,
      small:number[],start:number,quota:boolean) {
    if(plan && plan.source>=0)return;
    const family=familyOf(tasks,false,true);
    if(!family)return;
    let subset=split;
    if(!split && plan && !plan.allowBundle){
      // A borrowed cooldown or profile risk veto needs a real local sample
      // so that runs and the size window progress on this permutation.
      if(!plan.state.cooldown || plan.mode!=="parallel" ||
         small.length<2 || small.length===tasks.length)return;
      subset=small;
    }
    if(subset && !subset.length)return;
    const compact=subset?"split":"bundle";
    const proposal=split?"split":plan?.mode==="bundle"?"bundle":"parallel";
    // Only fixed structural features go into the key. Keep different
    // partial bundles separate, including their window sizes.
    const key=subset?family+"|"+familyOf(subset.map(i=>tasks[i]),false,true):family;
    const ticket=payoff.begin(key,compact,proposal,start,quota && (!!subset || shortWorkflow(tasks)));
    if(!ticket)return;
    if(subset){
      if(plan && ticket.route==="parallel")return {ticket,plan,split:undefined};
      if(plan){
        this.counts[plan.mode]--;
        plan.state.active--;
      }
      return {ticket,plan:undefined,split:ticket.route==="split"?subset:undefined};
    }
    if(plan && ticket.route!==plan.mode && ticket.route!=="split"){
      this.counts[plan.mode]--;
      plan.mode=ticket.route;
      plan.prior=undefined;
      this.counts[plan.mode]++;
    }
    return {ticket,plan,split};
  }

  finish(p:Choice,success:boolean,large:boolean,n:number) {
    const now=this.time();
    this.expire(now);
    if(this.memory.get(p.key)!==p.state)return;
    p.state.active--;
    const elapsed=now-p.start;
    const invalid=!success || elapsed<0 || !Number.isFinite(elapsed);
    // Successful corrections count towards recovery just as a split would.
    // Do not consume a regular timing comparison or bias the next route.
    // A failed or oversized correction still takes the normal error path.
    if(p.recovered && !large && !invalid){
      this.updateCooldown(p.state,true);
      return;
    }
    // Revoke evidence from comparable groups after errors, a size surprise
    // or a much worse first observation. Late completions cannot revive it.
    const slow=p.prior && elapsed>Math.max(p.prior.expected*2,p.prior.other*1.3);
    if(p.state.family && (large || invalid || slow)){
      if(p.prior)this.withdrawals++;
      for(const [key,state] of this.memory)
        if(state!==p.state && state.family===p.state.family)this.memory.delete(key);
      p.state.samples={parallel:fresh(),bundle:fresh(),reuse:fresh()};
    }
    if(invalid){
      this.memory.delete(p.key);
      return;
    }
    const state=p.state;
    if(p.mode==="reuse")this.counts.projected+=n-1;
    if(this.gateway?.has(n)){
      const sizes=state.sizes ??= [];
      sizes.push(large);
      if(sizes.length>5)sizes.shift();
    }
    if(large)state.cooldown=2;
    else if(state.cooldown>0)state.cooldown--;
    const sample=state.samples[p.mode];
    sample.last=++state.runs;
    sample.ms.push(now-p.start);
    if(sample.ms.length>5)sample.ms.shift();
  }
}
