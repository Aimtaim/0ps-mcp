import { createHash, randomUUID } from "node:crypto";
import { lstatSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { CliLang } from "./cli.js";
import { displayCode, paintHeading, selectTerminalLogo, statusLine, styledTerminal, wrapText, type ColorOpts } from "./format.js";
import { detectWindowsSixel } from "./windows-terminal.js";
import { personalDirectory } from "./local-command.js";
import { readOwned, updateDirectory } from "./managed-updates.js";
import { gridOnly, logoMode, logoPreference, setLogoDefault, trueColor, windowsTerminal, wslSession } from "./terminal-logo.js";

type Choice = "image" | "grid";
type Target = { name:string; key:string; protocol:"sixel"|"iterm"|"kitty"|"font"; windows:boolean };
type Screen = ColorOpts & { isTty:boolean };
const text = (lang:CliLang) => (de:string,en:string) => lang === "de" ? de : en;
const command = (style:ColorOpts) => ((style.platform ?? process.platform) === "win32" ? "npx.cmd" : "npx") + " @0ps/mcp --logo-setup";

// No active terminal probes. Session IDs change with every new tab and must
// never become profile keys. File names contain no user-provided strings.
function target(style:Screen): Target | undefined {
  const env = style.env ?? process.env;
  const os = style.platform ?? process.platform;
  if (!style.isTty || !styledTerminal(style) || gridOnly(env) || env.XTERM_VERSION) return;
  const wsl = wslSession(env,os);
  const windows = windowsTerminal(env) && (os === "win32" || wsl);
  if (env.WT_SESSION && !windows) return;
  // Identify the host independently of the current window size or an override.
  const mode = windows ? "sixel" : logoMode({...env, OPS_LOGO:"auto"}, 96, 32);
  const gnome = mode === "vte" && os === "linux" && !wsl && !!env.GNOME_TERMINAL_SERVICE &&
    (/256color/i.test(env.TERM || "") || trueColor(env));
  const protocol = gnome ? "font" : mode;
  if (protocol !== "sixel" && protocol !== "iterm" && protocol !== "kitty" && protocol !== "font") return;
  const name = gnome ? "GNOME Terminal" : windows ? (wsl ? "Windows Terminal (WSL)" : "Windows Terminal")
    : protocol === "sixel" ? "foot" : protocol === "kitty" ? (env.TERM === "xterm-ghostty" ? "Ghostty" : "Kitty")
    : env.TERM_PROGRAM?.toLowerCase() === "iterm.app" ? "iTerm2" : "WezTerm";
  const profile = windows ? env.WT_PROFILE_ID?.toLowerCase() : name === "iTerm2" ? env.ITERM_PROFILE : "";
  const key = createHash("sha256").update(JSON.stringify([os,name,profile || ""])).digest("hex").slice(0,32);
  return {name,key,protocol,windows};
}

const pathFor = (config:string, host:Target) => join(dirname(config), ".0ps-display-v1-" + host.key);
const encode = (choice:Choice) => "0ps-display-v1 " + choice + "\n";

// An invalid or foreign file is distinct from a missing preference. Leave it
// untouched, even if the user tries to reset another terminal's display.
function readChoice(path:string): Choice | undefined | null {
  try {
    if (!isAbsolute(path)) return null;
    const file = lstatSync(path,{throwIfNoEntry:false});
    if (!file) return undefined;
    const dir = dirname(path);
    updateDirectory(dir);
    if (process.getuid && ((lstatSync(dir).mode & 0o022) || (file.mode & 0o077))) return null;
    const data = readOwned(path,64).toString("utf8");
    return data === encode("image") ? "image" : data === encode("grid") ? "grid" : null;
  } catch { return null; }
}

function writeChoice(path:string, previous:Choice | undefined, next:Choice | undefined) {
  if (next === previous) {
    if (readChoice(path) !== previous) throw Error("display changed");
    return;
  }
  const dir = dirname(path);
  const stamp = personalDirectory(dir);
  const verify = () => {
    if (updateDirectory(dir) !== stamp || readChoice(path) !== previous) throw Error("display changed");
  };
  verify();
  if (!next) { unlinkSync(path); return; }
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp,encode(next),{mode:0o600,flag:"wx"});
  try {
    verify();
    renameSync(tmp,path);
  } catch (error) {
    try { unlinkSync(tmp); } catch {}
    throw error;
  }
}

// Explicit OPS_LOGO overrides the profile. Never remember a guess or a
// temporary fallback. In particular a resize can enable image output again.
export function restoreDisplay(config:string, style:Screen, detect = detectWindowsSixel) {
  const env = style.env ?? process.env;
  setLogoDefault(env);
  const host = target(style);
  const override = env.OPS_LOGO?.trim().toLowerCase();
  if (!host || (override && override !== "auto")) return;
  const choice = override ? undefined : readChoice(pathFor(config,host));
  if (choice === "grid" || choice === null) setLogoDefault(env,{mode:"blocks"});
  else if (host.windows) {
    if (choice === "image") setLogoDefault(env,{mode:"sixel"});
    else if ((style.platform ?? process.platform) === "win32") setLogoDefault(env,{detect});
  }
}

function size(host:Target) {
  if (host.protocol === "font") return {width:56, height:24};
  return {width:host.protocol === "sixel" ? 72 : 50, height:22};
}
function fits(host:Target, style:Screen) {
  const {width,height} = size(host);
  return (style.columns ?? 0) >= width && (style.rows ?? 0) >= height;
}
function enlarge(host:Target, lang:CliLang) {
  const {width,height} = size(host);
  return text(lang)("Für das Bild vergrössere das Fenster auf mindestens ", "For images, enlarge the window to at least ") +
    width + " x " + height + ".";
}

function currentLogo(kind:ReturnType<typeof selectTerminalLogo>["kind"], lang:CliLang) {
  const tr = text(lang);
  const label = {
    plain: "0ps", kitty: "PNG (Kitty)", iterm: "PNG (iTerm)", sixel: "SIXEL",
    font: tr("Glattes Original","Smooth original"), tornado: tr("Tornado-Raster","Tornado grid"),
    compact: tr("Kompakter Schriftzug","Compact lettering"), fine: tr("Feine Konturen","Fine grid"),
    solid: tr("Farbflächen","Solid colours"), basic: tr("Zeichenraster","Character grid"),
    text: tr("Textgrafik","Text art"), mosaic: tr("Mosaik","Mosaic"),
  }[kind];
  return "Logo  ·  " + label;
}

export function displayStatus(config:string, style:Screen, lang:CliLang) {
  if (!style.isTty) return;
  const host = target(style);
  const tr = text(lang);
  const env = style.env ?? process.env;
  const os = style.platform ?? process.platform;
  const preview = command(style).replace("--logo-setup","--logo=demo");
  const width = Math.min(78,style.columns || 78);
  const summary = (lines:string[]) => lines.map(line => line.startsWith("  ") || line.length <= width
    ? line : wrapText(line,width)).join("\n");
  const {kind} = selectTerminalLogo(style);
  if (!env.OPS_LOGO?.trim() && ["compact","text"].includes(logoPreference(env))) {
    const change = (os === "win32" ? "npx.cmd" : "npx") + " @0ps/mcp display";
    return {summary:summary([currentLogo(kind,lang),
      tr("Für die Bildauswahl dieses Terminals stelle das Logo auf Automatisch.",
        "To use this terminal’s image preference, set Logo to Automatic."), "  " + change,
      tr("Vorschau mit Beispieldaten","Preview with sample data"), "  " + preview]),includeDiagnostics:false};
  }
  if (!host) {
    // No per-terminal profile. In particular, Linux font installation cannot
    // fix an SSH client's renderer or a VS Code terminal.
    if (os === "win32" || wslSession(env,os)) return;
    const lines = [currentLogo(kind,lang)];
    if (env.TERM_PROGRAM?.toLowerCase() === "apple_terminal") lines.unshift("Apple Terminal");
    const disabled = env.OPS_PLAIN === "1" ? "OPS_PLAIN" : env.CI ? "CI" :
      env.TERM === "dumb" || env.TERM === "linux" ? "TERM" : "";
    if (disabled) lines.push(disabled + tr(" begrenzt die Anzeige auf Text.", " limits the display to text."));
    else if ((style.columns ?? 0) < 34 || (style.rows ?? 0) < 18)
      lines.push(tr("Für die Grafik brauchst du mindestens 34 x 18 Zeichen.", "The graphic needs at least 34 x 18 cells."));
    else if (kind === "plain")
      lines.push(tr("Prüfe die UTF-8-Einstellung im Terminal.", "Check the terminal's UTF-8 setting."));
    lines.push(tr("Vorschau mit Beispieldaten", "Preview with sample data"), "  " + preview);
    return {summary:summary(lines), includeDiagnostics:false};
  }
  const choice = readChoice(pathFor(config,host));
  const override = env.OPS_LOGO?.trim().toLowerCase();
  const saved = choice === "image" ? tr("Bild","Image") : choice === "grid" ? tr("Raster","Grid")
    : choice === null ? tr("Datei nicht lesbar","Settings unreadable") : tr("Automatik","Automatic");
  const lines = [host.name + "  ·  " + tr("Auswahl  ", "Preference  ") + saved, currentLogo(kind,lang)];
  if (override) lines.push(tr("OPS_LOGO hat in dieser Sitzung Vorrang.", "OPS_LOGO takes precedence in this session."));
  if (!fits(host,style)) lines.push(enlarge(host,lang));
  else if (host.windows && kind !== "sixel" && (override === "auto" || (!override && choice === undefined)))
    lines.push(tr("Raster aktiv. Die Bildunterstützung dieses Fensters ist nicht bestätigt.",
      "Grid active. Image support for this window could not be confirmed."));
  lines.push(tr("Vorschau, Auswahl oder Zurücksetzen", "Preview, choose or reset"), "  " + command(style));
  if (!host.windows && host.protocol !== "font") lines.push(
    tr("Logo, Codes und Meldungen mit Beispieldaten", "Logo, codes and messages with sample data"),
    "  " + preview);
  return {summary:summary(lines), includeDiagnostics:host.windows || host.protocol === "font"};
}

type Options = {
  config:string; style:Screen; lang:CliLang;
  ask:(question:string)=>Promise<string>; show:(line:string)=>void;
};

export async function chooseDisplay({config,style,lang,ask,show}:Options):Promise<boolean> {
  const tr = text(lang);
  const env = style.env ?? process.env;
  const host = target(style);
  const width = Math.min(78,style.columns || 78);
  const say = (line:string) => show(wrapText(line,width));
  const hint = () => show("  " + command(style));
  const skip = (de:string,en:string) => {
    say(tr(de,en));
    return false;
  };
  if (!host) return skip("Öffne die Vorschau direkt in einem unterstützten Farbterminal, etwa Windows Terminal, iTerm2 oder Kitty.",
    "Open the preview directly in a supported colour terminal such as Windows Terminal, iTerm2 or Kitty.");
  if (env.OPS_LOGO?.trim()) {
    say(tr("Entferne zuerst OPS_LOGO in diesem Fenster.", "Clear OPS_LOGO in this window first."));
    show((style.platform ?? process.platform) === "win32" ? '  CMD  set "OPS_LOGO="\n  PowerShell  Remove-Item Env:OPS_LOGO' : "  unset OPS_LOGO");
    hint();
    return false;
  }
  const path = pathFor(config,host);
  const previous = readChoice(path);
  if (previous === null) return skip("Prüfe die Dateirechte im 0ps-Benutzerordner. Die Anzeige bleibt unverändert.",
    "Check permissions in the 0ps user directory. Display unchanged.");
  const save = (next?:Choice) => {
    try { writeChoice(path,previous,next); }
    catch {
      say(tr("Anzeige nicht gespeichert. Prüfe die Schreibrechte im 0ps-Benutzerordner.",
        "Display not saved. Check write permissions in the 0ps user directory."));
      hint();
      return false;
    }
    restoreDisplay(config,style);
    const label = next === "image" ? tr("Bild gespeichert","Image saved") : next === "grid"
      ? tr("Raster gespeichert","Grid saved") : tr("Automatik wiederhergestellt","Automatic display restored");
    show(statusLine("ok","OK",label + "  ·  " + host.name,style));
    if (next) {
      say(tr("Anzeige später ändern", "Change the display later"));
      hint();
    }
    return true;
  };
  const yesNo = async (de:string,en:string) => {
    for (;;) {
      const reply = (await ask(wrapText(tr(de,en) + tr(" [j/N]", " [y/N]"),width) + " ")).trim();
      if (/^(j|ja|y|yes)$/i.test(reply)) return true;
      if (/^(n|nein|no)?$/i.test(reply)) return false;
      say(tr("Antworte mit j oder n.", "Enter y or n."));
    }
  };
  show("\n" + paintHeading(tr("Anzeige","Display") + "  ·  " + host.name,style));
  say(tr("1) Originalbild testen", "1) Preview the original image") + (host.windows ? tr(" (ab Version 1.22)", " (version 1.22 or later)") : ""));
  say(tr("2) Raster speichern", "2) Save the grid"));
  say(tr("3) Auswahl für dieses Terminal zurücksetzen", "3) Reset this terminal's choice"));
  say(tr("0) Unverändert lassen", "0) Keep current settings"));
  for (;;) {
    const answer = (await ask(tr("Auswahl [0]  ","Choice [0]  "))).trim();
    if (!answer || answer === "0") return true;
    if (answer === "1") break;
    if (answer === "2") return save("grid");
    if (answer === "3") return save();
    say(tr("Wähle 0 bis 3.", "Choose 0 to 3."));
  }
  if (!fits(host,style)) {
    say(enlarge(host,lang));
    hint();
    return false;
  }
  const preview = {...style,env:{...env,OPS_LOGO:host.protocol === "font" ? "auto" : host.protocol}};
  const logo = selectTerminalLogo(preview);
  if (logo.kind !== host.protocol) {
    if (host.protocol === "font")
      return skip("Prüfe die Logo-Schrift mit npx @0ps/mcp --logo-status.",
        "Check the logo font with npx @0ps/mcp --logo-status.");
    return skip("Bildvorschau nicht verfügbar.", "Image preview unavailable.");
  }
  say(tr("Nur ein Beispiel · Kein echter Kopplungscode", "Sample only · Not a real pairing code"));
  show(logo.render());
  show(displayCode("A4HX-N27K",preview,lang));
  say(tr("Sind Logo und Code gut lesbar? Enter lässt die Auswahl unverändert.",
    "Are the logo and code clear? Enter keeps the current choice."));
  if (await yesNo("Bild speichern?", "Save image mode?")) return save("image");
  say(tr("Anzeige unverändert.", "Display unchanged."));
  return true;
}
