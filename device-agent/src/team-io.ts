// Private gateway RPC. Not registered as an MCP tool or a plan step.
// Never delegate to runTool: team operations may not inherit system grants.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { isSecretPath } from "./guard.js";
import { permissionDecision, type PermissionMode, type PermissionRules } from "./permissions.js";
import { withChangeLock } from "./change-lock.js";

type Args = Record<string, unknown>;
export interface TeamContext {
  teamFolder?: string;
  allowedDirs: string[];
  scopes?: string[];
  mode: () => PermissionMode;
  rules: PermissionRules;
  connected: () => boolean;
  confirm: (op: string, detail: Args, reason: string) => Promise<boolean>;
}

const READ = new Set(["list_directory", "get_file_info", "read_file"]);
const WRITE = new Set(["write_file", "edit_file", "create_directory"]);
const MAX_BYTES = 1_000_000;
const unsafeText = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
class TeamError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
function deny(): never { throw new TeamError("FORBIDDEN", "Team access denied"); }
function invalid(): never { throw new TeamError("BAD_ARGS", "Invalid team file request"); }
function conflict(): never { throw new TeamError("CONFLICT", "File changed. Read it again before editing."); }
function sizeLimit(): never { throw new TeamError("TOO_LARGE", "Team files must be at most 1 MB"); }

function safeName(name: string): boolean {
  // Use one portable spelling, including on case-insensitive filesystems.
  return !!name && name.length <= 255 && name.trim() === name && !name.startsWith(".") &&
    !name.endsWith(".") && !unsafeText.test(name) && !/[\\/:*?"<>|]/.test(name) &&
    !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name) &&
    !/~\d/.test(name) && !isSecretPath(name) &&
    !/(?:^|[-_.])(?:secrets?|credentials?|passwd|passwords?|tokens?|id_rsa|id_ed25519)(?:[-_.]|$)|\.(?:key|p12|pfx|pem|p8|jks|kdbx)$/i.test(name);
}

export async function validTeamFolder(folder: string): Promise<boolean> {
  try {
    if (!folder || !isAbsolute(folder) || resolve(folder) !== folder || isSecretPath(folder)) return false;
    const root = parse(folder).root;
    const toHome = relative(folder, homedir());
    if (root === folder || !toHome || (!isAbsolute(toHome) && toHome !== ".." && !toHome.startsWith(".." + sep))) return false;
    const parts = folder.slice(root.length).split(sep);
    if (!parts.every(safeName) || await realpath(folder) !== folder) return false;
    return (await lstat(folder)).isDirectory();
  } catch { return false; }
}

function checkPath(path: unknown, op: string): string[] {
  if (path === "." && (op === "list_directory" || op === "get_file_info")) return [];
  if (typeof path !== "string" || !path || path.length > 280) invalid();
  const parts = path.split("/");
  if (parts.length > 32 || !parts.every(safeName) || isSecretPath(path)) deny();
  return parts;
}

// The preview uses exactly the same portable path rules as a team listing.
export function teamPathAllowed(path: string): boolean {
  try { checkPath(path, "list_directory"); return true; }
  catch { return false; }
}

// One write lane for all team mutations, plus the host's existing per-path lane.
export function teamWriteKeys(args: Args): string[] {
  if (typeof args.op !== "string" || !WRITE.has(args.op)) return [];
  const keys = ["team:mutation"];
  const path = (args.input as Args)?.path;
  if (typeof args.root === "string" && typeof path === "string") keys.push(resolve(args.root, path));
  return keys;
}

// Validate the full directory chain. On Linux pin the parent so swapping
// a directory for a symlink cannot redirect a pending file operation.
async function inParent<T>(root: string, parts: string[], run: (path: string) => Promise<T>): Promise<T> {
  const path = join(root, ...parts);
  const parent = parts.length ? dirname(path) : root;
  const info = await lstat(parent);
  if (!info.isDirectory() || await realpath(parent) !== parent || isSecretPath(path)) deny();
  if (process.platform !== "linux") return run(path);
  const dir = await open(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const fixed = "/proc/self/fd/" + dir.fd;
    const pinned = await dir.stat();
    if (pinned.dev !== info.dev || pinned.ino !== info.ino || await realpath(fixed) !== parent) deny();
    return await run(parts.length ? join(fixed, parts.at(-1)!) : fixed + "/.");
  } finally { await dir.close(); }
}

async function fileInfo(path: string) {
  const st = await lstat(path);
  if (!st.isDirectory() && !(st.isFile() && st.nlink === 1)) deny();
  return { type: st.isDirectory() ? "dir" : "file", size: st.size, mtime: st.mtime.toISOString() };
}

async function readRegular(path: string): Promise<Buffer> {
  const st = await lstat(path);
  if (!st.isFile() || st.nlink !== 1) deny();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const pinned = await file.stat();
    if (!pinned.isFile() || pinned.nlink !== 1 || pinned.ino !== st.ino || pinned.dev !== st.dev) deny();
    if (pinned.size > MAX_BYTES) sizeLimit();
    const data = Buffer.alloc(pinned.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== pinned.size) conflict();
    return data.subarray(0, offset);
  } finally { await file.close(); }
}

function decode(data: Buffer): string {
  if (data.includes(0)) invalid();
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data); }
  catch { throw new TeamError("BAD_ARGS", "Only UTF-8 text files are supported"); }
}

function page(input: Args, count: number) {
  const offset = input.offset ?? 0, limit = input.limit ?? 100;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(limit) ||
      typeof offset !== "number" || typeof limit !== "number" || offset < 0 || limit < 1) invalid();
  return { offset: Math.min(offset, count), limit: Math.min(limit, 500) };
}

function edit(before: string, input: Args): Buffer {
  const { oldText, newText } = input;
  if (!oldText || typeof oldText !== "string" || typeof newText !== "string" || newText.includes("\0")) invalid();
  const start = before.indexOf(oldText);
  if (start < 0) throw new TeamError("NOT_FOUND", "Text not found");
  let count = 1;
  for (let i = start + oldText.length; (i = before.indexOf(oldText, i)) >= 0; i += oldText.length) {
    if (input.replaceAll !== true) throw new TeamError("BAD_ARGS", "Multiple matches. Use replaceAll or specify more context.");
    count++;
  }
  if (before.length + count * (newText.length - oldText.length) > MAX_BYTES) sizeLimit();
  return Buffer.from(before.replaceAll(oldText, () => newText));
}

// Only the private team channel can provide this flag. Never widen the
// generic write, support, edit or append paths to binary content.
function importBytes(op:string,input:Args):Buffer {
  if(op!=="write_file"||input.encoding!=="base64"||typeof input.content!=="string"||
     !input.content||typeof input.path!=="string"||!/[.](png|jpg|jpeg|gif|webp|pdf|mp3|wav|webm|mp4)$/i.test(input.path)||
     Object.keys(input).some(k=>!["path","content","encoding"].includes(k)))invalid();
  if(input.content.length>4*Math.ceil(MAX_BYTES/3))sizeLimit();
  const bytes=Buffer.from(input.content,"base64");
  if(!bytes.length||bytes.toString("base64")!==input.content)invalid();
  if(bytes.length>MAX_BYTES)sizeLimit();
  return bytes;
}

async function changeFile(path: string, op: string, input: Args, check: () => void, imported?:Buffer) {
  const { expectedSha256, overwrite, encoding } = input;
  const append = input.append === true;
  if ((input.append != null && typeof input.append !== "boolean") ||
      (append && (op !== "write_file" || overwrite === true)) ||
      (!imported && encoding != null && encoding !== "utf8")) invalid();
  const existing = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) deny();
  if (op === "write_file" && existing && !append && overwrite !== true)
    throw new TeamError("ALREADY_EXISTS", "Read the file, then use overwrite and expectedSha256");
  if (existing && (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/.test(expectedSha256))) conflict();
  if (!existing && (op === "edit_file" || expectedSha256 !== undefined || overwrite === true)) conflict();
  const current = async () => {
    const data = await readRegular(path);
    if (digest(data) !== expectedSha256) conflict();
    return decode(data);
  };
  const before = existing ? await current() : "";
  if (op === "write_file" && (typeof input.content !== "string" || input.content.includes("\0"))) invalid();
  const next = imported ?? (op === "write_file"
    ? append ? Buffer.concat([Buffer.from(before), Buffer.from(input.content as string)])
      : Buffer.from(input.content as string)
    : edit(before, input));
  if (next.length > MAX_BYTES) sizeLimit();

  // Keep partial files out of the shared namespace. link() publishes a
  // new file atomically, failing if another process already created it.
  const tmp = join(dirname(path), ".team-" + randomUUID());
  check();
  const handle = await open(tmp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(next);
      if (existing) await handle.chmod(existing.mode & 0o777);
    } finally { await handle.close(); }
    // Share the final commit queue with the owner's changes and restores, so
    // a hash checked here or there stays true until its file is published.
    await withChangeLock(async () => {
      if (existing) await current();
      check();
      if (existing) await rename(tmp, path);
      else await link(tmp, path);
    });
  } finally { await unlink(tmp).catch(() => undefined); }
  return { path: input.path, bytes: next.length, sha256: digest(next),
    overwritten: !!existing && !append, appended: append };
}

async function dispatch(args: Args, ctx: TeamContext) {
  const { actor, op, root, role, expiresAt } = args;
  if (typeof op !== "string" || !(READ.has(op) || WRITE.has(op))) deny();
  const writes = WRITE.has(op);
  if (role !== "developer" && (role !== "reader" || writes)) deny();
  if (typeof actor !== "string" || !/^[^\s@]+@[^\s@]+$/.test(actor) || actor.length > 254 || unsafeText.test(actor)) deny();
  if (typeof root !== "string" || typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt)) deny();
  if (!args.input || typeof args.input !== "object" || Array.isArray(args.input)) invalid();
  const input = args.input as Args;
  const parts = checkPath(input.path, op);
  const imported=args.chatImport===true?importBytes(op,input):undefined;
  const check = () => {
    if (expiresAt <= Date.now() || expiresAt > Date.now() + 60_000 || !ctx.connected()) deny();
    if (ctx.teamFolder !== root || !ctx.allowedDirs.includes(root) || !ctx.scopes?.includes("read") ||
        (writes && !ctx.scopes.includes("write"))) deny();
    const decision = permissionDecision(ctx.mode(), ctx.rules, op);
    if (decision.action === "deny" || (writes && permissionDecision(ctx.mode(), ctx.rules, "read_file").action === "deny"))
      throw new TeamError("PERMISSION_DENIED", "Local permission denied");
    return decision;
  };
  const decision = check();
  if (!(await validTeamFolder(root))) deny();
  const ask = writes || decision.action === "ask";
  if (ask) {
    check();
    const detail = { path: input.path, overwrite: input.overwrite === true };
    if (!(await ctx.confirm(op, detail, (imported?"Team · Chat · "+imported.length+" B · ":"Team · ") + actor)))
      throw new TeamError("PERMISSION_REQUIRED", "Local confirmation required");
  }
  // A local prompt can outlive the grant or the socket.
  const fresh = () => { if (check().action === "ask" && !ask) deny(); };
  fresh();
  if (ask && !(await validTeamFolder(root))) deny();
  const list = op === "list_directory";
  const result = await inParent(list ? join(root, ...parts) : root, list ? [] : parts, async path => {
    fresh();
    if (op === "create_directory") {
      await mkdir(path, { mode: 0o700 });
      return { path: input.path, created: true };
    }
    if (writes) return changeFile(path, op, input, fresh, imported);
    if (op === "get_file_info") return { path: input.path, ...await fileInfo(path) };
    if (list) {
      const names = (await readdir(path, { withFileTypes: true }))
        .filter(item => (item.isFile() || item.isDirectory()) && safeName(item.name))
        .map(item => item.name).sort();
      const { offset, limit } = page(input, names.length);
      const entries = [];
      for (const name of names.slice(offset, offset + limit)) {
        const info = await fileInfo(join(path, name)).catch(() => null);
        if (info) entries.push({ name, ...info });
      }
      return { path: input.path, total: names.length, offset, entries };
    }
    if (input.encoding != null && input.encoding !== "utf8") invalid();
    const data = await readRegular(path);
    const lines = decode(data).split("\n");
    const { offset, limit } = page(input, lines.length);
    return { path: input.path, bytes: data.length, totalLines: lines.length, offset,
      lines: lines.slice(offset, offset + limit), sha256: digest(data) };
  });
  if (!writes) fresh();
  return result;
}

export async function runTeamFile(args: Args, ctx: TeamContext) {
  try { return await dispatch(args, ctx); }
  catch (e) {
    // Native filesystem errors may contain the absolute path or host name.
    if (e instanceof TeamError) throw e;
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") throw new TeamError("NOT_FOUND", "Team path not found");
    if (code === "EEXIST") throw new TeamError("ALREADY_EXISTS", "Team path already exists");
    throw new TeamError("FORBIDDEN", "Team file unavailable");
  }
}
