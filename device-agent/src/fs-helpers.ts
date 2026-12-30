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

export interface WalkOpts { versions?: Map<string, string>; parallelStats?: boolean; extensions?: string[]; modifiedAfter?: number; modifiedBefore?: number; maxFiles?: number; includeSecrets?: boolean }
export async function walkFiles(root: string, opts: WalkOpts = {}): Promise<{ files: { path: string; size: number; mtime: string }[]; hiddenSecrets: number }> {
  const out: { path: string; size: number; mtime: string }[] = [];
  let hiddenSecrets = 0;
  const max = opts.maxFiles ?? 2000;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (out.length >= max || depth > 10) return;
    // Keep traversal, filtering and limits in their original order. A directory
    // boundary or the remaining quota always drains the previous group first.
    const pending: Promise<(typeof out)[number] | null>[] = [];
    const drain = async () => {
      for (const file of await Promise.all(pending)) if (file) out.push(file);
      pending.length = 0;
    };
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (out.length >= max) return;
      const full = join(dir, e.name);
      if (isPrivateStorage(full)) { hiddenSecrets++; continue; }
      if (e.isSymbolicLink()) continue; // Symlinks nie verfolgen
      if (e.isDirectory()) {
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
  return { files: out, hiddenSecrets };
}

export const parseDate = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isNaN(t) ? undefined : t; };
export const extList = (v: unknown) => Array.isArray(v) ? v.map(x => String(x).toLowerCase().replace(/^\.?/, ".")) : undefined;
