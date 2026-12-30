// Saubere Terminal-Ausgaben: kurze Zeilen, Abstände, Ausrichtung.
import { classicConsole, consoleRGB, trueColor, consoleLayout, consoleLettering, consoleLogo, desktopLogo, knownUnicodeTerminal, logoMode, logoPreference, mosaicLogo, windowsTerminal, wslSession } from "./terminal-logo.js";
import { canUseCodeFont, canUseLogoFont, fontLogo, missingTerminalFonts } from "./logo-font.js";
import { inlineLogo } from "./inline-logo.js";
import { blockType, cellRow, cellType, fontRows, resultRows, vteType } from "./code-type.js";
import { codeCell, codeHeight, codeMasks, codePalettes, sixelBands, sixelPalettes, sixelSize } from "./terminal-art.js";

export const TERM_WIDTH = 78;

/** Keep untrusted names and paths on one line without terminal or direction controls. */
export function terminalText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");
}

export function terminalOnlyNotice(lang: "de" | "en"): string {
  return lang === "de"
    ? "Private Codes und Links werden bei umgeleiteter Ausgabe ausgeblendet. Starte den Befehl direkt im Terminal."
    : "Private codes and links are hidden in redirected output. Run the command directly in your terminal.";
}

/** Text an Wortgrenzen umbrechen, Folgezeilen eingerückt. */
export function wrapText(text: string, width = TERM_WIDTH, indent = "", hanging = indent): string {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = indent;
  for (const word of words) {
    const candidate = line.trim() ? `${line} ${word}` : `${line}${word}`;
    if (candidate.length > width && line.trim()) {
      lines.push(line);
      line = `${hanging}${word}`;
    } else line = candidate;
  }
  if (line.trim()) lines.push(line);
  return lines.join("\n");
}

/** Ausgerichtete Status-Zeile: Label fest breit, Wert umgebrochen. */
export function kvLine(label: string, value: string, labelWidth = 16, columns = TERM_WIDTH): string {
  label = terminalText(label);
  const head = `${label}:`.padEnd(labelWidth);
  const width = Math.min(TERM_WIDTH, columns || TERM_WIDTH);
  return wrapText(terminalText(value), width, head, " ".repeat(width < 50 ? 2 : labelWidth));
}


/** Farben: nur im echten Terminal, NO_COLOR und Pipe respektieren. */
export interface ColorOpts { platform?: NodeJS.Platform; columns?: number; rows?: number; env?: Record<string, string | undefined>; isTty?: boolean }
export type TerminalTheme = "dark" | "light" | "unknown";
const themes = new WeakMap<NodeJS.ProcessEnv,TerminalTheme>();
export function setThemeDefault(env:NodeJS.ProcessEnv,theme?:TerminalTheme) {
  if (theme) themes.set(env,theme);
  else themes.delete(env);
}
/** Theme erkennen: OPS_THEME gewinnt, sonst COLORFGBG (fg;bg). */
export function terminalTheme(env: Record<string, string | undefined> = process.env): TerminalTheme {
  const forced = (env.OPS_THEME ?? "").trim().toLowerCase();
  if (forced === "dark" || forced === "light") return forced;
  if (!forced && themes.has(env)) return themes.get(env)!;
  const parts = (env.COLORFGBG ?? "").split(";").map((x) => x.trim()).filter(Boolean);
  const bg = Number(parts[parts.length - 1]);
  if (!Number.isInteger(bg)) return "unknown";
  if (bg >= 0 && bg <= 6 || bg === 8) return "dark";
  if (bg === 7 || bg >= 9 && bg <= 15) return "light";
  return "unknown";
}
export function colorsEnabled(opts: ColorOpts = {}): boolean {
  const env = opts.env ?? process.env;
  if ("NO_COLOR" in env) return false;
  if (env.FORCE_COLOR === "0") return false;
  if (env.TERM === "dumb") return false;
  const isTty = opts.isTty ?? Boolean(process.stderr.isTTY);
  if (!isTty && !env.FORCE_COLOR) return false;
  return true;
}
function paint(text: string, code: string, opts: ColorOpts = {}): string {
  return colorsEnabled(opts) ? `\x1b[${code}m${text}\x1b[0m` : text;
}
/** [0ps]-Logo: weiss auf dunkel, schwarz auf hell, sonst Standardfarbe. */
export function paintLogo(logo: string, opts: ColorOpts = {}): string {
  const theme = terminalTheme(opts.env ?? process.env);
  if (theme === "dark") return paint(logo, "1;97", opts);
  // Some terminals map bold black to light grey. Select a dark 256-colour tone explicitly.
  if (theme === "light") return paint(logo, extendedColor(opts.env ?? process.env) ? "1;38;5;234" : "1;30", opts);
  return paint(logo, "1", opts);
}
export const paintOk = (text: string, opts: ColorOpts = {}) => paint(text, "1;32", opts);
export const paintError = (text: string, opts: ColorOpts = {}) => paint(text, "1;31", opts);
/** Kopplungs-Zahlen wie Logo: weiss dunkel, schwarz hell. */
export const paintCode = (text: string, opts: ColorOpts = {}) =>
  terminalTheme(opts.env) === "light" ? paint(text, "30", opts) : paintLogo(text, opts);

/** Warnung als eigener Abschnitt mit Leerzeilen. */
export function warnText(text: string, opts: ColorOpts = {}): string {
  if (styledTerminal(opts)) return "\n" + statusLine("warn", "!", text, opts) + "\n";
  return `\n${wrapText(text, TERM_WIDTH, "⚠️  ", "    ")}\n`;
}

// The mark is drawn in half rows. Two samples share one terminal cell, so
// the rim can cross the violet centre without breaking the spiral into loops.
const tornado = [
  "         hmWWWm",
  "      hWWWWWWWWm",
  "    mWWbiiiiibWW",
  "   WWbivpiiibWWm",
  "  WmiiivlpiWWmbvh",
  " WhiiiiivmWWbvlph",
  "WWiiiiimWWmbvlppvh",
  "WiiiibWWmbvlLppvhb",
  "WibmWWmbvlLppvhbhv",
  "WWWWmbvlLppvhbhvph",
  " mbbvlppvhbbvlLphb",
  "    ppvhbbvlLphbhv",
  "       bvlpphbvlph",
  "          hbvlphbh",
  "             hbvllp",
  "                 hpl",
];
const smallTornado = [
  "     mWWWm",
  "   mWbiiiW",
  "  WbiivpmW",
  " WbiiimWbv",
  "WbiimWbvllh",
  "WmmWbvllphb",
  " mbvllphblp",
  "    phblpph",
  "       phbl",
  "          hp",
];

const wordmark = [
  " ▄█████▄",
  "▟█▛  ▗██▙  ▄▄▄▄▄▄    ▄▄▄▄▄",
  "██ ▗█▛ ██  ██  ▀█▙  ▟█▄▄▄▄",
  "▜██▛  ▟█▛  ██  ▄█▛  ▄▄▄▄██",
  " ▀█████▀   ██▀▀▀▀   ▀▀▀▀▀",
  "           ▀▀",
];
const smallWordmark = [" ▄██▄", "▟▛ ▟█▌ █▀▀█▌ ▄▀▀▀", "▜██▘█▌ █▄▄█▘ ▀▀▀█", " ▀▀▀▀  █     ▀▀▀▘"];

function extendedColor(env: NodeJS.ProcessEnv) {
  return /256color/i.test(env.TERM || "") || trueColor(env);
}
function terminalViolet(env: NodeJS.ProcessEnv, theme: TerminalTheme) {
  if (extendedColor(env)) return theme === "light" ? "38;5;91" : theme === "dark" ? "38;5;141" : "38;5;135";
  return theme === "dark" ? "95" : "35";
}

// Keep the sharp edge visible against either terminal background.
function tornadoPalette(rgb: boolean, theme: TerminalTheme): Record<string, string> {
  const light = theme === "light";
  const tone = (index: number, red: number, green: number, blue: number) =>
    rgb ? `2;${red};${green};${blue}` : `5;${index}`;
  return {
    W: light ? tone(17, 46, 19, 90) : theme === "dark" ? tone(231, 252, 249, 255) : tone(147, 176, 153, 255),
    m: light ? tone(61, 108, 69, 170) : theme === "dark" ? tone(183, 208, 189, 255) : tone(99, 130, 94, 228),
    i: light ? tone(189, 220, 201, 255) : tone(235, 46, 25, 77),
    b: tone(54, 70, 34, 101),
    h: tone(92, 115, 61, 178),
    v: tone(135, 168, 93, 235),
    p: tone(177, 192, 124, 251),
    l: tone(213, 226, 141, 249),
    L: tone(219, 255, 206, 248),
  };
}

function tornadoRow(top: string, bottom: string, palette: Record<string, string>): string {
  let row = "";
  for (let x = 0; x < Math.max(top.length, bottom.length); x++) {
    const a = palette[top[x]], b = palette[bottom[x]];
    if (!a && !b) { row += " "; continue; }
    const background = a && b && a !== b ? ";48;" + b : "";
    // Taper the outermost half cell to a quarter at the tip.
    const block = !a ? (x === bottom.length - 1 ? "▖" : "▄") : a === b ? "█" : "▀";
    row += `\x1b[38;${a || b}${background}m${block}\x1b[0m`;
  }
  return row;
}

const fitsLogoFont = (columns: number, rows: number) => columns >= 56 && rows >= 24;
const loginFontWidth = 41, loginArtRows = 18;

// GNOME's presence identifies the host, not the fonts in its running process.
// Keep the full mosaic opt-in even on an older GNOME Terminal server.
export function desktopLogoLayout(env: NodeJS.ProcessEnv, columns: number, rows: number, vte: boolean) {
  if (logoPreference(env) === "compact") return "compact";
  if (vte && fitsLogoFont(columns, rows) && canUseLogoFont(env)) return "font";
  return columns >= 62 && rows >= 24 ? "tornado" : "compact";
}

/** The comparison number is the smallest item that can use the code font. */
export function offeredFonts(opts: ColorOpts = {}, getStart?: () => number | undefined): "both" | "logo" | "codes" | undefined {
  const env = opts.env ?? process.env;
  const columns = opts.columns ?? (process.stderr.columns || TERM_WIDTH);
  const rows = opts.rows ?? (process.stderr.rows || 24);
  if (!styledTerminal(opts) || !extendedColor(env) || columns < loginFontWidth || rows < loginArtRows ||
      logoPreference(env) === "compact" || logoMode(env, columns, rows) !== "vte") return;
  const missing = missingTerminalFonts(env, getStart);
  return missing === "logo" && !fitsLogoFont(columns, rows) ? undefined : missing;
}

type LogoKind = "plain" | "kitty" | "iterm" | "sixel" | "font" | "mosaic" | "tornado" |
  "compact" | "fine" | "solid" | "basic" | "text";

// Status and rendering must agree even when a saved image preference is
// temporarily unavailable. Only render the artwork when actually displaying it.
export function selectTerminalLogo(opts: ColorOpts): {kind: LogoKind; render: () => string} {
  const plain = {kind: "plain" as const, render: () => "0ps"};
  const env = opts.env ?? process.env;
  const columns = opts.columns ?? (process.stdout.columns || TERM_WIDTH);
  const rows = opts.rows ?? (process.stdout.rows || 24);
  const tty = opts.isTty ?? Boolean(process.stdout.isTTY);
  if (!tty || env.TERM === "dumb" || env.OPS_PLAIN === "1" ||
      columns < 32 || rows < 18 || (!classicConsole(opts) && !unicodeTerminal(env, opts.platform))) return plain;

  const style = { ...opts, isTty: true };
  const theme = terminalTheme(env);
  const mode = logoMode(env, columns, rows);
  if (mode === "plain" || (columns < 34 && mode !== "text")) return plain;
  const color = colorsEnabled(style);
  if (classicConsole(opts)) {
    if (!color || mode === "text") return plain;
    const rgb = consoleRGB(env);
    const kind = consoleLayout(env, columns, rows, rgb);
    return {kind, render: () => consoleLogo(rgb, theme, kind, columns, rows)};
  }
  if (color && (mode === "kitty" || mode === "iterm")) return {kind:mode, render: () => inlineLogo(mode, theme)};
  if (color && mode === "sixel") {
    return {kind:mode, render: () => "\x1bP0;1;0q" + sixelSize + sixelPalettes[theme] + sixelBands + "\x1b\\\r"};
  }
  if (color && mode === "blocks" && ((opts.platform ?? process.platform) === "win32" || wslSession(env,opts.platform)) && windowsTerminal(env)) {
    const layout = consoleLayout(env, columns, rows, true);
    if (layout === "fine" || layout === "solid" || logoPreference(env) === "blocks")
      return {kind:layout, render: () => consoleLogo(true, theme, layout, columns, rows)};
  }
  if (mode !== "text") {
    const depth = !color ? "mono" : trueColor(env) ? "rgb" : extendedColor(env) ? "indexed" : "basic";
    const extended = depth === "rgb" || depth === "indexed";
    if (extended && mode === "mosaic") return {kind:mode, render: () => mosaicLogo(depth === "rgb", theme)};
    const vte = extended && mode === "vte";
    const layout = desktopLogoLayout(env, columns, rows, vte);
    if (layout === "font") return {kind:layout, render: () => fontLogo(env, columns, rows, theme)};
    if (layout === "compact" && vte) return {kind:layout, render: () => mosaicLogo(depth === "rgb", theme, true)};
    return {kind:layout, render: () => desktopLogo(depth, theme, layout === "compact")};
  }
  return {kind:"text", render: () => textLogo(style, env, theme, color, columns < 50 || rows < 22)};
}

export function terminalLogo(opts: ColorOpts = {}): string {
  return selectTerminalLogo(opts).render();
}

function textLogo(style: ColorOpts, env: NodeJS.ProcessEnv, theme: TerminalTheme, color: boolean, compact: boolean) {
  // Keep the original text-only design available via OPS_LOGO=text.
  const pixels = compact ? smallTornado : tornado;
  const word = compact ? smallWordmark : wordmark;
  const indent = compact ? 14 : 22;
  const palette = color && extendedColor(env) ? tornadoPalette(trueColor(env), theme) : null;
  const ink = (s: string) => theme === "unknown" ? s : paint(s, theme === "light" ? "30" : "97", style);

  // The monochrome silhouette uses negative space for the shadows.
  const mono = compact
    ? ["   ▄▄█▀▀█▖", " ▄█▀ ▜▄█▀", "▜▄▄▄█▀ ▄█▀", "  ▀▀▄█▀ ▄█▀", "      ▀▀▀▜▄▖"]
    : [
        "       ▄▄█▀▀▀█▄",
        "    ▄█▀▀     ▄█▀",
        "  ▄█▀  ▜█▄▄█▀▀ ▄█",
        "▗█▀   ▄▄█▀▀ ▄▄█▀",
        "▜▄▄▄█▀▀ ▄▄██▀▀ ▄█",
        "  ▀▀▀▀▀▀▀ ▄▄██▀▀",
        "       ▀▀▀▀▀ ▄▄█▀",
        "            ▀▀▀▜▄▄▖",
      ];
  return mono.map((outline, row) => {
    const upper = pixels[row * 2], lower = pixels[row * 2 + 1];
    const width = palette ? Math.max(upper.length, lower.length) : outline.length;
    const mark = palette ? tornadoRow(upper, lower, palette)
      : row < 2 ? ink(outline) : paint(outline, terminalViolet(env, theme), style);
    const text = word[row - (compact ? 0 : 1)];
    return text ? mark + " ".repeat(indent - width) + ink(text) : mark;
  }).join("\n");
}

/** Instructions and commands are separate lines. Let the terminal soft-wrap
 * a long command so that copying it never inserts a newline. */
export type Instruction = { title: string; body: string };
export function nextStep(next: string | Instruction[], lang: "en" | "de", opts: ColorOpts = {}): string {
  const width = Math.min(TERM_WIDTH, opts.columns || process.stderr.columns || TERM_WIDTH);
  const section = ({ title, body }: Instruction) => {
    const lines = body.split("\n").map(line => {
      if (!/^(?:npx(?:\.cmd)? @0ps\/mcp|0ps |systemctl |node --version)/.test(line))
        return wrapText(line, width, "  ");
      const indent = line.length + 2 <= width ? "  " : "";
      return indent + paint(line, "1", opts);
    });
    const env = opts.env ?? process.env;
    const heading = wrapText(title, width);
    return [typeof next === "string" && !styledTerminal(opts) ? heading : paint(heading, "1;" + terminalViolet(env, terminalTheme(env)), opts), ...lines].join("\n");
  };
  if (typeof next === "string")
    return section({ title: lang === "de" ? "Nächster Schritt" : "Next step", body: next });
  return next.map(section).join("\n\n");
}

function unicodeTerminal(env: NodeJS.ProcessEnv, platform = process.platform): boolean {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || "";
  if (locale) return /utf-?8/i.test(locale);
  return knownUnicodeTerminal(env) || (platform === "win32" && !env.TERM && !env.TERM_PROGRAM);
}

// Keep the original plain labels for scripts, small terminals and NO_COLOR.
// Width describes printable cells only, not the escape sequences.
export function styledTerminal(opts: ColorOpts): boolean {
  const env = opts.env ?? process.env;
  return Boolean(opts.isTty ?? process.stderr.isTTY) && colorsEnabled(opts) &&
    env.OPS_PLAIN !== "1" && unicodeTerminal(env, opts.platform);
}
export function paintHeading(text: string, opts: ColorOpts = {}): string {
  const env = opts.env ?? process.env;
  if (classicConsole(opts) && styledTerminal(opts) && consoleRGB(env))
    return paint(text, terminalTheme(env) === "light" ? "38;2;109;43;171" : "38;2;192;139;255", opts);
  return styledTerminal(opts) ? paint(text, "1;" + terminalViolet(env, terminalTheme(env)), opts) : text;
}

type Status = "ok" | "error" | "warn" | "info";
const badges = {
  ok:    { icon: "✓", fg: 121, bg: 22, basic: 32, rgb: "139;250;197;48;2;15;63;48" },
  error: { icon: "×", fg: 217, bg: 52, basic: 31, rgb: "255;173;171;48;2;85;29;41" },
  warn:  { icon: "!", fg: 222, bg: 58, basic: 33, rgb: "255;217;132;48;2;80;55;15" },
  info:  { icon: "i", fg: 153, bg: 24, basic: 36, rgb: "155;215;255;48;2;18;51;80" },
};

export function statusBadge(kind: Status, label: string, opts: ColorOpts = {}, fallback = "[" + label + "]") {
  const env = opts.env ?? process.env;
  const tty = opts.isTty ?? Boolean(process.stderr.isTTY);
  const tone = badges[kind];
  if (!styledTerminal(opts) || classicConsole(opts)) {
    const text = tty && env.OPS_PLAIN !== "1" && fallback ? paint(fallback, "1;" + tone.basic, opts) : fallback;
    return { text, width: fallback.length };
  }
  const block = " " + tone.icon + (label === tone.icon ? "" : " " + label) + " ";
  const colour = trueColor(env) ? "38;2;" + tone.rgb : extendedColor(env)
    ? "38;5;" + tone.fg + ";48;5;" + tone.bg : String(tone.basic);
  return { text: paint(block, "1;" + colour, opts), width: block.length };
}

/** Single-line updates use the same markers as the final result. */
export function statusLine(kind: Status, label: string, message: string, opts: ColorOpts = {}, fallback?: string): string {
  const badge = statusBadge(kind, terminalText(label), opts, fallback);
  message = terminalText(message);
  if (!badge.width) return message;
  const width = Math.min(TERM_WIDTH, opts.columns ?? (process.stderr.columns || TERM_WIDTH));
  const indent = " ".repeat(badge.width);
  const body = wrapText(message, width, "·".repeat(badge.width), width < 48 ? "  " : indent + " ");
  return badge.text + body.slice(badge.width);
}

// Reserve the larger lettering for final outcomes. Repeated list entries
// and progress indicators keep their compact, single-line badges.
function resultHeading(ok: boolean, message: string, lang: "en" | "de", opts: ColorOpts): string {
  const label = ok ? "OK" : lang === "de" ? "Fehler" : "Error";
  const env = opts.env ?? process.env;
  const width = opts.columns ?? (process.stderr.columns || TERM_WIDTH);
  const rows = opts.rows ?? (process.stderr.rows || 24);
  if (!styledTerminal(opts) || width < 56 || rows < 24 || logoPreference(env) === "compact")
    return statusLine(ok ? "ok" : "error", label, message, opts);
  const title = ok ? "OK" : lang === "de" ? "FEHLER" : "ERROR";
  const mode = logoMode(env, width, rows, title.length * codeCell);
  if (mode === "plain" || mode === "text") return statusLine(ok ? "ok" : "error", label, message, opts);
  if (mode === "sixel" && windowsTerminal(env)) {
    const light = terminalTheme(env) === "light";
    // Three anti-aliasing levels for the same alphabet as the comparison codes.
    const palette = ok
      ? light ? "#0;2;75;89;84#1;2;35;66;54#2;2;0;44;30" : "#0;2;16;34;28#1;2;27;62;48#2;2;39;90;69"
      : light ? "#0;2;92;77;80#1;2;78;41;49#2;2;65;11;22" : "#0;2;37;19;23#1;2;68;34;40#2;2;100;51;55";
    return codeGraphic(title, palette) + "\n" + statusLine(ok ? "ok" : "error", label, message, opts);
  }
  if (classicConsole(opts) || windowsTerminal(env)) {
    const light = terminalTheme(env) === "light";
    const colour = ok ? light ? "42" : "102" : light ? "41" : "101";
    const art = fineLettering([title], false, width, rows, opts, ok) ?? cellRows([title], false, width, [colour]);
    return art + "\n" + statusLine(ok ? "ok" : "error", label, message, opts);
  }
  const art = mode === "vte" && extendedColor(env)
    ? canUseCodeFont(env) ? fontRows(title, "result", env.OPS_LOGO_GRID)
      : vteType.O.map((_, y) => [...title].map(c => vteType[c][y]).join(" "))
    : resultRows(title);
  const light = terminalTheme(env) === "light";
  const ink = trueColor(env)
    ? "38;2;" + (ok ? (light ? "0;112;76" : "99;229;175") : (light ? "166;28;57" : "255;130;141"))
    : extendedColor(env) ? "38;5;" + (ok ? (light ? 29 : 121) : (light ? 124 : 210)) : ok ? "32" : "31";
  return art.map(row => paint(row.trimEnd(), ink, opts)).join("\n") +
    "\n" + wrapText(terminalText(message), Math.min(width, TERM_WIDTH));
}

function resultBlock(ok: boolean, message: string, next: string | Instruction[], lang: "en" | "de", opts: ColorOpts): string {
  return "\n" + resultHeading(ok, message, lang, opts) + "\n\n" + nextStep(next, lang, opts) + "\n";
}

export function errorBlock(cause: string, next: string | Instruction[], lang: "en" | "de", opts: ColorOpts = {}): string {
  return resultBlock(false, cause, next, lang, opts);
}

export function okBlock(done: string, next: string | Instruction[], lang: "en" | "de", opts: ColorOpts = {}): string {
  return resultBlock(true, done, next, lang, opts);
}

/** Bildschirm leeren, nur im echten Terminal (TTY), sonst nichts. */
export function clearTerminal(isTty: boolean, write: (s: string) => void): void {
  if (isTty) write("\x1b[2J\x1b[H");
}

/** Grosse ASCII-Schrift fuer den Kopplungs-Code: kontrollieren statt raten. */
const CODE_GLYPHS: Record<string, string[]> = {
  "A": [" ## ", "#  #", "####", "#  #", "#  #"],
  "B": ["### ", "#  #", "### ", "#  #", "### "],
  "C": [" ###", "#   ", "#   ", "#   ", " ###"],
  "D": ["### ", "#  #", "#  #", "#  #", "### "],
  "E": ["####", "#   ", "### ", "#   ", "####"],
  "F": ["####", "#   ", "### ", "#   ", "#   "],
  "G": [" ###", "#   ", "# ##", "#  #", " ## "],
  "H": ["#  #", "#  #", "####", "#  #", "#  #"],
  "I": [" ## ", "  # ", "  # ", "  # ", " ## "],
  "J": ["  ##", "   #", "   #", "#  #", " ## "],
  "K": ["#  #", "# # ", "##  ", "# # ", "#  #"],
  "L": ["#   ", "#   ", "#   ", "#   ", "####"],
  "M": ["#  #", "####", "# ##", "#  #", "#  #"],
  "N": ["#  #", "## #", "# ##", "#  #", "#  #"],
  "O": [" ## ", "#  #", "#  #", "#  #", " ## "],
  "P": ["### ", "#  #", "### ", "#   ", "#   "],
  "Q": [" ## ", "#  #", "#  #", "# # ", " # #"],
  "R": ["### ", "#  #", "### ", "# # ", "#  #"],
  "S": [" ###", "#   ", " ## ", "   #", "### "],
  "T": ["####", " ## ", " ## ", " ## ", " ## "],
  "U": ["#  #", "#  #", "#  #", "#  #", "####"],
  "V": ["#  #", "#  #", "#  #", "#  #", " ## "],
  "W": ["#  #", "#  #", "####", "####", "#  #"],
  "X": ["#  #", " ## ", " ## ", " ## ", "#  #"],
  "Y": ["#  #", "#  #", " ## ", " ## ", " ## "],
  "Z": ["####", "   #", " ## ", "#   ", "####"],
  "0": [" ## ", "#  #", "# ##", "## #", " ## "],
  "1": ["  # ", " ## ", "  # ", "  # ", " ###"],
  "2": [" ## ", "#  #", "  # ", " #  ", "####"],
  "3": ["### ", "   #", " ## ", "   #", "### "],
  "4": ["  ##", " # #", "#  #", "####", "   #"],
  "5": ["####", "#   ", "### ", "   #", "### "],
  "6": [" ###", "#   ", "### ", "#  #", " ## "],
  "7": ["####", "   #", "  # ", "  # ", "  # "],
  "8": [" ## ", "#  #", " ## ", "#  #", " ## "],
  "9": [" ## ", "#  #", " ###", "   #", "### "],
  "-": ["    ", "    ", "####", "    ", "    "],
  " ": ["    ", "    ", "    ", "    ", "    "],
};

/** Code gross als ASCII: Haelften gestapelt, bleibt unter Terminal-Breite. */
export function bigCode(code: string): string {
  const groups = code.toUpperCase().split("-").filter(Boolean);
  const blocks = groups.map((group) => {
    const chars = [...group];
    const rows: string[] = [];
    for (let r = 0; r < 5; r++) {
      rows.push(chars.map((c) => (CODE_GLYPHS[c] ?? CODE_GLYPHS[" "])[r].replace(/./g,"$&$&")).join("  ").trimEnd());
    }
    return rows.join("\n");
  });
  return blocks.join("\n\n");
}

export function flowHeading(area: string, step: number, total: number, label: string, opts: ColorOpts = {}): string {
  area = terminalText(area);
  label = terminalText(label);
  const width = opts.columns ?? (process.stderr.columns || TERM_WIDTH);
  const mark = paintLogo("0ps",opts) + paint("  ›  ","1;35",opts);
  const progress = step > 0 && total > 0 ? step + "/" + total + "  " : "";
  const split = 11 + area.length + label.length + progress.length > width;
  return mark + area + (split ? "\n" : "  ·  ") + paintLogo(progress + label,opts);
}

/** The optional image is always followed by the exact, selectable code.
 * Only fixed alphabet masks are used in the graphics control sequence. */
function codeGraphic(code: string, palette: string): string {
  const bands: string[] = [];
  const letters = [...code];
  for (let row = 0; row < codeHeight / 6; row++) {
    let band = "";
    for (let tone = 0; tone < 3; tone++) {
      let group = 0;
      for (const letter of letters) {
        if (letter === " " || letter === "-") {
          band += letter === " " ? "!" + codeCell + "?" : "#" + (6 + tone) + codeMasks[letter][row][tone];
          group++;
        } else {
          band += "#" + (3 * (group % 2) + tone) + codeMasks[letter][row][tone];
        }
      }
      if (tone < 2) band += "$";
    }
    bands.push(band);
  }
  const size = '"1;1;' + letters.length * codeCell + ";" + codeHeight;
  return "\x1bP0;1;0q" + size + palette + bands.join("-") + "\x1b\\\r";
}

function codeInk(text: string, index: number, opts: ColorOpts): string {
  const env = opts.env ?? process.env;
  const theme = terminalTheme(env);
  if (trueColor(env)) {
    const light = theme === "light";
    const ink = index % 2 ? light ? "0;107;96" : "91;222;198" : light ? "109;43;171" : "192;139;255";
    return paint(text, "38;2;" + ink, opts);
  }
  const teal = extendedColor(env)
    ? theme === "light" ? "38;5;23" : theme === "dark" ? "38;5;79" : "38;5;36"
    : theme === "dark" ? "96" : "36";
  return paint(text, index % 2 ? teal : terminalViolet(env, theme), opts);
}

// Match the logo's two-samples-per-cell mode only on a direct Windows
// console. Respect the user's grid override, including on a resized window.
function fineLettering(groups: string[], login: boolean, columns: number, rows: number, opts: ColorOpts, result?: boolean) {
  const env = opts.env ?? process.env;
  if ((opts.platform ?? process.platform) !== "win32" && !wslSession(env, opts.platform)) return;
  if (logoPreference(env) !== "auto" || env.CI || env.SSH_CLIENT || env.SSH_TTY || env.SSH_CONNECTION ||
      env.MOSH_CONNECTION || env.TMUX || env.STY || env.ZELLIJ || env.ZELLIJ_SESSION_NAME ||
      consoleLayout(env,columns,rows,consoleRGB(env)) !== "fine") return;
  return consoleLettering(groups, login, columns, rows, terminalTheme(env), result);
}

// On Windows console fonts, quarter blocks can be missing or have gaps.
// Fit a seven-column mask if possible. Narrow consoles retain the existing
// four-column code alphabet or five-column login digits with the same grouping.
function cellRows(groups: string[], login: boolean, width: number, palette: string[]): string {
  const count = groups.join("").length;
  const gaps = count - groups.length;
  const separators = (groups.length - 1) * (login ? 3 : 5);
  const available = width - 1 - separators;
  const large = 7 * count + gaps <= available;
  const spacing = large && 7 * count + gaps * 2 <= available ? "  " : " ";
  const height = large || !login ? 5 : 7;
  return Array.from({length:height}, (_, y) => {
    const dash = login ? "   " : y === 2 ? " " + cellRow("###", { "#":"7" }) + " " : "     ";
    return groups.map((group, i) => {
      const line = [...group].map(ch => large ? cellType[ch][y]
        : login ? LOGIN_DIGITS[Number(ch)][y] : CODE_GLYPHS[ch][y]).join(spacing);
      return cellRow(i === groups.length - 1 ? line.trimEnd() : line, {"#":palette[i % palette.length]});
    }).join(dash);
  }).join("\n");
}

// A gap and a dash distinguish groups even on a monochrome terminal.
function codeRows(groups: string[], login: boolean, opts: ColorOpts, width: number, rows: number, vte: boolean): string {
  const env = opts.env ?? process.env;
  const classic = classicConsole(opts);
  if ((classic || windowsTerminal(env)) && colorsEnabled(opts) && !env.CI) {
    const fine = fineLettering(groups, login, width, rows, opts);
    if (fine) return fine;
    const light = terminalTheme(env) === "light";
    const palette = consoleRGB(env)
      ? light ? ["48;2;109;43;171", "48;2;0;107;96"] : ["48;2;192;139;255", "48;2;91;222;198"]
      : light ? ["45", "46"] : ["105", "106"];
    return cellRows(groups, login, width, palette);
  }
  const unicode = !classic && unicodeTerminal(env, opts.platform);
  const count = groups.join("").length;
  const separatorWidth = login ? 3 : 5;
  const gaps = count - groups.length;
  const room = width - 1 - separatorWidth * (groups.length - 1);
  const slopes = vte && 8 * count + gaps <= room;
  const wide = unicode && 6 * count + gaps <= room;
  const alphabet = slopes ? vteType : blockType;
  const height = wide || !login ? 5 : 7;
  const doubledWidth = login ? 74 : count * 9 - groups.length + separatorWidth * (groups.length - 1);
  const scale = !unicode && width > doubledWidth ? 2 : 1;
  const pixel = unicode ? "█" : "#";
  const glyph = (c: string, y: number) => {
    if (wide) return alphabet[c][y];
    const mask = login ? LOGIN_DIGITS[Number(c)][y] : CODE_GLYPHS[c][y];
    return mask.replace(/./g, ch => (ch === "#" ? pixel : ch).repeat(scale));
  };
  return Array.from({ length: height }, (_, y) => {
    const dash = unicode ? "───" : "---";
    const separator = login ? " ".repeat(3 * scale) : y === 2 ? " " + dash + " " : "     ";
    return groups.map((group,i) => {
      const line = [...group].map(c => glyph(c,y)).join(" ".repeat(login ? scale : 1));
      return codeInk(i === groups.length - 1 ? line.trimEnd() : line, i, opts);
    }).join(separator);
  }).join("\n");
}

function comparisonArt(code: string, login: boolean, opts: ColorOpts): string {
  const env = opts.env ?? process.env;
  const columns = opts.columns ?? (process.stderr.columns || TERM_WIDTH);
  const rows = opts.rows ?? (process.stderr.rows || 24);
  if (!(opts.isTty ?? process.stderr.isTTY) || env.TERM === "dumb" || env.OPS_PLAIN === "1" ||
      rows < (login ? loginArtRows : 21) || columns < (login ? 38 : code.length * 5 + 1)) return "";
  const mode = logoMode(env, columns, rows, codeCell * code.length);
  if (!classicConsole(opts) && styledTerminal(opts) && mode === "sixel")
    return codeGraphic(code, codePalettes[terminalTheme(env)]);
  const groups = code.split(login ? " " : "-");
  const vte = mode === "vte" && styledTerminal(opts) && extendedColor(env) && logoPreference(env) === "auto";
  if (vte && columns >= (login ? loginFontWidth : code.length * 6 + 1) && canUseCodeFont(env)) {
    const render = (s: string) => fontRows(s, "code", env.OPS_LOGO_GRID);
    const parts = groups.map(render);
    const dash = login ? [] : render("-");
    return parts[0].map((_, y) => parts.map((part, index) => {
      const line = index === parts.length - 1 ? part[y].trimEnd() : part[y];
      return codeInk(line, index, opts);
    }).join(login ? "    " : dash[y])).join("\n");
  }
  return codeRows(groups, login, opts, columns, rows, vte);
}

export function displayCode(code: string, opts: ColorOpts = {}, lang: "de" | "en" = "en"): string {
  // This check must precede even the plain-text and malformed input fallbacks.
  if (!(opts.isTty ?? process.stderr.isTTY)) return terminalOnlyNotice(lang);
  if (!/^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){1,2}$/.test(code)) throw new Error("Invalid comparison code");
  const env = opts.env ?? process.env;
  if (env.OPS_PLAIN === "1" || env.TERM === "dumb") return code;
  const art = comparisonArt(code, false, opts);
  return (art ? art + (art.endsWith("\r") ? "\n" : "\n\n") : "") + paintCode(code, opts);
}

// Five columns per digit, doubled horizontally when there is room.
// Preserve leading zeros and the exact same 3 + 3 split as the browser.
const LOGIN_DIGITS = [
  [" ### ", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  ["  #  ", " ##  ", "# #  ", "  #  ", "  #  ", "  #  ", "#####"],
  [" ### ", "#   #", "    #", "   # ", "  #  ", " #   ", "#####"],
  ["#### ", "    #", "    #", " ### ", "    #", "    #", "#### "],
  ["   # ", "  ## ", " # # ", "#  # ", "#####", "   # ", "   # "],
  ["#####", "#    ", "#    ", "#### ", "    #", "    #", "#### "],
  [" ### ", "#    ", "#    ", "#### ", "#   #", "#   #", " ### "],
  ["#####", "    #", "   # ", "  #  ", " #   ", " #   ", " #   "],
  [" ### ", "#   #", "#   #", " ### ", "#   #", "#   #", " ### "],
  [" ### ", "#   #", "#   #", " ####", "    #", "    #", " ### "],
];

export function loginComparisonBlock(code: string, lang: "de" | "en", opts: ColorOpts = {}): string {
  if (!/^[0-9]{6}$/.test(code)) throw new Error("Invalid browser comparison number");
  if (!(opts.isTty ?? process.stderr.isTTY)) return terminalOnlyNotice(lang);
  const de = lang === "de";
  const env = opts.env ?? process.env;
  const width = opts.columns ?? (process.stderr.columns || TERM_WIDTH);
  const left = code.slice(0,3), right = code.slice(3);
  const heading = de ? "Vergleichsnummer für den Browser" : "Browser comparison number";
  const hint = de ? "Nur bestätigen, wenn die Nummern übereinstimmen."
    : "Confirm only if the numbers match.";
  if (env.TERM === "dumb" || env.OPS_PLAIN === "1") {
    return "  " + heading + ": " + code + "\n  " + hint;
  }

  const lines = [paintHeading(wrapText(heading,width), opts)];
  const label = width >= 8 ? left + " " + right : code;
  const art = comparisonArt(label, true, opts);
  if (art) lines.push("", art, ...(art.endsWith("\r") ? [] : [""]));
  lines.push(paintCode(label,opts), wrapText(hint,width));
  return lines.join("\n");
}

/** A comparison code, never a request to forward an approval link. */
export function pairingCodeBlock(code: string, url: string, expiresInSec: number, lang: "en" | "de", opts: ColorOpts = {}): string {
  if (!(opts.isTty ?? process.stderr.isTTY)) return terminalOnlyNotice(lang);
  if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) || terminalText(url) !== url)
    throw new Error("Invalid device comparison");
  const de = lang === "de";
  const ttl = expiresInSec >= 60 && expiresInSec % 60 === 0 ? (expiresInSec / 60) + " min" : expiresInSec + " s";
  const width = Math.min(TERM_WIDTH,opts.columns ?? (process.stderr.columns || TERM_WIDTH));
  const title = de ? "Code im Browser vergleichen" : "Compare the code in your browser";
  const caution = de
    ? "Nur im eigenen Konto bestätigen, wenn Code, Gerät, Ordner und Rechte stimmen. Code und Link für dich behalten."
    : "Approve in your own account only if the code, device, folders and permissions match. Keep the code and link private.";
  const copy = de ? "Vergleiche beide Vierergruppen. Zum Kopieren markiere die Codezeile."
    : "Compare both groups of four. Select the code line to copy it.";
  const caption = wrapText(title + "  ·  " + (de ? "Gültig für " : "Valid for ") + ttl,width);
  return [
    "", paintHeading(caption, opts),
    "", displayCode(code,opts,lang),
    wrapText(copy,width),
    "", de ? "Link zum Öffnen im Browser" : "Open this link in your browser", url,
    "", wrapText(caution,width),
  ].join("\n");
}

/** Local samples only. No account, browser, pairing, device or network requests. */
export function terminalDemo(lang: "en" | "de", opts: ColorOpts): string {
  const logo = terminalLogo(opts);
  if (!opts.isTty) return logo;
  const de = lang === "de";
  const heading = (s: string) => paintHeading(wrapText(s, opts.columns || TERM_WIDTH), opts);
  return [
    logo,
    paintLogo(wrapText(de ? "Terminalvorschau mit Beispieldaten" : "Terminal preview with sample data", opts.columns || TERM_WIDTH), opts),
    loginComparisonBlock("027591", lang, opts),
    heading(de ? "Gerät koppeln  ·  Code im Browser vergleichen" : "Device pairing  ·  Compare this code in your browser") + "\n\n" +
      displayCode("A4HX-N27K", opts, lang),
    resultHeading(true, de ? "Anmeldung erfolgreich. Dein Gerät ist bereits gekoppelt." : "Signed in. Your device is already paired.", lang, opts),
    resultHeading(false, de ? "Der Code ist abgelaufen. Fordere einen neuen Code an." : "The code has expired. Request a new code.", lang, opts),
  ].join("\n\n");
}
