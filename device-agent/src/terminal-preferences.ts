import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { CliLang } from "./cli.js";
import { terminalLogo, wrapText, type ColorOpts } from "./format.js";
import { LiveHistory, liveSupported } from "./live-log.js";
import { personalDirectory } from "./local-command.js";
import { readOwned, updateDirectory } from "./managed-updates.js";
import { restoreDisplay } from "./terminal-display.js";
import { setLogoDefault } from "./terminal-logo.js";

// Only fixed display choices belong here. The first option is the default.
// Terminal-specific image profiles and the pairing configuration are separate.
const choices = {
  live: ["compact","details","off"],
  border: ["auto","ascii"],
  theme: ["auto","dark","light"],
  logo: ["auto","compact","text"],
} as const;
type Key = keyof typeof choices;
export type TerminalPreferences = { [K in Key]?: typeof choices[K][number] };
const fields = Object.keys(choices) as Key[];
const marker = "0ps-terminal-v1";

function select<K extends Key>(values:TerminalPreferences, key:K, index:number) {
  const value = choices[key][index] as TerminalPreferences[K];
  if (!value) throw Error("invalid preference");
  if (index === 0) delete values[key];
  else values[key] = value;
}

function pathFor(config:string) {
  const path = join(dirname(config),"." + marker);
  if (!isAbsolute(config) || !relative(config,path)) throw Error("invalid preferences path");
  return path;
}

function read(path:string): {raw?:string; values:TerminalPreferences} {
  const file = lstatSync(path,{throwIfNoEntry:false});
  if (!file) return {values:{}};
  const dir = dirname(path);
  updateDirectory(dir);
  if (process.getuid && ((lstatSync(dir).mode & 0o022) || (file.mode & 0o077))) throw Error("shared preferences");
  const raw = readOwned(path,96).toString("utf8");
  const parts = raw.slice(0,-1).split(" ");
  if (!raw.endsWith("\n") || parts.shift() !== marker || parts.length !== fields.length)
    throw Error("unknown preferences");
  const values:TerminalPreferences = {};
  for (const [i,key] of fields.entries()) {
    const options:readonly string[] = choices[key];
    select(values,key,options.indexOf(parts[i]));
  }
  return {raw,values};
}

// Read-only startup must work even if the settings file is foreign or damaged.
export function loadTerminalPreferences(config:string):TerminalPreferences {
  try { return read(pathFor(config)).values; }
  catch { return {}; }
}

function save(path:string, previous:string | undefined, values:TerminalPreferences) {
  const dir = dirname(path);
  const stamp = personalDirectory(dir);
  const verify = () => {
    if (updateDirectory(dir) !== stamp || read(path).raw !== previous) throw Error("preferences changed");
  };
  verify();
  if (!Object.keys(values).length) {
    if (previous !== undefined) unlinkSync(path);
    return;
  }
  const raw = [marker,...fields.map(key=>values[key] ?? choices[key][0])].join(" ") + "\n";
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp,raw,{flag:"wx",mode:0o600});
  try {
    verify();
    if (previous === undefined) linkSync(tmp,path);
    else renameSync(tmp,path);
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
  return raw;
}

type Options = {
  config:string; lang:CliLang; ask:(question:string)=>Promise<string>; show:(line:string)=>void;
  screen?:()=>ColorOpts;
};

// Render only the affected part. A private environment keeps the sample
// isolated from the current process and the active terminal profile.
function sample(config:string,lang:CliLang,key:Key|undefined,prefs:TerminalPreferences,style:ColorOpts) {
  const de = lang === "de";
  const {columns=80,rows=24} = style;
  const {mode,env} = resolveLiveSettings(prefs,undefined,false,style.env ?? process.env);
  const label = (text:string)=>wrapText(text,columns-1);
  const lines = [label(de ? "Vorschau · Beispieldaten" : "Preview · Sample data")];
  const panel = liveSupported(env);
  if (!key || key==="logo" || (key==="theme" && (!panel || mode==="off"))) {
    const screen = {...style,isTty:true,env};
    restoreDisplay(config,screen);
    if (prefs.logo && prefs.logo!=="auto" && !env.OPS_LOGO?.trim()) setLogoDefault(env,{mode:prefs.logo});
    lines.push(terminalLogo(screen));
    if (key) return lines.join("\n");
  }
  if (mode==="off") lines.push(label(de ? "Live-Protokoll aus" : "Live activity off"));
  if (mode!=="off" || key==="border") {
    if (!panel) lines.push(label(de ? "Dieses Terminal unterstützt keine Live-Ansicht." : "Live view is unavailable in this terminal."));
    else {
      const start = new Date(2026,0,1,12).getTime();
      const history = new LiveHistory(lang,false,start);
      history.begin("read_file",start+1000)("ok",start+1042);
      const frame = history.frame(columns,rows,env,start+2000,mode==="off" ? "compact" : mode);
      lines.push(frame || label(de ? "Mindestens 20 x 5 Zeichen nötig." : "At least 20 x 5 cells required."));
    }
  }
  return lines.join("\n");
}

export async function editTerminalPreferences({config,lang,ask,show,screen}:Options):Promise<boolean> {
  const tr = (de:string,en:string) => lang === "de" ? de : en;
  const failed = () => {
    show(tr("Anzeige nicht gespeichert. Prüfe die Dateirechte oder öffne das Menü neu.",
      "Display settings not saved. Check file permissions or reopen the menu."));
    return false;
  };
  let path:string, state:ReturnType<typeof read>;
  try { path = pathFor(config); state = read(path); } catch { return failed(); }
  const titles = {
    live:tr("Live-Protokoll","Live activity"), border:tr("Rahmen","Border"),
    theme:tr("Hintergrund","Background"), logo:"Logo",
  };
  const names = {
    compact:tr("Kompakt","Compact"), details:"Details", off:tr("Aus","Off"),
    ascii:"ASCII", auto:tr("Automatisch","Automatic"), dark:tr("Dunkel","Dark"),
    light:tr("Hell","Light"), text:tr("Textgrafik","Text art"),
  };
  const pick = async (items:string[]) => {
    show(items.map((name,i)=>(i+1)+") "+name).join("\n")+"\n0) "+tr("Zurück","Back"));
    for (;;) {
      const reply = (await ask(tr("Auswahl [0]  ","Choice [0]  "))).trim();
      if (!reply || reply === "0") return 0;
      if (/^[1-9]$/.test(reply) && Number(reply) <= items.length) return Number(reply);
      show(tr("Wähle 0 bis ","Choose 0 to ") + items.length + ".");
    }
  };
  for (;;) {
    show("\n"+tr("Anzeige im Terminal","Terminal display"));
    const menu = fields.map(key => titles[key].padEnd(16) + names[state.values[key] ?? choices[key][0]]);
    const index = await pick([...menu,tr("Standardwerte wiederherstellen","Restore defaults")]);
    if (!index) return true;
    const key = fields[index-1];
    const next = {...state.values};
    if (key) {
      show("\n"+titles[key]);
      if (key === "logo") {
        show(tr("Bei Automatik gilt die Auswahl für dieses Terminal.", "Automatic uses this terminal's selection."));
        show("  " + (process.platform === "win32" ? "npx.cmd" : "npx") + " @0ps/mcp --logo-setup");
      }
      const option = await pick(choices[key].map(value => names[value]));
      if (!option) continue;
      select(next,key,option-1);
    } else {
      const reply = await ask(tr("Anzeige zurücksetzen? [j/N] ","Reset display settings? [y/N] "));
      if (!/^(j|ja|y|yes)$/i.test(reply.trim())) continue;
      for (const field of fields) delete next[field];
    }
    if (fields.every(field => next[field] === state.values[field])) continue;
    try { state = {raw:save(path,state.raw,next),values:next}; }
    catch { return failed(); }
    show(tr("Gespeichert. Gilt ab dem nächsten Start.", "Saved for the next launch."));
    const style = screen?.();
    if (style?.isTty) {
      try { show(sample(config,lang,key,next,style)); }
      catch { show(tr("Vorschau nicht verfügbar.", "Preview unavailable.")); }
    }
  }
}

// Explicit CLI choices override the environment, then saved defaults.
// An explicit watch command opens a viewer even if the main view is hidden.
export function liveSettings(config:string,requested?:TerminalPreferences["live"],watch=false,env=process.env) {
  return resolveLiveSettings(loadTerminalPreferences(config),requested,watch,env);
}

function resolveLiveSettings(pref:TerminalPreferences,requested:TerminalPreferences["live"],watch:boolean,env:NodeJS.ProcessEnv) {
  const fromEnv = env.OPS_LIVE === "0" || env.OPS_LIVE === "off" ? "off" :
    env.OPS_LIVE==="details" ? "details" : env.OPS_LIVE==="compact" || env.OPS_LIVE==="1" ? "compact" : undefined;
  const mode = requested ?? fromEnv ?? pref.live ?? "compact";
  const settings:NodeJS.ProcessEnv = {...env, OPS_LIVE:pref.border==="ascii" ? "ascii" : env.OPS_LIVE,
    OPS_THEME:env.OPS_THEME || pref.theme};
  return {mode:watch && mode==="off" ? "compact" as const : mode, env:settings};
}
