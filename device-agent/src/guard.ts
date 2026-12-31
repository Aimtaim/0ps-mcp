// Pfad-Guards des Device-Agents: Secret-Pfade, Glob-Muster,
// erlaubte Verzeichnisse, Symlink-Flucht blockiert.
import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { recoveryRoot } from "./recovery-store.js";
import { verlaufPasswordPath } from "./verlauf-crypto.js";

// Recovery files and their local password are never regular tool inputs.
export function isPrivateStorage(p: string): boolean {
  const root = recoveryRoot(), path = resolve(p);
  return path === root || path.startsWith(root + sep) || path === resolve(verlaufPasswordPath()) ||
    /^\.0ps-stage-[a-f0-9-]{36}$/i.test(basename(path));
}

export const err = (code: string, msg: string) => Object.assign(new Error(msg), { code });

export interface GuardOptions { system?: boolean; secrets?: boolean }

// --- Secret files by name ---
// Only the last part of a path is compared, plus the folders in
// SECRET_DIR_RE. A name is a hint, not proof, so the rules lean towards
// hiding: a wrongly hidden file costs a permission, a wrongly shown one
// cannot be taken back.
const SECRET_DIR_RE = /(^|[\\/])\.(?:ssh|aws|gnupg|kube)(?:[\\/]|$)/i;
// Names that hold credentials by convention, and key or key-store formats.
const SECRET_NAME_RE = /^(?:\.dev\.vars(?:\..*)?|\.envrc|\.npmrc|\.netrc|\.pgpass|\.?htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials?(?:\..*)?|secrets?(?:\..*)?|.*\.(?:pem|key|p8|p12|pfx|keystore|jks|ppk|kdbx))$/i;
// ".env" at the start of the name (.env, .env.local, .env-prod) or as a whole
// part of it (prod.env, prod.env.local).
const ENV_START_RE = /^\.env(?:$|~$|[-_.](.*)$)/i;
const ENV_PART_RE = /^(.+)\.env(?:\.(.*))?$/i;
const TEMPLATE_RE = /^(?:example|sample|template)$/i;
// A secret word as a whole word of the name: password.txt, db-password.txt,
// api_key.json, .git-credentials. "tokens" is left out because design tokens
// (tokens.json, design-tokens.json) are not secrets.
const SECRET_WORD_RE = /(?:^|[-_.])(?:secrets?|token|credentials?|passwords?|passwd|api[-_]?keys?|private[-_]?keys?)(?:[-_.]|$)/i;
// Source code describes how secrets are handled and is not one itself:
// reset-password.tsx, auth.token.ts, add_api_key.sql. The exact names above
// (secrets.py, credentials.js) stay hidden, and so does a source file whose
// name ends in "secret" or "secrets" (config.secret.ts): that marks values.
const SOURCE_EXT = new Set([
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "vue", "svelte", "astro",
  "py", "rb", "php", "go", "rs", "java", "kt", "kts", "scala", "swift", "m", "mm",
  "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "cs", "fs", "dart", "lua", "ex", "exs", "erl", "clj",
  "sql", "css", "scss", "sass", "less", "html", "htm", "hbs", "ejs", "erb", "njk", "twig",
]);

export function isSecretPath(p: string): boolean {
  const clean = p.replace(/\\/g, "/");
  if (/(^|\/)\.env\.(?:example|sample|template)$/i.test(clean)) return false;
  if (SECRET_DIR_RE.test(clean)) return true;
  const name = clean.slice(clean.lastIndexOf("/") + 1);
  if (SECRET_NAME_RE.test(name)) return true;
  const start = ENV_START_RE.exec(name);
  if (start) return !TEMPLATE_RE.test(start[1] ?? "");
  const source = SOURCE_EXT.has((/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? "").toLowerCase());
  const part = ENV_PART_RE.exec(name);
  // prod.env.example and example.env are templates, app.env.ts is code.
  if (part && !source && !TEMPLATE_RE.test(part[2] ?? "") && !(part[2] === undefined && TEMPLATE_RE.test(part[1]))) return true;
  // The account list /etc/passwd holds no passwords and is read all the time.
  if (name.toLowerCase() === "passwd") return false;
  if (source) return /(?:^|[-_.])secrets?$/i.test(name.slice(0, name.lastIndexOf(".")));
  return SECRET_WORD_RE.test(name);
}
/** Glob erkennen: *, ?, [..] oder {a,b}. Ohne Glob bleibt Substring-Suche. */
export function isGlobPattern(pattern: string): boolean {
  return /[*?[\]{}]/.test(pattern);
}
export function globToRegExp(pattern: string): RegExp {
  const pat = pattern.replace(/\\/g, "/");
  let re = "^";
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === "*") {
      if (pat[i + 1] === "*") {
        // **/ = null oder mehr Verzeichnisse, ** = alles inkl. /
        if (pat[i + 2] === "/") { re += "(?:.*/)?"; i += 2; }
        else { re += ".*"; i += 1; }
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "[") {
      let j = i + 1;
      if (pat[j] === "!") j++;
      if (pat[j] === "]") j++;
      while (j < pat.length && pat[j] !== "]") j++;
      if (j >= pat.length) re += "\\[";
      else {
        let cls = pat.slice(i + 1, j).replace(/\\/g, "\\\\");
        if (cls.startsWith("!")) cls = "^" + cls.slice(1);
        re += `[${cls}]`; i = j;
      }
    } else if (c === "{") {
      const j = pat.indexOf("}", i);
      if (j < 0) re += "\\{";
      else {
        const alts = pat.slice(i + 1, j).split(",").map(a =>
          a.replace(/[.+^$()|\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"));
        re += `(?:${alts.join("|")})`; i = j;
      }
    } else re += c.replace(/[.+^$()|\\]/g, "\\$&");
  }
  return new RegExp(re + "$", "i");
}
/**
 * Namensmuster pruefen: Glob gegen relativen Pfad und (ohne / im Muster)
 * gegen den Dateinamen, sonst Substring im Dateinamen (wie bisher).
 */
export function matchNamePattern(pattern: string, relPath: string): boolean {
  const rel = relPath.replace(/\\/g, "/");
  const name = rel.split("/").pop() ?? rel;
  if (!isGlobPattern(pattern)) return name.toLowerCase().includes(pattern.toLowerCase());
  const re = globToRegExp(pattern);
  return re.test(rel) || (!pattern.includes("/") && re.test(name));
}

function assertSecretAllowed(real: string, opts: GuardOptions) {
  if (isPrivateStorage(real)) throw err("FORBIDDEN", "Local recovery storage is private");
  if (isSecretPath(real) && !opts.secrets) {
    throw err("FORBIDDEN", "secret file blocked (needs system-bypass + system-secrets grant)");
  }
}

// A gateway grant can only narrow the local roots. Resolve each distinct
// directory once per request, never cache paths across changes or reconnects.
// Retain configured but unavailable paths for health diagnostics only.
const canonicalRoots = new WeakMap<string[], string[]>();
export const rootsForHealth = (dirs: string[]) => canonicalRoots.get(dirs) ?? dirs;

export async function canonicalFolder(path: string): Promise<string | undefined> {
  if (!isAbsolute(path) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) return;
  try {
    const absolute = resolve(path);
    if (!(await lstat(absolute)).isDirectory()) return;
    const canonical = await realpath(absolute);
    // macOS has standard system aliases for /tmp, /var and /etc. Other
    // changes in the directory chain must not redirect a stored root.
    if (canonical === absolute || (process.platform === "win32" && relative(absolute, canonical) === "") ||
        (process.platform === "darwin" &&
        /^\/(tmp|var|etc)\//.test(absolute) && canonical === "/private" + absolute)) return canonical;
  } catch { /* Missing or unreadable roots grant nothing. */ }
}

export async function intersectAllowedDirs(local: string[], grant: unknown): Promise<string[]> {
  if (grant === undefined) {
    if (canonicalRoots.has(local)) return local;
    // Preserve the exact order and multiplicity used by local cache keys.
    const verified = (await Promise.all(local.map(canonicalFolder))).filter((p): p is string => !!p);
    canonicalRoots.set(verified, local);
    return verified;
  }
  if (!local.length || !Array.isArray(grant) || !grant.length || grant.length > 32 ||
      !grant.every(d => typeof d === "string" && isAbsolute(d) && d.length <= 1024 &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(d))) return [];
  const roots = new Map<string, string>();
  await Promise.all([...new Set([...local, ...grant])].map(async path => {
    const canonical = await canonicalFolder(path);
    if (canonical) roots.set(path, canonical);
  }));
  const common = new Set<string>();
  const contains = (root: string, path: string) =>
    path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
  for (const remote of grant) for (const dir of local) {
    const a = roots.get(dir), b = roots.get(remote);
    if (!a || !b) continue;
    if (contains(b, a)) common.add(a);
    else if (contains(a, b)) common.add(b);
  }
  const result = [...common];
  const unavailable = local.filter(dir => !roots.has(dir) && grant.includes(dir));
  canonicalRoots.set(result, unavailable.length ? [...result, ...unavailable] : result);
  return result;
}

export async function guardPath(allowedDirs: string[], p: string, opts: GuardOptions = {}): Promise<string> {
  const real = await realpath(resolve(p));
  if (isPrivateStorage(real)) throw err("FORBIDDEN", "Local recovery storage is private");
  // Dateinamen-Muster nur fuer Dateien: ein Ordner namens "my-secrets"
  // darf gelistet werden (Inhalte darin bleiben einzeln geschuetzt),
  // echte Secret-Ordner (.ssh/.aws/.gnupg/.kube) bleiben blockiert.
  const st = await stat(real).catch(() => null);
  if (!st?.isDirectory() || SECRET_DIR_RE.test(real.replace(/\\/g, "/"))) {
    assertSecretAllowed(real, opts);
  }
  for (const dir of allowedDirs) {
    // Do not follow an intersected root again if replaced with a symlink
    // during a local approval or between steps of a plan.
    const root = canonicalRoots.has(allowedDirs) ? dir : await realpath(resolve(dir)).catch(() => null);
    if (root && (real === root || real.startsWith(root + sep))) return real;
  }
  if (opts.system) return real;
  if (!allowedDirs.length) throw err("FORBIDDEN", "no allowed directories configured");
  throw err("FORBIDDEN", "path outside allowed directories (system scope required)");
}

// Für noch nicht existierende Ziele: Elternverzeichnis muss erlaubt sein
// oder System-Scope vorliegen; Secret-Ziele bleiben separat geschützt.
export async function guardNewPath(allowedDirs: string[], p: string, opts: GuardOptions = {}): Promise<string> {
  const abs = resolve(p);
  const base = basename(abs);
  if (!base || base === "." || base === "..") throw err("BAD_ARGS", "invalid target name");
  assertSecretAllowed(abs, opts);
  const parent = await guardPath(allowedDirs, dirname(abs), opts);
  const target = join(parent, base);
  assertSecretAllowed(target, opts);
  return target;
}



// --- Screening of shell commands and plan steps ---
// These checks stop an assistant from reaching for a secret file or for sudo
// by habit. They compare text and are not isolation: a command can still
// build either name at run time.

// Same names as before. What changed is where a match may start and end, so
// that code and tool arguments are not mistaken for files:
// - `.env` directly followed by a letter or digit is another word
//   (`os.environ`, `app.environment`, `msg.envelope`). `.envrc` keeps its rule.
// - `process.env`, `import.meta.env` and `Deno.env` are code
//   (`grep -rn "process.env" src/`), unless a path separator is in front.
// - `.pem` and `.key` need a file name or a path in front (`jq .key data.json`).
const COMMAND_SECRET_RE = new RegExp([
  String.raw`(?<!(?<![\\/])\b(?:process|import\.meta|Deno))\.env(?![A-Za-z0-9])(?!\.(?:example|sample|template)\b)`,
  String.raw`\.dev\.vars\b`, String.raw`\.envrc\b`,
  String.raw`\.ssh[\\/]`, String.raw`\.aws[\\/]`, String.raw`\.gnupg[\\/]`,
  String.raw`id_(?:rsa|ed25519)`, String.raw`\.npmrc`, String.raw`\.netrc`,
  String.raw`(?<=[A-Za-z0-9_*?\]})\\/-])\.(?:pem|key)\b`,
].join("|"), "i");
/** True when a command line, or the arguments of a plan step, name a secret file. */
export function namesSecretFile(text: string): boolean {
  return COMMAND_SECRET_RE.test(text);
}

// Also with a Windows path in front and with .exe (C:\Windows\System32\runas.exe).
const PRIVILEGE_RE = /(^|[\s;&|()\"'`])(?:[^\s;&|()\"'`]*[\\/])?(sudo|gsudo|doas|pkexec|runas)(?:\.exe)?(\s|$|[\"'`])/i;
// Tools that take the word as text and can neither run it nor write it to a
// file. A line made only of these asks about sudo: `which sudo`,
// `grep -rn sudo docs/ | head`, `where sudo` in cmd.exe.
const TEXT_TOOLS = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg", "which", "whereis", "type",
  "cat", "head", "tail", "wc", "cut", "tr", "ls", "where", "findstr", "dir"]);
// Discarding output or joining the two streams writes nothing.
const HARMLESS_REDIRECT_RE = /\d?>\s*\/dev\/null(?![\w.\/-])|\d?>&\d(?![\w.\/-])/g;
/** True when a command would run sudo, doas, pkexec or runas. Any line that is
 * not plainly a chain of read-only text tools keeps the strict rule. */
export function escalatesPrivileges(command: string): boolean {
  if (!PRIVILEGE_RE.test(command)) return false;
  // Substitutions and groups can run their content.
  if (/[`()]|\$\{/.test(command)) return true;
  const line = command.replace(HARMLESS_REDIRECT_RE, " ");
  // Writing the text to a file is no longer asking about it.
  if (line.includes(">")) return true;
  return !line.split(/&&|\|\||[;|&\n]/).every(part => {
    if (!part.trim()) return true;
    const head = /^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(\S+)/.exec(part)?.[1] ?? "";
    const tool = head.replace(/^.*[\\/]/, "").toLowerCase();
    // ripgrep runs the program given to --pre or --hostname-bin.
    return TEXT_TOOLS.has(tool) && !(tool === "rg" && /(^|\s)--(?:pre|hostname-bin)(?:[=\s]|$)/.test(part));
  });
}

/** True when a shell command names an absolute path outside the granted
 * folders or steps up with "..". Like the checks above it compares text. */
export function namesOutsidePath(command: string, roots: string[], platform: string = process.platform,
    env: Record<string, string | undefined> = process.env): boolean {
  if (platform !== "win32") {
    const absPaths = command.match(/(?:^|[\s"'])(\/[A-Za-z0-9._~+\/-]+)/g)?.map(x => x.trim().replace(/^["']/, "")) ?? [];
    const allowed = [...roots, "/usr", "/bin", "/sbin", "/dev/null"];
    return absPaths.some(path => !allowed.some(root => path === root || path.startsWith(root + "/"))) ||
      /(^|[\s"'])\.\.(?:\/|$|[\s"';&|])/.test(command);
  }
  // cmd.exe. A single /word is a switch (dir /b, findstr /s), so only these
  // count as paths: C:\..., a bare drive, \\server\share, and \Windows\... or
  // /Windows/... on the current drive. Program folders stand in for /usr.
  const plain = (path: string) => path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const allowed = [...roots, (env.SystemRoot || env.windir || "C:\\Windows") + "\\System32",
    env.ProgramFiles || "C:\\Program Files", env["ProgramFiles(x86)"] || "C:\\Program Files (x86)"].map(plain);
  const words: string[] = [];
  // Quoted parts first, so that a path with spaces stays whole.
  const rest = command.replace(/"([^"]*)"/g, (_, inner: string) => { words.push(inner); return " "; });
  words.push(...rest.split(/[\s'<>|&;,()=]+/));
  return words.some(word => {
    if (/^\.\.(?:[\\/]|$)/.test(word)) return true;
    if (/^[A-Za-z]:[\\/]/.test(word)) {
      const path = plain(word);
      return !allowed.some(root => path === root || path.startsWith(root + "\\"));
    }
    return /^[A-Za-z]:$/.test(word) || /^(?:\\\\|\/\/)[A-Za-z0-9._-]+[\\/][^\\/\s]/.test(word) ||
      /^[\\/][A-Za-z0-9 ._$~()-]+[\\/][A-Za-z0-9._$~()-]/.test(word);
  });
}

export function redactSecrets(text: string): string {
  return text
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 ***")
    .replace(/\b([A-Za-z0-9_]*(?:token|password|passwd|secret|api[_-]?key|auth)[A-Za-z0-9_]*\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1***")
    .replace(/\bnpm_[A-Za-z0-9]{20,}\b/g, "npm_***")
    .replace(/\b(sk-[A-Za-z0-9_-]{16,})\b/g, "sk-***");
}
