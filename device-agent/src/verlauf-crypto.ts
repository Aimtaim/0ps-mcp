// RAW-Verschluesselung auf dem Geraet (Verlauf + Plaene/Agenten-
// Aufgaben): Inhalte werden lokal mit einem Schluessel aus dem lokalen
// Passwort verschluesselt (PBKDF2-HMAC-SHA256, 600'000 Iterationen,
// AES-256-GCM, eigener IV pro Blob), bevor sie das Geraet verlassen.
// Das Gateway speichert nur den Ciphertext-Blob; entschluesselt wird
// nur im Browser oder hier auf dem Geraet (Plan-Ausfuehrung).
// Passwort nur lokal: Env LOCALBRIDGE_VERLAUF_PASSWORT oder Datei
// ~/.config/localbridge/verlauf-passwort (600). Nie ans Gateway,
// nie in Logs. Ohne Passwort kein Eintrag/Plan (kein Klartext).
import {
  createCipheriv, createDecipheriv, pbkdf2, randomBytes,
} from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const VERLAUF_ITERATIONS = 600_000;

export interface VerlaufPayload {
  ts: number; sessionId?: string; platform: string; deviceName?: string;
  tool: string; target?: string; ok: boolean; errorCode?: string;
  durationMs: number; command?: string; output?: string;
}

const b64u = (b: Buffer): string => b.toString("base64url");

export function verlaufConfigDir(): string {
  return process.env.LOCALBRIDGE_CONFIG_DIR ||
    join(homedir(), ".config", "localbridge");
}
export function verlaufPasswordPath(): string {
  return process.env.LOCALBRIDGE_VERLAUF_PASSWORT_FILE ||
    join(verlaufConfigDir(), "verlauf-passwort");
}
function verlaufSaltPath(): string {
  return process.env.LOCALBRIDGE_VERLAUF_SALT_FILE ||
    join(verlaufConfigDir(), "verlauf-salt");
}

export async function loadVerlaufPassword(): Promise<string | null> {
  const env = process.env.LOCALBRIDGE_VERLAUF_PASSWORT;
  if (env) return env;
  try {
    const pw = (await readFile(verlaufPasswordPath(), "utf8")).trim();
    return pw || null;
  } catch { return null; }
}

async function loadOrCreateSalt(): Promise<Buffer> {
  const path = verlaufSaltPath();
  try {
    const raw = (await readFile(path, "utf8")).trim();
    const salt = Buffer.from(raw, "base64url");
    if (salt.length >= 16) return salt;
  } catch { /* neu erzeugen */ }
  const salt = randomBytes(32);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, b64u(salt) + "\n", { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {});
  return salt;
}

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    pbkdf2(password, salt, VERLAUF_ITERATIONS, 32, "sha256",
      (err, key) => err ? reject(err) : resolve(key));
  });
}

const keyCache = new Map<string, Buffer>();

async function keyFor(password: string, salt: Buffer): Promise<Buffer> {
  const id = `${b64u(salt)}:${password.length}:${password}`;
  let key = keyCache.get(id);
  if (!key) {
    key = await deriveKey(password, salt);
    if (keyCache.size > 4) keyCache.clear();
    keyCache.set(id, key);
  }
  return key;
}

export const PASSWORD_MISSING_MESSAGE =
  "Kein RAW-Passwort auf dem Gerät gesetzt. Pläne und Verlauf " +
  "bleiben ohne Passwort aus (kein Klartext-Fallback). Passwort " +
  "lokal setzen: npx @0ps/mcp raw-passwort, danach " +
  "Agent neu starten.";

export function passwordMissingError(): Error & { code: string } {
  return Object.assign(new Error(PASSWORD_MISSING_MESSAGE),
    { code: "PASSWORD_MISSING" });
}

/** Beliebigen JSON-Inhalt verschluesseln; null ohne Passwort. */
export async function encryptRawPayload(
  payload: unknown,
): Promise<string | null> {
  const password = await loadVerlaufPassword();
  if (!password) return null;
  const salt = await loadOrCreateSalt();
  const key = await keyFor(password, salt);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"), cipher.final(),
    cipher.getAuthTag(),
  ]);
  return JSON.stringify({
    v: 1, salt: b64u(salt), iter: VERLAUF_ITERATIONS,
    iv: b64u(iv), ct: b64u(ct),
  });
}

/** Wie encryptRawPayload, aber ehrlicher Fehler statt null. */
export async function encryptRawPayloadOrThrow(
  payload: unknown,
): Promise<string> {
  const blob = await encryptRawPayload(payload);
  if (!blob) throw passwordMissingError();
  return blob;
}

/**
 * Blob auf dem Geraet entschluesseln (Plan-Ausfuehrung). Salt und
 * Iterationen kommen aus dem Blob (wie im Browser), Passwort nur
 * lokal. Falsches/fehlendes Passwort = codierter Fehler, kein
 * Klartext und kein Fallback.
 */
export async function decryptRawPayload<T>(blob: string): Promise<T> {
  const password = await loadVerlaufPassword();
  if (!password) throw passwordMissingError();
  let head: { salt?: string; iter?: number; iv?: string; ct?: string };
  try { head = JSON.parse(blob); } catch {
    throw Object.assign(new Error("RAW-Blob ist kein gültiges JSON."),
      { code: "DECRYPT_FAILED" });
  }
  const salt = Buffer.from(String(head.salt ?? ""), "base64url");
  const iv = Buffer.from(String(head.iv ?? ""), "base64url");
  const ct = Buffer.from(String(head.ct ?? ""), "base64url");
  if (salt.length < 16 || iv.length !== 12 || ct.length <= 16) {
    throw Object.assign(new Error("RAW-Blob ist unvollständig."),
      { code: "DECRYPT_FAILED" });
  }
  // Iterationen aus dem Blob, aber hart begrenzt (kein DoS-Blob).
  const iter = Math.min(2_000_000,
    Math.max(1, Math.floor(Number(head.iter ?? VERLAUF_ITERATIONS)) || 1));
  const key = iter === VERLAUF_ITERATIONS
    ? await keyFor(password, salt)
    : await new Promise<Buffer>((resolve, reject) => {
        pbkdf2(password, salt, iter, 32, "sha256",
          (err, k) => err ? reject(err) : resolve(k));
      });
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([
      decipher.update(ct.subarray(0, ct.length - 16)), decipher.final(),
    ]);
    return JSON.parse(plain.toString("utf8")) as T;
  } catch {
    throw Object.assign(
      new Error("RAW-Blob konnte mit dem Geräte-Passwort nicht " +
        "entschlüsselt werden (Passwort geändert?). Inhalt bleibt RAW."),
      { code: "DECRYPT_FAILED" });
  }
}

/** Eintrag verschluesseln; null wenn kein Passwort gesetzt ist. */
export async function encryptVerlaufEntry(
  payload: VerlaufPayload,
): Promise<string | null> {
  return encryptRawPayload(payload);
}

// --- Redaction vor Verschluesselung (wie bisher: Ziel Kurzform,
// Command/Output redigiert + gekuerzt, nie Secrets/Inhalte) ---

const SECRET_TARGET_RE =
  /(^|[\\/])(\.env(?:\.[^\\/]*)?|\.dev\.vars(?:\.[^\\/]*)?|\.envrc|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials?(?:\.[^\\/]*)?|secrets?(?:\.[^\\/]*)?|[^\\/]*\.(?:pem|key|p12|pfx|keystore)|(?:[^\\/]*[-_. ]|^)(?:secret|token|credential|password|passwd|api[-_]?key|private[-_]?key)(?:[-_.][^\\/]*)?)$/i;
const SECRET_DIR_RE = /(^|[\\/])\.(?:ssh|aws|gnupg|kube)(?:[\\/]|$)/i;
const cleanShort = (s: string): string =>
  s.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 60);

export function redactedPathTarget(p: unknown): string | undefined {
  if (typeof p !== "string" || !p.trim()) return undefined;
  const clean = p.trim().replace(/\\/g, "/");
  const baseOnly = clean.split("/").filter(Boolean).at(-1) ?? "";
  if (SECRET_TARGET_RE.test(clean) || SECRET_DIR_RE.test(clean) ||
      /^(?:secret|token|credential|password|passwd|api[-_]?key|private[-_]?key)(?:[-_. ]|$)/i.test(baseOnly)) {
    return "Secret-Datei";
  }
  const base = clean.split("/").filter((x) => x && x !== "." && x !== "..").at(-1);
  return base ? cleanShort(base) : undefined;
}

export function redactedTarget(
  args: Record<string, unknown>,
): string | undefined {
  if (typeof args.command === "string" && args.command.trim()) {
    const first = args.command.trim().split(/\s+/)[0] ?? "";
    const prog = first.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    return /^[A-Za-z0-9._+-]{1,40}$/.test(prog) ? prog : "Terminal";
  }
  for (const key of ["path", "source", "destination", "destinationDir", "cwd"]) {
    const t = redactedPathTarget(args[key]);
    if (t) return t;
  }
  if (Array.isArray(args.paths) && args.paths.length) {
    const t = redactedPathTarget(args.paths[0]);
    return t ? (args.paths.length > 1 ? `${t} (+${args.paths.length - 1})` : t) : undefined;
  }
  if (typeof args.query === "string" || typeof args.pattern === "string") return "Suche";
  if (typeof args.name === "string" && /^[A-Za-z0-9._-]{1,60}$/.test(args.name)) {
    return args.name;
  }
  return undefined;
}

const SECRET_KEY_RE =
  /token|secret|password|passwd|api[-_]?key|authorization|cookie|credential|private[-_]?key/i;
const CONTENT_KEY_RE =
  /^(content|contents|text|oldText|newText|old_text|new_text|data|base64|body)$/i;

export function redactedDetail(value: unknown, max = 2000): string | undefined {
  if (value === undefined || value === null) return undefined;
  let text: string;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value, (key, v) => {
        if (key === "__statusSample" || key === "_statusSample") return undefined;
        if (SECRET_KEY_RE.test(key)) return "[redigiert]";
        if (CONTENT_KEY_RE.test(key) && typeof v === "string") {
          return `[Inhalt ausgelassen, ${v.length} Zeichen]`;
        }
        return v;
      }, 2) ?? "";
    } catch { text = String(value); }
  }
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [redigiert]")
    .replace(/((?:token|secret|password|passwd|api[-_]?key|authorization|cookie)\s*[:=]\s*)\S+/gi,
      "$1[redigiert]")
    .replace(/(--(?:token|secret|password|api[-_]?key)\s+)\S+/gi, "$1[redigiert]")
    .replace(/\b(?:ghp|gho|github_pat|sk|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/g, "[redigiert]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, "[redigiert]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[redigiert]@")
    .replace(/\/(?:home|Users)\/[^\s"'/]+\//g, "~/")
    .replace(/(^|[\s"'=(/])(\.env(?:\.[\w.-]*)?|\.dev\.vars(?:\.[\w.-]*)?|\.envrc|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|[^\s"'/]*\.(?:pem|key|p12|pfx|keystore))(?=$|[\s"'):,])/gi,
      "$1Secret-Datei");
  if (!text.trim()) return undefined;
  return text.length > max ? text.slice(0, max) + "\n… [gekuerzt]" : text;
}

export function commandDetail(
  args: Record<string, unknown>,
): string | undefined {
  if (typeof args.command === "string" && args.command.trim()) {
    return redactedDetail(args.command);
  }
  const { deviceId: _d, allowedDirs: _a, grantScopes: _g,
    permissionMode: _m, _verlaufMeta: _v, ...rest } = args;
  for (const key of ["path", "source", "destination", "destinationDir", "cwd"]) {
    if (key in rest) rest[key] = redactedPathTarget(rest[key]) ?? "—";
  }
  if (Array.isArray(rest.paths)) {
    rest.paths = rest.paths.map((x) => redactedPathTarget(x) ?? "—");
  }
  if (!Object.keys(rest).length) return undefined;
  return redactedDetail(rest);
}
