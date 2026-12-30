// Remote MCP configuration only. Clients handle OAuth themselves.
// Claude uses the connector in the app and never needs a local bridge.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

export type BindAppId = "claude" | "chatgpt" | "codex" | "cursor";
export const BIND_APPS: BindAppId[] = ["claude", "chatgpt", "codex", "cursor"];

export interface BindTarget {
  id: BindAppId;
  label: string;
  configPath: string;
  format: "json" | "toml";
  detected: boolean;
}

export class BindError extends Error {}

function chatgptDetected(platform: string, home: string, env: Record<string, string | undefined>, exists: (p: string) => boolean): boolean {
  if (platform === "darwin") {
    return exists("/Applications/ChatGPT.app") ||
      exists(join(home, "Library", "Application Support", "ChatGPT"));
  }
  if (platform === "win32") {
    const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    const roaming = env.APPDATA ?? join(home, "AppData", "Roaming");
    return exists(join(local, "Programs", "ChatGPT")) || exists(join(roaming, "ChatGPT"));
  }
  return exists(join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "ChatGPT"));
}

/** Alle Ziele mit Config-Pfad und Erkennungs-Stand (reine Funktion). */
export function bindTargets(
  platform: string,
  home: string,
  env: Record<string, string | undefined>,
  exists: (p: string) => boolean,
): BindTarget[] {
  const codexHome = env.CODEX_HOME || join(home, ".codex");
  const codexConfig = join(codexHome, "config.toml");
  const cursorDir = join(home, ".cursor");
  return [
    {
      id: "chatgpt", label: "ChatGPT Desktop", format: "toml",
      configPath: codexConfig,
      detected: chatgptDetected(platform, home, env, exists),
    },
    {
      id: "codex", label: "Codex", format: "toml",
      configPath: codexConfig,
      detected: exists(codexHome),
    },
    {
      id: "cursor", label: "Cursor", format: "json",
      configPath: join(cursorDir, "mcp.json"),
      detected: exists(cursorDir),
    },
  ];
}

export interface BindResult {
  status: "bound" | "already";
  backupPath?: string;
  created: boolean;
}

function backupStamp(now: Date): string {
  return now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

/** Validate the actual endpoint before printing it or writing a client config. */
export function validateBindUrl(mcpUrl: string): void {
  const invalid = new BindError("Expected a secure MCP URL without credentials, query or fragment.");
  let url: URL;
  try { url = new URL(mcpUrl); } catch { throw invalid; }
  const local = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(mcpUrl);
  if (!(/^https:\/\//i.test(mcpUrl) || local) || /[\s\\\p{Cc}\p{Cf}"?#]/u.test(mcpUrl) ||
      url.username || url.password || !url.pathname.endsWith("/mcp")) throw invalid;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const conflict = () => new BindError("Existing 0ps configuration differs. Review it in the app before continuing.");

// Insert one field without rewriting unrelated JSON values (including large
// numbers). JSON.parse validates syntax, the token scan locates the member.
function mergeJson(existing: string, mcpUrl: string): string {
  const entry = {url: mcpUrl};
  if (!existing.trim()) return JSON.stringify({mcpServers: {"0ps": entry}}, null, 2) + "\n";
  let root: unknown;
  try { root = JSON.parse(existing); } catch { throw new BindError("Invalid JSON configuration."); }
  if (!isObject(root)) throw new BindError("Expected a JSON object.");
  const servers = root.mcpServers;
  if (servers !== undefined && !isObject(servers)) throw new BindError("Invalid mcpServers configuration.");
  let depth = 0;
  let start = existing.indexOf("{");
  let found = false;
  for (const match of existing.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]]/g)) {
    const token = match[0];
    if (token === "{" || token === "[") depth++;
    else if (token === "}" || token === "]") depth--;
    else if (depth === 1 && JSON.parse(token) === "mcpServers") {
      const end = match.index! + token.length;
      const key = /^\s*:\s*/.exec(existing.slice(end));
      if (!key) continue;
      if (found) throw new BindError("Duplicate mcpServers configuration.");
      start = end + key[0].length;
      if (existing[start] !== "{") throw new BindError("Invalid mcpServers configuration.");
      found = true;
    }
  }
  if (isObject(servers) && Object.hasOwn(servers, "0ps")) {
    const old = servers["0ps"];
    if (isObject(old) && old.url === mcpUrl && !("command" in old)) return existing;
    throw conflict();
  }
  const field = found ? '"0ps": ' + JSON.stringify(entry) : '"mcpServers": ' + JSON.stringify({"0ps": entry});
  const newline = existing.includes("\r\n") ? "\r\n" : "\n";
  const rest = existing.slice(start + 1);
  return existing.slice(0, start + 1) + newline + (found ? "    " : "  ") + field +
    (rest.trimStart().startsWith("}") ? newline : ",") + rest;
}

// Append only. Preserve comments, sub-tables, custom fields, line endings and
// credentials. Decline ambiguous declarations instead of replacing a block.
export function mergeToml(existing: string, mcpUrl: string): { content: string; already: boolean } {
  validateBindUrl(mcpUrl);
  const invalid = new BindError("Cannot safely extend this TOML configuration. Add 0ps manually.");
  let current = "", declared = false, same = false, nested = false;
  for (const raw of existing.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.includes('"""') || line.includes("'''")) throw invalid;
    if (line.startsWith("[")) {
      const header = /^\[(.+?)\]\s*(?:#.*)?$/.exec(line);
      if (!header) throw invalid;
      current = header[1].replace(/["'\s]/g, "");
      if (current.startsWith("[mcp_servers")) throw invalid;
      if (current === "mcp_servers.0ps") {
        if (declared) throw invalid;
        declared = true;
      } else if (current.startsWith("mcp_servers.0ps.")) nested = true;
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0) {
      if (/^["'\]\d]/.test(line)) continue; // multiline tool arrays
      throw invalid;
    }
    const key = line.slice(0, eq).replace(/["'\s]/g, "");
    const value = line.slice(eq + 1).trim();
    if (!key || !value || value.startsWith("#")) throw invalid;
    const full = current ? current + "." + key : key;
    if (full === "mcp_servers" || full === "mcp_servers.0ps") throw conflict();
    if (full.startsWith("mcp_servers.0ps.") && !current.startsWith("mcp_servers.0ps")) throw conflict();
    if (current !== "mcp_servers.0ps") continue;
    if (key === "command") throw conflict();
    if (key === "url") {
      const literal = /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(value);
      if (same || literal?.[2] !== mcpUrl) throw conflict();
      same = true;
    }
  }
  if (same) return {content: existing, already: true};
  if (declared || nested) throw conflict();
  const nl = existing.includes("\r\n") ? "\r\n" : "\n";
  const separator = !existing ? "" : existing.endsWith("\n") ? nl : nl + nl;
  return {
    content: existing + separator + "[mcp_servers.0ps]" + nl + "url = " + JSON.stringify(mcpUrl) + nl,
    already: false,
  };
}

async function inspect(path: string) {
  try { return await lstat(path); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

async function readExisting(path: string): Promise<string | null> {
  const info = await inspect(path);
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1) throw new BindError("Expected a regular configuration file.");
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const data = await file.readFile();
    const text = data.toString("utf8");
    if (!Buffer.from(text).equals(data)) throw new BindError("Configuration must be UTF-8.");
    return text;
  } finally { await file.close(); }
}

const createPrivate = (path: string, data: string) =>
  writeFile(path, data, {flag:"wx", mode:0o600});

export async function applyBind(target: BindTarget, mcpUrl: string, now = new Date()): Promise<BindResult> {
  validateBindUrl(mcpUrl);
  const path = target.configPath;
  const parent = dirname(path);
  if (!isAbsolute(path) || !["chatgpt","codex","cursor"].includes(target.id) ||
      (target.id === "cursor" ? target.format !== "json" : target.format !== "toml"))
    throw new BindError("Unsupported configuration target.");
  if ((await inspect(parent))?.isSymbolicLink()) throw new BindError("Configuration folder is a symbolic link.");
  const old = await readExisting(path);
  const content = target.format === "toml" ? mergeToml(old ?? "", mcpUrl).content : mergeJson(old ?? "", mcpUrl);
  if (content === old) return {status:"already", created:false};

  await mkdir(parent, {recursive:true, mode:0o700});
  const temp = path + ".0ps-" + randomUUID() + ".tmp";
  let backupPath: string | undefined;
  await createPrivate(temp, content);
  try {
    if (old === null) {
      // A concurrent first run must not be overwritten.
      await link(temp, path);
    } else {
      backupPath = path + ".0ps-backup-" + backupStamp(now);
      await createPrivate(backupPath, old);
      if (await readExisting(path) !== old) throw new BindError("Configuration changed. Please retry.");
      await rename(temp, path);
    }
  } finally {
    await unlink(temp).catch(() => undefined);
  }
  return {status:"bound", backupPath, created:old === null};
}
