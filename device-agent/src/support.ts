import { createInterface } from "node:readline/promises";
import { arch, cpus, freemem, homedir, loadavg, networkInterfaces, platform, release, totalmem, uptime } from "node:os";
import { statfs } from "node:fs/promises";
import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { CliError, DEFAULT_GATEWAY, type CliLang, type CliOptions } from "./cli.js";
import { displayCode, errorBlock, flowHeading, statusLine, warnText, wrapText } from "./format.js";
import { runTeamFile } from "./team-io.js";
import { validAreaPath } from "./support-explorer.js";
import { openGuestPanel, type Decision, type GuestPanel } from "./support-browser.js";
import { wsConnect } from "./ws.js";

// Dedicated guest transport. No account, device token, registry grant, history,
// saved preferences or automatic reconnect can enter this path.
interface GuestIO {
  panel?: GuestPanel;
  signal: AbortSignal;
  print(text: string): void;
  // Browser-first CLI never accepts a blind "yes" in the background terminal.
  ask?(question: string, signal: AbortSignal): Promise<string>;
}
type Message = Record<string, unknown>;
type Connection = Awaited<ReturnType<typeof wsConnect>>;
const purposes = ["setup","slow","internet"] as const;
export type DiagnosePurpose = typeof purposes[number];
export type SupportAccessMode="verify"|"bypass";
export type SupportPermission="read"|"write";
export interface SupportAreaRoot { id:string; label:string; path:string }
export interface SupportSettings {
  durationMinutes:number; accessMode:SupportAccessMode; permission:SupportPermission;
  areas:SupportAreaRoot[];
}
export const SUPPORT_DURATIONS=[0,15,30,60,120];
// No end time requires individual approvals and a continuously live socket.
const LEASE_MS=5*60_000;
const RENEW_MS=60_000;
function supportDuration(minutes:number,lang:CliLang) {
  return minutes===0 ? (lang==="de"?"Bis ich die Sitzung beende":"Until I end the session")
    : minutes+(lang==="de"?" Minuten":" minutes");
}
export function validSupportSettings(settings:SupportSettings,kind:"guest"|"diagnose",purpose?:DiagnosePurpose):boolean {
  return supportSettingsError(settings,kind,purpose,"de")===null;
}
// Specific reason instead of one collective message, so the local page can
// say exactly what to change. Nested areas are not an error: they are
// deduplicated by normalizeSupportAreas before this check matters.
export function supportSettingsError(settings:SupportSettings,kind:"guest"|"diagnose",
    purpose:DiagnosePurpose|undefined,lang:CliLang):string|null {
  const tr=(en:string,de:string)=>lang==="de"?de:en;
  if(!SUPPORT_DURATIONS.includes(settings.durationMinutes))
    return tr("Choose a duration or end the session manually.","Wähle eine Laufzeit oder beende die Sitzung manuell.");
  if(settings.accessMode!=="verify"&&settings.accessMode!=="bypass")
    return tr("Access must be verify or bypass.","Zugriff muss Verifizieren oder System-Bypass sein.");
  if(settings.accessMode==="bypass"&&(settings.durationMinutes===0||settings.durationMinutes>60))
    return tr("System bypass is limited to 60 minutes. Choose 60 minutes or verify everything.",
      "System-Bypass geht maximal 60 Minuten. Wähle 60 Minuten oder Alles einzeln verifizieren.");
  if(settings.permission!=="read"&&settings.permission!=="write")
    return tr("Permission must be read or write.","Berechtigung muss Nur Lesen oder Lesen und Schreiben sein.");
  if(settings.areas.length>8)
    return tr("At most 8 areas.","Maximal 8 Bereiche.");
  if(new Set(settings.areas.map(a=>a.id)).size!==settings.areas.length)
    return tr("Each area can be chosen only once.","Jeder Bereich kann nur einmal gewählt werden.");
  if(kind==="guest"&&settings.areas.length===0)
    return tr("Choose at least one area for the project guest.","Wähle mindestens einen Bereich für den Projekt-Gast.");
  if(kind==="diagnose"&&purpose!=="setup"&&settings.areas.length>0)
    return tr("File areas are only available for diagnosis purpose setup. Choose setup or remove the areas.",
      "Dateibereiche gehen nur beim Diagnose-Zweck 0ps einrichten. Wähle diesen Zweck oder entferne die Bereiche.");
  if(settings.permission==="write"&&settings.areas.length===0)
    return tr("Write permission needs at least one chosen area.",
      "Lesen und Schreiben braucht mindestens einen gewählten Bereich.");
  return null;
}
// A chosen subfolder of a chosen area is already included. Keep only the
// outermost areas (and the first of equal paths) so addressing stays
// unambiguous: project/bilder/datei.txt instead of a second root.
export function normalizeSupportAreas(areas:SupportAreaRoot[]):SupportAreaRoot[] {
  const contains=(outer:string,inner:string)=>{
    const rel=relative(outer,inner);
    return rel!==""&&rel!==".."&&!rel.startsWith(".."+sep)&&!isAbsolute(rel);
  };
  // Outermost first, named areas before own folders on equal paths, so
  // addressing stays project/... instead of a duplicate custom root.
  const ranked=areas.map((area,index)=>({area,index}))
    .sort((a,b)=>a.area.path.length-b.area.path.length ||
      Number(a.area.id.startsWith("custom-"))-Number(b.area.id.startsWith("custom-")) ||
      a.index-b.index);
  const kept:SupportAreaRoot[]=[];
  for(const {area} of ranked){
    if(kept.some(other=>other.id===area.id||other.path===area.path||
        contains(other.path,area.path)))continue;
    kept.push(area);
  }
  return areas.filter(area=>kept.includes(area));
}
export const DIAGNOSE_TOOLS:Record<DiagnosePurpose,string[]>={setup:["health_check","get_capabilities","get_environment","get_permissions"],slow:["health_check","get_environment","get_system_resources","list_processes"],internet:["health_check","get_environment","get_capabilities"]};
const oneTimeCode = /^[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){2}$/;
const helperEmail = /^[^\s@\p{Cc}\p{Cf}\p{Cs}<>]+@[a-z0-9.-]+$/u;
const allowed = new Set(["list_directory", "read_file", "get_file_info"]);
const writeOps = new Set(["write_file", "edit_file", "create_directory"]);
export const SUPPORT_WRITE_BYTES = 32 * 1024;
const approved = (value: string) => /^(ja|yes)$/i.test(value.trim());
const time = (ms: number) => new Date(ms).toTimeString().slice(0, 8);
const interrupted = (lang: CliLang) => lang === "de"
  ? "Support lokal abgebrochen." : "Support cancelled on this device.";

export async function validSupportFolder(folder: string): Promise<boolean> {
  return validAreaPath(folder,false);
}
export async function validSupportArea(folder:string,known=false):Promise<boolean> {
  return validAreaPath(folder,known);
}
export function areasOverlap(areas:SupportAreaRoot[]):boolean {
  return areas.some((a,i)=>areas.some((b,j)=>i!==j &&
    (a.path===b.path || relative(a.path,b.path).split(sep)[0]!==".." && relative(a.path,b.path)!=="")));
}

// Only reconstruct a bounded file request. The guest supplies its own actor,
// folder, role, policy and expiry, even if other fields arrive on the wire.
// Write ops exist only when the requester chose read+write before the code.
function fileInput(msg: Message, permission: SupportPermission) {
  if (typeof msg.op !== "string" || !(allowed.has(msg.op) ||
      (permission==="write"&&writeOps.has(msg.op))) ||
      !msg.input || typeof msg.input !== "object" || Array.isArray(msg.input)) return;
  const raw = msg.input as Message;
  const path = raw.path;
  if (typeof path !== "string" || /[\p{Cs}]/u.test(path)) return;
  if (allowed.has(msg.op)) {
    const {offset = 0, limit = 100} = raw;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > 10_000_000 ||
        typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return;
    return { op: msg.op, input: {path, offset, limit} as Record<string,unknown> };
  }
  if (path === ".") return;
  const input: Record<string,unknown> = {path};
  if (msg.op === "create_directory") return {op:msg.op,input};
  const sha = raw.expectedSha256;
  if (sha !== undefined && (typeof sha !== "string" || !/^[a-f0-9]{64}$/.test(sha))) return;
  if (sha !== undefined) input.expectedSha256 = sha;
  const bytes=(value:unknown)=>typeof value==="string"&&!value.includes("\0")
    ? Buffer.byteLength(value) : -1;
  if (msg.op === "write_file") {
    if (bytes(raw.content) < 0 || bytes(raw.content) > SUPPORT_WRITE_BYTES) return;
    for (const flag of ["append","overwrite"] as const) {
      if (raw[flag] !== undefined && typeof raw[flag] !== "boolean") return;
      if (raw[flag] === true) input[flag] = true;
    }
    if (input.append && input.overwrite) return;
    if (raw.encoding !== undefined && raw.encoding !== "utf8") return;
    input.content = raw.content;
    return {op:msg.op,input};
  }
  if (!raw.oldText || bytes(raw.oldText) < 0 || bytes(raw.oldText) > SUPPORT_WRITE_BYTES ||
      bytes(raw.newText) < 0 || bytes(raw.newText) > SUPPORT_WRITE_BYTES) return;
  if (raw.replaceAll !== undefined && typeof raw.replaceAll !== "boolean") return;
  if (raw.replaceAll === true) input.replaceAll = true;
  input.oldText = raw.oldText; input.newText = raw.newText;
  return {op:msg.op,input};
}


async function diagnose(op:string,input:Record<string,unknown>,purpose:DiagnosePurpose,settings:SupportSettings) {
  const nets=Object.values(networkInterfaces()).flat().filter(Boolean).map(n=>({family:n!.family,internal:n!.internal}));
  if(op==="health_check")return{ok:true,agent:"0ps",purpose,networkInterfaces:nets.length,externalInterfaces:nets.filter(n=>!n.internal).length,uptimeSeconds:Math.round(uptime())};
  if(op==="get_capabilities")return{purpose,level:"diagnose",tools:DIAGNOSE_TOOLS[purpose],
    permission:settings.permission,readOnly:settings.permission!=="write",shell:false,
    files:settings.areas.length>0};
  if(op==="get_environment")return{os:platform(),release:release(),arch:arch(),node:process.versions.node,network:nets};
  if(op==="get_permissions")return{purpose,level:"diagnose",tools:DIAGNOSE_TOOLS[purpose],
    permission:settings.permission,confirmEach:settings.accessMode!=="bypass",
    write:settings.permission==="write",delete:false,shell:false,secrets:false};
  if(op==="get_system_resources"){
    let disk={};try{const d=await statfs(homedir());disk={freeBytes:Number(d.bavail)*Number(d.bsize),totalBytes:Number(d.blocks)*Number(d.bsize)};}catch{}
    return{cpuCount:cpus().length,load:loadavg().map(n=>Math.round(n*100)/100),memoryTotal:totalmem(),memoryFree:freemem(),uptimeSeconds:Math.round(uptime()),disk};
  }
  if(op==="list_processes"){
    const limit=Math.min(50,Number(input.limit??20)),query=String(input.query??"").toLowerCase();
    const rows=await new Promise<string>(resolve=>{
      if(platform()==="win32")return resolve("");
      execFile("ps",["-axo","pid=,pcpu=,pmem=,comm="],{timeout:3000,maxBuffer:262144},(_e,out)=>resolve(out??""));
    });
    const processes=rows.split("\n").map(line=>line.trim().split(/\s+/)).filter(x=>x.length>=4)
      .map(x=>({pid:Number(x[0]),cpu:Number(x[1]),memory:Number(x[2]),name:x.slice(3).join(" ").split("/").pop()!.slice(0,80)}))
      .filter(x=>!query||x.name.toLowerCase().includes(query)).sort((a,b)=>b.cpu-a.cpu).slice(0,limit);
    return{processes,total:processes.length};
  }
  throw Object.assign(new Error("forbidden"),{code:"FORBIDDEN"});
}

export async function runSupportSession(
  folder: string | SupportAreaRoot[], lang: CliLang, io: GuestIO, connect: typeof wsConnect = wsConnect,
  purpose?: DiagnosePurpose, chosen?: SupportSettings,
): Promise<number> {
  const tr = (en: string, de: string) => lang === "de" ? de : en;
  const requested:SupportAreaRoot[]=Array.isArray(folder)?folder:
    folder?[{id:"project",label:tr("Project folder","Projektordner"),path:folder}]:[];
  const areas=normalizeSupportAreas(requested);
  const settings:SupportSettings={...(chosen??{
    durationMinutes:purpose?30:15,accessMode:"verify",permission:"read",areas}),
    permission:chosen?.permission??"read",areas};
  const settingsError=supportSettingsError(settings,purpose?"diagnose":"guest",purpose,lang);
  if (settingsError ||
      settings.areas.some(a=>!requested.some(b=>b.id===a.id&&b.path===a.path))) {
    throw new CliError(settingsError??tr("Invalid support settings.","Ungültige Support-Einstellungen."));
  }
  for (const area of areas) {
    const known=["documents","pictures","downloads","desktop"].includes(area.id);
    if (!await validSupportArea(area.path,known)) throw new CliError(tr(
      "Choose dedicated areas without hidden paths, links or secrets.",
      "Wähle eigene Bereiche ohne versteckte Pfade, Links oder Secrets."));
  }
  const browserOnly = !!io.panel && !io.ask;
  const bypass=settings.accessMode==="bypass";
  const untilEnd=settings.durationMinutes===0;
  const canWrite=settings.permission==="write";
  const settingsText=tr(
    `${supportDuration(settings.durationMinutes,lang)} · ${bypass?"system bypass for chosen areas/tools":"verify every request"} · ${canWrite?"read and write in chosen areas":"read only"} · areas: ${areas.map(a=>a.label).join(", ")||"none"}`,
    `${supportDuration(settings.durationMinutes,lang)} · ${bypass?"System-Bypass für gewählte Bereiche/Tools":"alles einzeln verifizieren"} · ${canWrite?"Lesen und Schreiben in gewählten Bereichen":"nur Lesen"} · Bereiche: ${areas.map(a=>a.label).join(", ")||"keine"}`);
  if (io.signal.aborted) return 130;

  let phase: "waiting" | "code" | "checking" | "accepted" | "active" | "ended" = "waiting";
  let helper = "", expires = 0, busy = false;
  let timer: ReturnType<typeof setTimeout>;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let awaitingRenewal=false;
  let socket: Connection | undefined;
  let currentPrompt: AbortController | undefined;
  const stop = new AbortController();
  let done: (code: number) => void;
  const ended = new Promise<number>(resolve => { done = resolve; });
  const finish = (code: number, message: string) => {
    if (phase === "ended") return;
    phase = "ended";
    clearTimeout(timer);
    clearInterval(heartbeat);
    currentPrompt?.abort();
    io.panel?.close();
    stop.abort();
    socket?.close();
    if (code === 1) {
      // A retry is a fresh, explicit choice. Never replay paths, write access,
      // bypass flags, helper details or an old code in a suggested command.
      const task = purposes.includes(purpose) ? "diagnose " + purpose : "support";
      const retry = "npx @0ps/mcp " + task + (browserOnly ? "" : " --no-browser");
      io.print(errorBlock(message, tr(
        "Review the settings again and create a new code.",
        "Prüfe die Einstellungen erneut und erzeuge einen neuen Code.") + "\n" + retry, lang));
    } else io.print("\n" + message);
    done(code);
  };
  const cancel = () => finish(130, interrupted(lang));
  const invalid = () => finish(1, tr("Unexpected reply. Support stopped.",
    "Unerwartete Antwort. Support gestoppt."));
  const timeout = () => {
    if (phase === "active" && untilEnd) return finish(1,tr("Connection expired. Support stopped.",
      "Verbindung abgelaufen. Support beendet."));
    if (phase === "active") return finish(0, tr("Support time is up. Session closed.",
      "Supportzeit abgelaufen. Sitzung beendet."));
    if (phase === "waiting" || phase === "accepted") return finish(1, tr(
      "The gateway did not respond in time. Support did not start.",
      "Das Gateway hat nicht rechtzeitig geantwortet. Support wurde nicht gestartet."));
    finish(1, tr("Code expired. No access granted.",
      "Code abgelaufen. Kein Zugriff freigegeben."));
  };
  const disconnected = () => {
    if (io.signal.aborted) return cancel();
    if (Date.now() >= expires) return timeout();
    finish(1, phase === "waiting" ? tr("Could not connect to support. Check your internet connection.",
      "Support nicht erreichbar. Prüfe deine Internetverbindung.") :
      tr("Connection lost. The session has ended.",
        "Verbindung unterbrochen. Die Sitzung ist beendet."));
  };
  const expireAt = (timestamp: number) => {
    clearTimeout(timer);
    expires = timestamp;
    timer = setTimeout(timeout, expires - Date.now());
  };
  const alive = () => !stop.signal.aborted && !io.signal.aborted && expires > Date.now();
  async function confirm(message: string, deadline: number, view: Decision): Promise<boolean> {
    if (!alive() || currentPrompt || Date.now() >= deadline) return false;
    const prompt = currentPrompt = new AbortController();
    const promptTimer = setTimeout(() => prompt.abort(), deadline - Date.now());
    try {
      // A single decision per request. The losing input is cancelled before
      // another prompt can start, including on expiry and disconnection.
      const seconds = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
      if (!io.ask) {
        if (!io.panel) return false;
        const answer = await io.panel.ask(view, prompt.signal);
        return approved(answer) && !prompt.signal.aborted && alive() && Date.now() < deadline;
      }
      const action = view.phase === "claim"
        ? tr("Type yes to allow this session with the settings above.",
          "Tippe ja, um die Sitzung mit diesen Einstellungen zu erlauben.")
        : writeOps.has(view.op) ? tr("Type yes to allow this one change.",
          "Tippe ja, um nur diese Änderung zu erlauben.")
        : tr("Type yes to share only this request.", "Tippe ja, um nur diese Anfrage zu teilen.");
      const terminal = io.ask(message + "\n" + action + tr(
        ` Press Enter or type no to decline. Decide within ${seconds} seconds. [yes/No]  `,
        ` Enter oder nein lehnt ab. Entscheide innerhalb von ${seconds} Sekunden. [ja/Nein]  `), prompt.signal);
      const answer = await (io.panel
        ? Promise.race([terminal,io.panel.ask(view,prompt.signal)]) : terminal);
      return approved(answer) && !prompt.signal.aborted && alive() && Date.now() < deadline;
    } catch { return false; }
    finally {
      clearTimeout(promptTimer);
      prompt.abort();
      currentPrompt = undefined;
      if (view.phase === "read" && alive()) io.panel?.show({phase:"active",helper,expires});
    }
  }

  async function request(msg: Message, deadline: number) {
    const requestId = msg.requestId;
    if (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId)) return invalid();
    const sendError = (code: string) => {
      if (!alive()) return;
      if (Date.now() >= deadline) code = "TIMEOUT";
      socket?.send({type:"result", requestId, error:{code}});
      if (code !== "FORBIDDEN" || !busy) {
        const note = code === "TIMEOUT" ? tr("Request expired. Nothing changed or shared.", "Frist abgelaufen. Nichts geändert oder geteilt.")
          : code === "PERMISSION_REQUIRED" ? tr("Request declined.", "Anfrage abgelehnt.")
          : tr("Request failed. Nothing changed or shared.", "Anfrage fehlgeschlagen. Nichts geändert oder geteilt.");
        io.panel?.show({phase:"active",helper,expires,note});
      }
      if (browserOnly) return;
      const report = (text: string) => io.print(
        code === "PERMISSION_REQUIRED" || code === "TIMEOUT"
          ? statusLine("warn", tr("Notice", "Hinweis"), text, {}, "")
          : statusLine("error", tr("Error", "Fehler"), text, {}, ""));
      if (code === "TIMEOUT") report(tr("Request expired. Check the result before requesting a retry.",
        "Anfrage abgelaufen. Prüfe das Ergebnis vor einem neuen Versuch."));
      else if (code === "PERMISSION_REQUIRED") report(tr("Request declined.", "Anfrage abgelehnt."));
      else if (code === "TOO_LARGE") report(tr("Too large. Ask for a smaller excerpt.",
        "Zu gross. Bitte einen kleineren Ausschnitt anfordern."));
      else if (code === "NOT_FOUND") report(tr("Path not found. Check the name in the shared folder.",
        "Pfad nicht gefunden. Prüfe den Namen im freigegebenen Ordner."));
      else if (code === "ALREADY_EXISTS") report(tr("Already exists. Choose a different name.",
        "Name bereits vergeben. Wähle einen anderen Namen."));
      else if (code === "CONFLICT") report(tr("The file has changed. Read it again before editing.",
        "Datei geändert. Lies sie vor dem Bearbeiten erneut."));
      else if (code === "BAD_ARGS") report(tr("Invalid request. Check the path and the requested action.",
        "Ungültige Anfrage. Prüfe den Pfad und die gewünschte Aktion."));
      else report(tr("Request blocked. Check the areas and actions allowed for this session.",
        "Anfrage blockiert. Prüfe die erlaubten Bereiche und Aktionen dieser Sitzung."));
    };
    if (Date.now() >= deadline) return sendError("TIMEOUT");
    if (purpose && typeof msg.op==="string" && DIAGNOSE_TOOLS[purpose].includes(msg.op)) {
      const op=typeof msg.op==="string"?msg.op:"";
      const input=(msg.input&&typeof msg.input==="object"&&!Array.isArray(msg.input))?msg.input as Message:{};
      if(!DIAGNOSE_TOOLS[purpose].includes(op)||busy)return sendError("FORBIDDEN");
      busy=true;
      try{
        const ok=bypass || await confirm("\n"+helper+" · "+op+"\n"+tr("Share this diagnosis once before ","Diese Diagnose einmalig teilen bis ")+time(deadline)+"?",deadline,
          {phase:"read",helper,deadline,expires,path:purpose,op,what:op});
        if(!ok)return sendError("PERMISSION_REQUIRED");
        if(bypass){if (!browserOnly) io.print(tr("System bypass: ","System-Bypass: ")+op);
          io.panel?.show({phase:"active",helper,expires,note:tr("System bypass: ","System-Bypass: ")+op});}
        const result=await diagnose(op,input,purpose,settings);
        if(!alive())return;
        const frame={type:"result",requestId,result};
        if(Buffer.byteLength(JSON.stringify(frame))>128*1024)return sendError("TOO_LARGE");
        socket?.send(frame); io.panel?.show({phase:"active",helper,expires,note:tr("Sent. Delivery unconfirmed.","Gesendet. Empfang unbestätigt.")});
      }catch{sendError("FORBIDDEN");}finally{busy=false;}
      return;
    }
    const read = fileInput(msg, settings.permission);
    if (!read || busy || !areas.length) return sendError("FORBIDDEN");
    busy = true;
    try {
      const {op, input} = read;
      const path=String(input.path);
      const segments=path==="."?[]:path.split("/");
      const named=areas.find(a=>a.id===segments[0]);
      if (path==="." && areas.length>1) {
        if(op==="read_file")return sendError("BAD_ARGS");
        const entries=areas.map(a=>({name:a.id,type:"dir",size:0,mtime:new Date(0).toISOString()}));
        const offset=Number(input.offset??0), limit=Number(input.limit??100);
        const result=op==="get_file_info"
          ? {path:".",type:"dir",size:0,mtime:new Date(0).toISOString()}
          : {path:".",offset:Math.min(offset,entries.length),total:entries.length,
             entries:entries.slice(offset,offset+limit)};
        if(!bypass && !await confirm("\n"+helper+" · "+op+"\n"+tr("Share selected area names once?","Gewählte Bereichsnamen einmalig teilen?"),
            deadline,{phase:"read",helper,deadline,expires,path:".",op,what:areas.map(a=>a.label).join(", ")}))
          return sendError("PERMISSION_REQUIRED");
        socket?.send({type:"result",requestId,result});
        io.panel?.show({phase:"active",helper,expires,note:tr("Sent. Delivery unconfirmed.","Gesendet. Empfang unbestätigt.")});
        return;
      }
      const area=named ?? (areas.length===1?areas[0]:undefined);
      if(!area)return sendError("FORBIDDEN");
      const localPath=named ? (segments.slice(1).join("/")||".") : path;
      if(localPath==="."&&op!=="list_directory"&&op!=="get_file_info")return sendError("BAD_ARGS");
      const localInput={...input,path:localPath};
      const writes=writeOps.has(op);
      const data = await runTeamFile({actor:helper, role:canWrite?"developer":"reader",
          op, input:localInput, root:area.path, expiresAt:deadline}, {
        teamFolder:area.path, allowedDirs:[area.path],
        scopes:canWrite?["read","write"]:["read"], mode:()=>"custom",
        rules:{read:bypass?"allow":"ask", write:bypass&&canWrite?"allow":"ask", shell:"deny"},
        connected:alive,
        confirm:async () => {
          // Team IO always asks for writes; bypass was chosen before the
          // code for exactly these areas, so it approves without a prompt
          // and the write is logged below instead.
          if (bypass) return true;
          const range = (Number(input.offset??0) + 1) + "–" + (Number(input.offset??0) + Number(input.limit??100));
          const size=typeof input.content==="string"?Buffer.byteLength(input.content)
            : typeof input.newText==="string"?Buffer.byteLength(input.newText):0;
          const what = op === "list_directory"
            ? tr("Names, sizes and timestamps for entries ", "Namen, Grössen und Zeiten der Einträge ") + range
            : op === "read_file"
            ? tr("File size, line count and text of lines ", "Dateigrösse, Zeilenzahl und Text der Zeilen ") + range
            : op === "get_file_info" ? tr("Type, size and timestamp", "Typ, Grösse und Änderungszeit")
            : op === "create_directory" ? tr("Create this folder in the chosen area", "Diesen Ordner im gewählten Bereich erstellen")
            : op === "edit_file" ? tr(`Replace text in this file (${size} bytes new text). No delete.`,
                `Text in dieser Datei ersetzen (${size} Bytes neuer Text). Kein Löschen.`)
            : input.append ? tr(`Append ${size} bytes to this file. No delete.`,
                `${size} Bytes an diese Datei anhängen. Kein Löschen.`)
            : input.overwrite ? tr(`Replace this file with ${size} bytes. No delete.`,
                `Diese Datei durch ${size} Bytes ersetzen. Kein Löschen.`)
            : tr(`Create this file with ${size} bytes.`, `Diese Datei mit ${size} Bytes erstellen.`);
          return confirm("\n" + helper + " · " + op + "\n" + JSON.stringify(path) +
            "\n" + what + "\n" + (writes
              ? tr("Allow this one change before ", "Diese eine Änderung zulassen bis ")
              : tr("Share once before ", "Einmalig teilen bis ")) + time(deadline) + "?", deadline,
            {phase:"read",helper,deadline,expires,path,op,what});
        },
      });
      if (!alive()) return;
      const result={...(data as Message),path};
      if(bypass){if (!browserOnly) io.print(tr("System bypass: ","System-Bypass: ")+op+" "+path);
        io.panel?.show({phase:"active",helper,expires,note:tr("System bypass: ","System-Bypass: ")+op+" "+path});}
      const frame = {type:"result", requestId, result};
      if (Buffer.byteLength(JSON.stringify(frame)) > 128 * 1024) return sendError("TOO_LARGE");
      // The gateway can still time out or revoke a request in transit.
      if (Date.now() >= deadline) return sendError("TIMEOUT");
      if (!socket) return disconnected();
      try { socket.send(frame); } catch { return disconnected(); }
      const note=writes?tr("Changed: ","Geändert: ")+op+" "+path
        :tr("Sent. Delivery unconfirmed.", "Gesendet. Empfang unbestätigt.");
      io.panel?.show({phase:"active",helper,expires,note});
      if (!browserOnly) io.print(note);
    } catch (e) {
      if (!alive()) return;
      const code = (e as {code?:string}).code;
      sendError(["BAD_ARGS","FORBIDDEN","NOT_FOUND","TOO_LARGE","PERMISSION_REQUIRED","PERMISSION_DENIED","ALREADY_EXISTS","CONFLICT"].includes(code!)
        ? code! : "FORBIDDEN");
    } finally { busy = false; }
  }

  async function receive(text: string) {
    if (!alive()) return timeout();
    if (text.length > 64 * 1024) return invalid();
    const msg = JSON.parse(text) as Message;
    if (msg.type === "ended") {
      if (phase === "waiting") return disconnected();
      return finish(0, phase === "active" ? tr("Support ended.", "Support beendet.") :
        tr("Request ended before access was granted.", "Anfrage beendet. Kein Zugriff freigegeben."));
    }
    if (msg.type === "pong") return;
    const now = Date.now();
    if (typeof msg.expiresAt !== "number" || !Number.isSafeInteger(msg.expiresAt)) return invalid();
    if (msg.expiresAt <= now && !(phase === "active" && msg.type === "tool")) return timeout();
    if (msg.type==="renewed") {
      if (phase!=="active" || !untilEnd || !awaitingRenewal) return invalid();
      awaitingRenewal=false;
      expireAt(Math.min(msg.expiresAt, now+LEASE_MS));
      return;
    }
    const settingsMatch=(m:Message)=>(!untilEnd && m.durationMinutes===undefined) ||
      (m.durationMinutes===settings.durationMinutes && m.accessMode===settings.accessMode &&
       (m.permission??"read")===settings.permission &&
       JSON.stringify((m.areas as {id?:unknown}[]|undefined)?.map(a=>a.id))===JSON.stringify(areas.map(a=>a.id)));
    if (phase === "waiting" && msg.type === "code" && typeof msg.code === "string" && oneTimeCode.test(msg.code) && settingsMatch(msg)) {
      phase = "code";
      expireAt(Math.min(msg.expiresAt, now + 5 * 60_000));
      io.panel?.show({phase:"code",code:msg.code,expires});
      if (browserOnly) {
        io.print(tr("Code ready. Share it from the local support page.",
          "Code bereit. Teile ihn über die lokale Supportseite."));
        return;
      }
      io.print("\n" + flowHeading("Support", 2, 4, tr("Share code","Code weitergeben")));
      io.print(displayCode(msg.code, {}, lang));
      io.print(tr("Select the code line and copy it. Valid until ",
        "Codezeile markieren und kopieren. Gültig bis ") + time(expires));
      io.print(wrapText(settingsText));
      io.print(tr("\nNext:", "\nSo geht es weiter:"));
      io.print(wrapText(tr(
        "Give the code only to the person you contacted. Do not post it in other chats.",
        "Gib den Code nur der Person, die du kontaktiert hast. Nicht in fremde Chats posten.")));
      io.print(wrapText(tr(
        "They enter it on the 0ps support page and confirm with a passkey, authenticator or backup code.",
        "Sie gibt ihn auf der 0ps-Supportseite ein und bestätigt mit Passkey, Authenticator oder Backup-Code.")));
      io.print(tr("Waiting for their request… Ctrl+C cancels.", "Warte auf die Anfrage … Strg+C bricht ab."));
      return;
    }
    if (phase === "code" && msg.type === "claim" && typeof msg.helper === "string" &&
        msg.helper.length <= 254 && helperEmail.test(msg.helper) && settingsMatch(msg)) {
      phase = "checking";
      helper = msg.helper;
      expireAt(Math.min(expires, msg.expiresAt));
      io.print(browserOnly
        ? tr("Check the request on the local page.", "Prüfe die Anfrage auf der lokalen Seite.")
        : "\n" + flowHeading("Support", 3, 4, tr("Review access", "Freigabe prüfen")));
      const ok = await confirm(tr("\nSupport requested by  ", "\nSupport-Anfrage von  ") + helper +
        "\n" + settingsText + "\n" + tr("Check the address with the person you contacted.\nAllow this session?",
          "Vergleiche die Adresse mit der kontaktierten Person.\nDiese Sitzung zulassen?"), expires,
        {phase:"claim",helper,deadline:expires});
      if (!alive()) return timeout();
      if (!ok) return finish(0, tr("Support declined. No access granted.", "Support abgelehnt. Kein Zugriff freigegeben."));
      phase = "accepted";
      expireAt(Math.min(expires, Date.now() + 15_000));
      if (!socket) return disconnected();
      io.panel?.show({phase:"connecting",helper,expires});
      socket.send({type:"accept"});
      if (!browserOnly) io.print(tr("Waiting for the gateway to confirm…", "Warte auf Bestätigung durch den Gateway …"));
      return;
    }
    if (phase === "accepted" && msg.type === "active" && msg.helper === helper && settingsMatch(msg)) {
      phase = "active";
      expireAt(Math.min(msg.expiresAt,now+(untilEnd?LEASE_MS:settings.durationMinutes*60_000)));
      if (untilEnd) {
        heartbeat=setInterval(()=>{
          if (!alive() || !socket || awaitingRenewal) return disconnected();
          awaitingRenewal=true;
          try { socket.send({type:"renew"}); } catch { disconnected(); }
        },RENEW_MS);
      }
      io.panel?.show({phase:"active",helper,expires});
      if (browserOnly) {
        io.print(statusLine("ok", "OK", tr("Support active", "Support aktiv"), {}, "") +
          (bypass ? tr(" · No individual approvals", " · Ohne Einzelbestätigung") : "") +
          tr(" · Ctrl+C ends the session.", " · Strg+C beendet die Sitzung."));
        return;
      }
      io.print("\n" + flowHeading("Support", 4, 4, tr("Connected", "Verbunden")));
      io.print(statusLine("ok", "OK", untilEnd ? tr("Support active until stopped or disconnected",
        "Support aktiv bis zum Beenden oder Verbindungsabbruch") :
        tr("Support active until ", "Support aktiv bis ") + time(expires), {}, "") + "  ·  " + helper +
        (bypass?tr(`\nSystem bypass active for chosen areas/tools only. ${canWrite?"Read and write in chosen areas, no delete":"Read only"}, no shell or secrets. End at any time with Ctrl+C.`,
          `\nSystem-Bypass aktiv, nur gewählte Bereiche/Tools. ${canWrite?"Lesen und Schreiben in gewählten Bereichen, kein Löschen":"Nur Lesen"}, keine Shell, keine Secrets. Jederzeit mit Strg+C beenden.`)
        :tr("\nStay here: every request needs your separate yes before its deadline.\nEnd at any time with Ctrl+C.",
          "\nBleib hier: Jede Anfrage braucht vor Ablauf dein eigenes Ja.\nJederzeit mit Strg+C beenden.")));
      return;
    }
    if (phase === "active" && msg.type === "tool") {
      return request(msg, Math.min(expires, msg.expiresAt, now + 30_000));
    }
    invalid();
  }

  io.signal.addEventListener("abort", cancel, {once:true});
  expireAt(Date.now() + 20_000);
  try {
    const q=new URLSearchParams({kind:purpose?"diagnose":"guest",
      duration:String(settings.durationMinutes),access:settings.accessMode,
      permission:settings.permission,areas:areas.map(a=>a.id).join(",")});
    if(purpose)q.set("purpose",purpose);
    const url = DEFAULT_GATEWAY.replace(/^https:/, "wss:") + "/support/guest?" + q;
    try {
      socket = await connect(url, text => { void receive(text).catch(invalid); }, disconnected,
        {signal:stop.signal, maxFrameBytes:64*1024});
      if (stop.signal.aborted) socket.close();
    } catch { disconnected(); }
    return await ended;
  } finally {
    io.signal.removeEventListener("abort", cancel);
  }
}

export function resolveSupportFolderInput(entry: string, cwd = process.cwd()): string {
  const value = entry.trim();
  if (!value || value === ".") return resolve(cwd);
  if (value === "~") return resolve(homedir());
  if (/^~[\\/]/.test(value)) return resolve(homedir(), value.slice(2));
  return resolve(cwd, value);
}

// Folder suggestions for the local page: current folder first, then plain
// subfolders of home. Hidden folders and broad roots never appear; every
// suggestion still passes the same validation as a typed path.
async function folderSuggestions(suggested: string): Promise<string[]> {
  const found = [suggested];
  try {
    const entries = await readdir(homedir(), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (found.length >= 12) break;
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const candidate = join(homedir(), entry.name);
      if (!found.includes(candidate) && await validSupportFolder(candidate)) found.push(candidate);
    }
  } catch { /* suggestions are optional; the path field always works */ }
  return found;
}


const KNOWN_AREAS=[
  {id:"documents",label:"Documents",names:["Documents","Dokumente"]},
  {id:"pictures",label:"Pictures",names:["Pictures","Bilder"]},
  {id:"downloads",label:"Downloads",names:["Downloads"]},
  {id:"desktop",label:"Desktop",names:["Desktop","Schreibtisch"]},
] as const;
export async function knownSupportAreas(lang:CliLang):Promise<SupportAreaRoot[]> {
  const out:SupportAreaRoot[]=[];
  for(const known of KNOWN_AREAS){
    for(const name of known.names){
      const path=join(homedir(),name);
      if(await validSupportArea(path,true)){
        out.push({id:known.id,label:lang==="de"
          ?({documents:"Dokumente",pictures:"Bilder",downloads:"Downloads",desktop:"Desktop"} as Record<string,string>)[known.id]
          :known.label,path});
        break;
      }
    }
  }
  return out;
}
export async function validateChosenSupportSettings(
  raw:SupportSettings&{kind?:"guest"|"diagnose";purpose?:string;candidates?:SupportAreaRoot[]},
  opts:{known:SupportAreaRoot[];current:string;diagnoseMode:boolean;lang:CliLang;candidates:SupportAreaRoot[]},
):Promise<any> {
  const {known,current,lang,candidates}=opts;
  const tr=(en:string,de:string)=>lang==="de"?de:en;
  if(!raw||typeof raw!=="object"||!Array.isArray(raw.areas))
    return tr("Settings are incomplete. Choose duration, access, permission and areas.",
      "Einstellungen unvollständig. Wähle Laufzeit, Zugriff, Berechtigung und Bereiche.");
  if(raw.kind!==undefined && raw.kind!=="guest" && raw.kind!=="diagnose")
    return tr("Choose a support type.","Wähle eine Supportart.");
  const diagnoseMode=raw.kind===undefined?opts.diagnoseMode:raw.kind==="diagnose";
  if(raw.areas.length>8)return tr("At most 8 areas. Remove an area.","Maximal 8 Bereiche. Entferne einen Bereich.");
  const parsed:(SupportAreaRoot&{known:boolean})[]=[];
  for(const area of raw.areas){
    if(!area||typeof area.id!=="string"||typeof area.path!=="string"||
       !/^(documents|pictures|downloads|desktop|project|custom-[1-8])$/.test(area.id))
      return tr("Unknown area. Remove it and choose a listed area or own folder.",
        "Unbekannter Bereich. Entferne ihn und wähle einen gelisteten Bereich oder eigenen Ordner.");
    const path=resolveSupportFolderInput(area.path,current);
    const knownArea=known.find(a=>a.id===area.id);
    const ownLabel=typeof area.label==="string"&&/^[^/\\<>]{1,80}$/.test(area.label.trim())
      ?area.label.trim():undefined;
    const label=knownArea?.label??(area.id==="project"
      ?tr("Project folder","Projektordner"):ownLabel??tr("Own folder ","Eigener Ordner ")+area.id.slice(7));
    if(knownArea&&knownArea.path!==path)
      return tr(`Area ${label} does not match this device. Remove and re-add it.`,
        `Bereich ${label} passt nicht zu diesem Gerät. Entferne ihn und füge ihn neu hinzu.`);
    parsed.push({id:area.id,label,path,known:!!knownArea});
  }
  // Deduplicate nested areas BEFORE validating each one: a contained
  // subfolder (e.g. project/bilder) is already included and must not
  // fail its own validation or be sent to the gateway.
  const areas=normalizeSupportAreas(parsed).map(({id,label,path})=>({id,label,path}));
  for(const area of areas){
    const knownArea=known.find(a=>a.id===area.id);
    if(!await validSupportArea(area.path,!!knownArea))
      return tr(`Area ${area.label} (${area.path}) is not allowed: choose a dedicated folder without hidden paths, links or secrets.`,
        `Bereich ${area.label} (${area.path}) ist nicht erlaubt: Wähle einen eigenen Ordner ohne versteckte Pfade, Links oder Secrets.`);
  }
  const settings:SupportSettings={durationMinutes:raw.durationMinutes,accessMode:raw.accessMode,
    permission:raw.permission??"read",areas};
  const chosenPurpose=diagnoseMode ? purposes.find(value=>value===raw.purpose) : undefined;
  if(diagnoseMode&&!chosenPurpose)
    return tr("Choose a diagnosis purpose: setup, slow or internet.",
      "Wähle einen Diagnose-Zweck: 0ps einrichten, PC langsam oder Internet geht nicht.");
  const error=supportSettingsError(settings,diagnoseMode?"diagnose":"guest",chosenPurpose,lang);
  if(error)return error;
  return {...settings,kind:diagnoseMode?"diagnose":"guest",purpose:chosenPurpose,candidates:raw.candidates??candidates};
};

export async function supportTerminal(
  opts: CliOptions, lang: CliLang, openBrowser?: (uri:string)=>Promise<boolean>,
): Promise<number> {
  const tr = (en: string, de: string) => lang === "de" ? de : en;
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new CliError(tr(
    "Open an interactive terminal on the device so you can review each setting.",
    "Öffne ein interaktives Terminal auf dem Gerät, damit du die Einstellungen prüfen kannst."));
  if (opts.yes || opts.mode || opts.gateway || opts.name || opts.email || opts.allow.length ||
      opts.scopes.length || opts.purge || opts.config) throw new CliError(tr(
    "Start without device settings or --yes. Confirm support on this device.",
    "Starte ohne Geräteeinstellungen und ohne --yes. Bestätige den Support direkt am Gerät."));
  const diagnoseMode = opts.command === "diagnose";
  let purpose = diagnoseMode ? purposes.find(value => value === (opts.supportArg ?? "slow")) : undefined;
  if (diagnoseMode && !purpose) throw new CliError(tr(
    "Choose setup for 0ps, slow for performance or internet for network problems.",
    "Wähle setup für die Einrichtung, slow für Leistungsprobleme oder internet für die Verbindung."));

  let panel: GuestPanel | undefined;
  const rl = createInterface({input:process.stdin, output:process.stderr, terminal:true, historySize:0});
  const stop = new AbortController();
  const cancel = () => stop.abort();
  rl.once("SIGINT", cancel);
  rl.once("close", cancel);
  process.once("SIGINT", cancel);
  const print = (text: string) => console.error(text);
  const ask = async (question: string, signal: AbortSignal) => {
    // Do not let pretyped text answer the next request.
    rl.write(null, {ctrl:true, name:"u"});
    return rl.question(question, {signal});
  };
  try {
    if (!opts.noBrowser && openBrowser) {
      print(flowHeading("Support", 0, 0, tr("Opening local page…", "Lokale Seite wird geöffnet …")));
    }
    const current = resolve(process.cwd());
    const suggested = !diagnoseMode && opts.supportArg
      ? resolveSupportFolderInput(opts.supportArg,current) : current;
    const known=await knownSupportAreas(lang);
    const candidates:SupportAreaRoot[]=[...known];
    const addCandidate=(area:SupportAreaRoot)=>{
      const existing=candidates.find(a=>a.path===area.path);
      if(existing)return existing;
      candidates.push(area);return area;
    };
    const project=addCandidate({id:"project",label:tr("Project folder","Projektordner"),path:suggested});
    let customCount=0;
    const flagAreas:SupportAreaRoot[]=[];
    for(const value of opts.supportAreas){
      const knownArea=known.find(a=>a.id===value);
      if(knownArea){flagAreas.push(knownArea);continue;}
      if(value==="project"){
        flagAreas.push(addCandidate({id:"project",label:tr("Project folder","Projektordner"),path:suggested}));continue;
      }
      const path=resolveSupportFolderInput(value,current);
      flagAreas.push(addCandidate({id:"custom-"+(++customCount),
        label:tr("Own folder ","Eigener Ordner ")+customCount,path}));
    }
    const initial:SupportSettings={
      durationMinutes:opts.supportDuration??(diagnoseMode?30:15),
      accessMode:opts.supportAccess??"verify",
      permission:opts.supportPermission??"read",
      areas:flagAreas.length?flagAreas:diagnoseMode?[]:[project],
    };
    const validate=async(raw:SupportSettings&{kind?:"guest"|"diagnose";purpose?:string;candidates?:SupportAreaRoot[]}):Promise<any>=>{
      const checked=await validateChosenSupportSettings(raw,{known,current,diagnoseMode,lang,candidates});
      if(typeof checked!=="string")purpose=checked.purpose;
      return checked;
    };
    if (!opts.noBrowser && openBrowser && !stop.signal.aborted) {
      try {
        panel = await openGuestPanel(lang, openBrowser, cancel);
        print(tr("Continue in your browser. Keep this terminal open. Ctrl+C stops support.",
          "Weiter im Browser. Terminal offen lassen. Strg+C beendet den Support."));
      } catch {
        print(tr("Browser unavailable. Use this terminal.", "Browser nicht verfügbar. Antworte hier im Terminal."));
      }
    }
    let settings:SupportSettings;
    if(panel){
      const picked=await panel.chooseSettings({
        kind:diagnoseMode?"diagnose":"guest",purpose,
        durationMinutes:initial.durationMinutes,accessMode:initial.accessMode,
        permission:initial.permission,
        areas:opts.supportArg||flagAreas.length?initial.areas:[],candidates,
      },async raw=>validate(raw as SupportSettings),stop.signal);
      if(stop.signal.aborted)return 130;
      if(!picked)throw new CliError(tr(
        "No settings selected in the browser. Choose them in the terminal.",
        "Im Browser wurde nichts ausgewählt. Wähle die Einstellungen im Terminal."));
      settings={durationMinutes:picked.durationMinutes,accessMode:picked.accessMode,
        permission:picked.permission,areas:picked.areas};
      purpose=picked.purpose as DiagnosePurpose|undefined;
      panel.setSettings(picked);
    }else{
      print(flowHeading("Support", 1, 4, diagnoseMode
        ? tr("Set up diagnostics", "Diagnose einrichten")
        : tr("Choose access", "Zugriff wählen")));
      print(wrapText(tr(
        "Enter keeps the value in brackets. Ctrl+C cancels. No deletion, shell or secrets.",
        "Enter übernimmt den Wert in Klammern. Strg+C bricht ab. Kein Löschen, keine Shell, keine Geheimnisse.")));
      // Retry only invalid setup fields. Approval prompts below always fail closed.
      const choice = async <T extends string>(label: string, options: readonly T[], fallback: T): Promise<T> => {
        const prompt = label + "  " + options.join("/") + "  [" + fallback + "]  ";
        for (;;) {
          const input = (await ask(prompt, stop.signal)).trim() || fallback;
          const valid = options.find(value => value === input);
          if (valid) return valid;
          print(tr("Choose one of these values: ", "Wähle einen dieser Werte: ") + options.join(", "));
        }
      };
      if(diagnoseMode&&!opts.supportArg){
        purpose = await choice(tr("Purpose (0ps, performance, network)",
          "Zweck (Einrichtung, Leistung, Verbindung)"), purposes, "slow");
      }
      const files = !purpose || purpose === "setup";
      if (!files && (initial.areas.length || initial.permission === "write")) throw new CliError(tr(
        "File access requires diagnose setup. For this check, omit --area and --permission write.",
        "Dateizugriff ist nur bei diagnose setup möglich. Lass hier --area und --permission write weg."));
      const durationMinutes = Number(await choice(tr("Minutes (0 until stopped)",
        "Minuten (0 bis zum Beenden)"), SUPPORT_DURATIONS.map(String), String(initial.durationMinutes)));
      const allowBypass = durationMinutes > 0 && durationMinutes <= 60;
      print(wrapText(allowBypass
        ? tr("verify asks before each action. bypass asks only when starting the session.",
          "verify fragt vor jeder Aktion. bypass fragt nur beim Sitzungsstart.")
        : tr("This duration requires approval before each action (verify).",
          "Bei dieser Laufzeit bestätigst du jede Aktion einzeln (verify).")));
      const accessMode = await choice(tr("Access", "Zugriff"), allowBypass ? ["verify","bypass"] : ["verify"],
        allowBypass ? initial.accessMode : "verify");
      const permission = files ? await choice(tr("Files (read only or read and write)",
        "Dateien (nur lesen oder lesen und schreiben)"), ["read","write"], initial.permission) : "read";
      if(permission==="write")print(warnText(tr(
        "Read and write: helper can create and change files in chosen areas. No delete, shell or secrets.",
        "Lesen und Schreiben: Helfer kann Dateien in gewählten Bereichen erstellen und ändern. Kein Löschen, keine Shell, keine Secrets.")));
      if(accessMode==="bypass")print(warnText(tr(
        "System bypass: chosen areas/tools without separate approval. No delete, secrets or shell.",
        "System-Bypass: gewählte Bereiche/Tools ohne Einzelbestätigung. Kein Löschen, keine Secrets, keine Shell.")));
      const choices = [...known.map(a=>a.id), "project"].join(", ");
      const defaults = initial.areas.map(a=>a.id.startsWith("custom-") ? a.label : a.id).join(", ");
      const areaText = files ? (await ask(tr(
        `Areas or paths, separated by commas (${choices}) [${defaults||"none"}]  `,
        `Bereiche oder Pfade, mit Komma trennen (${choices}) [${defaults||"keine"}]  `),stop.signal)).trim() : "";
      const rawAreas=areaText.split(",").map(x=>x.trim()).filter(Boolean);
      // Keep --area paths as chosen. Their internal IDs are not relative paths.
      const areas:SupportAreaRoot[]=areaText ? [] : initial.areas;
      let n=0;
      for(const value of rawAreas){
        const knownArea=known.find(a=>a.id===value);
        if(knownArea)areas.push(knownArea);
        else if(value==="project")areas.push({id:"project",label:tr("Project folder","Projektordner"),path:suggested});
        else areas.push({id:"custom-"+(++n),label:tr("Own folder ","Eigener Ordner ")+n,
          path:resolveSupportFolderInput(value,current)});
      }
      const checked=await validate({durationMinutes,accessMode,permission,areas,purpose});
      if(typeof checked==="string")throw new CliError(checked);
      settings=checked;
      print(wrapText(tr("Selected: ","Gewählt: ")+supportDuration(settings.durationMinutes,lang)+" · "+
        (settings.accessMode==="verify"?tr("approve each request","jede Anfrage einzeln bestätigen")
          :tr("no individual approvals","ohne Einzelbestätigung"))+" · "+
        (settings.permission==="write"?tr("read and write","lesen und schreiben"):tr("read only","nur lesen"))));
      for (const area of settings.areas) print("  "+area.label+" · "+area.path);
      const yes=await ask(tr("Create code with these settings? Type yes. [yes/No]  ",
        "Code mit diesen Einstellungen erzeugen? Tippe ja. [ja/Nein]  "),stop.signal);
      if(!approved(yes)){print(tr("No code created.","Kein Code erstellt."));return 0;}
    }
    if (stop.signal.aborted) return 130;
    return await runSupportSession(settings.areas,lang,
      {signal:stop.signal,print,ask:panel ? undefined : ask,panel},undefined,purpose,settings);
  } catch (e) {
    if (stop.signal.aborted) { print("\n" + interrupted(lang)); return 130; }
    throw e;
  } finally {
    process.off("SIGINT", cancel);
    panel?.close();
    rl.close();
  }
}
