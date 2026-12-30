// Reine CLI-Logik (ohne I/O), damit sie ohne Gateway/Dateisystem testbar ist.
import { join } from "node:path";
import type { LiveMode } from "./live-log.js";
import { wslSession } from "./terminal-logo.js";
import { isCredential } from "./terminal-response.js";
import { normalizePermissionMode, SCOPES, type PermissionMode } from "./permissions.js";
import { paintHeading, paintLogo, styledTerminal, terminalLogo, TERM_WIDTH, wrapText, type ColorOpts } from "./format.js";

export const DEFAULT_GATEWAY = "https://gateway.0ps.ch";
export const UPDATE_COMMAND = "npx @0ps/mcp@latest update";
export const COMMANDS = ["menu", "connect", "run", "watch", "display", "update", "open", "folders", "team", "projects", "support", "gast", "diagnose", "setup", "install", "uninstall", "status", "doctor", "check", "mode", "language", "login", "logout", "unpair", "bind", "raw-passwort", "verlauf-passwort", "help"] as const;
export type Command = (typeof COMMANDS)[number];
const HELP_TOPICS = [...COMMANDS, "live", "logo"] as const;
export type HelpTopic = (typeof HELP_TOPICS)[number];

const WEB_PAGES = ["console", "team", "login", "admin", "devices", "sessions"] as const;
type WebPage = (typeof WEB_PAGES)[number];

// Only links for human navigation. The API, MCP, pairing, Google flow and
// WebSocket always use the account's original, validated gateway.
export function webAddress(gateway: string, page: WebPage = "console"): string {
  const base = gatewayAddress(gateway);
  const paths = { console: "/", team: "/teams", login: "/login", admin: "/admin",
    devices: "/geraete", sessions: "/einstellungen/sitzungen" };
  if (!WEB_PAGES.includes(page)) throw new CliError("Unknown web page");
  return base === DEFAULT_GATEWAY && page !== "devices" && page !== "sessions" ? `https://${page}.0ps.ch/` : base + paths[page];
}

export interface CliOptions {
  webPage?: WebPage;
  command: Command;
  helpTopic?: HelpTopic;
  helpAll?: boolean;
  live?: LiveMode;
  gateway?: string;
  name?: string;
  allow: string[];
  scopes: string[];
  config?: string;
  noBrowser: boolean;
  email?: string;
  mode?: PermissionMode;
  modeArg?: PermissionMode;
  foldersList?: boolean;
  foldersCheck?: boolean;
  folderPath?: string;
  teamOff?: boolean;
  projectDemo?:boolean;
  preferredTeamId?:string;
  projectDeviceId?:string;
  removeCommand?: boolean;
  purge: boolean;
  /** Rueckfrage ueberspringen (unpair, bind). */
  bindArg?: string;
  supportArg?: string;
  supportDuration?: number;
  supportAccess?: "verify" | "bypass";
  supportPermission?: "read" | "write";
  supportAreas: string[];
  yes: boolean;
  version: boolean;
  logo?: true | "sixel" | "demo" | "setup";
  logoAction?: (typeof LOGO_ACTIONS)[number];
  lang?: LangCode;
  langArg?: LangCode;
}

export class CliError extends Error {
  constructor(message: string, readonly next?: string) { super(message); }
}

// Never replay free-form arguments (paths, codes or sensitive option values)
// in a shell suggestion. Only suggest a unique, known word.
function suggest<T extends string>(value: string, choices: readonly T[]): T | undefined {
  if (!/^[a-z-]{3,22}$/i.test(value)) return;
  const word = value.toLowerCase();
  const matches = choices.filter(name => {
    if (Math.abs(word.length - name.length) > 1) return false;
    let i = 0;
    while (i < name.length && word[i] === name[i]) i++;
    const extra = word.length > name.length;
    if (word.length !== name.length) return word.slice(i + Number(extra)) === name.slice(i + Number(!extra));
    return word.slice(i+1) === name.slice(i+1) ||
      (word[i] === name[i+1] && word[i+1] === name[i] && word.slice(i+2) === name.slice(i+2));
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function commandHelp(topic?: HelpTopic): string {
  if (topic === "logo" || topic === "live") return "npx @0ps/mcp help " + topic;
  return topic && topic !== "help" ? "npx @0ps/mcp " + topic + " --help" : "npx @0ps/mcp help";
}

function invalidLanguage(lang: CliLang) {
  const allowed = LANGUAGES.map(l => l.code).join(", ");
  return new CliError((lang === "de" ? "Unbekannte Sprache. Möglich sind " : "Unknown language. Choose from ") +
    allowed + ".", commandHelp("language"));
}

// Static descriptions only. A missing value can be followed by another flag
// with credentials, a path or an email address.
const VALUE_HINTS = {
  "--gateway": ["HTTPS-Adresse des Gateways", "gateway HTTPS URL"],
  "--name": ["Name des Geräts", "device name"],
  "--allow": ["Pfad zum freigegebenen Ordner", "shared folder path"],
  "--config": ["Pfad zur Konfigurationsdatei", "configuration file path"],
  "--scope": ["Recht, z. B. read", "scope, e.g. read"],
  "--mode": ["Modus, z. B. ask", "mode, e.g. ask"],
  "--live": ["compact, details oder off", "compact, details or off"],
  "--email": ["E-Mail-Adresse für die Anmeldung", "sign-in email address"],
  "--lang": ["Sprachkürzel, z. B. de", "language code, e.g. en"],
  "--duration": ["Minuten, z. B. 15", "minutes, e.g. 15"],
  "--access": ["Zugriffsart, z. B. verify", "access mode, e.g. verify"],
  "--area": ["Bereich, z. B. documents", "area, e.g. documents"],
  "--permission": ["Berechtigung, z. B. read", "permission, e.g. read"],
} as const;

const OPEN_OPTIONS = ["--no-browser", "--gateway", "--config", "--lang", "--help", "--version"];
const SUPPORT_OPTIONS = ["--access", "--permission", "--duration", "--area"];
const LOGO_ACTIONS = ["install", "status", "remove"] as const;
const OPTION_HINTS = [...Object.keys(VALUE_HINTS), "--no-browser", "--help", "--version", "--logo", "--logo-setup",
  ...LOGO_ACTIONS.map(action => "--logo-" + action)];

/** Kein Argument (oder nur Flags) = koppeln + verbinden. */
export function parseArgs(argv: string[], lang: CliLang = cliLang()): CliOptions {
  const de = lang === "de";
  const opts: CliOptions = { command: "connect", allow: [], scopes: [], supportAreas: [], noBrowser: false, purge: false, yes: false, version: false };
  if (argv.length === 1) {
    if (argv[0] === "--logo") return { ...opts, logo: true };
    if (argv[0] === "--logo-setup") return { ...opts, logo: "setup" };
    if (argv[0] === "--logo=demo") return { ...opts, logo: "demo" };
    if (argv[0] === "--logo=sixel") return { ...opts, logo: "sixel" };
    const logoAction = LOGO_ACTIONS.find(action => argv[0] === "--logo-" + action);
    if (logoAction) return { ...opts, logoAction };
  }
  let i = 0;
  if (argv.length > 0 && !argv[0].startsWith("-")) {
    if (argv[0] === "logo" || argv[0] === "live")
      throw new CliError(de ? "Das ist ein Hilfethema." : "This is a help topic.", commandHelp(argv[0]));
    const cmd = argv[0] as Command;
    if (!COMMANDS.includes(cmd)) {
      const suggestion = suggest(cmd, COMMANDS);
      const direct = suggestion && ["status", "doctor", "check", "help"].includes(suggestion);
      const next = argv[0] === "teams"
        ? (de ? "Teams im Browser öffnen" : "Open Teams in your browser") + "\nnpx @0ps/mcp open team"
        : suggestion ? (de ? "Meintest du " : "Did you mean ") + suggestion + "?\n" +
          (direct ? "npx @0ps/mcp " + suggestion : commandHelp(suggestion)) : commandHelp();
      throw new CliError(de ? "Unbekannter Befehl." : "Unknown command.", next);
    }
    opts.command = cmd;
    i = 1;
    if (cmd === "help" && argv[i] === "all") {
      opts.helpAll = true;
      i++;
    } else if (cmd === "help" && argv[i] && !argv[i].startsWith("-")) {
      const topic = HELP_TOPICS.find(name => name === argv[i]);
      i++;
      if (!topic) throw new CliError(de ? "Unbekanntes Hilfethema." : "Unknown help topic.",
        commandHelp(suggest(argv[i - 1], HELP_TOPICS)));
      if (topic !== "help") opts.helpTopic = topic;
    }
    if (cmd === "setup" && argv[i] === "remove") { opts.removeCommand = true; i++; }
    // Update the agent on this machine with its saved settings only.
    if (cmd === "update" && argv.length > 1 &&
        !(argv.length === 2 && ["--help", "-h", "--version", "-v"].includes(argv[1]))) {
      throw new CliError(lang === "de"
        ? `Update ohne weitere Optionen ausführen. Verwende ${UPDATE_COMMAND}`
        : `Run the update without extra options. Use ${UPDATE_COMMAND}`);
    }
    if (cmd === "projects" && argv[i] === "demo") {opts.projectDemo=true; i++}
    if (cmd === "open") {
      const target = argv[i] && !argv[i].startsWith("-") ? argv[i++] : "console";
      const page = WEB_PAGES.find(name => name === target);
      if (!page) {
        const suggested = suggest(target, WEB_PAGES);
        throw new CliError((de ? "Bereich wählen" : "Choose a page") + " (" + WEB_PAGES.join(", ") + ")",
          suggested ? "npx @0ps/mcp open " + suggested : commandHelp("open"));
      }
      opts.webPage = page;
    }
    if (cmd === "folders" && argv[i] === "list") {
      opts.foldersList = true; i++;
    } else if (cmd === "folders" && argv[i] === "check") {
      opts.foldersCheck = true; i++;
      if (argv[i] !== undefined && !argv[i].startsWith("-")) {
        const path = argv[i++];
        if (!path.trim() || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(path))
          throw new CliError(de ? "Ungültiger Ordnerpfad." : "Invalid folder path.", commandHelp("folders"));
        opts.folderPath = path;
      }
    }
    if (cmd === "team" && argv[i] && !argv[i].startsWith("-") && argv[i] !== "off") {
      if (argv[i] === "open") throw new CliError(de ? "Zum Öffnen steht open vor team." :
        "Put open before team to open the browser.", "npx @0ps/mcp open team");
      throw new CliError(lang === "de" ? "Bei team ist nur der Zusatz off möglich." :
        "The only subcommand for team is off.", "npx @0ps/mcp team --help");
    }
    if (cmd === "team" && argv[i] === "off") {
      opts.teamOff = true; i++;
    }
    if (cmd === "mode" && argv[i] && !argv[i].startsWith("-")) {
      const mode = normalizePermissionMode(argv[i]);
      if (!mode) throw new CliError(lang === "de" ? `Unbekannter Modus (erlaubt: folder-bypass, system-bypass, ask, read-only, custom)` : `Unknown mode (allowed: folder-bypass, system-bypass, ask, read-only, custom)`);
      opts.modeArg = mode; i++;
    }
    if (cmd === "language" && argv[i] && !argv[i].startsWith("-")) {
      const langCode = normalizeLang(argv[i]);
      if (!langCode) throw invalidLanguage(lang);
      opts.langArg = langCode; i++;
    }
    if ((cmd === "support"||cmd==="gast"||cmd==="diagnose") && argv[i] && !argv[i].startsWith("-")) {
      opts.supportArg = argv[i]; i++;
    }
    if (cmd === "bind" && argv[i] && !argv[i].startsWith("-")) {
      const app = argv[i].toLowerCase();
      if (!["claude", "chatgpt", "codex", "cursor", "all"].includes(app)) {
        throw new CliError(de
          ? "Unbekannte App (claude, chatgpt, codex, cursor, all)"
          : "Unknown app (claude, chatgpt, codex, cursor, all)", commandHelp("bind"));
      }
      opts.bindArg = app; i++;
    }
  }
  const help = commandHelp(opts.helpTopic ?? (argv[0]?.startsWith("-") ? undefined : opts.command));
  const setup = opts.command === "setup" || opts.helpTopic === "setup";
  const folders = opts.command === "folders" || opts.helpTopic === "folders";
  // Keep restrictions in effect even when --help changes opts.command.
  const topic = opts.helpTopic ?? opts.command;
  const watch = topic === "watch";
  const languageOnly = topic === "menu" || topic === "display" || topic === "logo" || topic === "live";
  // A device connection must never silently ignore limits meant for temporary support.
  const acceptsSupport = ["support", "gast", "diagnose", "help"].includes(opts.command) ||
    argv.includes("--help") || argv.includes("-h");
  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      if (opts.command !== "help" && !argv[0].startsWith("-")) opts.helpTopic = opts.command;
      opts.command = "help";
      continue;
    }
    if (setup && !/^--lang(?:=|$)/.test(arg)) {
      throw new CliError(de ? "Verwende setup oder setup remove. Nur --lang ist möglich."
        : "Use setup or setup remove. Only --lang is supported.", help);
    }
    // Folder edits always require a local preview and confirmation.
    if (folders && !/^--(?:config|lang)(?:=|$)/.test(arg)) {
      throw new CliError(de
        ? "Verwende folders, folders list oder folders check [PFAD]. Nur --config und --lang sind möglich."
        : "Use folders, folders list or folders check [PATH]. Only --config and --lang are supported.", help);
    }
    if (arg === "--version" || arg === "-v") { opts.version = true; continue; }
    if (languageOnly && !/^--lang(?:=|$)/.test(arg)) {
      throw new CliError(de ? "Hier ist nur die Sprachwahl mit --lang möglich."
        : "Only --lang is available here.", help);
    }
    if (watch && !/^--(?:config|lang|live)(?:=|$)/.test(arg)) {
      throw new CliError(de ? "Für watch sind nur --config, --lang und --live verfügbar."
        : "Use watch with --config, --lang or --live only.", help);
    }
    if (arg === "--no-browser") { opts.noBrowser = true; continue; }
    if (!arg.startsWith("-")) throw new CliError(de
      ? "Hier steht ein zusätzliches Argument. Prüfe die Reihenfolge und setze Pfade mit Leerzeichen in Anführungszeichen."
      : "Unexpected extra argument. Check the order and quote paths that contain spaces.", help);
    if (opts.command === "projects") {
      const flag=arg.split("=",1)[0];
      if(!opts.projectDemo&&(flag==="--team"||flag==="--device")){
        const key=flag==="--team"?"preferredTeamId":"projectDeviceId";
        const id=arg===flag?argv[++i]:arg.slice(flag.length+1);
        // Portal selections identify a team and, optionally, its intended host. Neither grants access.
        if(opts[key]===undefined && id?.length===36 && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)){
          opts[key]=id;
          continue;
        }
      }
      throw new CliError(de
        ? "Kopiere den Befehl aus «Teamgeräte» oder starte projects ohne Teamauswahl. Die Demo unterstützt keine Team-ID."
        : "Copy the command from Team devices or run projects without a team. The demo does not accept a team ID.", help);
    }
    const open = opts.command === "open";
    if (!open && arg === "--purge") { opts.purge = true; continue; }
    if (!open && (arg === "--yes" || arg === "-y")) { opts.yes = true; continue; }
    // --flag=wert und --flag wert beide akzeptieren.
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (flag === "--logo" || flag === "--logo-setup" || LOGO_ACTIONS.some(action => flag === "--logo-" + action))
      throw new CliError(de ? `Verwende ${flag} allein.` : `Use ${flag} on its own.`, "npx @0ps/mcp " + flag);
    if (!acceptsSupport && SUPPORT_OPTIONS.includes(flag)) {
      if (flag === "--permission" && (opts.command === "connect" || opts.command === "run" || opts.command === "install")) {
        throw new CliError(de
          ? "--permission gilt nur für Support. Für ein eigenes Gerät wählst du mit --mode read-only den Lesemodus."
          : "--permission only applies to support. Use --mode read-only for read access on your own device.", commandHelp("mode"));
      }
      throw new CliError(de
        ? `${flag} gilt nur für support, gast und diagnose. Es wurde nichts geändert.`
        : `${flag} only applies to support, gast and diagnose. Nothing was changed.`, commandHelp("support"));
    }
    if (!Object.hasOwn(VALUE_HINTS, flag) || (open && !OPEN_OPTIONS.includes(flag))) {
      const hints = open ? OPEN_OPTIONS : acceptsSupport ? OPTION_HINTS : OPTION_HINTS.filter(name => !SUPPORT_OPTIONS.includes(name));
      const suggestion = suggest(flag, hints);
      const hint = suggestion ? (de ? "Meintest du " : "Did you mean ") + suggestion + "?\n" : "";
      const reason = open ? (de ? "Für open sind nur --no-browser, --gateway, --config und --lang verfügbar."
        : "Use open with --no-browser, --gateway, --config or --lang only.")
        : (de ? "Unbekannte Option." : "Unknown option.");
      throw new CliError(reason, hint + help);
    }
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (!value?.trim() || (eq < 0 && /^(?:--|-[hyv]$)/.test(value))) {
      const expected = watch && flag === "--live" ? (de ? "compact oder details" : "compact or details")
        : VALUE_HINTS[flag as keyof typeof VALUE_HINTS][de ? 0 : 1];
      throw new CliError((de ? `Option ${flag} braucht einen Wert` : `Option ${flag} needs a value`) +
        " (" + expected + ").", help);
    }
    if (watch && flag === "--config" && (opts.config !== undefined || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))) {
      throw new CliError(de ? "Wähle mit --config genau eine Profildatei." : "Choose one profile file with --config.", help);
    }
    if (watch && flag === "--live") {
      if (opts.live || (value !== "compact" && value !== "details"))
        throw new CliError(de ? "Wähle für watch einmal --live compact oder --live details."
          : "For watch, choose --live compact or --live details once.", help);
      opts.live = value;
    }
    else if (flag === "--live") {
      if (!["connect","run","team"].includes(opts.command) || opts.teamOff)
        throw new CliError(de ? "--live gilt beim Verbinden eines Geräts und bei watch." :
          "Use --live when connecting a device or with watch.", commandHelp("live"));
      if (opts.live || (value !== "compact" && value !== "details" && value !== "off"))
        throw new CliError(de ? "Wähle einmal --live compact, details oder off." :
          "Choose --live compact, details or off once.", commandHelp("run"));
      opts.live = value;
    }
    else if (flag === "--gateway") opts.gateway = value;
    else if (flag === "--name") opts.name = value;
    else if (flag === "--allow") opts.allow.push(value);
    else if (flag === "--config") opts.config = value;
    else if (flag === "--email") opts.email = value;
    else if (flag === "--lang") {
      const langCode = normalizeLang(value);
      if (!langCode) throw invalidLanguage(lang);
      opts.lang = langCode;
    }
    else if (flag === "--duration") {
      const minutes=Number(value);
      if(value!=="0" && ![15,30,60,120].includes(minutes)) throw new CliError(lang==="de"?`Unbekannte Laufzeit (erlaubt: 0, 15, 30, 60, 120)`:`Unknown duration (allowed: 0, 15, 30, 60, 120)`);
      opts.supportDuration=minutes;
    }
    else if (flag === "--access") {
      if(value!=="verify"&&value!=="bypass") throw new CliError(lang==="de"?`Unbekannte Zugriffsart (erlaubt: verify, bypass)`:`Unknown access mode (allowed: verify, bypass)`);
      opts.supportAccess=value;
    }
    else if (flag === "--permission") {
      if(value!=="read"&&value!=="write") throw new CliError(lang==="de"?`Unbekannte Berechtigung (erlaubt: read, write)`:`Unknown permission (allowed: read, write)`);
      opts.supportPermission=value;
    }
    else if (flag === "--area") opts.supportAreas.push(value);
    else if (flag === "--mode") {
      const mode = normalizePermissionMode(value);
      if (!mode) throw new CliError(lang === "de" ? `Unbekannter Modus (erlaubt: folder-bypass, system-bypass, ask, read-only, custom)` : `Unknown mode (allowed: folder-bypass, system-bypass, ask, read-only, custom)`);
      opts.mode = mode;
    }
    else if (flag === "--scope") {
      if (!(SCOPES as readonly string[]).includes(value)) {
        throw new CliError(lang === "de" ? `Unbekannter Scope (erlaubt: ${SCOPES.join(", ")})` : `Unknown scope (allowed: ${SCOPES.join(", ")})`);
      }
      if (!opts.scopes.includes(value)) opts.scopes.push(value);
    }
  }
  if(opts.projectDeviceId && !opts.preferredTeamId)
    throw new CliError(de?"--device benötigt --team.":"--device requires --team.",help);
  return opts;
}

// Check the chosen computer before sign-in, profile changes or opening a browser.
export function checkProjectDevice(expected:string|undefined,profile:{deviceId:string;token?:string}|null,lang:CliLang){
  if(expected!==undefined && (expected!==profile?.deviceId || !isCredential(profile.token)))
    throw new CliError(lang==="de"?
      "Dieses Terminal gehört nicht zum ausgewählten Gerät. Führe den Befehl auf dem gewählten Computer aus.":
      "This terminal does not match the selected device. Run the command on the computer you selected.",
      "npx @0ps/mcp status");
}

export function resolveGateway(flag: string | undefined, env: Record<string, string | undefined>, configGateway?: string, lang: CliLang = cliLang(env)): string {
  const raw = flag ?? env.LB_GATEWAY ?? configGateway ?? DEFAULT_GATEWAY;
  return gatewayAddress(raw, lang);
}

export function gatewayAddress(raw: string, lang: CliLang = "en"): string {
  const bad = () => new CliError(lang === "de"
    ? "Verwende eine HTTPS-Adresse ohne Anmeldedaten, Parameter oder Fragment. HTTP ist nur lokal möglich."
    : "Use an HTTPS gateway URL without credentials, query or fragment. HTTP is local only.",
    "npx @0ps/mcp help");
  if (typeof raw !== "string" || !/^https?:\/\/[^/]/i.test(raw) || /[\s\\\p{Cc}\p{Cf}"?#@]/u.test(raw)) throw bad();
  let url: URL;
  try { url = new URL(raw); } catch { throw bad(); }
  if (url.protocol !== "https:" && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(raw)) throw bad();
  return url.pathname === "/mcp" || url.pathname === "/mcp/" ? url.origin : url.href.replace(/\/+$/, "");
}

export function checkGatewayForAccount(gateway: string, saved?: string, lang: CliLang = "en"): void {
  if (gateway !== gatewayAddress(saved ?? DEFAULT_GATEWAY, lang))
    throw new CliError(lang === "de"
      ? "Anderes Gateway erkannt. Verwende dafür eine eigene Datei mit --config."
      : "Gateway changed. Use --config with a separate file for this gateway.",
      (lang === "de" ? "Prüfe das gespeicherte Gateway ohne --gateway und ohne LB_GATEWAY." :
        "Check the saved gateway without --gateway or LB_GATEWAY.") + "\nnpx @0ps/mcp status");
}

/** Plattformgerechter Config-Pfad (ohne --config-Override). */
export function configPathFor(
  platform: string,
  home: string,
  env: Record<string, string | undefined>,
): string {
  if (platform === "win32") {
    const base = env.APPDATA ?? join(home, "AppData", "Roaming");
    return join(base, "LocalBridge", "config.json");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "LocalBridge", "config.json");
  }
  const base = env.XDG_CONFIG_HOME ?? join(home, ".config");
  return join(base, "localbridge", "config.json");
}

/** Alter Pfad vor dem kurzen Flow; wird gelesen, falls der neue fehlt. */
export function legacyConfigPath(home: string): string {
  return join(home, ".config", "localbridge-agent", "config.json");
}

/**
 * Standard-Freigabeordner: ~/Dokumente, sonst ~/Documents, sonst Home.
 * `exists` wird injiziert, damit die Logik ohne echtes FS testbar ist.
 */
export function defaultAllowedDir(home: string, exists: (p: string) => boolean): string {
  for (const name of ["Dokumente", "Documents"]) {
    const candidate = join(home, name);
    if (exists(candidate)) return candidate;
  }
  return home;
}

export interface BrowserCommand { command: string; args: string[] }

/** Befehl zum Oeffnen einer URL pro Plattform (reine Funktion). */
export function browserCommand(platform: string, url: string): BrowserCommand | null {
  if (platform === "linux") return { command: "xdg-open", args: [url] };
  if (platform === "darwin") return { command: "open", args: [url] };
  if (platform === "win32") return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url] };
  return null;
}

export { terminalLogo };

export const LANGUAGES = [
  { code: "en", name: "English" }, { code: "de", name: "Deutsch" },
  { code: "fr", name: "Français" }, { code: "it", name: "Italiano" },
  { code: "es", name: "Español" }, { code: "pt", name: "Português" },
  { code: "nl", name: "Nederlands" }, { code: "pl", name: "Polski" },
  { code: "ja", name: "日本語" }, { code: "zh", name: "中文" },
] as const;
export type LangCode = (typeof LANGUAGES)[number]["code"];
export function normalizeLang(value: string | undefined): LangCode | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase().replace("_", "-");
  return LANGUAGES.find((l) => l.code === v || v.startsWith(l.code + "-") || l.name.toLowerCase() === v)?.code;
}
export const languageName = (code: LangCode): string => LANGUAGES.find((l) => l.code === code)?.name ?? code;
export function parseLanguageAnswer(answer: string): LangCode | undefined {
  const a = answer.trim().toLowerCase();
  if (!a) return "en";
  const n = Number(a);
  if (Number.isInteger(n) && n >= 1 && n <= LANGUAGES.length) return LANGUAGES[n - 1].code;
  return normalizeLang(a);
}
export function languageChoiceText(current?: LangCode): string {
  const lines = LANGUAGES.map((l, i) => `  ${i + 1}) ${l.name} (${l.code})`);
  if (current === "de") return ["Sprache wählen", ...lines,
    `Sprache [1-${LANGUAGES.length} oder Kürzel, Enter für Deutsch] `].join("\n");
  return ["Choose your language:", ...lines,
    `Language [1-${LANGUAGES.length} or code, Enter = ${current ? languageName(current) : "English"}]: `].join("\n");
}
export function languageSavedText(code: LangCode): string {
  const texts: Record<LangCode, string> = {
    en: "Language saved: English. Change anytime: 0ps language",
    de: "Sprache gespeichert: Deutsch. Ändern jederzeit: 0ps language",
    fr: "Langue enregistrée : Français. Changer : 0ps language",
    it: "Lingua salvata: Italiano. Cambia con: 0ps language",
    es: "Idioma guardado: Español. Cambiar con: 0ps language",
    pt: "Idioma guardado: Português. Alterar com: 0ps language",
    nl: "Taal opgeslagen: Nederlands. Wijzigen met: 0ps language",
    pl: "Język zapisany: Polski. Zmień przez: 0ps language",
    ja: "言語を保存しました: 日本語。変更: 0ps language",
    zh: "语言已保存：中文。更改：0ps language",
  };
  return texts[code].replace("0ps language", "npx @0ps/mcp language");
}
/** Explizite Wahl vor System-Sprache. Im Terminal deutsch oder englisch. */
export function effectiveLang(env: NodeJS.ProcessEnv = process.env, saved?: LangCode,
  systemLocale = () => process.platform === "win32" && env === process.env ? Intl.DateTimeFormat().resolvedOptions().locale : ""): LangCode {
  const choice = normalizeLang(env.OPS_LANG ?? env["0PS_LANG"]) ?? saved;
  if (choice) return choice;
  // A native Windows console normally has no LANG, even on a German desktop.
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || systemLocale();
  return normalizeLang(locale.split(/[.@]/, 1)[0]) ?? "en";
}
export type CliLang = "en" | "de";
export const cliLang = (env: Record<string, string | undefined> = process.env, saved?: LangCode): CliLang =>
  effectiveLang(env, saved) === "de" ? "de" : "en";

/** Liegt ein Befehl im PATH? exists wird injiziert (cli bleibt I/O-frei). */
export function commandOnPath(name: string, pathEnv: string | undefined, exists: (p: string) => boolean, win = false): boolean {
  if (!pathEnv) return false;
  const sep = win ? ";" : ":";
  const names = win ? [name + ".cmd", name + ".exe", name + ".com", name + ".bat", name + ".ps1", name] : [name];
  // npm exec prepends temporary bins that vanish when the user returns to the shell.
  return pathEnv.split(sep).map(dir => win ? dir.replace(/^"|"$/g, "") : dir).filter(dir => dir && !/(?:^|[\\/])node_modules[\\/]\.bin[\\/]?$/i.test(dir)).some((dir) => names.some((n) => exists(win ? dir + "\\" + n : join(dir, n))));
}

/** Marker im Shim, damit wir nur unsere eigene Datei anfassen. */
export const SHIM_MARKER = "0ps shim – von 0ps angelegt, nicht von Hand bearbeiten";
export interface ShimPlan {
  action: "create" | "ours" | "legacy" | "foreign";
  path: string;
  dir: string;
  content: string;
  /** true, wenn das Shim-Verzeichnis nicht im PATH liegt. */
  pathHint: boolean;
  win: boolean;
}
/** Exact previous launcher for explicit migration. Never create a new npx proxy. */
export function shimContent(win = false): string {
  return win
    ? `@echo off
rem ${SHIM_MARKER}
npx -y @0ps/mcp@latest %*
`
    : `#!/bin/sh
# ${SHIM_MARKER}
exec npx -y @0ps/mcp@latest "$@"
`;
}
/** Keep paths out of cmd.exe syntax and pass POSIX arguments unchanged. */
export function planShim(opts: {
  platform: string; home: string; pathEnv?: string; existing: string | null; entry: string;
}): ShimPlan {
  const win = opts.platform === "win32";
  const dir = win ? opts.home + "\\.local\\bin" : join(opts.home, ".local", "bin");
  const path = win ? dir + "\\0ps.cmd" : join(dir, "0ps");
  const norm = (d:string) => win ? d.replace(/^"|"$/g,"").replace(/\//g,"\\").replace(/\\+$/, "").toLowerCase()
    : d.replace(/\/+$/, "");
  const inPath = (opts.pathEnv ?? "").split(win ? ";" : ":").some(d => norm(d) === norm(dir));
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(opts.entry)) throw Error("invalid launcher path");
  const content = win
    ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\nfor %%N in (node.exe) do set "opsnode=%%~$PATH:N"\r\n' +
      'if not defined opsnode (echo 0ps requires Node.js 20+ on PATH 1>&2 & exit /b 1)\r\n' +
      '"%opsnode%" "%APPDATA%\\LocalBridge\\cli-app\\agent.js" %*\r\n'
    : "#!/bin/sh\nexec node '" + opts.entry.replace(/'/g, "'\\''") + "' \"$@\"\n";
  const action = opts.existing === null ? "create" : opts.existing === content ? "ours"
    : opts.existing === shimContent(win) ? "legacy" : "foreign";
  return { action, path, dir, content, pathHint: !inPath, win };
}

/** Avoid changing startup files or rewriting the user's PATH. */
export function shimPathHint(plan: ShimPlan, lang: CliLang = "en"): string {
  if (plan.win) return lang === "de"
    ? "Suche in Windows nach «Umgebungsvariablen für dieses Konto bearbeiten».\n" +
      "Wähle bei den Benutzervariablen «Path», dann «Bearbeiten» und «Neu».\n" + plan.dir +
      "\nBestätige mit OK. Öffne ein neues Terminal und prüfe den Befehl.\nwhere.exe 0ps"
    : "Search Windows for “Edit environment variables for your account”.\n" +
      "Under User variables select Path, then Edit and New.\n" + plan.dir +
      "\nConfirm with OK. Open a new terminal and check the command.\nwhere.exe 0ps";
  return (lang === "de"
    ? "Für diese Sitzung im Terminal ausführen. Für alle Sitzungen die Zeile in ~/.zshrc oder ~/.bashrc übernehmen."
    : "Run in this terminal. For future sessions, add the line to ~/.zshrc or ~/.bashrc.") +
    '\nexport PATH="$HOME/.local/bin:$PATH"';
}

/** Kurze Tipps fuer Start / laeuft-schon / nach Logout. Ohne globale
 *  Installation immer die npx-Form, sonst gibt es "command not found". */
export function tipsText(lang: CliLang = "en", installed = false, includeUpdate = true): string {
  const c = installed ? "0ps" : "npx @0ps/mcp";
  const pad = installed ? "    " : "";
  if (lang === "de") return [
    "Tipps (im Terminal ausführen):",
    `  ${c} status${pad}    Kopplung, Login und Modus anzeigen`,
    `  ${c} check${pad}     Verbindung testen`,
    ...(includeUpdate ? [`  ${UPDATE_COMMAND}    Eigenen Agenten aktualisieren`] : []),
    `  ${c} help${pad}      Schnellübersicht und Beispiele`,
    `  ${c} logout${pad}    Ausloggen (Gerät bleibt gekoppelt)`,
    `  ${c} unpair${pad}    Gerät entfernen (fragt vorher nach)`,
    ...(installed ? [] : ["  npx @0ps/mcp setup    0ps-Befehl und Schriften einrichten"]),
  ].join("\n");
  return [
    "Tips (run in your terminal):",
    `  ${c} status${pad}    Show pairing, login and mode`,
    `  ${c} check${pad}     Test the connection`,
    ...(includeUpdate ? [`  ${UPDATE_COMMAND}    Update the agent on your own device`] : []),
    `  ${c} help${pad}      Quick guide and examples`,
    `  ${c} logout${pad}    Sign out (device stays paired)`,
    `  ${c} unpair${pad}    Remove this device (asks first)`,
    ...(installed ? [] : ["  npx @0ps/mcp setup    Set up the 0ps command and fonts"]),
  ].join("\n");
}

/** Keep every example on a separate line. Never include values from argv. */
function topicHelp(topic: Exclude<HelpTopic, "help">, lang: CliLang, width: number, opts: ColorOpts): string {
  const lines = [paintHeading("0ps  ·  " + topic, opts)];
  const example = (args: string, de: string, en: string) => {
    const command = args === "update" ? UPDATE_COMMAND : "npx @0ps/mcp" + (args ? " " + args : "");
    const indent = command.length + 2 <= width ? "  " : "";
    lines.push("", wrapText(lang === "de" ? de : en, width), indent + (styledTerminal(opts) ? paintLogo(command, opts) : command));
  };
  switch (topic) {
    case "menu":
      example("menu", "Öffne das Menü im Terminal und wähle eine Aufgabe für dein Standardprofil.",
        "Open the terminal menu and choose a task for your default profile.");
      example("display", "Anzeige für die nächsten Starts anpassen.", "Adjust the display for future starts.");
      example("watch", "Aktivität eines laufenden Agenten ansehen.", "View activity from a running agent.");
      break;
    case "watch":
      example("watch", "Im zweiten Terminal die Aktivität des laufenden Agenten mitlesen. Strg+C beendet nur die Ansicht.",
        "View the running agent’s activity in a second terminal. Ctrl+C closes only the viewer.");
      example("watch --live details", "Mehr Einträge und bei genügend Platz die Kategorien anzeigen. Mit --live compact zur kurzen Ansicht wechseln.",
        "Show more rows and categories when space allows. Use --live compact for the short view.");
      lines.push("", wrapText(lang === "de"
        ? "Leertaste pausiert nur die Ansicht. Mit ↑ und ↓ blätterst du durch bis zu 100 Einträge. / sucht nach Werkzeugnamen, Enter übernimmt die Suche. F zeigt nur Probleme, D wechselt die Ansicht, H zeigt die Hilfe. Esc führt zurück zur Liveansicht. Q schliesst das Fenster."
        : "Space pauses only the viewer. Use ↑ and ↓ to review up to 100 entries. / searches tool names, Enter applies the search. F shows problems, D switches views, H shows help. Esc returns to live activity. Q closes the viewer.",width));
      lines.push("", wrapText(lang === "de"
        ? "Nutze für ein anderes Profil dieselbe Datei mit --config wie beim Start des Agenten. Freigaben bleiben beim Agenten."
        : "For a different profile, use the same --config file as the running agent. Approvals stay with the agent.", width));
      break;
    case "display":
      example("display", "Live-Protokoll, Rahmen, Hintergrund und Logo für die nächsten Starts wählen oder zurücksetzen. Enter geht zurück.",
        "Choose or reset live activity, the border, background and logo for future starts. Press Enter to go back.");
      example("--logo=demo", "Logo, Codes und Meldungen mit Beispieldaten ansehen.", "Preview the logo, codes and messages with sample data.");
      example("--logo-setup", "Bei automatischer Logo-Auswahl das Bild für dieses Terminal testen.",
        "With automatic logo selection, test image mode for this terminal.");
      break;
    case "logo":
      example("--logo", "Aktuelles Logo allein anzeigen.", "Preview the current logo on its own.");
      example("--logo-status", "Prüfen, welche Darstellung dein Terminal unterstützt.", "Check which display modes your terminal supports.");
      example("display", "Automatik, kompaktes Logo oder Textgrafik auswählen.", "Choose automatic mode, a compact logo or text art.");
      example("--logo-setup", "Bild in einem unterstützten Terminal testen oder die Auswahl zurücksetzen. Diesen Befehl allein ausführen.",
        "Test image mode in a supported terminal or reset your choice. Run this command on its own.");
      break;
    case "live":
      example("watch", "Agent läuft schon? Öffne das Live-Protokoll in einem zweiten Terminal.",
        "Agent already running? Open live activity in a second terminal.");
      example("--live compact", "Gerät mit kompakter Ansicht verbinden. Das Protokoll zeigt Werkzeuge und Ergebnisse ohne Pfade oder Dateiinhalte.",
        "Connect with a compact view. The log shows tools and outcomes without paths or file contents.");
      example("--live details", "Beim Verbinden mehr Einträge und auf breiten Bildschirmen Kategorien anzeigen.",
        "Connect with more rows and, on wider screens, categories.");
      example("--live off", "Beim Verbinden das Protokoll für diesen Start ausblenden. Mit display speicherst du deine bevorzugte Ansicht.",
        "Connect with the log hidden for this run. Use display to save your preferred view.");
      break;
    case "projects":
      example("projects", "Ordner im Browser wählen. Bei Bedarf im Terminal anmelden. Dein Geräteagent kann weiterlaufen.",
        "Choose a folder in your browser. Sign in at the terminal prompt if needed. Your device agent can stay running.");
      lines.push("", wrapText(lang === "de" ?
        "Der Befehl aus «Teamgeräte» enthält --team und wählt das Team vor. Mit --device prüft 0ps auch den gewählten Computer. Die Freigabe braucht deine Bestätigung." :
        "The --team option from Team devices preselects the team. With --device, 0ps also checks the selected computer. You still need to confirm sharing.", width));
      example("open devices", "Wähle «Meine Geräte», um den Ordner nur mit deinem Konto zu verbinden.",
        "Choose “My devices” to connect the folder to your account only.");
      example("open team", "Wähle «Teamgeräte», um den Ordner einem Projekt zuzuordnen. Prüfe Team und Rechte. Bestätige im Terminal und dann im Konto unter «Projekt hinzufügen».",
        "Choose “Team devices” to link a folder to a project. Review the team and permissions. Confirm in the terminal, then choose Add project in your account.");
      example("projects demo", "Mit Beispieldaten ausprobieren. Keine Verbindung zum Konto.",
        "Try sample data without connecting to your account.");
      break;
    case "setup":
      example("setup", "Den lokalen Befehl 0ps und passende Schriften einzeln einrichten. Kopplung und Autostart bleiben unverändert.",
        "Choose a local 0ps command and supported fonts separately. Pairing and startup settings stay the same.");
      example("setup remove", "Den lokalen Befehl entfernen. Schriften und Kopplung bleiben erhalten.",
        "Remove the local command. Keep your fonts and pairing.");
      example("--logo-setup", "Bild testen oder die Anzeige für dieses Terminal zurücksetzen.", "Test image mode or reset this terminal’s display.");
      example("--logo-status", "Anzeige prüfen und passende Hilfe erhalten.", "Check the display and get specific help.");
      if ((opts.platform ?? process.platform) === "win32") {
        lines.push("", wrapText(lang === "de" ? "Wird 0ps nicht gefunden? Öffne nach der Einrichtung ein neues Fenster und prüfe den Suchpfad." :
          "If 0ps is missing, open a new window after setup and check your PATH.", width), "  where.exe 0ps",
          wrapText(lang === "de" ? "Falls PowerShell npx.ps1 blockiert, verwende die CMD-Datei." :
            "If PowerShell blocks npx.ps1, use the CMD launcher.", width), "  npx.cmd @0ps/mcp check");
      }
      break;
    case "folders":
      example("folders list", "Eigene Ordner, lokalen Team-Ordner und gespeicherte Rechte nur anzeigen. Die Ausgabe enthält Pfade.",
        "View your folders, the local team folder and saved permissions. The output includes paths.");
      example("folders check", "Prüfe mit der Terminal-Anmeldung Agent-Version und aktive Rechte. Hänge einen Pfad an, um nur diesen Ordner zu prüfen. Der Pfad bleibt lokal.",
        "Sign in to check the agent version and active permissions. Append a path to check one folder. The path stays local.");
      example("folders", "Zum Speichern Agenten beenden. Mit 6 und den Pfeiltasten wählst du einen Ordner aus. U nimmt die letzte Änderung zurück. Prüfe die Vorschau mit 5 und bestätige das Speichern.",
        "Stop the agent to save. Use 6 and the arrow keys to select a folder. U undoes the last edit. Review the preview with 5 and confirm to save.");
      example("open team", "Lokale Änderungen erteilen keine neuen Mitgliedsrechte. Prüfe die Freigaben pro Mitglied im Browser.",
        "Local changes grant no new member permissions. Review each member’s access in the browser.");
      break;
    case "team":
      example("open team", "Projekte, Mitglieder und Freigaben im Browser verwalten. Für einen einzelnen Ordner kannst du den Assistenten unter «Teamgeräte» nutzen.",
        "Manage projects, members and access in the browser. For an individual folder, use the wizard under Team devices.");
      example("status", "Vor lokalen Änderungen den Agenten beenden. Im ursprünglichen Terminal Strg+C drücken. Bei Autostart zuerst den Dienst prüfen.",
        "Stop the agent before local changes. Press Ctrl+C in the original terminal. For autostart, check the service first.");
      example("team", "Team-Modus am Gerät einrichten. Ordner im Terminal bestätigen, dann im Browser das Team wählen und das Projekt zuordnen. Mit «folders check» die Zugriffe prüfen.",
        "Set up team mode on the device. Confirm the folder in the terminal, then choose the team and link the project in the browser. Use “folders check” to review access.");
      example("team off", "Teamzugriff lokal beenden. Das Gerät bleibt mit deinem Konto gekoppelt.",
        "Turn off local team access. The device stays paired to your account.");
      break;
    case "open":
      example("open", "Dashboard öffnen. Mit --no-browser nur die Adresse anzeigen.", "Open the dashboard. Add --no-browser to print the URL only.");
      example("open devices", "«Meine Geräte» mit den zugehörigen Ordnern öffnen.", "Open My devices to see your devices and their folders.");
      example("open team", "Teams, Projekte und Mitglieder anzeigen.", "View teams, projects and members.");
      example("open sessions", "Terminal-Sitzungen prüfen und widerrufen.", "Review and revoke terminal sessions.");
      example("open login", "Auf der Website anmelden.", "Sign in to the website.");
      example("open admin", "Verwaltung für berechtigte Konten öffnen.", "Open administration for authorised accounts.");
      break;
    case "connect":
    case "run":
    case "install":
      example("status", "Vor einer Änderung die bisher freigegebenen Ordner prüfen.",
        "Before changing access, review the folders already shared.");
      if (topic === "install")
        example("install", "Gerät bei Bedarf koppeln und Autostart einrichten.", "Pair if needed and set up autostart.");
      else
        example(topic, "Gerät bei Bedarf koppeln und verbinden. Terminal offen lassen. Strg+C trennt die Verbindung.",
          "Pair if needed and connect. Keep the terminal open. Ctrl+C disconnects.");
      example(topic + " --allow ./A --allow ./B",
        "Beim eigenen Gerät ersetzt --allow die gespeicherte Ordnerliste. Gib alle Ordner, die du behalten willst, im selben Aufruf an. Ersetze ./A und ./B durch deine Pfade.",
        "On a personal device, --allow replaces the saved folder list. Include every folder you want to keep in the same command. Replace ./A and ./B with your paths.");
      if (topic === "install")
        example("status", "Anschliessend den Dienst prüfen.", "Then check the service.");
      else
        example("check", "Verbindung in einem zweiten Terminal prüfen.", "Test the connection in a second terminal.");
      if (topic !== "install") lines.push("", wrapText(lang === "de"
        ? "Mit --live details siehst du mehr Einträge. Mit --live off blendest du das Protokoll für diesen Start aus. Läuft der Agent schon, öffne watch in einem zweiten Terminal."
        : "Use --live details for more rows or --live off to hide the log for this run. If the agent is running, open watch in a second terminal.",width));
      break;
    case "login":
      example("login", "Im Terminal mit Google oder E-Mail-Code anmelden. Eine Vergleichsnummer nur bei Übereinstimmung bestätigen.",
        "Sign in to the terminal with Google or an email code. Only confirm matching comparison numbers.");
      example("status", "Anmeldung und Gerätekopplung getrennt prüfen.", "Check sign-in and device pairing separately.");
      example("", "Gerät bei Bedarf koppeln und verbinden.", "Pair if needed and connect the device.");
      break;
    case "logout":
      example("logout", "Terminal-Sitzung beenden. Die Gerätekopplung bleibt erhalten.", "End the terminal session. The device stays paired.");
      example("login", "Wieder anmelden.", "Sign in again.");
      break;
    case "unpair":
      example("login", "Zuerst anmelden, damit 0ps die Kopplung auch am Gateway widerrufen kann.",
        "Sign in first so 0ps can revoke the pairing at the gateway.");
      example("unpair", "Gerät prüfen und Entfernung bestätigen. 0ps löscht das lokale Token und entfernt den Autostart. Die Ordner bleiben erhalten.",
        "Review the device and confirm removal. 0ps deletes the local token and removes autostart. Your folders are kept.");
      break;
    case "uninstall":
      example("uninstall", "Autostart entfernen und Kopplung behalten. --purge löscht zusätzlich die lokale Konfiguration und das Token.",
        "Remove autostart and keep pairing. Adding --purge also deletes the local configuration and token.");
      example("status", "Dienststatus prüfen.", "Check service status.");
      break;
    case "update":
      example("status", "Kopplung und Dienst prüfen. Unterstützt der Agent Browser-Updates, wähle «Meine Geräte» → «Aktualisieren».",
        "Check pairing and service status. If the agent supports browser updates, use My devices → Update.");
      example("update", "Auf deinem gekoppelten Gerät ohne Optionen starten, auch im Teammodus. Unter Linux und Windows kannst du das Update in einem zweiten Terminal vorbereiten. Beende den bisherigen Agenten erst nach der Paketprüfung und dem Abschluss laufender Aufgaben.",
        "Run without options on your paired device, including in team mode. On Linux and Windows, prepare the update in a second terminal. Stop the original agent only after package verification and after all tasks finish.");
      break;
    case "status":
      example("status", "Gespeicherte Kopplung, Ordner, Rechte und Autostart anzeigen. Die Ausgabe kann persönliche Angaben enthalten.",
        "Show saved pairing, folders, permissions and autostart. The output can include personal information.");
      example("folders list", "Eigene Ordner und lokale Teamfreigabe prüfen.", "Review your folders and local team sharing.");
      example("check", "Verbindung zum Gateway testen.", "Test the gateway connection.");
      break;
    case "check":
      example("check", "Gateway und Terminal-Anmeldung prüfen. Der Agentenstatus zeigt den lokalen Prozess.",
        "Check the gateway and terminal sign-in. The agent status refers to the local process.");
      example("open devices", "Online-Status und laufende Agent-Version im Browser prüfen.",
        "Check the live connection and agent version in your browser.");
      example("status", "Ordner und Autostart prüfen.", "Check folders and autostart.");
      example("doctor", "Bei Problemen die Einrichtung ohne persönliche Pfade prüfen.", "Check setup without showing personal paths if something fails.");
      break;
    case "doctor":
      example("doctor", "Einrichtung ohne Anzeige von E-Mail-Adresse, Ordnerpfaden oder Token prüfen.",
        "Check setup without showing email, folder paths or tokens.");
      example("check", "Danach die Verbindung testen.", "Then test the connection.");
      break;
    case "support":
    case "gast":
      example(topic, "Support ohne eigenes Konto starten. Ordner und Dauer prüfen. Strg+C beendet die Sitzung.",
        "Start support without an account. Review the folders and duration. Ctrl+C ends the session.");
      example(topic + " --no-browser", "Ohne Browser im Terminal einrichten. Standardmässig jede Leseanfrage einzeln bestätigen.",
        "Use the terminal without a browser. By default, confirm each read request.");
      example(topic + " --duration 15", "Eine Sitzung für 15 Minuten vorbereiten. Vor der Freigabe Ordner und Rechte prüfen.",
        "Prepare a 15-minute session. Check folders and permissions before sharing.");
      lines.push("", wrapText(lang === "de"
        ? "Mit --area einen Ordner wählen. --permission read erlaubt nur Lesen. Mit --access verify bestätigst du jede Anfrage einzeln."
        : "Use --area to select a folder. --permission read allows reading only. With --access verify you confirm each request.", width));
      break;
    case "diagnose":
      example("diagnose setup", "Support für die Einrichtung vorbereiten. Prüfe Dauer und Rechte vor der Freigabe.",
        "Prepare a support session for setup. Review duration and permissions before sharing.");
      example("diagnose slow", "Einen langsamen Rechner untersuchen.", "Investigate a slow computer.");
      example("diagnose internet", "Verbindungsprobleme untersuchen.", "Investigate connection problems.");
      example("doctor", "Die Einrichtung selbst prüfen, ohne eine Support-Sitzung zu öffnen.",
        "Check setup yourself without opening a support session.");
      break;
    case "bind":
      example("bind", "Erkannte Apps prüfen und erst dann Änderungen bestätigen.", "Review detected apps before confirming changes.");
      example("bind codex", "Gezielt codex, chatgpt oder cursor wählen. Danach in der App mit OAuth anmelden.",
        "Choose codex, chatgpt or cursor. Then sign in with OAuth in the app.");
      example("bind claude", "Anleitung zur manuellen Einrichtung anzeigen.", "Show manual setup instructions.");
      break;
    case "mode":
      example("mode", "Modus für den nächsten Start im Terminal wählen.", "Choose the access mode for the next start.");
      example("mode ask", "Vor Änderungen und Befehlen fragen.", "Ask before changes and commands.");
      example("mode read-only", "Nur Lesen zulassen.", "Allow reading only.");
      break;
    case "language":
      example("language", "Sprache im Terminal auswählen.", "Select a language in the terminal.");
      example("language de", "Deutsch speichern.", "Save German.");
      example("language en", "Englisch speichern.", "Save English.");
      break;
    case "raw-passwort":
    case "verlauf-passwort":
      example(topic, "RAW-Passwort lokal setzen und Agenten neu starten. Bewahre das alte Passwort für frühere Sicherungen und Verlaufsdaten auf.",
        "Set the RAW password locally and restart the agent. Keep the old password for earlier backups and history.");
      example("status", "Prüfen, ob ein Passwort hinterlegt ist.", "Check whether a password is set.");
      break;
  }
  return lines.join("\n");
}

export function helpText(lang: CliLang = "en", opts: ColorOpts = {}, topic?: HelpTopic,
  view: "overview" | "all" = "all"): string {
  const width = Math.max(24, Math.min(92, opts.columns || process.stdout.columns || TERM_WIDTH));
  const output = { ...opts, isTty: opts.isTty ?? Boolean(process.stdout.isTTY) };
  if (topic && topic !== "help") return topicHelp(topic, lang, width, output);

  const tr = (de: string, en: string) => lang === "de" ? de : en;
  const styled = styledTerminal(output);
  const lines = [terminalLogo(output)];
  // A typical 80-column terminal can keep the overview beside its group
  // labels. Stack the same rows on smaller screens without splitting commands.
  const groupWidth = view === "overview" && width >= 76 ? 16 : 0;
  const rowWidth = width - groupWidth;
  let groupLabel = "";
  let indent = 26;
  const group = (de: string, en: string, column = view === "overview" ? 29 : 26) => {
    indent = column;
    if (groupWidth) { groupLabel = tr(de, en); return; }
    lines.push("", paintHeading(wrapText(tr(de, en), width), output));
  };
  const row = (usage: string, de: string, en = de) => {
    const text = tr(de, en);
    const label = (usage.length + 2 <= rowWidth ? "  " : "") + usage;
    // Wrap before styling. ANSI escape sequences take up no terminal cells.
    const display = styled ? paintLogo(label, output) : label;
    if (rowWidth < indent + 28) {
      const padding = Math.min(4, Math.max(0, width - Math.max(...text.split(/\s+/).map(word => word.length))));
      lines.push(display, wrapText(text, width, " ".repeat(padding)));
    } else {
      const prefix = groupLabel.padEnd(groupWidth);
      const full = wrapText(text, width, prefix + label.padEnd(indent - 1), " ".repeat(groupWidth + indent));
      lines.push((groupLabel ? paintHeading(prefix, output) : prefix) + display + full.slice(prefix.length + label.length));
      groupLabel = "";
    }
  };
  if (view === "overview") {
    if (groupWidth) lines.push("");
    group("Start", "Start");
    row("npx @0ps/mcp menu", "Aufgabe im Menü wählen", "Choose a task from the menu");
    group("Eigene Geräte", "My devices");
    row("npx @0ps/mcp", "Gerät koppeln oder verbinden", "Pair or connect this device");
    row("npx @0ps/mcp watch", "Laufenden Agenten beobachten", "View a running agent’s activity");
    row("npx @0ps/mcp check", "Verbindung prüfen", "Test the connection");
    row("npx @0ps/mcp folders", "Ordner und Rechte verwalten", "Manage folders and permissions");
    group("Teams", "Teams");
    row("npx @0ps/mcp open team", "Teamgeräte und Projekte öffnen", "Open team devices and projects");
    group("Support", "Support");
    row("npx @0ps/mcp support", "Hilfe auf Zeit einrichten", "Set up temporary support");
    group("Anzeige", "Display");
    row("npx @0ps/mcp display", "Anzeige anpassen", "Change display settings");
    row("npx @0ps/mcp help logo", "Logo testen und einrichten", "Test and set up the logo");
    group("Hilfe", "Help");
    row("npx @0ps/mcp help live", "Live-Protokoll und Ansichten", "Live activity and views");
    row("npx @0ps/mcp help all", "Alle Befehle und Optionen", "All commands and options");
    if ((opts.platform ?? process.platform) === "win32") {
      lines.push("", wrapText(tr("Falls PowerShell npx blockiert, nutze npx.cmd statt npx.",
        "If PowerShell blocks npx, use npx.cmd instead."), width));
    }
    return lines.join("\n");
  }
  if (styled) {
    group("Schnellstart · Geräte", "Quick start · Devices", 30);
    row("npx @0ps/mcp", "Eigenes Gerät koppeln oder starten", "Pair or start your own device");
    row("npx @0ps/mcp check", "Verbindung im zweiten Terminal prüfen", "Check the connection in a second terminal");
    group("Schnellstart · Teams", "Quick start · Teams", 30);
    row("npx @0ps/mcp open team", "Projekt unter «Teamgeräte» einrichten", "Set up a project under Team devices");
    row("npx @0ps/mcp team --help", "Hilfe zum Team-Modus im Terminal", "Help with team mode in the terminal");
  }
  lines.push("", wrapText(tr("Mit setup richtest du 0ps ein. Bis dahin ersetzt du 0ps durch npx @0ps/mcp.",
                            "Use setup to enable 0ps. Until then, replace 0ps with npx @0ps/mcp."), width));
  group("Start", "Start");
  row("0ps menu", "Aufgabe im Terminal auswählen", "Choose a task from the terminal menu");
  group("Eigene Geräte", "My devices");
  row("0ps", "Gerät koppeln und verbinden", "Pair and connect this device");
  row("0ps connect", "Agenten im Terminal starten (auch 0ps run)", "Run the agent in a terminal (also 0ps run)");
  row("0ps watch", "Laufenden Agenten im zweiten Terminal beobachten", "View a running agent in a second terminal");
  row("0ps open devices", "Geräte und zugehörige Ordner anzeigen", "View devices and their folders");
  row("0ps projects", "«Meine Geräte» wählen. Nur für dein Konto.", "Choose My devices for your account only.");
  row("0ps folders", "Ordner mit Berechtigungsvorschau verwalten", "Manage folders with a permission preview");
  row("0ps folders check", "Aktive Rechte und Agent-Version prüfen", "Check active permissions and agent version");
  row("0ps folders list", "Ordner des Geräteprofils anzeigen", "List folders in the device profile");
  row("0ps install", "Autostart im Hintergrund einrichten", "Set up autostart in the background");
  group("Teams", "Teams");
  row("0ps open team", "Projekte, Mitglieder und Freigaben verwalten", "Manage projects, members and access");
  row("0ps projects", "«Teamgeräte» wählen und Projekt im Konto bestätigen", "Choose Team devices and confirm the project in your account");
  row("0ps team", "Team-Modus am Gerät im Terminal einrichten", "Set up team mode on this device in the terminal");
  row("0ps team off", "Team-Modus beenden. Gerät bleibt gekoppelt.", "End team mode. The device stays paired.");
  group("Einrichtung", "Setup");
  row("npx @0ps/mcp setup", "Befehl 0ps und Schriften einrichten", "Set up the 0ps command and fonts");
  row("0ps bind [APP]", "App verbinden (chatgpt, codex, cursor, claude, all)", "Connect an app (chatgpt, codex, cursor, claude, all)");
  group("Support", "Support");
  row(tr("0ps support [Ordner]", "0ps support [folder]"), "Lokalen Assistenten öffnen", "Open the local assistant");
  row(tr("0ps gast [Ordner]", "0ps gast [folder]"), "Projekt als Gast freigeben", "Share a project as a guest");
  row(tr("0ps diagnose [Zweck]", "0ps diagnose [purpose]"), "Support für setup, slow oder internet vorbereiten", "Prepare support for setup, slow or internet");
  group("Im Browser", "In the browser");
  row("0ps open [console]", "Dashboard ohne Gerätekopplung öffnen", "Open the dashboard without pairing");
  row("0ps open sessions", "Terminal-Sitzungen prüfen und widerrufen", "Review and revoke terminal sessions");
  row("0ps open login", "Auf der Website anmelden", "Sign in to the website");
  row("0ps open admin", "Verwaltung für berechtigte Konten", "Administration for authorised accounts");
  group("Prüfen", "Check");
  row("0ps status", "Gespeicherte Ordner, Rechte und Autostart anzeigen", "Show saved folders, permissions and autostart");
  row("0ps check", "Verbindungs-Test für Gateway, Anmeldung und Agent", "Connection test for gateway, sign-in and agent");
  row("0ps doctor", "Einrichtung ohne persönliche Pfade prüfen", "Check setup without showing personal paths");
  group("Hilfe", "Help");
  row(tr("0ps help [BEFEHL]", "0ps help [COMMAND]"), "Übersicht oder Beispiele anzeigen", "Show overview or examples");
  row("0ps help live", "Live-Protokoll und Ansichten", "Live activity and views");
  row("0ps help logo", "Logo testen und einrichten", "Test and set up the logo");
  row("0ps help all", "Alle Befehle und Optionen anzeigen", "Show all commands and options");
  group(styled ? "Anmelden und entfernen" : "Anmelden & entfernen:", styled ? "Sign in and remove" : "Sign in & remove:");
  row("0ps login", "Mit Google oder E-Mail-Code im Terminal anmelden", "Sign in to the terminal with Google or an email code");
  row("0ps logout", "Abmelden und Kopplung behalten", "Sign out and keep pairing");
  row("0ps unpair", "Gerät entfernen (fragt vorher nach)", "Remove this device (asks first)");
  row("0ps uninstall", "Autostart entfernen. --purge löscht auch Konfiguration und Token", "Remove autostart. --purge also deletes config and token");
  group("Einstellungen", "Settings");
  row("0ps display", "Live-Protokoll, Rahmen, Hintergrund und Logo wählen", "Choose live activity, border, background and logo");
  row("0ps mode", "ask, read-only, custom, folder-bypass, system-bypass");
  row("0ps language", LANGUAGES.map(l => l.code).join(", "));
  row("0ps raw-passwort", "Lokales Passwort für Verlauf, Pläne und Sicherungen", "Local password for history, plans and backups");
  group("Optionen", "Options");
  row("--live details", "Mehr Einträge als mit --live compact. Nur beim Verbinden ist --live off möglich.",
    "Show more rows than --live compact. Only connections accept --live off.");
  row("--gateway URL", "Gateway (Standard " + DEFAULT_GATEWAY + ", LB_GATEWAY)", "Gateway (default " + DEFAULT_GATEWAY + ", LB_GATEWAY)");
  row("--name NAME", "Gerätename (Standard ist der Hostname)", "Device name (defaults to hostname)");
  row(tr("--allow ORDNER", "--allow FOLDER"), "Die Ordnerliste des eigenen Geräts ersetzen. Einmal pro Ordner angeben.", "Replace the personal folder list. Use once per folder.");
  row("--device ID", "Bei projects --team den gewählten Computer prüfen.", "Check the selected computer with projects --team.");
  row("--team ID", "Nur bei projects. Team für den Ordner vorwählen.", "Only for projects. Preselect a team for the folder.");
  row(tr("--mode MODUS", "--mode MODE"), "Zugriffsmodus wählen", "Choose access mode");
  row("--scope SCOPE", "Rechte beim Koppeln vorschlagen, mehrfach möglich", "Propose permissions during pairing, repeatable");
  row(tr("--config PFAD", "--config PATH"), "Eigene Konfigurationsdatei verwenden", "Use a different configuration file");
  row(tr("--email ADRESSE", "--email ADDRESS"), "E-Mail-Adresse für den Anmeldecode", "Email address for a sign-in code");
  row("--lang CODE", "Sprache für diesen Aufruf wählen", "Choose the language for this command");
  row("--no-browser", "Links selbst öffnen, Support im Terminal nutzen", "Open links manually, use terminal-only support");
  row("--yes", "Bestätigung bei unpair oder bind überspringen", "Skip confirmation for unpair or bind");
  row("--help, -h", "Hilfe zum Befehl", "Help for a command");
  row("--version, -v", "CLI-Version anzeigen", "Show CLI version");
  group("Terminal-Logo", "Terminal logo");
  row("0ps --logo", "Nur das Logo anzeigen", "Preview the logo");
  row("0ps --logo=demo", "Logo, Beispielcodes und Meldungen ansehen", "Preview logo, sample codes and results");
  row("0ps --logo=sixel", "Einmalige Vorschau in einem SIXEL-Terminal", "One preview in a SIXEL terminal");
  row("0ps --logo-setup", "Bild oder Raster für dieses Terminal wählen", "Choose images or a grid for this terminal");
  row("0ps --logo-status", "Anzeige prüfen und passende Hilfe erhalten", "Check the display and get specific help");
  if ((opts.platform ?? process.platform) === "win32") {
    group("Hilfe für Windows", "Windows help");
    row("npx.cmd @0ps/mcp check", "Wenn PowerShell npx.ps1 blockiert oder 0ps fehlt", "If PowerShell blocks npx.ps1 or 0ps is missing");
    row("where.exe 0ps", "Installierten Befehl im Suchpfad finden", "Locate the installed command on PATH");
    row("npx.cmd @0ps/mcp setup", "Lokalen Befehl und Path prüfen", "Check your local command and Path");
  } else if (wslSession(opts.env ?? process.env, opts.platform)) {
    group("Hilfe für WSL", "WSL help", 30);
    row("node --version", "In WSL ist Node.js ab Version 20 erforderlich", "WSL requires Node.js 20 or later");
    row("npx @0ps/mcp --logo-status", "Anzeige im Linux-Fenster prüfen", "Check your Linux terminal display");
  } else if ((opts.platform ?? process.platform) === "linux") {
    row("0ps --logo-install", "0ps-Schriften für dein Linux-Konto installieren", "Install the 0ps fonts for your Linux user");
    row("0ps --logo-remove", "Eigene 0ps-Schriften entfernen", "Remove your 0ps fonts");
  }
  group("Support-Optionen", "Support options");
  row(tr("--duration MINUTEN", "--duration MINUTES"), "15, 30, 60, 120 oder 0 bis zum Beenden (nur verify)", "15, 30, 60, 120 or 0 until stopped (verify only)");
  row(tr("--access MODUS", "--access MODE"), "verify fragt jedes Mal, bypass nur beim Start (max. 60 Minuten)", "verify asks each time, bypass only at startup (max. 60 minutes)");
  row(tr("--area BEREICH", "--area AREA"), "documents, pictures, downloads, desktop, project oder Pfad, mehrfach möglich", "documents, pictures, downloads, desktop, project or path, repeatable");
  row(tr("--permission MODUS", "--permission MODE"), "read (Standard) oder write für gewählte Bereiche", "read (default) or write in selected areas");
  group("Beispiele ohne Kurzform", "Examples without the shortcut", 30);
  if (!styled) row("npx @0ps/mcp team --help", "Beispiele zu einem Befehl anzeigen", "Show examples for one command");
  row(UPDATE_COMMAND, "Eigenes Gerät aktualisieren", "Update your own device");
  row("npx @0ps/mcp logout", "Nur die Terminal-Sitzung beenden", "End the terminal session only");
  row("npx @0ps/mcp unpair", "Kopplung nach Bestätigung entfernen", "Remove pairing after confirmation");
  return lines.join("\n");
}
