import type { CliLang } from "./cli.js";
import { watchHints, type WatchAction } from "./watch-controls.js";
import { knownToolName, toolCategory, PERMISSION_MODES, type PermissionMode } from "./permissions.js";
import { terminalTheme } from "./format.js";
import { classicConsole, consoleRGB, knownUnicodeTerminal, trueColor } from "./terminal-logo.js";

// Only labels from this module or the tool catalogue enter the display.
// There is intentionally no slot for an argument, client name, ID or message.
const states = {
  queued: ["Wartet","Queued"], ready: ["Bereit","Ready"], active: ["Aktiv","Active"], ok: ["OK","OK"],
  denied: ["Abgelehnt","Denied"], failed: ["Fehler","Error"], busy: ["Belegt","Busy"],
  partial: ["Teilweise","Partial"], timeout: ["Zeitlimit","Timeout"], stopped: ["Gestoppt","Stopped"],
  running: ["In Arbeit","Running"], pending: ["Offen","Pending"],
} as const;
type State = keyof typeof states;
type Entry = { at:number; label:string; state:State; ms?:number; repeats?:number; sequence?:number; background?:true };
export type LiveMode = "compact" | "details" | "off";

export function failedState(code: unknown): State {
  switch (code) {
    case "PERMISSION_REQUIRED": case "PERMISSION_DENIED": case "FORBIDDEN": return "denied";
    case "TIMEOUT": case "ETIMEDOUT": return "timeout";
    case "BUSY": return "busy";
    case "RECOVERY_PARTIAL": return "partial";
    default: return "failed";
  }
}

// read_multiple_files and read_bundle report errors per item. A common
// failure (e.g. every item denied) is more useful than a generic error.
function combinedState(states: State[]): State {
  if (states.every(s => s === states[0])) return states[0] ?? "failed";
  return states.some(s => s === "ok" || s === "partial") ? "partial" : "failed";
}

function singleState(result: unknown): State {
  if (!result || typeof result !== "object") return "failed";
  const r = result as Record<string,unknown>;
  if (r.ok === false) return failedState(r.code);
  if (r.partial) return "partial";
  if (Array.isArray(r.errors) && r.errors.length) {
    // File content search caps its error list. Do not infer that every
    // file failed unless each scanned file has a corresponding error.
    return r.errors.length === r.scanned ? "failed" : "partial";
  }
  switch (r.status) {
    case "cancelled": case "stopped": return "stopped";
    case "running": return r.action === "need_provider" ? "pending" : "running";
    case "pending": case "awaiting_approval": return "pending";
    case "timeout": return "timeout";
    case "provider_disabled": case "limit_exceeded":
    case "failed": case "error": case "unsupported": case "parser_unavailable": case "ocr_unavailable": return "failed";
    default: return typeof r.exitCode === "number" && r.exitCode !== 0 ? "failed" : "ok";
  }
}

export function resultState(result: unknown): State {
  if (!result || typeof result !== "object") return "failed";
  const r = result as Record<string,unknown>;
  if (Array.isArray(r.results) && r.results.length && typeof r.ok === "boolean") {
    const outcomes = r.results.map(item => item?.ok === true
      ? singleState(item.result) : failedState(item?.error?.code));
    return combinedState(outcomes);
  }
  if (Array.isArray(r.files) && r.files.length) {
    return combinedState(r.files.map(file => file?.error !== undefined
      ? failedState(file.error) : singleState(file)));
  }
  return singleState(result);
}

function clock(at: number) {
  const d = new Date(at);
  return [d.getHours(),d.getMinutes(),d.getSeconds()].map(x=>String(x).padStart(2,"0")).join(":");
}
const duration = (n?: number) => n === undefined ? "" : n < 1000 ? n + " ms" :
  n < 60000 ? (n/1000).toFixed(1) + " s" : Math.min(9999,Math.round(n/60000)) + " min";

function elapsed(ms: number): string {
  const total = Math.max(0,Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  return [...(h ? [h] : []), Math.floor(total/60)%60, total%60].map(n=>String(n).padStart(2,"0")).join(":");
}

function category(label: string, de: boolean): string {
  if (label === "team_file") return "Team";
  if (label === "device_recovery") return de ? "Sicherung" : "Recovery";
  if (!knownToolName(label)) return "";
  if (/^(?:plan_|agent_)/.test(label)) return "Plan";
  switch (toolCategory(label)) {
    case "read": return de ? "Lesen" : "Read";
    case "write": return de ? "Schreiben" : "Write";
    case "shell": return de ? "Befehl" : "Command";
  }
}

// Keep only a bounded, display-safe window in memory. Reconnects reset
// the connection counters, but the viewer can still scroll to prior calls.
const historyLimit = 100;
const problems = new Set<State>(["denied","failed","partial","timeout","busy","stopped"]);
const polls = new Set(["get_task_status","health_check","get_permissions","get_capabilities",
  "list_allowed_directories","get_system_resources","get_environment"]);
const events = {
  gateway:["Gateway","Gateway"], reconnected:["Wieder online","Reconnected"],
  request:["Anfrage","Request"], offline:["Verbindung weg","Disconnected"],
  "access-ask":["Rechte · Immer fragen","Access · Ask"],
  "access-read-only":["Rechte · Nur lesen","Access · Read only"],
  "access-system-bypass":["Rechte · System-Bypass","Access · System bypass"],
  "access-folder-bypass":["Rechte · Ordner-Bypass","Access · Folder bypass"],
  "access-custom":["Rechte · Eigene Regeln","Access · Custom"],
  available:["Update verfügbar","Update available"],
  waiting:["Update wartet auf Aufgaben","Update waiting for tasks"],
  approval:["Update braucht Bestätigung","Update needs approval"],
  installing:["Update wird vorbereitet","Preparing update"],
  declined:["Update abgelehnt","Update declined"],
  failed:["Update fehlgeschlagen","Update failed"],
} as const;
export type UpdateActivity = "none" | "available" | "waiting" | "approval" | "installing" | "declined" | "failed";
const updateNames:UpdateActivity[] = ["none","available","waiting","approval","installing","declined","failed"];
type ViewOptions = {watch?:boolean; paused?:boolean; errors?:boolean; offset?:number; query?:string; editing?:boolean; help?:boolean};
const shortText=(text:string,size:number,ascii:boolean)=>text.length<=size ? text : text.slice(0,Math.max(0,size-1))+(ascii?"~":"…");
const safeName=(s:string)=>Object.hasOwn(events,s) || s==="device_recovery" || s==="team_file" || knownToolName(s);
const viewRows=(columns:number,rows:number,details:boolean)=>columns<39 || rows<14 ?
  Math.min(3,Math.max(1,rows-4)) : details && rows>=31 ? 8 : rows>=27 ? 5 : 3;

export function liveSupported(env:NodeJS.ProcessEnv):boolean {
  return !(env.CI || env.OPS_PLAIN === "1" || "NO_COLOR" in env || env.FORCE_COLOR === "0" ||
    /^(?:dumb|linux)$/i.test(env.TERM || "") || (!env.TERM && !knownUnicodeTerminal(env) && process.platform !== "win32"));
}

export class LiveHistory {
  private entries: Entry[];
  private count = 0;
  private active = 0;
  private ok = 0;
  private denied = 0;
  private failed = 0;
  private partial = 0;
  private visible = 5;
  private connected = true;
  private sessionStart:number;
  private totals = {calls:0, ok:0, denied:0, failed:0, partial:0, stopped:0, busy:0};
  private reconnects = 0;
  private rtt?:number;
  private updating:UpdateActivity = "none";
  private approvals = 0;
  private queue = 0;
  private inFlight = new Set<Entry>();
  private listeners = new Set<()=>void>();

  constructor(private lang: CliLang, reconnected = false, private started = Date.now()) {
    this.sessionStart = started;
    this.entries = [{at:started, label: reconnected ? "reconnected" : "gateway", state:"ready"}];
  }

  subscribe(change:()=>void) {
    this.listeners.add(change);
    return () => { this.listeners.delete(change); };
  }
  private changed() { for (const notify of this.listeners) notify(); }

  latency(ms:number) {
    if (!this.connected || !Number.isFinite(ms) || ms<0 || ms>60_000) return;
    const value=Math.round(ms);
    if (this.rtt!==value) { this.rtt=value; this.changed(); }
  }
  permission(mode:PermissionMode,at=Date.now()) {
    if (!PERMISSION_MODES.includes(mode)) return;
    this.append({at,label:"access-"+mode,state:"ok"});
    this.changed();
  }
  setUpdate(state:UpdateActivity,at=Date.now()) {
    if (!updateNames.includes(state) || this.updating===state) return;
    this.updating=state;
    if (state!=="none") this.append({at,label:state,state: state==="declined"?"denied":state==="failed"?"failed":
      state==="waiting"?"queued":state==="installing"?"running":"pending"});
    this.changed();
  }
  summary(now=Date.now()) {
    const de=this.lang==="de", t=this.totals;
    return [
      (de?"Sitzung":"Session")+" · "+elapsed(now-this.sessionStart)+" · "+this.reconnects+(de?" × neu verbunden":" reconnects"),
      t.calls+(de?" Aufrufe":" calls")+" · "+t.ok+" OK · "+t.denied+(de?" abgelehnt":" denied")+" · "+t.failed+(de?" Fehler":" failed"),
      [t.partial && t.partial+(de?" teilweise":" partial"),t.stopped && t.stopped+(de?" gestoppt":" stopped"),
       t.busy && t.busy+(de?" belegt":" busy"),this.active && this.active+(de?" offen":" pending")].filter(Boolean).join(" · ")
    ].filter(Boolean).join("\n");
  }
  offline(now=Date.now(),initial=false) {
    if (!this.connected) return;
    this.connected = false;
    this.rtt=undefined;
    this.updating="none";
    if (!initial) this.append({at:now,label:"offline",state:"stopped"});
    this.started = now;
    this.changed();
  }
  online(reconnected:boolean, now=Date.now()) {
    this.connected = true;
    this.started = now;
    this.ok = this.denied = this.failed = this.partial = this.count = 0;
    if (reconnected) this.reconnects++;
    else { this.entries=[]; this.sessionStart=now; }
    // Running children survive gateway reconnects and keep their original start time.
    for (const item of this.inFlight) {
      item.sequence = ++this.count;
      if (!this.entries.includes(item)) this.append(item);
    }
    this.append({at:now,label:reconnected ? "reconnected" : "gateway",state:"ready"});
    this.changed();
  }
  approval(start:boolean) {
    this.approvals = Math.max(0,this.approvals+(start ? 1 : -1));
    this.changed();
  }
  get busy() { return this.active > 0; }
  private matching(options:ViewOptions) {
    const query=options.query ?? "";
    if (!options.errors && !query) return this.entries;
    return this.entries.filter(e=>(!options.errors || problems.has(e.state)) &&
      (!query || ((knownToolName(e.label) || e.label==="team_file" || e.label==="device_recovery") && e.label.includes(query))));
  }
  matches(options:ViewOptions) { return this.matching(options).length; }

  private recent(limit:number,options:ViewOptions={}) {
    if (options.paused || options.errors || options.query || options.offset) {
      const rows=this.matching(options);
      const end=Math.max(0,rows.length-(options.offset??0));
      return rows.slice(Math.max(0,end-limit),end);
    }
    const running:Entry[] = [];
    for (const item of this.inFlight) {
      // Reserve the last row for the newest event. With one row, slice(0)
      // would otherwise put the entire remaining history on screen.
      if (running.length >= limit-1) break;
      if (item.background) running.push(item);
    }
    const rest = this.entries.filter(item=>!running.includes(item));
    return [...running, ...rest.slice(running.length-limit)];
  }

  // The local viewer receives this fixed vocabulary only, never the request or its result.
  snapshot() {
    // Return copies, so a paused view never shares a mutable entry with the agent.
    const entries = this.entries.map(e=>({...e}));
    return {started:this.started, connected:this.connected, approval:!!this.approvals,
      count:this.count, active:this.active, queue:this.queue, ok:this.ok, failed:this.failed,
      denied:this.denied, partial:this.partial, entries, sessionStart:this.sessionStart,
      totals:{...this.totals}, reconnects:this.reconnects, rtt:this.rtt, updating:this.updating};
  }

  restore(value:unknown):boolean {
    if (!value || typeof value !== "object") return false;
    const data = value as ReturnType<LiveHistory["snapshot"]>;
    const natural = (n:unknown) => Number.isSafeInteger(n) && (n as number)>=0;
    if (typeof data.connected !== "boolean" || typeof data.approval !== "boolean" ||
        ![data.started,data.count,data.active,data.queue,data.ok,data.failed,data.denied,data.partial].every(natural) ||
        data.started > 8640000000000000 || data.queue > data.active || data.active > data.count ||
        !natural(data.reconnects) || !natural(data.sessionStart) || data.sessionStart>8640000000000000 ||
        !updateNames.includes(data.updating) || (data.rtt!==undefined && (!natural(data.rtt) || data.rtt>60000)) ||
        !data.totals || !Object.keys(this.totals).every(k=>natural(data.totals[k])) ||
        !Array.isArray(data.entries) || data.entries.length > historyLimit) return false;
    const entries:Entry[] = [];
    for (const e of data.entries) {
      if (!e || typeof e.label !== "string" || !safeName(e.label) || typeof e.state !== "string" || !Object.hasOwn(states,e.state) ||
          !natural(e.at) || e.at>8640000000000000 || ![e.ms,e.repeats,e.sequence].every(n=>n===undefined || natural(n))) return false;
      entries.push({at:e.at,label:e.label,state:e.state,ms:e.ms,sequence:e.sequence,repeats:e.repeats,
        background:e.background === true ? true : undefined});
    }
    this.started=data.started; this.connected=data.connected; this.approvals=Number(data.approval);
    this.count=data.count; this.active=data.active; this.ok=data.ok; this.queue=data.queue;
    this.failed=data.failed; this.denied=data.denied; this.partial=data.partial;
    this.reconnects=data.reconnects; this.rtt=data.rtt; this.updating=data.updating;
    this.sessionStart=data.sessionStart;
    for (const k of Object.keys(this.totals)) this.totals[k]=data.totals[k];
    this.entries=entries;
    this.inFlight=new Set(entries.filter(e=>e.state==="active" || e.state==="queued"));
    this.changed();
    return true;
  }

  begin(tool: string, at = Date.now()) {
    const label = tool === "device_recovery" || tool === "team_file" || knownToolName(tool)
      ? tool : "request";
    const entry: Entry = {at,label,state:"active",sequence:++this.count};
    this.active++;
    this.totals.calls++;
    this.inFlight.add(entry);
    this.append(entry);
    this.changed();
    const finish = (state: State, end = Date.now()) => {
      if (state === "active" || state === "queued" || !this.inFlight.delete(entry)) return;
      this.active--;
      if (!this.active && this.updating==="waiting") this.setUpdate("available",end);
      if (entry.state === "queued") this.queue--;
      if (state === "ok") { this.ok++; this.totals.ok++; }
      if (state === "denied") { this.denied++; this.totals.denied++; }
      if (state === "partial") { this.partial++; this.totals.partial++; }
      if (state === "failed" || state === "timeout") { this.failed++; this.totals.failed++; }
      if (state === "stopped") this.totals.stopped++;
      if (state === "busy") this.totals.busy++;
      entry.state = state;
      entry.ms = Math.max(0,end-entry.at);
      // Collapse adjacent successful polls, keeping the newest timestamp.
      // Never collapse a failure, a permission decision or a state change.
      const previous = this.entries.at(-2);
      if (this.entries.at(-1) === entry && previous?.label === label && previous.state === state &&
          polls.has(label) && (state === "ok" || state === "running") && at>=previous.at && at-previous.at<=5000) {
        entry.repeats = (previous.repeats ?? 1) + 1;
        this.entries.splice(-2,1);
      }
      // A long call can finish after the visible rows have rolled over.
      // Move it to the end once, even when the detail buffer still holds it.
      const index = this.entries.indexOf(entry);
      if (index < 0 || index < this.entries.length-this.visible || entry.background) {
        if (index >= 0) this.entries.splice(index,1);
        this.append(entry);
      }
      this.changed();
    };
    return Object.assign(finish, {
      queued: () => {
        if (entry.state !== "active") return;
        entry.state = "queued"; this.queue++; this.changed();
      },
      started: () => {
        if (entry.state !== "queued") return;
        entry.state = "active"; this.queue--; this.changed();
      },
      background: (start:number) => {
        if (entry.state !== "active") return;
        if (Number.isFinite(start)) entry.at = start;
        entry.background = true;
        this.changed();
      },
    });
  }

  private append(entry: Entry) {
    this.entries.push(entry);
    if (this.entries.length > historyLimit) {
      // Keep running children in the snapshot, even through a burst of reads.
      // Reserve at least one slot for the latest activity.
      const i=this.entries.findIndex(e=>!e.background || e.state!=="active");
      this.entries.splice(i<0 || i===historyLimit ? 0 : i,1);
    }
  }

  frame(columns: number, rows: number, env: NodeJS.ProcessEnv, now = Date.now(), mode?: LiveMode, options:ViewOptions={}): string {
    // Leave the final terminal cell unused to avoid automatic line wrapping.
    const details = (mode ?? env.OPS_LIVE) === "details";
    const width = Math.min(columns-1, details ? 94 : 76);
    if (!(width >= 19 && rows >= 5)) return "";
    const de = this.lang === "de";
    const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
    const ascii = env.OPS_LIVE === "ascii" || (locale ? !/utf-?8/i.test(locale) : !knownUnicodeTerminal(env));
    const tiny = width<38 || rows<14;
    const opts=options;
    const clean = (s:string)=>ascii ? s.replaceAll("·","/").replaceAll("↑","Up").replaceAll("↓","Dn").replaceAll("Ü","Ue").replaceAll("ä","ae")
      .replaceAll("ö","oe").replaceAll("ü","ue").replaceAll("ß","ss").replace(/[^ -~]/g,"?") : s;
    const fit = (s:string,n=width)=>shortText(clean(s),n,ascii).padEnd(n);
    const [tl,tr,bl,br,h,v] = ascii ? "++++-|" : "╭╮╰╯─│";
    const light = terminalTheme(env) === "light";
    // Conhost can report 24-bit colour even without TERM or COLORTERM.
    // Match the logo's capability check while keeping ASCII borders independent.
    const rgb = trueColor(env) || (classicConsole({env}) && consoleRGB(env));
    const tone = (hex:string, index:number, basic:number) => rgb
      ? "38;2;" + hex.match(/../g)!.map(byte=>parseInt(byte,16)).join(";")
      : /256color/i.test(env.TERM || "") ? "38;5;" + index : String(basic);
    const edge = light ? tone("705f85",60,35) : tone("a094b7",146,35);
    const accent = light ? tone("7231b4",91,35) : tone("c18dff",141,95);
    const good = light ? tone("007354",29,32) : tone("6de4ba",121,92);
    const bad = light ? tone("af2047",125,31) : tone("ff8996",210,91);
    const warn = light ? tone("8c5000",130,33) : tone("ffca7a",222,93);
    const paint = (s:string,c:string) => "\x1b[" + c + "m" + s + "\x1b[0m";
    const title = de ? "Live-Protokoll" : "Live activity";
    const time = elapsed(now-this.started);
    const gap = ascii ? " / " : " · ";
    const active = Math.max(0,this.active-this.queue);
    const running = active + (de ? " aktiv" : " active");
    const waiting = this.queue + (de ? this.queue===1 ? " wartet" : " warten" : " queued");
    const approval = de ? "Warte auf Freigabe" : "Waiting for approval";
    let status = this.approvals ? approval : active || this.queue ? running : de ? "Bereit" : "Ready";
    if (this.queue && status.length + gap.length + waiting.length <= width-12) status += gap + waiting;
    else if (this.queue && !this.approvals) status = waiting;
    if (status.length > width-12) status = de ? "Wartet" : "Queued";
    if (!this.connected) status = "Offline";
    const available=tiny?width:width-4;
    const joinWhole=(parts:string[])=>parts.filter(Boolean).reduce((row,part)=>{
      const candidate=row?row+gap+part:part;
      return !row || clean(candidate).length<=available ? candidate : row;
    },"");
    const meta = joinWhole([
      this.updating!=="none" && this.updating!=="declined" && this.updating!=="failed" ? events[this.updating][de?0:1] : "",
      this.rtt!==undefined ? "Ping "+this.rtt+" ms" : "",
      this.reconnects ? this.reconnects+(de?"x neu verbunden":" reconnects") : ""
    ]);
    const query = (opts.query??"").replace(/[^a-z0-9_]/g,"").slice(0,32);
    const prefix=de?"Suche /":"Search /";
    const hints = opts.editing ? prefix+query.slice(-(available-prefix.length-1))+"_" : joinWhole([
      opts.paused ? (de?"Pause":"Paused") : "",
      opts.offset ? "-"+opts.offset : "",
      opts.errors ? (de?"Nur Probleme":"Problems only") : "",
      query ? "/"+query : "",
      de ? "H Hilfe" : "H Help",
      de ? "Q Schliessen" : "Q Close",
      de ? "/ Suche" : "/ Search",
      de ? "D Ansicht" : "D View"
    ]);
    const nonzero = [this.failed ? this.failed+(de?" Fehler":" failed"):"",
      this.denied ? this.denied+(de?" abg.":" denied"):"",this.partial ? this.partial+(de?" teilw.":" partial"):""].filter(Boolean);
    const compactProblems = [this.failed ? this.failed+"!":"",this.denied ? this.denied+(de?" abg":" den"):"",
      this.partial ? this.partial+(de?" tlw":" part"):""].filter(Boolean).join(" ");
    const total = this.count + (de ? this.count===1 ? " Aufruf" : " Aufrufe" : this.count===1 ? " call" : " calls");
    this.visible=viewRows(columns,rows,details);
    const entries=this.recent(this.visible,opts);
    const nameOf = (e:Entry):string=>Object.hasOwn(events,e.label) ? events[e.label][de?0:1] : e.label;
    const empty=de?"Keine Treffer":"No matches";
    if (opts.help) {
      const lines=rows<=9 || width<35 ? (de ?
        ["Leertaste Pause","F Fehler  D Details","/ Suche  ↑↓ Verlauf","Esc Live  Q Ende"] :
        ["Space Pause","F Issues  D Details","/ Search  ↑↓ Scroll","Esc Live  Q Quit"]) :
        [de?"Hilfe · Q schliesst":"Help · Q closes",...watchHints(this.lang)];
      return lines.slice(0,rows-1).map((s,i)=>paint(fit(s),i?edge:accent)).join("\n");
    }
    if (tiny) {
      const lines=[paint(fit(status+(status.length+gap.length+time.length<=width?gap+time:"")),this.connected?accent:warn)];
      for (const e of entries) {
        const outcome = states[e.state][de?0:1];
        lines.push(fit(nameOf(e),width-1-outcome.length)+" "+paint(outcome,problems.has(e.state)?warn:accent));
      }
      if (!entries.length) lines.push(fit(empty));
      if (meta && lines.length+3<rows) lines.push(paint(fit(meta),edge));
      const brief=[nonzero.join("  "),compactProblems].find(x=>x.length<=width) || compactProblems || total;
      lines.push(paint(fit(brief),nonzero.length?warn:good));
      if (opts.watch) lines.push(paint(fit(hints),edge));
      return lines.join("\n");
    }
    const right = status.length+gap.length+time.length <= width-title.length-9 ? status+gap+time : status;
    const left = right.length+title.length <= width-9 ? title : "0ps";
    const lines = [paint(tl+h+" ",edge) + paint(left,"1;"+accent) +
      paint(" "+h.repeat(width-left.length-right.length-8)+" ",edge) +
      paint(right,!this.connected || this.approvals ? warn : this.active ? accent : good) + paint(" "+h+tr,edge)];
    const border = paint(v,edge);
    const info=(s:string)=>border+" "+paint(fit(s,width-4),edge)+" "+border;
    if (meta) lines.push(info(meta));
    if (!entries.length) lines.push(info(empty));
    for (const entry of entries) {
      const name = clean(entry.label===this.updating && meta.includes(nameOf(entry)) ? "Update" : nameOf(entry));
      const time = clock(entry.at);
      const status = states[entry.state][de ? 0 : 1];
      const color = entry.state === "ok" || entry.state === "ready" ? good :
        entry.state === "failed" || entry.state === "timeout" ? bad :
        entry.state === "active" || entry.state === "running" ? accent : warn;
      const elapsed = width >= 54 ? duration(entry.state === "active" ? Math.max(0,now-entry.at) : entry.ms).padStart(8) + "  " : "";
      const number = details && width >= 73 ? (entry.sequence ? "#"+(entry.sequence>99999 ? "9999+" : entry.sequence) : "").padEnd(6)+" " : "";
      const kind = details && width >= 64 ? category(entry.label,de).padEnd(9)+"  " : "";
      const room = width - 4 - time.length - 4 - 9 - elapsed.length - number.length - kind.length;
      const repeat = entry.repeats ? " x" + (entry.repeats > 99999 ? "99999+" : entry.repeats) : "";
      const space = room - repeat.length;
      const label = name.length > space ? name.slice(0,space-1) + (ascii ? "~" : "…") : name;
      lines.push(border+" "+paint(number+time+"  "+kind,edge)+(label+repeat).padEnd(room)+"  "+elapsed+paint(status.padEnd(9),color)+" "+border);
    }
    if (opts.watch) lines.push(info(hints));
    const summary = [total, this.ok+" OK", this.denied+(de?" abgelehnt":" denied")];
    if (this.failed) summary.push(this.failed+(de?" Fehler":" failed"));
    if (this.partial) summary.push(this.partial+(de?" teilweise":" partial"));
    const short = [this.count+(de?" ges.":" total"),this.ok+" OK",this.denied+(de?" abg.":" denied")];
    if (this.failed) short.push(this.failed+(de?" Fehl.":" err."));
    if (this.partial) short.push(this.partial+(de?" teilw.":" part."));
    const footer = [summary.join(gap),short.join("  "),...(nonzero.length ? [nonzero.join("  "),compactProblems] : [total])].find(s=>s.length <= width-7) ?? shortText(nonzero.join(" "),width-7,ascii);
    lines.push(paint(bl+h+" "+footer+" "+h.repeat(width-footer.length-5)+br,edge));
    return lines.join("\n");
  }
}

// A viewer freezes a copy, never the agent. All keyboard state is local.
// Scrolling anchors a snapshot so newly arriving rows cannot shift the selection.
export class WatchView {
  private options:ViewOptions={watch:true};
  private frozen?:{history:LiveHistory; now:number};
  private height=5;
  constructor(private lang:CliLang,private mode:LiveMode="compact") {}
  private pause(history:LiveHistory,now:number) {
    if (this.frozen) return;
    const copy=new LiveHistory(this.lang);
    if (copy.restore(history.snapshot())) {
      this.frozen={history:copy,now};
      this.options.paused=true;
    }
  }
  get paused() { return !!this.frozen; }
  action(key:WatchAction,history:LiveHistory,now=Date.now()) {
    const opts=this.options;
    if (key.type!=="help") opts.help=false;
    switch (key.type) {
      case "help": opts.help=!opts.help; break;
      case "live": case "escape": this.options={watch:true}; this.frozen=undefined; break;
      case "pause":
        if (this.frozen) { this.frozen=undefined; opts.paused=false; opts.offset=0; }
        else this.pause(history,now);
        break;
      case "filter": opts.errors=!opts.errors; opts.offset=0; break;
      case "details": this.mode=this.mode==="details"?"compact":"details"; break;
      case "older":
        this.pause(history,now);
        opts.offset=Math.max(0,Math.min((opts.offset??0)+1,(this.frozen?.history??history).matches(opts)-this.height));
        break;
      case "newer": opts.offset=Math.max(0,(opts.offset??0)-1); break;
      case "search": opts.editing=true; opts.query=""; opts.offset=0; break;
      case "char":
        if (opts.editing && /^[a-z0-9_]$/i.test(key.value))
          opts.query=((opts.query??"")+key.value.toLowerCase()).slice(0,32);
        break;
      case "backspace": opts.query=opts.query?.slice(0,-1); break;
      case "submit": opts.editing=false; break;
    }
  }
  frame(history:LiveHistory,columns:number,rows:number,env:NodeJS.ProcessEnv,now=Date.now()) {
    const source=this.frozen?.history??history;
    this.height=viewRows(columns,rows,this.mode==="details");
    const opts=this.options;
    opts.offset=Math.max(0,Math.min(opts.offset??0,source.matches(opts)-this.height));
    return source.frame(columns,rows,env,this.frozen?.now??now,this.mode,opts);
  }
}

// Leave the cursor immediately below the frame. Use a single write even
// when several non-adjacent rows changed. A resize invalidates old positions.
export function redraw(previous:string[],next:string[]):string {
  if (!previous.length) return next.length ? "\n"+next.join("\r\n")+"\r\n" : "";
  let out="",cursor=previous.length;
  function move(row:number) {
    const distance=row-cursor;
    out+="\r"+(distance ? "\x1b["+Math.abs(distance)+(distance<0?"A":"B") : "");
    cursor=row;
  }
  for (let i=0;i<Math.max(previous.length,next.length);i++) {
    if (previous[i]===next[i]) continue;
    move(i);
    out+=(next[i]??"")+"\x1b[K";
    // Below the previous bottom there may be no physical line yet.
    if (i>=previous.length && i<next.length) { out+="\r\n"; cursor++; }
  }
  if (out && cursor!==next.length) move(next.length);
  return out;
}

type Output = Pick<NodeJS.WriteStream, "isTTY" | "columns" | "rows" | "writableNeedDrain"> & {
  write(text: string): boolean;
  on(event: "resize", fn: () => void): void;
  off(event: "resize", fn: () => void): void;
};

// Keep one frame below the ordinary CLI output. No raw input, alternate
// screen, cursor hiding, terminal queries or network requests.
export class LiveLog {
  private history?: LiveHistory;
  private unsubscribe?: ()=>void;
  private timer?: ReturnType<typeof setTimeout>;
  private tick?: ReturnType<typeof setTimeout>;
  private notices: string[] = [];
  private previous:string[]=[];
  private get height() { return this.previous.length; }
  private paused = 0;
  private closed = false;
  private columns = 0;

  constructor(private lang: CliLang, private interactive: boolean,
    private out: Output = process.stderr, private env = process.env, private mode?: LiveMode, private shared?: LiveHistory, private controls?:WatchView) {}

  open(reconnected: boolean) {
    const {env,out} = this;
    if (this.closed || this.history || !this.interactive || !out.isTTY || !liveSupported(env) ||
        this.mode === "off" || (!this.mode && ["0","off"].includes(env.OPS_LIVE))) return;
    this.history = this.shared ?? new LiveHistory(this.lang,reconnected);
    this.unsubscribe = this.history.subscribe(()=>{ if (!this.controls?.paused) this.schedule(); });
    out.on("resize",this.resize);
    this.draw();
  }

  get enabled() { return !!this.history; }
  key(key:WatchAction) {
    if (!this.controls || !this.history) return;
    this.controls.action(key,this.history);
    clearTimeout(this.timer);
    this.timer=undefined;
    this.schedule(12);
  }
  begin(tool: string) {
    if (!this.closed) return (this.history ?? this.shared)?.begin(tool);
  }

  // Readline and existing non-log messages own the cursor while active.
  // A parallel completion can still update the history without printing.
  pause() {
    this.paused++;
    clearTimeout(this.timer);
    clearTimeout(this.tick);
    this.timer = undefined;
    if (this.height && this.columns === this.out.columns) {
      try { this.out.write("\x1b[1A\r\x1b[2K".repeat(this.height)); }
      catch { this.close(); }
    }
    this.previous = [];
    return () => {
      if (--this.paused === 0) {
        for (const message of this.notices.splice(0)) this.print(message);
        this.schedule();
      }
    };
  }

  async during<T>(job: () => Promise<T>, approval = false) {
    const resume = this.pause();
    if (approval) this.shared?.approval(true);
    try {
      if (approval && this.history && this.out.rows >= 5 && this.out.columns >= 20) {
        this.print("\x1b[1;33m"+(this.lang === "de" ? "Warte auf Freigabe" : "Waiting for approval")+"\x1b[0m");
      }
      return await job();
    } finally { if (approval) this.shared?.approval(false); resume(); }
  }

  private print(message: string) {
    try { this.out.write(message+"\n"); } catch { this.close(); }
  }

  notice(message: string) {
    if (this.closed) return;
    if (this.paused) {
      if (!this.notices.includes(message)) this.notices.push(message);
      if (this.notices.length > 8) this.notices.shift();
      return;
    }
    const resume = this.pause();
    try { this.print(message); } finally { resume(); }
  }

  private resize = () => {
    // Terminal reflow invalidates relative cursor positions. Never move
    // backwards across a resize into prior output or a permission prompt.
    if (this.out.rows <= this.height) this.previous = [];
    clearTimeout(this.tick);
    clearTimeout(this.timer);
    this.timer = undefined;
    this.schedule(160);
  };

  private schedule(delay = 100) {
    if (!this.history || this.paused || this.timer) return;
    this.timer = setTimeout(this.draw,delay);
    this.timer.unref();
  }

  private draw = (clockOnly = false) => {
    if (clockOnly && this.timer) return;
    this.timer = undefined;
    if (!this.history || this.paused) return;
    clearTimeout(this.tick);
    try {
      const {out,history} = this;
      if (out.writableNeedDrain) { this.schedule(200); return; }
      if (out.columns < this.columns || out.rows<=this.height) this.previous = [];
      this.columns = out.columns;
      const frame = this.controls ? this.controls.frame(history,out.columns,out.rows,this.env) :
        history.frame(out.columns,out.rows,this.env,Date.now(),this.mode);
      const lines = frame ? frame.split("\n") : [];
      const delta = redraw(this.previous,lines);
      if (delta) out.write(delta);
      this.previous=lines;
      if (!frame || this.controls?.paused) return;
      this.tick = setTimeout(()=>this.draw(true),1000);
      this.tick.unref();
    } catch { this.close(); }
  };

  close() {
    this.closed = true;
    this.unsubscribe?.();
    if (this.history) this.out.off("resize",this.resize);
    this.history = undefined;
    this.previous = [];
    clearTimeout(this.timer);
    clearTimeout(this.tick);
    this.notices.length = 0;
    this.timer = undefined;
  }
}
