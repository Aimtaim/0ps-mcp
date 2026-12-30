import type { ReadTask } from "./read-bundle-input.js";

const limit = 12 * 1024;
const lifetime = 300_000;
// Each profile has four bounded scorecards: raw small/large crossed with
// agreement/disagreement with the last observation. Score the original rule
// even when its decision was changed, to avoid self-confirming evidence.
type Sample = { born:number; bytes:number[]; scores?:boolean[][]; lastFalse?:boolean; workflows?:Map<string,number[]> };
type Feedback = { rawLarge:boolean; bucket:number; confidence:number; seen:number };
type Regime = "learning" | "periodic" | "persistent" | "alternating" | "dominant" | "uncertain";
type Assessment = { regime:Regime; previousLarge:boolean };
type Estimate = { bytes:number; large:boolean; feedback?:Feedback; assessment?:Assessment };
type Prediction = (Estimate | undefined)[];

// Match runReadBundle, including escaped JSON and multibyte characters.
// The adapter may run outside Node, without Buffer or TextEncoder.
export function responseBytes(value:unknown) {
  const json=JSON.stringify(value);
  if (!json) return Infinity;
  let n=0;
  for (const c of json) {
    const cp=c.codePointAt(0)!;
    n+=cp<128?1:cp<2048?2:cp<65536?3:4;
  }
  return n;
}

// Bounded vocabulary. A filename, its hash, query and response are never keys.
// Equal limits at the head and in later windows have different distributions.
function keyFor(t:ReadTask) {
  if(t.tool==="get_file_info") return "info";
  const part=(t.offset??0)===0?"first":"later";
  if(t.tool==="list_directory") return "list/"+t.limit+"/"+part;
  if(t.tool!=="read_file")return;
  const ext=/\.(txt|md|csv|log|json|jsonl|xml|js|ts|py|html|css|pdf|docx?|xlsx?|odt|ods)$/i.exec(t.path!)?.[1];
  if(ext)return "read/"+ext.toLowerCase()+"/"+t.limit+"/"+part;
}

// Structural signature only. The size profile is shared across similar work,
// but a periodic sequence must come from this particular combination.
function workflowKey(tasks:ReadTask[]) {
  return tasks.map(t=>keyFor(t)??t.tool).sort().join("|");
}

// Use only completed groups. A period needs at least two whole repeats.
// Recheck on every step, so a broken pattern loses its authority immediately.
function assess(history:number[],previous:number):Estimate {
  const n=history.length;
  const select=(regime:Regime,bytes:number):Estimate=>({
    bytes,large:bytes>limit,assessment:{regime,previousLarge:previous>limit}
  });
  if(n<12)return select("learning",previous);
  const last=history[n-1],large=last>limit;
  for(let period=2;2*period<=n;period++){
    const width=Math.max(12,2*period);
    let match=true,changed=false;
    for(let i=n-1;i>=n-width+period;i--){
      if((history[i]>limit)!==(history[i-period]>limit)){match=false;break;}
      if((history[i]>limit)!==large)changed=true;
    }
    if(match && changed)return select("periodic",history[n-period]);
  }
  let above=0,flips=0;
  for(let i=0;i<n;i++){
    if(history[i]>limit)above++;
    if(i && (history[i]>limit)!==(history[i-1]>limit))flips++;
  }
  const repeatRate=1-flips/(n-1), switchRate=flips/(n-1);
  const majority=above>n/2, share=Math.max(above,n-above)/n;
  const latest=(want:boolean)=>{
    for(let i=n-1;i>=0;i--)if((history[i]>limit)===want)return history[i];
    return previous;
  };
  // Two recent contrary values are evidence against a stale majority.
  if(share>=0.75 && share>=repeatRate &&
      (majority===large || (history[n-2]>limit)===majority))
    return select("dominant",latest(majority));
  if(repeatRate>=0.75)return select("persistent",last);
  if(switchRate>=0.75)return select("alternating",latest(!large));
  // Without a clear signal, leave the calibrated prediction unchanged.
  return select("uncertain",previous);
}

export class ReadSizeModel {
  private readonly samples=new Map<string,Sample>();
  private readonly now:()=>number;
  private counters={predictions:0,absoluteErrorBytes:0,overLimit:0,misses:0,falseAlarms:0};
  private readonly calibrate:boolean;
  private quality={rawFalseAlarms:0,rawMisses:0,revisions:0,corrected:0,lostWarnings:0,
    confirmedRecoveries:0,scored:0,brierSum:0};
  private readonly assessWorkflows:boolean;
  private evaluation={
    learning:0,periodic:0,persistent:0,alternating:0,dominant:0,uncertain:0,
    previousFalseAlarms:0,previousMisses:0,avoided:0,introduced:0,
    raisedWarnings:0,caught:0,extraAlarms:0
  };
  constructor(now:()=>number,calibrate=false,assessWorkflows=false){
    this.now=now;
    this.calibrate=calibrate;
    this.assessWorkflows=calibrate && assessWorkflows;
  }
  reset(){this.samples.clear();}
  private expire(now:number){
    for(const [key,s] of this.samples)
      if(now<s.born || now-s.born>=lifetime)this.samples.delete(key);
  }
  stats(){
    this.expire(this.now());
    return {...this.counters,profiles:this.samples.size,...(this.calibrate?this.quality:{}),
      ...(this.assessWorkflows?{predictability:{...this.evaluation}}:{})};
  }

  predict(tasks:ReadTask[]):Prediction {
    this.expire(this.now());
    const workflow=this.assessWorkflows?workflowKey(tasks):undefined;
    return tasks.map(t=>{
      const key=keyFor(t);
      if(!key)return;
      const sample=this.samples.get(key);
      const a=sample?.bytes;
      if(!a || a.length<2)return;
      // Lower median of the two or three most recent completed groups.
      // One isolated spike must never be enough to separate a request.
      const bytes=[...a].sort((x,y)=>x-y)[a.length-2];
      const rawLarge=bytes>limit;
      if(!this.calibrate)return {bytes,large:rawLarge};
      const recent=a[a.length-1];
      const conflict=rawLarge!==(recent>limit);
      const bucket=(rawLarge?2:0)+Number(conflict);
      const scores=sample!.scores?.[bucket]??[];
      const seen=scores.length;
      const confidence=(1+scores.filter(Boolean).length)/(2+seen);
      const feedback={rawLarge,bucket,confidence,seen};
      // Keep the warning when evidence is absent or tied. A single short
      // outlier must not by itself cancel the next correct warning.
      const revise=rawLarge && conflict && sample!.lastFalse && confidence<0.5;
      if(workflow){
        const history=sample!.workflows?.get(workflow)??[];
        return {...assess(history,revise?recent:bytes),feedback};
      }
      return revise ? {bytes:recent,large:false,feedback} : {bytes,large:rawLarge,feedback};
    });
  }

  learn(tasks:ReadTask[],prior:Prediction,values:unknown[]){
    const now=this.now();
    this.expire(now);
    const workflow=this.assessWorkflows?workflowKey(tasks):undefined;
    const observed=new Map<string,{bytes:number;feedback?:Feedback}>();
    tasks.forEach((t,i)=>{
      const k=keyFor(t);
      if(!k)return;
      const bytes=responseBytes(values[i]);
      if(!Number.isFinite(bytes))return;
      const p=prior[i];
      if(p){
        if(p.feedback){
          const f=p.feedback, actual=bytes>limit, correct=f.rawLarge===actual;
          this.quality.scored++;
          this.quality.brierSum+=(f.confidence-Number(correct))**2;
          if(f.rawLarge && !actual)this.quality.rawFalseAlarms++;
          if(!f.rawLarge && actual)this.quality.rawMisses++;
          if(p.assessment){
            const {regime,previousLarge}=p.assessment;
            const e=this.evaluation;
            e[regime]++;
            if(previousLarge && !actual)e.previousFalseAlarms++;
            if(!previousLarge && actual)e.previousMisses++;
            if(previousLarge!==p.large){
              if(p.large===actual)e.avoided++;
              else e.introduced++;
            }
            if(!f.rawLarge && p.large){
              e.raisedWarnings++;
              if(actual)e.caught++;
              else e.extraAlarms++;
            }
          }
          if(f.rawLarge && !p.large){
            this.quality.revisions++;
            if(f.seen)this.quality.confirmedRecoveries++;
            if(actual)this.quality.lostWarnings++;
            else this.quality.corrected++;
          }
        }
        this.counters.predictions++;
        this.counters.absoluteErrorBytes+=Math.abs(p.bytes-bytes);
        if(p.large)this.counters.overLimit++;
        if(p.large && bytes<=limit)this.counters.falseAlarms++;
        if(!p.large && bytes>limit)this.counters.misses++;
      }
      // Duplicate tasks cannot provide independent evidence in a single group.
      if(bytes>(observed.get(k)?.bytes??-1))observed.set(k,{bytes,feedback:p?.feedback});
    });
    for(const [k,{bytes:n,feedback:f}] of observed){
      const sample:Sample=this.samples.get(k)??{born:now,bytes:[]};
      if(this.calibrate){
        if(f){
          const scores=(sample.scores??=[[],[],[],[]])[f.bucket];
          scores.push(f.rawLarge===(n>limit));
          if(scores.length>8)scores.shift();
        }
        sample.lastFalse=!!f?.rawLarge && n<=limit;
      }
      if(workflow){
        const workflows=sample.workflows??=new Map<string,number[]>();
        const history=workflows.get(workflow)??[];
        history.push(n);
        if(history.length>32)history.shift();
        workflows.delete(workflow);
        if(workflows.size>=4)workflows.delete(workflows.keys().next().value!);
        workflows.set(workflow,history);
      }
      sample.bytes.push(n);
      if(sample.bytes.length>3)sample.bytes.shift();
      this.samples.delete(k);
      if(this.samples.size>=64)this.samples.delete(this.samples.keys().next().value!);
      this.samples.set(k,sample);
    }
  }
}

// A split never expands the requested windows or adds a metadata probe.
// Keep same-file snapshots and unsupported combinations on the original path.
export function canSplitReads(tasks:ReadTask[]) {
  return tasks.every(t=>keyFor(t)) &&
    !tasks.every(t=>t.tool==="read_file" && t.path===tasks[0].path);
}
export function splitReads(tasks:ReadTask[],prior:Prediction) {
  if(!prior.some(p=>p?.large) || !canSplitReads(tasks))return;
  const small=tasks.map((_,i)=>i).filter(i=>prior[i] && !prior[i]!.large);
  return small.length>=2 ? small : [];
}
