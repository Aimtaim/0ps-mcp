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
const SECRET_RE = /(^|[\\/])(\.env(?:\.[^\\/]*)?|\.dev\.vars(?:\.[^\\/]*)?|\.envrc|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials?(?:\.[^\\/]*)?|secrets?(?:\.[^\\/]*)?|[^\\/]*\.(?:pem|key|p12|pfx|keystore)|[^\\/]*(?:^|[-_.])(?:secret|token|credential|password|passwd|api[-_]?key|private[-_]?key)(?:[-_.][^\\/]*)?)$/i;
const SECRET_DIR_RE = /(^|[\\/])\.(?:ssh|aws|gnupg|kube)(?:[\\/]|$)/i;
export function isSecretPath(p: string): boolean {
  const clean = p.replace(/\\/g, "/");
  if (/(^|\/)\.env\.(?:example|sample|template)$/i.test(clean)) return false;
  return SECRET_RE.test(clean) || SECRET_DIR_RE.test(clean);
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
  String.raw`\.ssh\/`, String.raw`\.aws\/`, String.raw`\.gnupg\/`,
  String.raw`id_(?:rsa|ed25519)`, String.raw`\.npmrc`, String.raw`\.netrc`,
  String.raw`(?<=[A-Za-z0-9_*?\]})\\/-])\.(?:pem|key)\b`,
].join("|"), "i");
/** True when a command line, or the arguments of a plan step, name a secret file. */
export function namesSecretFile(text: string): boolean {
  return COMMAND_SECRET_RE.test(text);
}

const PRIVILEGE_RE = /(^|[\s;&|()\"'`])(?:[^\s;&|()\"'`]*\/)?(sudo|doas|pkexec|runas)(\s|$|[\"'`])/i;
// Tools that take the word as text and can neither run it nor write it to a
// file. A line made only of these asks about sudo: `which sudo`,
// `grep -rn sudo docs/ | head`.
const TEXT_TOOLS = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg", "which", "whereis", "type",
  "cat", "head", "tail", "wc", "cut", "tr", "ls"]);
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

export function redactSecrets(text: string): string {
  return text
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 ***")
    .replace(/\b([A-Za-z0-9_]*(?:token|password|passwd|secret|api[_-]?key|auth)[A-Za-z0-9_]*\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1***")
    .replace(/\bnpm_[A-Za-z0-9]{20,}\b/g, "npm_***")
    .replace(/\b(sk-[A-Za-z0-9_-]{16,})\b/g, "sk-***");
}
