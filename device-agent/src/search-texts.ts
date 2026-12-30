// Optional Linux prefilter. Only inspect regular files already selected by walkFiles.
// Keep all snippet, pagination and literal-match semantics in the JS caller.
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, open, readlink, type FileHandle } from "node:fs/promises";
import { extname } from "node:path";
import { err } from "./guard.js";
import { extractText, TEXT_EXT, type ExtractResult } from "./documents.js";

type Entry = { path: string; size: number; mtime: string };
const RG = "/usr/bin/rg";
const PROC = "/proc/self/fd/";
const CHUNK = 192;
// The process and descriptor setup costs more than JS for small batches.
let filtering = false;
function worthFiltering(text: Entry[]): boolean {
  const bytes = text.reduce((sum, f) => sum + f.size, 0);
  return text.length >= 16 && bytes >= 4 * 1024 * 1024 && bytes >= text.length * 24576;
}
const isText = (f: Entry) => TEXT_EXT.has(extname(f.path).toLowerCase());

// Shared by explicit source searches and batch reads. Default document discovery
// and OCR remain unchanged. Do not send source files through the plain rg path:
// it cannot report invalid UTF-8, embedded NULs or concurrent edits reliably.
const SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".py", ".go", ".rs", ".css"]);
export function isSearchText(path: string) {
  const ext = extname(path).toLowerCase();
  return TEXT_EXT.has(ext) || SOURCE_EXT.has(ext);
}
export async function batchText(path: string): Promise<ExtractResult> {
  if (!SOURCE_EXT.has(extname(path).toLowerCase())) return extractText(path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (process.platform === "linux" && await readlink(PROC + file.fd) !== path)
      throw err("BAD_ARGS", "source file path changed");
    if (!info.isFile()) throw err("BAD_ARGS", "not a regular file");
    if (info.size > 20_000_000) throw err("TOO_LARGE", "file too large");
    const bytes = Buffer.alloc(info.size);
    let pos = 0;
    while (pos < bytes.length) {
      const { bytesRead } = await file.read(bytes, pos, bytes.length - pos, pos);
      if (!bytesRead) break;
      pos += bytesRead;
    }
    const after = await file.stat();
    if (pos !== info.size || info.size !== after.size || info.ctimeMs !== after.ctimeMs || info.mtimeMs !== after.mtimeMs)
      throw err("BAD_ARGS", "source file changed during read");
    const raw = bytes;
    if (raw.includes(0)) throw err("BAD_ARGS", "binary content in source file");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw); }
    catch { throw err("BAD_ARGS", "source file must be UTF-8"); }
    return { text, method: "text", status: text.trim() ? "ok" : "empty", detail: null };
  } finally { await file.close(); }
}

function prefilterPattern(query: string): string | null {
  // Lowercasing U+0130 and U+212A can produce ASCII. Include these files
  // even when the installed rg uses different Unicode case folding tables.
  if (!/^[\x20-\x7e]{1,512}$/.test(query)) return null;
  return query + "\n" + (query.includes("i") ? "İ\n" : "") + (query.includes("k") ? "K\n" : "");
}

async function filter(handles: FileHandle[], pattern: string): Promise<Set<FileHandle> | null> {
  // No user path, query, inherited config or recursive directory search in argv.
  const names = handles.map((_, i) => PROC + (i + 3));
  const child = spawn(RG, ["--no-config", "--no-ignore", "--text", "--encoding", "none",
    "--no-mmap", "-j", "2", "-i", "-F", "-l", "-0", "-f", "-", "--", ...names], {
    cwd: "/", env: { LC_ALL: "C" }, timeout: 3000, killSignal: "SIGKILL",
    stdio: ["pipe", "pipe", "ignore", ...handles.map(h => h.fd)],
  });
  return new Promise(resolve => {
    let out = "", failed = false;
    const fail = () => { failed = true; };
    child.once("error", fail);
    child.stdin!.once("error", fail);
    child.stdout!.once("error", fail);
    child.stdout!.on("data", (buf: Buffer) => {
      if (out.length + buf.length > 8192) { failed = true; child.kill("SIGKILL"); }
      else out += buf.toString("utf8");
    });
    child.once("close", code => {
      if (failed || (code !== 0 && code !== 1)) return resolve(null);
      if (code === 1) return resolve(out === "" ? new Set() : null);
      if (!out.endsWith("\0")) return resolve(null);
      const found = new Set<FileHandle>();
      for (const name of out.slice(0, -1).split("\0")) {
        const i = names.indexOf(name);
        if (i < 0) return resolve(null);
        found.add(handles[i]);
      }
      resolve(found);
    });
    child.stdin!.end(pattern);
  });
}

const failure = (e: unknown): ExtractResult => ({
  text: "", method: "none", status: "error", detail: String((e as Error).message).slice(0, 200),
});

async function pin(f: Entry): Promise<FileHandle | ExtractResult> {
  let h: FileHandle | undefined;
  try {
    h = await open(f.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const [s, path] = await Promise.all([h.stat(), readlink(PROC + h.fd)]);
    if (path !== f.path || !s.isFile() || s.size > 20_000_000) throw new Error("file changed during search");
    return h;
  } catch (e) {
    await h?.close();
    return failure(e);
  }
}

async function readText(h: FileHandle): Promise<ExtractResult> {
  try {
    const text = await h.readFile("utf8");
    return { text, method: "text", status: text.trim() ? "ok" : "empty" };
  } catch (e) { return failure(e); }
}

export async function* searchTexts(files: Entry[], query: string, onMiss?: (path: string) => void):
    AsyncGenerator<[Entry, ExtractResult]> {
  const pattern = prefilterPattern(query);
  let enabled = process.platform === "linux" && !!pattern && worthFiltering(files.filter(isText));
  if (enabled) {
    try { await access(RG, constants.X_OK); await access(PROC, constants.X_OK); }
    catch { enabled = false; }
  }
  for (let base = 0; base < files.length; base += CHUNK) {
    const batch = files.slice(base, base + CHUNK);
    const opened = new Map<Entry, FileHandle>();
    const ready = new Map<Entry, ExtractResult>();
    let selected: Set<FileHandle> | null = null;
    let reserved = false;
    try {
      const textFiles = batch.filter(isText);
      const candidate = enabled && !filtering && worthFiltering(textFiles);
      if (candidate) {
        // A second read of nearly every matching file costs more than doing
        // the search directly. Reuse the small sample within this request.
        const sample = textFiles.filter(f => f.size <= 262144).slice(0, 4);
        await Promise.all(sample.map(async f => ready.set(f, await extractText(f.path))));
        const matches = sample.filter(f => ready.get(f)!.text.slice(0, 4096).toLowerCase().includes(query));
        if (matches.length >= 2) enabled = false;
      }
      if (candidate && enabled && !filtering) {
        // Limit outstanding descriptors when multiple sessions search at once.
        reserved = filtering = true;
        for (let i = 0; i < textFiles.length; i += 16) {
          await Promise.all(textFiles.slice(i, i+16).map(async f => {
            if (ready.has(f)) return;
            const h = await pin(f);
            if ("fd" in h) opened.set(f, h);
            else ready.set(f, h);
          }));
        }
        if (opened.size) {
          selected = await filter([...opened.values()], pattern!).catch(() => null);
          if (selected === null) enabled = false;
        }
      }
      // Preserve order. Bound parallel reads; never start several OCR jobs.
      for (let i = 0; i < batch.length;) {
        const f = batch[i];
        if (!isSearchText(f.path)) {
          yield [f, await extractText(f.path)];
          i++;
          continue;
        }
        const pending: Promise<[Entry, ExtractResult]>[] = [];
        let bytes = 0;
        while (i < batch.length && isSearchText(batch[i].path) && pending.length < 8) {
          const file = batch[i];
          if (pending.length && bytes + file.size > 4_000_000) break;
          i++;
          const handle = opened.get(file);
          if (handle && selected && !selected.has(handle)) {
            onMiss?.(file.path);
            continue;
          }
          bytes += file.size;
          const cached = ready.get(file);
          const result = cached ? Promise.resolve(cached) : handle ? readText(handle) : batchText(file.path).catch(failure);
          pending.push(result.then(ex => [file, ex] as [Entry, ExtractResult]));
        }
        for (const item of await Promise.all(pending)) yield item;
      }
    } finally {
      try { await Promise.all([...opened.values()].map(h => h.close())); }
      finally { if (reserved) filtering = false; }
    }
  }
}

