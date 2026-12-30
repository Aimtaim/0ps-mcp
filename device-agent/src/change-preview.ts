// Private-file preparation only. Never put data or changes in a tool response.
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, parse, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { err, guardNewPath, isSecretPath, redactSecrets, type GuardOptions } from "./guard.js";

type Args = Record<string, unknown>;
type Change = { path: string; before: string | null; mode?: number; afterSha256: string | null };
export interface PreparedChange {
  preview: string;
  changes: Change[] | null;
  verify: () => Promise<void>;
  paths: string[];
  sha256?: string;
  destinationSha256?: string;
  replacements?: number;
  data?: Buffer;
  noChange?: boolean;
}

const MAX_BACKUP = 8 * 1024 * 1024;
const MAX_PREVIEW = 64 * 1024;
const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
function conflict(): never {
  throw err("CONFLICT", "File or parent changed. Read the current version before retrying.");
}

function safe(s: string) {
  return stripVTControlCharacters(s).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");
}
function clip(s: string, n: number) {
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}
function label(path: string) {
  return isSecretPath(path) ? "[geschützter Pfad / private path]" : clip(redactSecrets(safe(path)), 220);
}
// Suppress the whole excerpt, including continuation lines, for familiar
// credential formats. Do this before truncating or selecting individual lines.
function sensitive(s: string) {
  const text = safe(s);
  return /(?:pass(?:word|wd|phrase)|passwort|secret|token|api[-_ ]?key|authorization|credential|private[-_ ]?key|access[-_ ]?key|cookie|bearer|ssh-(?:rsa|ed25519)|(?:postgres|mysql|mongodb|https?):\/\/[^/\s]+:[^/\s]+@|(?:gh[pousr]_|github_pat_|sk[-_]|npm_|AKIA|xox[baprs]-)[\w-]{8,}|eyJ[\w-]{8,}\.[\w-]+\.)/i.test(text)
    || redactSecrets(text) !== text;
}

export function previewBytes(path: string, before: Buffer | null, after: Buffer | null): string {
  const bytes = (b: Buffer | null) => b === null ? "∅" : b.length + " B";
  const header = label(path) + " · " + bytes(before) + " → " + bytes(after);
  if (isSecretPath(path)) return header + " · Inhalt verborgen / Hidden";
  if (after && before?.equals(after)) return header + " · Unverändert / Unchanged";
  const buffers = [before, after].filter((b): b is Buffer => b !== null);
  if (buffers.some(b => b.length > MAX_PREVIEW)) return header + " · Nur Grösse / Size only";
  if (buffers.some(b => !isUtf8(b) || b.includes(0))) return header + " · Binär / Binary";
  const oldText = before?.toString("utf8") ?? "", newText = after?.toString("utf8") ?? "";
  if (sensitive(oldText) || sensitive(newText)) return header + " · Vertraulicher Inhalt / Sensitive content";
  const lines = (text: string) => text ? text.split("\n") : [];
  const a = lines(oldText), b = lines(newText);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const out = [header, "@@ -" + (start + 1) + "," + (endA - start) + " +" + (start + 1) + "," + (endB - start) + " @@"];
  function add(rows: string[], end: number, sign: string) {
    for (let i = start; i < end; i++) {
      if (i === start + 4 && end - i > 2) {
        out.push("  … (" + (end - i - 2) + " Zeilen / lines)");
        i = end - 2;
      }
      out.push(sign + " " + clip(safe(rows[i]).replace(/ +$/, spaces => "·".repeat(spaces.length)), 136));
    }
  }
  add(a, endA, "-");
  add(b, endB, "+");
  return out.join("\n");
}

interface Entry {
  path: string;
  parent: BigIntStats;
  stat: BigIntStats | null;
  data?: Buffer;
  sha?: string;
}
async function inspect(path: string): Promise<BigIntStats | null> {
  try { return await lstat(path, { bigint: true }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}
function sameIdentity(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid;
}
function sameFile(a: BigIntStats | null, b: BigIntStats | null) {
  return !a || !b ? a === b : sameIdentity(a, b) && a.size === b.size && a.nlink === b.nlink
    && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
}
async function entry(value: unknown, dirs: string[], opts: GuardOptions): Promise<Entry> {
  if (typeof value !== "string" || !value || value.includes("\0")) throw err("BAD_ARGS", "Path required");
  const path = resolve(value);
  if (path === parse(path).root || path === homedir()) throw err("FORBIDDEN", "Cannot change home or root");
  const canonical = await guardNewPath(dirs, path, opts);
  if (canonical !== path) throw err("FORBIDDEN", "Symlink in parent path");
  const parent = await lstat(dirname(path), { bigint: true });
  if (!parent.isDirectory()) throw err("FORBIDDEN", "Invalid parent directory");
  const stat = await inspect(path);
  if (stat && !stat.isDirectory() && !(stat.isFile() && stat.nlink === 1n))
    throw err("FORBIDDEN", "Expected a regular file without links");
  if (stat?.isDirectory()) {
    for (const dir of dirs) {
      if (await realpath(resolve(dir)).catch(() => null) === path) throw err("FORBIDDEN", "Cannot change an allowed root");
    }
  }
  return { path, parent, stat };
}

// Never follow a replacement symlink or block on a substituted FIFO. Use a
// bounded buffer even for explicit version checks on very large files.
async function readVersion(e: Entry, keep: boolean) {
  const file = await open(e.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || !sameFile(info, e.stat)) conflict();
    const size = Number(info.size);
    const data = Buffer.alloc(keep ? size : 64 * 1024);
    const hash = createHash("sha256");
    let offset = 0;
    while (offset < size) {
      const pos = keep ? offset : 0;
      const { bytesRead } = await file.read(data, pos, Math.min(size - offset, data.length), offset);
      if (!bytesRead) conflict();
      hash.update(data.subarray(pos, pos + bytesRead));
      offset += bytesRead;
    }
    if (!sameFile(info, await file.stat({ bigint: true }))) conflict();
    if (keep) e.data = data;
    return hash.digest("hex");
  } finally { await file.close(); }
}
async function load(e: Entry, expected: unknown, keep: boolean) {
  if (expected !== undefined && (typeof expected !== "string" || !/^[0-9a-f]{64}$/i.test(expected) || !e.stat?.isFile()))
    conflict();
  if (e.stat?.isFile() && (keep || expected !== undefined)) {
    e.sha = await readVersion(e, keep);
    if (typeof expected === "string" && e.sha !== expected.toLowerCase()) conflict();
  }
}

async function verifyEntry(e: Entry, dirs: string[], opts: GuardOptions) {
  try {
    if (await guardNewPath(dirs, e.path, opts) !== e.path) conflict();
    if (!sameIdentity(e.parent, await lstat(dirname(e.path), { bigint: true }))) conflict();
    if (!sameFile(e.stat, await inspect(e.path))) conflict();
    if (e.sha && await readVersion(e, false) !== e.sha) conflict();
  } catch { conflict(); }
}

// Restoration uses the same no-follow reads and version checks as a forward
// edit. Unlike a new operation, it may never fall back to a metadata-only file.
export async function snapshotForRestore(path: string, dirs: string[]) {
  const current = await entry(path, dirs, {});
  if (current.stat && (!current.stat.isFile() || current.stat.size > BigInt(MAX_BACKUP))) conflict();
  await load(current, undefined, true);
  return {
    data: current.data ?? null, sha256: current.sha ?? null,
    mode: current.stat ? Number(current.stat.mode & 0o777n) : undefined,
    verify: () => verifyEntry(current, dirs, {}),
  };
}

export function writeBytes(args: Args) {
  const encoding = String(args.encoding ?? "utf8").toLowerCase();
  let content = String(args.content ?? "");
  if (encoding === "base64") {
    content = content.replace(/\s+/g, "");
    if (content.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(content))
      throw err("BAD_ARGS", "invalid base64 content");
  } else if (encoding !== "utf8" && encoding !== "text") throw err("BAD_ARGS", "encoding must be utf8 or base64");
  const data = Buffer.from(content, encoding === "base64" ? "base64" : "utf8");
  if (data.length > 1_000_000) throw err("TOO_LARGE", "content max 1 MB decoded");
  return data;
}

function editBytes(data: Buffer, args: Args) {
  const oldText = String(args.oldText ?? ""), newText = String(args.newText ?? "");
  if (!oldText) throw err("BAD_ARGS", "oldText required");
  if (!isUtf8(data) || data.includes(0)) throw err("BAD_ARGS", "Expected UTF-8 text");
  const text = data.toString("utf8");
  if (text.length > 5_000_000) throw err("TOO_LARGE", "file too large to edit");
  let count = 0;
  for (let i = text.indexOf(oldText); i >= 0; i = text.indexOf(oldText, i + oldText.length)) count++;
  if (!count) throw err("NOT_FOUND", "oldText not found");
  if (count > 1 && args.replaceAll !== true)
    throw err("BAD_ARGS", "oldText occurs " + count + " times. Pass replaceAll:true");
  if (data.length + count * (Buffer.byteLength(newText) - Buffer.byteLength(oldText)) > 32 * 1024 * 1024)
    throw err("TOO_LARGE", "Edit result too large");
  // Literal replacements: $&, $1, $$ and related sequences are user text.
  return { data: Buffer.from(text.replaceAll(oldText, () => newText)), replacements: count };
}

function backup(e: Entry, afterSha256: string | null): Change {
  if (!e.stat) return { path: e.path, before: null, afterSha256 };
  if (!e.data) conflict();
  return { path: e.path, before: e.data.toString("base64"), mode: Number(e.stat.mode & 0o777n), afterSha256 };
}

export async function prepareChange(tool: string, args: Args, dirs: string[], opts: GuardOptions): Promise<PreparedChange> {
  const copy = tool === "copy_file", move = tool === "move_file", remove = tool === "delete_file";
  const edit = tool === "edit_file", write = tool === "write_file";
  if (!(copy || move || remove || edit || write)) throw err("BAD_ARGS", "Unsupported change");
  if (remove && args.confirm !== true) throw err("BAD_ARGS", "delete_file requires confirm:true");
  const src = await entry(copy || move ? args.source : args.path, dirs, opts);
  const dest = copy || move ? await entry(args.destination, dirs, opts) : src;
  const entries = dest === src ? [src] : [src, dest];
  if (copy || move) {
    if (dest.path === src.path || dest.path.startsWith(src.path + sep))
      throw err("BAD_ARGS", "destination identical to or inside source");
    if (dest.stat?.isDirectory() || (src.stat?.isDirectory() && dest.stat))
      throw err("BAD_ARGS", "Cannot replace a directory or change target type");
  }
  if (src.stat?.isDirectory() && !move && !remove) throw err("BAD_ARGS", "Expected file");
  if (!src.stat && !write) {
    if (args.expectedSha256 !== undefined) conflict();
    throw err("NOT_FOUND", "File not found");
  }
  if (edit && src.stat.size > 15_000_000n) throw err("TOO_LARGE", "file too large to edit");
  const secret = entries.some(e => isSecretPath(e.path));
  const oversized = entries.some(e => e.stat && e.stat.size > BigInt(MAX_BACKUP));
  const save = !secret && !oversized && !src.stat?.isDirectory();
  const append = write && args.append === true;
  await load(src, args.expectedSha256, save || edit || (write && !oversized));
  if (dest !== src) await load(dest, args.expectedDestinationSha256, save);
  if (dest.stat && (copy || move || (write && !append)) && args.overwrite !== true)
    throw err("ALREADY_EXISTS", "Destination exists. Pass overwrite:true or append:true for writes");

  let data: Buffer | undefined;
  let replacements: number | undefined, appendedBytes = 0;
  let noChange = false;
  if (write) {
    const payload = writeBytes(args);
    appendedBytes = payload.length;
    // For oversized existing files the commit path appends only the supplied
    // payload. Never allocate the entire file to preview a small addition.
    data = append && src.stat ? src.data && Buffer.concat([src.data, payload]) : payload;
    noChange = !!src.stat && (append ? !payload.length : !!src.data?.equals(data));
  } else if (edit) {
    ({ data, replacements } = editBytes(src.data, args));
    noChange = data.equals(src.data);
  } else if (copy) {
    data = src.data;
    noChange = !!dest.sha && dest.sha === src.sha;
  }

  const action = copy ? "Kopieren / Copy" : move ? "Verschieben / Move" : remove ? "Papierkorb / Trash"
    : edit ? "Ändern / Edit" : append ? "Anhängen / Append" : "Schreiben / Write";
  const lines = [action + (copy || move ? " · " + label(src.path) + " →" : "")];
  const after = remove ? null : (copy || move ? src.data : data);
  const canRestore = save && (!after || after.length <= MAX_BACKUP);
  let changes: Change[] | null = null;
  if (canRestore) {
    lines.push(previewBytes(dest.path, dest.data ?? null, after));
    const destChange = backup(dest, after === null ? null : digest(after));
    changes = move ? [backup(src, null), destChange] : [destChange];
  } else {
    const size = (e: Entry) => e.stat ? e.stat.isDirectory() ? "Ordner / Directory" : e.stat.size + " B" : "∅";
    const next = remove ? "∅" : after ? after.length + " B" : append
      ? (src.stat.size + BigInt(appendedBytes)) + " B" : size(src);
    lines.push(label(dest.path) + " · " + size(dest) + " → " + next,
      "Nur Metadaten, keine Sicherung / Metadata only, no backup");
  }
  return { preview: lines.join("\n"), changes, data, noChange,
    paths: entries.map(e => e.path), sha256: src.sha, destinationSha256: dest !== src ? dest.sha : undefined,
    replacements,
    async verify() { for (const e of entries) await verifyEntry(e, dirs, opts); } };
}
