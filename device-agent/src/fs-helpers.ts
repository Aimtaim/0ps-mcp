// Datei-Helfer des Device-Agents: Begrenzen, Hashen, Verzeichnis-Walk.
// Aus tools.ts herausgeloest, Verhalten unveraendert.
import { createHash } from "node:crypto";
import { lstat, readdir, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { extname, join, relative } from "node:path";
import { isPrivateStorage, isSecretPath } from "./guard.js";

export const clamp = (v: unknown, def: number, max: number) => Math.min(max, Math.max(0, Number(v ?? def) || def));

export async function sha256File(p: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(p)) hash.update(chunk);
  return hash.digest("hex");
}

// Dependency, version-control and cache folders. They hold no documents of
// the user, and a single one can use up the file limit before any real
// content is reached. A walk that starts inside such a folder skips nothing.
export const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  "node_modules", "bower_components", ".git", ".hg", ".svn", ".venv", "__pycache__",
  ".cache", ".next", ".nuxt", ".turbo", ".wrangler", ".gradle", ".tox", ".mypy_cache",
  ".pytest_cache", ".pnpm-store", ".terraform", ".dart_tool",
]);
const skippedFolder = (name: string) => SKIPPED_FOLDERS.has(name.toLowerCase());
export const MAX_WALK_DEPTH = 10;

export interface WalkOpts { versions?: Map<string, string>; parallelStats?: boolean; extensions?: string[]; modifiedAfter?: number; modifiedBefore?: number; maxFiles?: number; includeSecrets?: boolean }
export interface WalkResult {
  files: { path: string; size: number; mtime: string }[];
  hiddenSecrets: number;
  /** Set when the walk stopped before it had seen everything below the root. */
  limit?: "files" | "depth";
  maxFiles: number;
  /** Names of skipped dependency, version-control and cache folders, with their count. */
  skippedFolders: Map<string, number>;
}
export async function walkFiles(root: string, opts: WalkOpts = {}): Promise<WalkResult> {
  const out: { path: string; size: number; mtime: string }[] = [];
  let hiddenSecrets = 0;
  let limit: WalkResult["limit"];
  const skippedFolders = new Map<string, number>();
  const skip = !root.split(/[\\/]/).some(skippedFolder);
  const max = opts.maxFiles ?? 2000;
  const walk = async (dir: string, depth: number): Promise<void> => {
    // The file limit takes precedence: it says more than a deep folder.
    if (out.length >= max) { limit = "files"; return; }
    if (depth > MAX_WALK_DEPTH) { limit ??= "depth"; return; }
    // Keep traversal, filtering and limits in their original order. A directory
    // boundary or the remaining quota always drains the previous group first.
    const pending: Promise<(typeof out)[number] | null>[] = [];
    const drain = async () => {
      for (const file of await Promise.all(pending)) if (file) out.push(file);
      pending.length = 0;
    };
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (out.length >= max) { limit = "files"; return; }
      const full = join(dir, e.name);
      if (isPrivateStorage(full)) { hiddenSecrets++; continue; }
      if (e.isSymbolicLink()) continue; // Symlinks nie verfolgen
      if (e.isDirectory()) {
        if (skip && skippedFolder(e.name)) {
          skippedFolders.set(e.name, (skippedFolders.get(e.name) ?? 0) + 1);
          continue;
        }
        if (pending.length) await drain();
        await walk(full, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      if (!opts.includeSecrets && isSecretPath(full)) { hiddenSecrets++; continue; }
      if (opts.extensions?.length && !opts.extensions.includes(extname(e.name).toLowerCase())) continue;
      // Versioned search needs nanosecond file identities. Never put
      // these internal fields in file records returned by the public API.
      const result = (opts.versions ? lstat(full, { bigint: true }).then(s => {
        if (!s.isFile()) return null;
        // Numeric Stats exposes the rounded millisecond timestamp. BigIntStats
        // truncates it, which otherwise changes public search hits by 1 ms.
        const mtimeMs = Number(s.mtimeNs / 1_000_000_000n) * 1000 +
          Number(s.mtimeNs % 1_000_000_000n) / 1e6;
        if (opts.modifiedAfter && mtimeMs < opts.modifiedAfter) return null;
        if (opts.modifiedBefore && mtimeMs > opts.modifiedBefore) return null;
        if (s.ino && s.ctimeNs && s.mtimeNs) {
          opts.versions!.set(full, [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":"));
        }
        return { path: full, size: Number(s.size), mtime: new Date(Math.round(mtimeMs)).toISOString() };
      }, () => null) : stat(full).then(s => {
        if (opts.modifiedAfter && s.mtimeMs < opts.modifiedAfter) return null;
        if (opts.modifiedBefore && s.mtimeMs > opts.modifiedBefore) return null;
        return { path: full, size: s.size, mtime: s.mtime.toISOString() };
      }, () => null));
      if (!opts.parallelStats) {
        const file = await result;
        if (file) out.push(file);
        continue;
      }
      pending.push(result);
      if (pending.length >= 16 || out.length + pending.length >= max) await drain();
    }
    if (pending.length) await drain();
  };
  await walk(root, 0);
  return { files: out, hiddenSecrets, limit, maxFiles: max, skippedFolders };
}

/** Result fields that tell the caller what a search did not look at. Empty
 * for a complete walk, so existing results keep their exact shape. */
export function walkNotes(walk: Pick<WalkResult, "limit" | "maxFiles" | "skippedFolders">) {
  const notes: string[] = [];
  if (walk.limit === "files") notes.push(`Stopped after ${walk.maxFiles} files, so later files were not looked at. Narrow path or extensions.`);
  if (walk.limit === "depth") notes.push(`Folders more than ${MAX_WALK_DEPTH} levels below path were not looked at. Start from a deeper path.`);
  const skipped = [...walk.skippedFolders].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  if (skipped.length) notes.push("Skipped " + skipped.slice(0, 6).map(([name, count]) => count > 1 ? `${name} (${count})` : name).join(", ") +
    (skipped.length > 6 ? ", ..." : "") + ". To look inside such a folder, pass it as path.");
  return {
    ...(walk.limit ? { scanLimitReached: true as const } : {}),
    ...(skipped.length ? { skippedFolders: skipped.reduce((sum, [, count]) => sum + count, 0) } : {}),
    ...(notes.length ? { scanNote: notes.join(" ") } : {}),
  };
}

export const parseDate = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isNaN(t) ? undefined : t; };
export const extList = (v: unknown) => Array.isArray(v) ? v.map(x => String(x).toLowerCase().replace(/^\.?/, ".")) : undefined;
