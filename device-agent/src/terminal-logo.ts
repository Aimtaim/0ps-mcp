import type { ColorOpts, TerminalTheme } from "./format.js";
import { codeCell, codeMasks, consoleRows, consoleLarge, consoleFine, consoleFineLarge } from "./terminal-art.js";
import { cellRow } from "./code-type.js";

// A terminal identity is enough to infer UTF-8 only when no locale was set.
// WT_SESSION is also forwarded into WSL. It says nothing about SIXEL support.
export function knownUnicodeTerminal(env: NodeJS.ProcessEnv): boolean {
  const program = (env.TERM_PROGRAM || "").toLowerCase();
  return !!env.WT_SESSION || program === "apple_terminal" || program === "wezterm" || program === "vscode" ||
    (program === "iterm.app" && !!env.ITERM_SESSION_ID) ||
    /^(?:xterm-ghostty|xterm-kitty|wezterm|foot|foot-direct)$/i.test(env.TERM || "") ||
    (!!env.GNOME_TERMINAL_SERVICE && modernVte(env));
}

function modernVte(env: NodeJS.ProcessEnv): boolean {
  return /^\d{4,6}$/.test(env.VTE_VERSION || "") && Number(env.VTE_VERSION) >= 6800 &&
    /^(?:xterm|vte|gnome)(?:-|$)/i.test(env.TERM || "");
}

// WSL might be hosted by Windows Terminal, a legacy console, VS Code or a
// multiplexer. Only a separate direct-host check can select image output.
export function wslSession(env: NodeJS.ProcessEnv, platform = process.platform): boolean {
  return platform === "linux" && !!(env.WSL_DISTRO_NAME || env.WSL_INTEROP);
}

export function windowsTerminal(env: NodeJS.ProcessEnv): boolean {
  return !!env.WT_SESSION && !env.TERM_PROGRAM && !env.TMUX && !env.STY &&
    !env.ZELLIJ && !env.ZELLIJ_SESSION_NAME && !env.XTERM_VERSION && !env.ALACRITTY_WINDOW_ID &&
    (!env.TERM || /^(?:xterm|xterm-256color|xterm-direct)$/.test(env.TERM));
}

export function trueColor(env: NodeJS.ProcessEnv) {
  return windowsTerminal(env) || /direct/i.test(env.TERM || "") || /truecolor|24bit/i.test(env.COLORTERM || "");
}
// The shell (cmd.exe or PowerShell) does not identify the terminal host.
// Only the native console should assume Windows colour support without a TERM.
export function classicConsole(opts: ColorOpts) {
  const env = opts.env ?? process.env;
  return (opts.platform ?? process.platform) === "win32" && !env.WT_SESSION && !env.TERM && !env.TERM_PROGRAM;
}
export function consoleRGB(env: NodeJS.ProcessEnv) {
  return trueColor(env) || (process.platform === "win32" &&
    (process.stderr.getColorDepth?.(env) ?? process.stdout.getColorDepth?.(env)) >= 24);
}
type LogoMode = "plain" | "vte" | "blocks" | "kitty" | "iterm" | "sixel" | "mosaic" | "text";

// Attach display options to this invocation without exporting any values
// to child processes. Resolve the Windows host once, only on actual demand.
type DisplayDefault = {mode?:"sixel"|"blocks"|"text"|"compact"; detect?:()=>boolean; sixel?:boolean};
const defaults = new WeakMap<NodeJS.ProcessEnv, DisplayDefault>();
export function setLogoDefault(env:NodeJS.ProcessEnv, options?:DisplayDefault) {
  if (options) defaults.set(env,options);
  else defaults.delete(env);
}
export function logoPreference(env: NodeJS.ProcessEnv) {
  return env.OPS_LOGO?.trim().toLowerCase() || defaults.get(env)?.mode || "auto";
}

// The same exclusions apply to setup, saved profiles and explicit overrides.
// An exported OPS_LOGO can follow a shell into an incompatible or remote host.
export function gridOnly(env: NodeJS.ProcessEnv): boolean {
  return !!(env.CI || env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY || env.MOSH_CONNECTION ||
    env.SUDO_USER || env.TMUX || env.STY || env.ZELLIJ || env.ZELLIJ_SESSION_NAME || env.ALACRITTY_WINDOW_ID ||
    /^(?:screen|tmux|alacritty|linux|dumb)/i.test(env.TERM || "") ||
    /^(?:vscode|tmux|screen|alacritty|apple_terminal)$/i.test(env.TERM_PROGRAM || "") ||
    (env.WT_SESSION && !windowsTerminal(env)));
}

// Passive detection only. A terminal query/reply can consume or inject input
// at the next approval prompt. TERM=xterm-256color alone says nothing about
// image support. Never relay image sequences through another terminal layer.
export function logoMode(env: NodeJS.ProcessEnv, columns: number, rows: number, letteringPixels?: number): LogoMode {
  const term = (env.TERM || "").toLowerCase();
  const program = (env.TERM_PROGRAM || "").toLowerCase();
  const requested = logoPreference(env);
  if (env.CI || term === "linux" || term === "dumb") return "plain";
  if (requested === "text") return "text";
  if (gridOnly(env)) return "blocks";

  if ((env.WSL_DISTRO_NAME || env.WSL_INTEROP) && !windowsTerminal(env) &&
      (env.WT_SESSION || (!program && /^(?:xterm(?:-256color|-direct)?)?$/.test(term)))) return "blocks";
  // The 360 × 132 logo and the 48-pixel-high comparison lettering have
  // different footprints. Keep the same conservative five pixels per cell.
  const sixel = letteringPixels === undefined
    ? columns >= 72 && rows >= 22 : columns * 5 >= letteringPixels && rows >= 18;
  const inline = columns >= 50 && rows >= 22;
  if (requested === "mosaic") return columns >= 56 && rows >= 24 ? "mosaic" : "blocks";
  if (requested === "sixel") return sixel ? "sixel" : "blocks";
  if (requested === "kitty" || requested === "iterm")
    return inline && !windowsTerminal(env) && !env.XTERM_VERSION ? requested : "blocks";
  if (requested !== "auto" && requested !== "compact") return "blocks";
  if (env.XTERM_VERSION) return "blocks";
  if (windowsTerminal(env)) {
    const local = defaults.get(env);
    if (requested !== "auto" || !sixel || !local?.detect) return "blocks";
    local.sixel ??= local.detect();
    return local.sixel ? "sixel" : "blocks";
  }

  // Specific emulator identities take precedence over inherited VTE variables.
  const auto = requested === "auto";
  if (term === "xterm-kitty" || term === "xterm-ghostty") return auto && inline ? "kitty" : "blocks";
  if (term === "foot" || term === "foot-direct") return auto && sixel ? "sixel" : "blocks";
  if (term === "wezterm") return auto && inline ? "iterm" : "blocks";
  if (program === "wezterm" || (program === "iterm.app" && env.ITERM_SESSION_ID))
    return auto && inline ? "iterm" : "blocks";
  if (modernVte(env)) return "vte";
  return "blocks";
}

// A cell is twice as tall as it is wide. Three adjacent diagonal sextants
// make a continuous slope. Where the rings cross the arrow, paint the
// background of just those cells so the terminal background stays transparent.
export function mosaicLogo(rgb: boolean, theme: TerminalTheme, compact = false): string {
  const light = theme === "light";
  const tones = light
    ? ["99;40;178", "125;45;196", "148;48;202", "168;50;212", "193;56;222"]
    : ["137;72;223", "167;79;235", "193;92;244", "216;102;251", "234;119;255"];
  const indices = light ? [55, 91, 92, 128, 164] : [98, 135, 171, 177, 213];
  const color = (i: number) => rgb ? "2;" + tones[i] : "5;" + indices[i];
  const ink = light ? "30" : theme === "dark" ? "97" : "39";
  const violet = (i: number, s: string) => "\x1b[38;" + color(i) + "m" + s + "\x1b[" + ink + "m";
  const rim = (i: number, s: string) => "\x1b[48;" + color(i) + "m" + s + "\x1b[49m";
  // VTE draws these diagonals itself. No logo font is needed for the slash.
  const lines = compact ? [
    " 🭈🭆🬹🬹🬹🬹🭑🬽",
    "◢█🭠🬂🬂🬂🬂🭕█◣",
    "██    " + violet(0, "🭇🭄") + "██  ██████🭍🭑🬽    🭈🭆🭂█████",
    "██   " + violet(1, "🭊🭁🭠") + "██  ██    🭣🭧█◣  ◢█🭜🭘",
    "██ " + violet(2, "🭇🭄🭝🭚") + " ██  ██      ██  ◥███████◣",
    "██" + violet(3, "🭊🭁🭠🭗") + "  ██  ██    🭈🭆█◤       🭈🭆█◤",
    "◥█🭏🬭🬭🬭🬭🭄█◤  ██████🭞🭜🭘   █████🭞🭜🭘",
    " 🭣🭧🬎🬎🬎🬎🭜🭘   ██",
    "            ▀▀",
  ] : [
    "         🭈🭆🭂██🭍🬿",
    "      🭈🭆🭂🭞🭜🭘 ◢█◤         🭈🭆🬹🬹🬹🬹🭑🬽",
    "   🭈🭆🭂🭞🭜🭘   ◢█◤         ◢█🭠🬂🬂🬂🬂🭕█◣",
    "  ◢█🭠🭘" + violet(0, "🭥█◣") + "  ◢██🬹🬹🬹🬿      ██   🭈🭆🭂██  ██████🭍🬿   ◢███████",
    " ◢█◤   " + violet(0, "🭥") + rim(1, "🭈🭆") + "🭂◤ " + violet(1, "◢") + " ◢█◤      ██🭈🭆🭂🭞🭜🭘██  ██    ◥█◣  ██🬹🬹🬹🬹🭑🬽",
    "🭋█◤  🭈🭆🭂🭞" + rim(1, "🭜🭘") + violet(1, "█◢█") + rim(1, "◢") + "██🬹🬹🬿    ██🭞🭜🭘   ██  ██    ◢█◤  🭣🭧🬎🬎🬎🬎██",
    "🭦█🭈🭆🭂██◤" + violet(2, "🭣🭧") + rim(2, "🭈🭆🭂◢") + "█◤ ◢█◤    ◥█🭏🬭🬭🬭🬭🭄█◤  ██████🭞🭚   ███████◤",
    " ◥🭞🭜🭘🭦█🭈🭆🭂" + rim(3, "🭞🭜🭘◤") + violet(3, "█◣") + "◢█◤      🭣🭧🬎🬎🬎🬎🭜🭘   ██",
    "      ◥🭞🭜🭘🭋█◤" + violet(3, "🭣🭧") + rim(3, "◢") + "█◤                  ▀▀",
    "          🭦█🭈🭆🭂" + rim(4, "◤") + violet(4, "█◣"),
    "           🭥🭜🭘 " + violet(4, "🭣🭧🭓◣"),
  ];
  return "\x1b[" + ink + "m" + lines.join("\n") + "\x1b[0m";
}

// Hand-aligned half-cell strokes. # uses the terminal foreground and 1–6
// shade the violet mark. Spaces leave the actual background visible.
const desktopMask = [
  "              ####",
  "            #######",
  "          ####   ##",
  "        ####     ##",
  "       ###      ##        ######",
  "      ###      ##        ########",
  "     ###      #####     ###    ###",
  "    ###11    ###  ##    ##     ###   ########      ########",
  "   ### 222  ##    ##    ##    ####   #########    #########",
  "  ###   223##  3 ##     ##   #####   ###    ###  ###",
  "  ##      ##  33##      ##  ### ##   ###    ###   ########",
  " ##      ##33334####    ## ###  ##   ###    ###    ########",
  " ##    ###33334##  ##   ####    ##   ###    ###         ###",
  " ##  #### 3334##4  ##   ###    ###   #########   #########",
  " ##### #  344##44 ##     ########    ########    ########",
  "  ### ##   4##445####     ######     ###",
  "      ##   ##445##  #                ###",
  "      ## ###  5##55 #                ###",
  "       ### #  ##556#                 ###",
  "           #### 6666",
  "                  666",
  "                    6"
];
const compactMask = [
  "  ######",
  " ########",
  "##      ##",
  "##      ##",
  "##     1##  #######      ########",
  "##    11##  ########    #########",
  "##   222##  ##     ##  ##",
  "##   33 ##  ##     ##   ########",
  "##  333 ##  ##     ##    ########",
  "##  44  ##  ##     ##          ##",
  "## 444  ##  ########   #########",
  "## 55   ##  #######    ########",
  "##55    ##  ##",
  "##      ##  ##",
  " ########   ##",
  "  ######    ##",
  "            ##",
  ""
];

type Depth = "mono" | "basic" | "indexed" | "rgb";
function blockPalette(depth: Depth, theme: TerminalTheme): Record<string, string> {
  const light = theme === "light";
  const rgb = light ? ["6122ab", "732abd", "872cc7", "972bcd", "a530d6", "c337e1"]
    : ["8040d8", "964ee5", "ab56f0", "c35df6", "d867fa", "ec78ff"];
  const indexed = light ? [55, 56, 92, 128, 129, 164] : [98, 99, 135, 171, 177, 213];
  const colors: Record<string, string> = { "#": "39" };
  for (let i = 0; i < rgb.length; i++) {
    colors[String(i + 1)] = depth === "mono" ? "39"
      : depth === "basic" ? (light || i < 3 ? "35" : "95")
      : depth === "indexed" ? "38;5;" + indexed[i]
      : "38;2;" + rgb[i].match(/../g)!.map(byte => parseInt(byte, 16)).join(";");
  }
  return colors;
}

// ANSI foreground/background pairs are 35/45, 95/105 or 38/48.
const background = (color: string) => color.startsWith("38;") ? "48" + color.slice(2) : String(Number(color) + 10);

export function desktopLogo(depth: Depth, theme: TerminalTheme, compact = false): string {
  const colors = blockPalette(depth, theme);
  const mask = compact ? compactMask : desktopMask;
  const rows: string[] = [];
  for (let y = 0; y < mask.length; y += 2) {
    const top = mask[y], bottom = mask[y + 1];
    let line = "", previous = "";
    for (let x = 0; x < Math.max(top.length, bottom.length); x++) {
      let fg = colors[top[x]], bg = colors[bottom[x]];
      let char = "▀";
      if (fg === bg) { char = fg ? "█" : " "; bg = undefined; }
      else if (!fg || bg === "39") { [fg, bg] = [bg, fg]; char = "▄"; }
      if (depth === "mono") { line += char; continue; }
      const style = (fg || "39") + ";" + (bg ? background(bg) : "49");
      if (style !== previous) line += "\x1b[" + style + "m";
      line += char;
      previous = style;
    }
    rows.push(depth === "mono" ? line : line + "\x1b[0m");
  }
  return rows.join("\n");
}

// Classic Windows consoles may lack even half-block glyphs. The rings
// deliberately cross the coloured arrow in front and behind at full cells.
const consoleMask = [
  "             #####",
  "         #####  ##",
  "      ####     ##          #######",
  "    ###11    #######      ###   ###",
  "  ###   22 ### 1  ##     ##    ####   ########      ########",
  " ##      ###  22###      ##  ######   ##     ###   ##",
  "##    ####3333### ###    ######  ##   ##      ##    ########",
  "##  ###  33###444  ##    ####    ##   ##     ###           ##",
  "##### ## ###4444####      ###   ###   ########     #########",
  "      ####  ## ###55       #######    ##",
  "            #### 5555                 ##",
  "                    66",
];
const compactConsoleMask = [
  "  ######",
  " ##   11##",
  "##   11 ##  ########     #######",
  "##  22  ##  ##     ##   ##",
  "## 33   ##  ##     ##    #######",
  "##44    ##  ##     ##          ##",
  " ##    ##   ########    ########",
  "  ######    ##",
  "            ##",
];

// Two vertical samples per cell. Solid areas use background colour only.
// Use just the upper and lower halves on edges, never private glyphs or quadrants.
function fineLogo(columns: number, rows: number, theme: TerminalTheme): string {
  // Fit the detailed artwork in an 80-column CMD window. Only remove
  // entirely empty columns, keeping a gap between adjacent letters.
  let mask = columns >= 80 && rows >= 30 ? consoleFineLarge : consoleFine;
  const width = Math.max(...mask.map(row => row.length));
  if (width >= columns) {
    const blank = Array.from({length:width}, (_, x) => mask.every(row => !row[x] || row[x] === " "));
    mask = mask.map(row => [...row].filter((_, x) => !blank[x] || (x && !blank[x - 1])).join(""));
  }
  const light = theme === "light";
  const palette = blockPalette("rgb", theme);
  const tones = light ? [216,181,149,107,70,40,16] : [54,86,126,166,204,232,249];
  for (const [i, v] of tones.entries()) palette["abcdef#"[i]] = "38;2;" + v + ";" + v + ";" + (v + 6);
  palette.v = light ? "38;2;210;182;236" : "38;2;91;50;124";
  palette.g = light ? "38;2;61;31;85" : "38;2;244;214;255";
  palette.h = light ? "38;2;105;44;155" : "38;2;224;162;255";
  return fineRows(mask, palette);
}

function fineRows(mask: string[], palette: Record<string, string>): string {
  const lines: string[] = [];
  for (let y = 0; y < mask.length; y += 2) {
    const top = mask[y], bottom = mask[y+1];
    let line = "", previous = "";
    for (let x = 0; x < Math.max(top.length,bottom.length); x++) {
      const a = palette[top[x]], b = palette[bottom[x]];
      const style = a === b ? a ? background(a) : "49" : a && b ? a + ";" + background(b) : (a || b) + ";49";
      if (style !== previous) line += "\x1b[" + style + "m";
      line += a === b ? " " : a ? "▀" : "▄";
      previous = style;
    }
    lines.push(line + "\x1b[0m");
  }
  return lines.join("\n");
}

// Use the same public alphabet as SIXEL, without sending graphics escapes
// to conhost. Decode coverage in memory only. The first six source rows are
// padding, and the last two are blank even on the descender of Q.
function sampleLetter(letter: string, width: number, height: number, tones: string): string[] {
  const ink = new Uint16Array(width * height);
  const count = new Uint16Array(width * height);
  const bands = codeMasks[letter];
  for (let band = 1; band < bands.length; band++) {
    const planes = bands[band].map(row => row.replace(/!(\d+)(.)/g, (_, n, char) => char.repeat(Number(n))));
    for (let bit = 0; bit < 6; bit++) {
      const y = 6 * (band - 1) + bit;
      if (y >= 40) break;
      const offset = Math.floor((y + 0.5) * height / 40) * width;
      for (let x = 0; x < codeCell; x++) {
        const cell = offset + Math.floor((x + 0.5) * width / codeCell);
        count[cell]++;
        for (let tone = 0; tone < planes.length; tone++) {
          if ((planes[tone].charCodeAt(x) - 63) & (1 << bit)) ink[cell] += tone + 1;
        }
      }
    }
  }
  return Array.from({length:height}, (_, y) => {
    let line = "";
    for (let i = y * width; i < (y + 1) * width; i++) {
      // Increase edge contrast slightly so stems stay clear on a dark or
      // light custom background. The original mask has three ink levels.
      const coverage = ink[i] / (3 * count[i]);
      line += tones[Math.max(0, Math.min(7, Math.round(9 * coverage - 1)))];
    }
    return line;
  });
}

export function consoleLettering(groups: string[], login: boolean, columns: number, rows: number,
  theme: TerminalTheme, result?: boolean): string | undefined {
  const count = groups.join("").length;
  const available = columns - 1 - (groups.length - 1) * (login ? 3 : 5);
  // An odd width leaves room for the dot distinguishing 0 from O.
  const width = [13, 11, 9].find(w => (w < 13 || rows >= 30) && available >= count * w);
  if (!width) return;
  const height = width + 3;
  const light = theme === "light";
  const inks = result === undefined
    ? light ? [[109,43,171], [0,107,96]] : [[192,139,255], [91,222,198]]
    : result ? [light ? [0,112,76] : [99,229,175]] : [light ? [166,28,57] : [255,130,141]];
  const alphabet = [" abcdefg", " hijklmn"];
  const palette: Record<string, string> = { "-":light ? "38;2;100;97;110" : "38;2;158;154;174" };
  for (const [index, rgb] of inks.entries()) {
    const paper = light ? 248 : 24;
    for (let i = 1; i <= 7; i++) {
      const value = rgb.map(v => Math.round(paper + (v - paper) * i / 7));
      palette[alphabet[index][i]] = "38;2;" + value.join(";");
    }
  }
  const letters = groups.map((group, i) => [...group].map(c => sampleLetter(c, width, height, alphabet[i % 2])));
  const mask = Array.from({length:height}, (_, y) => {
    const gap = login ? "   " : y === height / 2 || y === height / 2 - 1 ? " --- " : "     ";
    return letters.map(group => group.map(letter => letter[y]).join("")).join(gap);
  });
  return fineRows(mask, palette);
}

export function consoleLayout(env: NodeJS.ProcessEnv, columns: number, rows: number, rgb: boolean) {
  const pref = logoPreference(env);
  if (pref === "compact" || columns < 62 || rows < 24) return "compact";
  if (!rgb) return "basic";
  // A code page or an unfamiliar font can still lack block characters.
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
  if (columns >= 63 && (pref === "auto" || pref === "sixel") && (!locale || /utf-?8/i.test(locale))) return "fine";
  return columns <= 66 ? "basic" : "solid";
}

export function consoleLogo(rgb: boolean, theme: TerminalTheme, layout: ReturnType<typeof consoleLayout>, columns: number, rows: number): string {
  const large = columns > 84 && rows >= 30;
  if (layout === "fine") return fineLogo(columns, rows, theme);
  const smooth = layout === "solid";
  const mask = layout === "compact" ? compactConsoleMask : !smooth ? consoleMask :
    large ? consoleLarge : consoleRows;
  const palette = blockPalette(rgb ? "rgb" : "basic", theme);
  for (const key of Object.keys(palette)) palette[key] = background(palette[key]);
  // Reverse the default colours when the user has a custom console theme.
  palette["#"] = theme === "unknown" ? "7" : theme === "light" ? "40" : "107";
  if (smooth) {
    const tones = theme === "light" ? [220,191,162,122,86,57] : [53,81,115,147,182,216];
    for (const [i, value] of tones.entries()) palette["abcdef"[i]] = "48;2;" + value + ";" + value + ";" + (value+6);
    palette.v = theme === "light" ? "48;2;210;182;236" : "48;2;91;50;124";
    if (theme === "unknown") {
      // Retain the console's own foreground on solid strokes. Midtones keep
      // the outline visible on both light and dark customised backgrounds.
      palette.e = palette.f = "7";
    }
  }
  return mask.map(row => cellRow(row, palette)).join("\n");
}
