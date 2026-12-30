// Compare alternative routes only on requested groups, never by replaying a read.
// A compact route is either a whole bundle or a smaller, already safe subset.
type Arm = "compact" | "parallel";
type Route = "bundle" | "split" | "parallel";
type Observation = {ms:number; calls:number; retries:number};
type History = {recent:Observation[]; last:number};
type Study = {
  born:number; runs:number; active:number; collision:boolean;
  compact:History; parallel:History; winner?:Arm; confirm?:Arm;
};
type Ticket = {key:string; state:Study; arm:Arm; route:Route; recheck:boolean};
const fresh=():History=>({recent:[],last:0});
const totals=()=>({groups:0,calls:0,retries:0,ms:0});
function cost(h:History) {
  const durations=h.recent.map(o=>o.ms).sort((a,b)=>a-b);
  const mid=durations.length>>1;
  const ms=(durations[mid]+durations[durations.length-1-mid])/2;
  const calls=h.recent.reduce((s,o)=>s+o.calls,0)/h.recent.length;
  return {ms,calls};
}

function disputed(h:History,reference:number){
  if(h.recent.length!==2)return false;
  const [a,b]=h.recent.map(v=>v.ms);
  return Math.min(a,b)<reference && Math.max(a,b)>reference &&
    Math.max(a,b)>1.5*Math.min(a,b);
}

// Require repeated evidence before suspending a route. Prefer fewer calls
// in a close race. The dead band avoids switching on small timing changes.
function choose(state:Study) {
  if(state.compact.recent.length<2 || state.parallel.recent.length<2)return;
  const a=cost(state.compact), b=cost(state.parallel);
  if(!state.winner && (disputed(state.compact,b.ms) || disputed(state.parallel,a.ms)))return;
  // Requiring three or four calls for a small timing difference is a poor
  // trade. Allow six percent per saved call, capped at eighteen percent.
  const allowance=0.06*Math.min(3,Math.max(0,b.calls-a.calls));
  if(a.calls<b.calls && a.ms<=b.ms*(1+allowance))return "compact";
  if(a.ms<b.ms*0.94)return "compact";
  if(a.ms>b.ms*(1.06+allowance) || (a.calls>b.calls && a.ms>=b.ms))return "parallel";
  return state.winner??(a.calls<=b.calls?"compact":"parallel");
}

export class ReadPayoff {
  private readonly studies=new Map<string,Study>();
  private readonly counters={
    switches:0,withdrawals:0,restorations:0,rechecks:0,overrides:0,
    failures:0,overlaps:0,invalidTimes:0,
  };
  private readonly routes={bundle:totals(),parallel:totals(),split:totals()};
  reset(){this.studies.clear();}
  private expire(now:number){
    for(const [k,s] of this.studies)
      if(!Number.isFinite(now) || now<s.born || now-s.born>=300_000)this.studies.delete(k);
  }
  stats(now:number){
    this.expire(now);
    const winners={compact:0,parallel:0};
    for(const s of this.studies.values())if(s.winner)winners[s.winner]++;
    return {...this.counters,profiles:this.studies.size,winners,
      bundle:{...this.routes.bundle},split:{...this.routes.split},parallel:{...this.routes.parallel}};
  }

  begin(key:string,compact:"bundle"|"split",proposal:Route,now:number,quota:boolean):Ticket|undefined {
    this.expire(now);
    if(!Number.isFinite(now))return;
    const id=compact+"|"+key;
    const s:Study=this.studies.get(id)??{
      born:now,runs:0,active:0,collision:false,compact:fresh(),parallel:fresh()
    };
    this.studies.delete(id);
    if(this.studies.size>=64)this.studies.delete(this.studies.keys().next().value!);
    this.studies.set(id,s);
    if(s.active)s.collision=true;
    s.active++;
    let arm:Arm=proposal==="parallel"?"parallel":"compact";
    let recheck=false;
    // Honour the explicit write priority. Never schedule extra calls to
    // discover if an intentionally disfavoured, costlier route got faster.
    if(quota && proposal!=="parallel")arm="compact";
    else if(!s.collision){
      if(s.winner){
        const other=s.winner==="compact"?"parallel":"compact";
        const stale=s.runs-s[other].last;
        // A severe loss gets a longer break. A periodic real request
        // checks for a silent improvement, even with the same winner.
        // An oversize retry is evidence about a particular response. Once
        // full bundles are eligible again, don't treat it like permanent
        // gateway slowness. Recheck after two eligible parallel groups.
        const afterRetry=other==="compact" && compact==="bundle" &&
          s.compact.recent.at(-1)!.retries>0;
        const interval=afterRetry?2:cost(s[other]).ms>cost(s[s.winner]).ms*1.3?24:12;
        recheck=stale>=interval || s.confirm===other;
        arm=recheck?other:s.winner;
      }else if(s.compact.recent.length>=2 && s.parallel.recent.length>=2){
        // Resolve a cold-start outlier on one more requested group.
        arm=disputed(s.compact,cost(s.parallel).ms)?"compact":"parallel";
      }else if(compact==="split"){
        // Compare a split to direct reads, never to an unsafe full bundle.
        arm=s.compact.recent.length<=s.parallel.recent.length?"compact":"parallel";
      }else if(s.compact.recent.length && s.parallel.recent.length){
        // When both routes were tried, let a fast bundle run for a few
        // groups before confirming the parallel timing on a real request.
        const a=cost(s.compact),b=cost(s.parallel);
        if(s.parallel.recent.length===1 && s.runs<5 && a.calls<b.calls && a.ms<=b.ms)
          arm="compact";
        else if(s.compact.recent.length<2)arm="compact";
        else if(s.parallel.recent.length<2)arm="parallel";
      }else if(s.runs>=4){
        arm=s.compact.recent.length?"parallel":"compact";
      }
    }
    const route=arm==="compact"?compact:"parallel";
    if(route!==proposal)this.counters.overrides++;
    return {key:id,state:s,arm,route,recheck};
  }

  finish(ticket:Ticket,ok:boolean,start:number,end:number,calls:number,retries:number){
    this.expire(end);
    const {state:s,key,route,arm}=ticket;
    if(this.studies.get(key)!==s)return;
    s.active--;
    if(!ok){
      this.counters.failures++;
      this.studies.delete(key);
      return;
    }
    const ms=end-start;
    const total=this.routes[route];
    if(!Number.isFinite(ms) || ms<0){
      this.counters.invalidTimes++;
      this.studies.delete(key);
      return;
    }
    total.groups++;total.calls+=calls;total.retries+=retries;total.ms+=ms;
    if(s.collision){
      this.counters.overlaps++;
      if(!s.active)s.collision=false;
      return;
    }
    if(ticket.recheck)this.counters.rechecks++;
    const h=s[arm];
    h.last=++s.runs;
    h.recent.push({ms,calls,retries});
    if(h.recent.length>3)h.recent.shift();
    const next=choose(s);
    // Follow up one promising retest, without retrying the same request.
    if(ticket.recheck && s.winner){
      const other=cost(s[s.winner]);
      const promising=ms<other.ms*0.88 || (calls<other.calls && ms<=other.ms*1.06);
      s.confirm=promising && !s.confirm ? arm : undefined;
    }
    if(next && next!==s.winner){
      if(s.winner)this.counters.switches++;
      if(next==="parallel")this.counters.withdrawals++;
      else if(s.winner==="parallel")this.counters.restorations++;
      s.winner=next;
      s.confirm=undefined;
    }
  }
}
