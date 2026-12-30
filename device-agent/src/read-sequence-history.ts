import { BUNDLE_TOOLS } from "./read-bundle-input.js";

type Name = typeof BUNDLE_TOOLS[number];
type Event = { name:Name; at:number; joined:boolean };
type State = {
  events:Event[]; touched:number; active:number; overlap:boolean; link:boolean;
};
type Suggestion = { tools:Name[]; count:number };
const MAX_SCOPES = 16, MAX_EVENTS = 64, GAP = 20_000, WINDOW = 300_000;
const noop = (_ok:boolean) => {};

// One instance per connection. The caller derives the opaque scope after
// authentication. Observations never contain arguments, paths or results.
export class ReadSequenceHistory {
  private readonly states = new Map<string,State>();
  private closed = false;
  private readonly now:()=>number;
  constructor(now:()=>number = Date.now) { this.now=now; }

  reset() { this.states.clear(); }
  close() { this.closed = true; this.reset(); }

  private expire(at:number) {
    for (const [id,state] of this.states) {
      if (at < state.touched || at-state.touched >= WINDOW) this.states.delete(id);
    }
  }

  begin(scope:string|undefined, tool:string): (ok:boolean)=>void {
    if (!scope || this.closed) return noop;
    const start = this.now();
    this.expire(start);
    let state = this.states.get(scope);
    if (!state) {
      if (this.states.size >= MAX_SCOPES) {
        let oldest:string|undefined, time=Infinity;
        for (const [id,s] of this.states) {
          if (!s.active && s.touched < time) { oldest=id; time=s.touched; }
        }
        if (!oldest) return noop;
        this.states.delete(oldest);
      }
      state = {events:[],touched:start,active:0,overlap:false,link:false};
      this.states.set(scope,state);
    }
    const s = state;
    const name = BUNDLE_TOOLS.find(t=>t===tool);
    if (s.active++) s.overlap = true;
    if (!name || s.overlap || start-s.touched > GAP) s.link = false;
    s.touched = start;

    let done = false;
    return (ok:boolean) => {
      if (done || this.states.get(scope)!==s) return;
      done = true;
      const end = this.now();
      s.active--;
      const overlap = s.overlap;
      if (!s.active) s.overlap = false;
      if (end < s.touched) { this.states.delete(scope); return; }
      s.touched = end;
      // Completion order inside a burst is not evidence of a workflow.
      if (!name || !ok || overlap || end-start > GAP) { s.link=false; return; }
      s.events.push({name,at:end,joined:s.link});
      if (s.events.length > MAX_EVENTS) s.events.shift();
      s.link = true;
    };
  }

  suggestions(scope:string|undefined): Suggestion[] {
    if (!scope || this.closed) return [];
    const at = this.now();
    this.expire(at);
    const s = this.states.get(scope);
    if (!s) return [];
    const counts = new Map<string,Suggestion>();
    // Keep a short tail of competing continuations for each valid prefix.
    // Old popularity alone should not keep recommending a stale workflow.
    const recent = new Map<string,Name[]>();
    const suffix:Name[] = [];
    for (const event of s.events) {
      if (at-event.at >= WINDOW) continue;
      if (!event.joined) suffix.length=0;
      suffix.push(event.name);
      if (suffix.length>3) suffix.shift();
      for (let size=2; size<=suffix.length; size++) {
        const tools = suffix.slice(-size);
        if (new Set(tools).size!==size ||
            (tools.includes("search_files") && tools.includes("search_file_contents"))) continue;
        const key = tools.join(",");
        const prefix = tools.slice(0,-1).join(",");
        const tail = recent.get(prefix) ?? [];
        tail.push(event.name);
        if (tail.length>4) tail.shift();
        recent.set(prefix,tail);
        const old = counts.get(key);
        if (old) old.count++;
        else counts.set(key,{tools,count:1});
      }
    }
    const stable = (tools:Name[]) => {
      for (let length=1;length<tools.length;length++) {
        const tail = recent.get(tools.slice(0,length).join(","));
        const next = tools[length];
        if (!tail || tail.length<2 || tail.at(-1)!==next) return false;
        if (tail.at(-2)!==next && (tail.length<4 || tail.filter(t=>t===next).length<3)) return false;
      }
      return true;
    };
    return [...counts.values()].filter(x=>x.count>=2 && stable(x.tools))
      .sort((a,b)=>b.count-a.count || b.tools.length-a.tools.length)
      .slice(0,3);
  }
}
