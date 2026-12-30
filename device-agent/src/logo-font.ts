// Only an explicit user action may change these per-user fonts. Rendering
// never installs anything, writes a profile or asks the terminal for input.
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync,
  readFileSync, readlinkSync, realpathSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import * as logoData from "./logo-font-data.js";
import * as codeData from "./code-font-data.js";
import type { TerminalTheme } from "./format.js";
import { classicConsole, consoleLayout, consoleRGB, gridOnly, logoMode, windowsTerminal, wslSession } from "./terminal-logo.js";

type FontAction = "install" | "status" | "remove";
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");

// Keep the original file intact. An existing logo can stay visible while
// the new glyphs are waiting for GNOME Terminal to refresh its font cache.
const mark = { name: "0ps-terminal-v1.ttf", query: "0ps Terminal Mark:charset=109006", data: logoData };
const codes = { name: "0ps-terminal-codes-v1.ttf", query: "0ps Terminal Codes:charset=10b000", data: codeData };
type Face = typeof mark | typeof codes;

function destination(env: NodeJS.ProcessEnv, face: Face) {
  if (process.platform !== "linux") return;
  const data = env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME
    : env.HOME && isAbsolute(env.HOME) ? join(env.HOME, ".local", "share") : undefined;
  if (!data || resolve(data) === "/") return;
  const fonts = resolve(data, "fonts");
  const dir = join(fonts, "0ps-terminal");
  return { fonts, dir, file: join(dir, face.name), face };
}
type Paths = NonNullable<ReturnType<typeof destination>>;

function inspect(paths: Paths): "absent" | { installedAt: number } | "conflict" {
  const { fonts, dir, file } = paths;
  const { fontSize, fontSha256 } = paths.face.data;
  for (const folder of [fonts, dir]) {
    const entry = lstatSync(folder, { throwIfNoEntry: false });
    if (!entry) return "absent";
    if (!entry.isDirectory()) return "conflict";
  }
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return "absent";
  if (!entry.isFile() || entry.size !== fontSize || entry.nlink !== 1) return "conflict";
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino ||
        stat.size !== fontSize || stat.nlink !== 1 || stat.uid !== process.getuid?.()) return "conflict";
    // ctime also covers a newly linked font whose mtime predates installation.
    return hash(readFileSync(fd)) === fontSha256 ? { installedAt: stat.ctimeMs } : "conflict";
  } finally { closeSync(fd); }
}

function install(paths: Paths) {
  const { fontGzip, fontSize, fontSha256 } = paths.face.data;
  const bytes = gunzipSync(Buffer.from(fontGzip, "base64"), { maxOutputLength: fontSize });
  if (bytes.length !== fontSize || hash(bytes) !== fontSha256) throw Error("font integrity");
  mkdirSync(paths.fonts, { recursive: true });
  if (!lstatSync(paths.fonts).isDirectory()) throw Error("font directory");
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(paths.dir).isDirectory()) throw Error("font directory");
  const temp = join(paths.dir, "." + randomUUID());
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    // Atomic, exclusive publication. A concurrent install cannot overwrite a file.
    linkSync(temp, paths.file);
  } finally {
    closeSync(fd);
    unlinkSync(temp);
  }
}

function registered(paths: Paths, env: NodeJS.ProcessEnv): boolean {
  const match = spawnSync("/usr/bin/fc-match", ["-f", "%{file}", paths.face.query], {
    env, encoding: "utf8", timeout: 700, maxBuffer: 8192, stdio: ["ignore", "pipe", "ignore"],
  });
  return match.status === 0 && !!match.stdout && realpathSync(match.stdout) === realpathSync(paths.file);
}

// fc-match runs in a new process. Existing tabs and even new windows can
// still use a GNOME server whose font cache predates the installation.
function gnomeServerStart(): number | undefined {
  let pid = process.ppid;
  for (let depth = 0; depth < 20 && Number.isSafeInteger(pid) && pid > 1; depth++) {
    // Read only ancestry metadata, never command lines or terminal input.
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = stat.lastIndexOf(")");
    if (end < 0) return;
    const name = stat.slice(stat.indexOf("(") + 1, end);
    if (name.startsWith("gnome-terminal") &&
        readlinkSync(`/proc/${pid}/exe`).endsWith("/gnome-terminal-server")) {
      const now = Date.now();
      const result = spawnSync("/usr/bin/ps", ["-p", String(pid), "-o", "etimes="], {
        env: { LC_ALL: "C" }, encoding: "utf8", timeout: 350, maxBuffer: 128,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const seconds = result.stdout?.trim();
      if (result.status !== 0 || !seconds || !/^\d+$/.test(seconds)) return;
      // etimes rounds down. Use the earliest possible start in that second.
      return now - (Number(seconds) + 1) * 1000;
    }
    // Field 4 is the parent PID. The process name can contain spaces and ')'.
    pid = Number(stat.slice(end + 2).split(" ")[1]);
  }
}

function remoteTerminal(env: NodeJS.ProcessEnv) {
  return !!(env.SSH_CLIENT || env.SSH_TTY || env.SSH_CONNECTION || env.MOSH_CONNECTION);
}

function localGnomeStart(env: NodeJS.ProcessEnv, getStart: typeof gnomeServerStart) {
  if (remoteTerminal(env) || !env.GNOME_TERMINAL_SERVICE) return;
  try {
    const start = getStart();
    if (Number.isFinite(start)) return start;
  } catch { return; }
}

function fontSession(env: NodeJS.ProcessEnv, installedAt: number, getStart = gnomeServerStart) {
  const start = localGnomeStart(env, getStart);
  return start === undefined ? "unknown" : start > installedAt ? "ready" : "stale";
}

// A stale terminal cache is not a missing font. Only suggest an install
// when the existing files are intact and this GNOME session is local.
export function missingTerminalFonts(env: NodeJS.ProcessEnv, getStart = gnomeServerStart): "both" | "logo" | "codes" | undefined {
  if (windowsTerminal(env) || env.WSL_DISTRO_NAME || env.WSL_INTEROP) return;
  const logo = destination(env, mark), code = destination(env, codes);
  if (!logo || !code || localGnomeStart(env, getStart) === undefined) return;
  try {
    accessSync("/usr/bin/fc-match", constants.X_OK);
    const logoState = inspect(logo), codeState = inspect(code);
    if (logoState === "conflict" || codeState === "conflict") return;
    if (logoState === "absent") return codeState === "absent" ? "both" : "logo";
    if (codeState === "absent") return "codes";
  } catch { return; }
}

// Use the same passive signals as terminalLogo. Never send a query to a
// console that may be waiting for a password or an approval.
type Display = {
  isTty: boolean; columns: number; rows: number;
  heading?: (text: string) => string;
  paragraph?: (text: string) => string;
};
function windowsDisplay(lang: "de" | "en", env: NodeJS.ProcessEnv, platform: NodeJS.Platform, screen: Display) {
  const t = (de: string, en: string) => lang === "de" ? de : en;
  const { columns, rows, isTty, heading = (s:string) => s, paragraph = (s:string) => s } = screen;
  const native = platform === "win32";
  const classic = classicConsole({platform, env});
  const wt = windowsTerminal(env);
  const host = classic ? t("Klassische Windows-Konsole", "Classic Windows console")
    : wt ? native ? "Windows Terminal" : "Windows Terminal (WSL)"
    : native ? t("Terminal unter Windows", "Terminal on Windows") : t("Linux-Terminal in WSL", "Linux terminal in WSL");
  const preview = (native ? "npx.cmd" : "npx") + " @0ps/mcp --logo";
  const lines = [heading(host + (isTty ? "  ·  " + columns + " x " + rows : ""))];
  const info = (s: string) => lines.push(paragraph(s));
  const mode = logoMode(env,columns,rows);
  const pref = env.OPS_LOGO?.trim().toLowerCase();
  const disabled = env.OPS_PLAIN === "1" ? "OPS_PLAIN" : "NO_COLOR" in env ? "NO_COLOR"
    : env.FORCE_COLOR === "0" ? "FORCE_COLOR" : env.CI ? "CI" : mode === "plain" ? "TERM" : "";
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
  const layout = consoleLayout(env, columns, rows, consoleRGB(env));
  if (!isTty) {
    info(t("Ausgabe umgeleitet. Starte die Vorschau direkt im Terminal.",
      "Output redirected. Run the preview directly in your terminal."));
  } else if (disabled) {
    info(disabled + t(" schränkt die Anzeige ein. Teste in einem Fenster ohne diese Vorgabe.",
      " limits the display. Try a window without this setting."));
  } else if (!classic && locale && !/utf-?8/i.test(locale)) {
    info(t("Prüfe die UTF-8-Einstellung deines Terminalprofils.", "Check the UTF-8 setting in your terminal profile."));
  } else if (gridOnly(env)) {
    info(t("Raster aktiv. Teste das Original direkt in Windows Terminal.",
      "Grid active. Try the original image directly in Windows Terminal."));
  } else if (columns < 34 || rows < 18 || (pref === "sixel" && wt && (columns < 72 || rows < 22))) {
    info(t("Fenster zu klein. Vergrössere es auf mindestens ", "Window too small. Enlarge it to at least ") +
      (wt ? "72 x 22." : "63 x 24."));
  } else if (wt && mode === "sixel") {
    if (pref === "sixel") info(t("Bildmodus (SIXEL) gewählt. Falls das Bild fehlt, teste die automatische Auswahl in einem neuen Fenster.",
      "Image mode (SIXEL) selected. If the image is missing, try automatic mode in a new window."));
    else info(t("Bildmodus (SIXEL) aktiv. Falls das Bild fehlt, wähle in der Anzeige das Raster.",
      "Image mode (SIXEL) active. If the image is missing, choose the grid in display setup."));
  } else if (classic || wt) {
    if (classic) info(t("Dieses Fenster meldet keinen Bildmodus. 0ps nutzt hier ein Zeichenraster.",
      "This window does not report an image mode. 0ps uses a character grid here."));
    if (pref === "text" || pref === "blocks" || pref === "compact") {
      info(t("OPS_LOGO legt die Darstellung fest.", "OPS_LOGO overrides the display mode."));
    } else if (layout === "compact" || columns < 63) {
      info(t("Für mehr Details vergrössere das Fenster auf 63 x 24 oder mehr.",
        "For more detail, enlarge the window to at least 63 x 24."));
    } else if ((native || wslSession(env,platform)) && layout === "fine") {
      info(t("Feine Konturen aktiv. Das grosse Logo passt ab 80 x 30. Keine Zusatzschrift nötig.",
        "Fine grid active. The large logo fits at 80 x 30. No extra font needed."));
    } else {
      info(t("Blockgrafik ohne Zusatzschrift.", "Block graphics without an extra font."));
    }
  }
  const previewReady = isTty && !disabled && !gridOnly(env) && (classic || !locale || /utf-?8/i.test(locale));
  const command = (suffix: string) => lines.push("  " + preview + suffix);
  lines.push("", heading(t("Logo und Codes mit Beispieldaten testen", "Preview logo and sample codes")));
  command("=demo");
  if (!native && !wt) {
    info(t("Öffne WSL direkt in Windows Terminal ab 1.22 und prüfe dort die Anzeige.",
      "Open WSL directly in Windows Terminal 1.22 or later and check the display there."));
    command("-status");
  } else if (!wt) {
    lines.push("", heading(t("Originalbild in Windows Terminal ab 1.22", "Original image in Windows Terminal 1.22 or later")));
    info(t("Öffne dort die Eingabeaufforderung mit mindestens 72 Spalten und 22 Zeilen.",
      "Open Command Prompt there with at least 72 columns and 22 rows."));
    if (previewReady) command("=sixel");
  } else if (previewReady && columns >= 72 && rows >= 22 && mode !== "sixel") {
    lines.push("", heading(t("Originalbild testen (Windows Terminal ab 1.22)", "Try the original image (Windows Terminal 1.22 or later)")));
    command("=sixel");
  }
  if (previewReady && layout === "fine" && (classic || (wt && mode === "blocks"))) {
    lines.push("", heading(t("Kästchen im Logo?", "Boxes in the logo?")));
    info(t("Wähle für dieses Fenster volle Farbflächen.", "Use solid colours for this window."));
    if (native) lines.push('  CMD          set "OPS_LOGO=blocks"', "  PowerShell   $env:OPS_LOGO='blocks'");
    else lines.push("  export OPS_LOGO=blocks");
  }
  return lines.join("\n");
}

// Fontconfig in a WSL distribution cannot change the host's fonts.
export function manageLogoFont(action: FontAction, lang: "de" | "en", env = process.env, platform = process.platform,
  screen: Display = {isTty:!!process.stdout.isTTY, columns:process.stdout.columns || 78, rows:process.stdout.rows || 24}) {
  const reply = (ok: boolean, de: string, en: string) => ({ ok, message: lang === "de" ? de : en });
  const windows = platform === "win32" || (platform === "linux" && windowsTerminal(env)) || wslSession(env,platform);
  if (windows || platform === "darwin") {
    const de = lang === "de";
    const unchanged = de ? "Keine Dateien geändert." : "No files changed.";
    const advice = windows ? windowsDisplay(lang, env, platform, screen) :
      (de ? "Apple Terminal zeigt eine Blockgrafik. iTerm2, WezTerm und Ghostty können das PNG anzeigen." :
          "Apple Terminal uses blocks. iTerm2, WezTerm and Ghostty can display the PNG.") + "\nnpx @0ps/mcp --logo";
    return { ok: true, message: action === "status" ? advice : unchanged + "\n" + advice };
  }
  const logo = destination(env, mark), code = destination(env, codes);
  if (!logo || !code) return reply(false,
    "Die Logo-Schrift benötigt Linux mit einem persönlichen Datenordner. Logo ansehen: npx @0ps/mcp --logo",
    "The logo font needs Linux and a user data directory. Preview: npx @0ps/mcp --logo");
  try {
    // Check both paths before making any changes, including a partial
    // upgrade from a version with just the logo.
    const paths = [logo, code];
    const states = paths.map(inspect);
    if (states.includes("conflict")) return reply(false,
      "Der Schriftpfad ist belegt oder wurde verändert. Nichts geändert. Prüfe den Ordner fonts/0ps-terminal in deinem Datenverzeichnis.",
      "The font path is occupied or changed. Nothing changed. Check fonts/0ps-terminal in your user data directory.");
    const missing = paths.filter((_, i) => states[i] === "absent");
    if (action === "remove") {
      if (missing.length === paths.length) return reply(true,
        "Die 0ps-Schriften sind bereits entfernt.\nnpx @0ps/mcp --logo",
        "The 0ps fonts are already absent.\nnpx @0ps/mcp --logo");
      for (const path of paths) {
        if (missing.includes(path)) continue;
        if (typeof inspect(path) === "string") throw Error("font changed");
        unlinkSync(path.file);
      }
    } else if (missing.length) {
      if (action === "status") {
        if (missing.length === paths.length) return reply(true,
          "Die optionalen 0ps-Schriften sind nicht installiert.\nnpx @0ps/mcp --logo-install",
          "The optional 0ps fonts are not installed.\nnpx @0ps/mcp --logo-install");
        if (missing.includes(code)) return reply(true,
          "Die Logo-Schrift ist installiert. Ergänze die Schrift für Codes und Meldungen.\nnpx @0ps/mcp --logo-install",
          "The logo font is installed. Add the font for codes and messages.\nnpx @0ps/mcp --logo-install");
        return reply(true,
          "Die Schrift für Codes und Meldungen ist installiert. Ergänze die Logo-Schrift.\nnpx @0ps/mcp --logo-install",
          "The font for codes and messages is installed. Add the logo font.\nnpx @0ps/mcp --logo-install");
      }
      try { accessSync("/usr/bin/fc-match", constants.X_OK); }
      catch {
        return reply(false,
          "Fontconfig fehlt. Installiere Fontconfig für Linux und versuche es erneut.\nnpx @0ps/mcp --logo-install",
          "Fontconfig is missing. Install Fontconfig for Linux and try again.\nnpx @0ps/mcp --logo-install");
      }
      for (const path of missing) install(path);
    }
    if (action !== "status") {
      // Only refresh our own directory. Existing GNOME windows may retain their cache.
      spawnSync("/usr/bin/fc-cache", ["-f", logo.dir], { env, timeout: 6000, stdio: "ignore" });
    }
    if (action === "remove") return reply(true,
      "0ps-Schriften entfernt. Standardansicht prüfen\nnpx @0ps/mcp --logo",
      "0ps fonts removed. Preview the default\nnpx @0ps/mcp --logo");
    const installed = (action === "install" ? paths.map(inspect) : states).map(state => {
      if (typeof state === "string") throw Error("font verification");
      return state.installedAt;
    });
    if (!paths.every(path => registered(path, env))) return reply(false,
      "Fontconfig erkennt noch nicht beide 0ps-Schriften. Prüfe Fontconfig und starte das Terminal neu.\nnpx @0ps/mcp --logo-status",
      "Fontconfig cannot find both 0ps fonts yet. Check Fontconfig and restart the terminal.\nnpx @0ps/mcp --logo-status");
    const start = localGnomeStart(env, gnomeServerStart);
    const [logoReady, codesReady] = installed.map(time => start !== undefined && start > time);
    const de = lang === "de";
    const lines = [de ? "0ps-Schriften für Logo, Codes und Meldungen installiert." : "0ps fonts for the logo, codes and messages installed."];
    if (start === undefined) {
      lines.push(de
        ? "0ps kann die Schriften in dieser Sitzung nicht bestätigen und verwendet eine Ersatzgrafik."
        : "0ps cannot verify the fonts in this session and will use a fallback graphic.");
    } else if (!logoReady || !codesReady) {
      lines.push(logoReady
        ? de ? "Die Logo-Schrift ist bereit. GNOME Terminal lief schon beim Einrichten der Code-Schrift."
             : "The logo font is ready. GNOME Terminal was running when the code font was installed."
        : de ? "GNOME Terminal lief schon beim Einrichten der Logo-Schrift. 0ps zeigt vorerst eine Ersatzgrafik."
             : "GNOME Terminal was running when the logo font was installed. 0ps will use a fallback graphic for now.");
    }
    if ((!logoReady || !codesReady) && (start !== undefined || (action === "install" && !remoteTerminal(env))))
      lines.push(de
        ? "Wenn deine Aufgaben beendet sind, schliesse alle GNOME-Terminalfenster und öffne das Terminal neu. Ein neuer Tab allein reicht nicht."
        : "When your tasks are done, quit GNOME Terminal completely and reopen it. A new tab alone won't refresh the font.");
    lines.push("npx @0ps/mcp --logo=demo", (de ? "Entfernen" : "Remove") + " · npx @0ps/mcp --logo-remove");
    return { ok: true, message: lines.join("\n") };
  } catch {
    return reply(false,
      "Prüfe die Rechte deines persönlichen Schriftordners und den freien Speicherplatz.\nnpx @0ps/mcp --logo-status",
      "Check permissions on your personal fonts directory and free disk space.\nnpx @0ps/mcp --logo-status");
  }
}

// Only called after the TTY, VTE, color, size and multiplexer checks. A remote
// filesystem cannot tell us which fonts are installed on the client machine.
function canUseFont(face: Face, env: NodeJS.ProcessEnv, getStart: typeof gnomeServerStart): boolean {
  if (windowsTerminal(env) || wslSession(env) || remoteTerminal(env) || !env.GNOME_TERMINAL_SERVICE) return false;
  const paths = destination(env, face);
  if (!paths) return false;
  try {
    const state = inspect(paths);
    return typeof state !== "string" && fontSession(env, state.installedAt, getStart) === "ready" &&
      registered(paths, env);
  } catch { return false; }
}

export function canUseLogoFont(env: NodeJS.ProcessEnv, getStart = gnomeServerStart): boolean {
  return canUseFont(mark, env, getStart);
}

export function canUseCodeFont(env: NodeJS.ProcessEnv, getStart = gnomeServerStart): boolean {
  return canUseFont(codes, env, getStart);
}

export function fontLogo(env: NodeJS.ProcessEnv, columns: number, rows: number, theme: TerminalTheme) {
  const size = columns >= 80 && rows >= 25 ? "large" : "small";
  const [width, base, masks] = logoData.layouts[size + (env.OPS_LOGO_GRID === "19" ? "19" : "")];
  const start = theme === "light" ? base + 0x1000 : base;
  return masks.map((mask, y) => mask.replace(/1|0/g, (bit, x) =>
    bit === "0" ? " " : String.fromCodePoint(start + y * width + x))).join("\n");
}
