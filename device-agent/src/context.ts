// Focus is an explicit projection. Ordinary searches and reads keep their wire format.
import { createHash } from "node:crypto";
import { err } from "./guard.js";

export function parseFocus(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > 8 ||
      value.some(s => typeof s !== "string" || !s.trim() || s.length > 64 || /[\r\n\0]/.test(s))) {
    throw err("BAD_ARGS", "focus requires 1-8 single-line terms of 1-64 characters");
  }
  return [...new Set(value.map(s => s.trim()))];
}

// Return a small window around the first occurrence of each literal. Merge overlapping
// windows on the same line. Missing markers stay explicit even when the file is long.
export function focusText(text: string, terms: string[], query = "", limit = 1024, lines?: number[], firstLine = 1) {
  const anchors = [...new Set([query, ...terms].filter(Boolean).map(s => s.toLowerCase()))];
  const budget = Math.min(1024, Math.max(0, Math.floor(limit)));
  const lower = text.toLowerCase();
  const locations = new Map(anchors.map(s => [s, lower.indexOf(s)] as const));
  const missing = terms.filter(s => locations.get(s.toLowerCase())! < 0);
  const count = [...locations.values()].filter(at => at >= 0).length;
  const width = Math.max(0, Math.floor((budget + 1) / Math.max(1, count)) - 1);
  const windows: [number, number][] = [];
  let truncated = false;
  for (const needle of anchors) {
    let at = locations.get(needle)!;
    if (at < 0) continue;
    if (lower.length !== text.length) {
      // U+0130 expands during lowercasing. Convert a folded index back to UTF-16.
      let source = 0, folded = 0;
      for (const ch of text) {
        const n = ch.toLowerCase().length;
        if (folded + n > at) break;
        folded += n;
        source += ch.length;
      }
      at = source;
    }
    const start = at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
    const nl = text.indexOf("\n", at);
    const end = nl === -1 ? text.length : nl;
    let left = Math.max(start, Math.min(at - Math.min(24, Math.max(0, width - needle.length)), end - width));
    let right = Math.min(end, left + width);
    if (left > start && /[\uDC00-\uDFFF]/.test(text[left])) left++;
    if (right < end && /[\uD800-\uDBFF]/.test(text[right-1])) right--;
    if (left > start || right < end) truncated = true;
    if (right > left) windows.push([left, right]);
  }
  const merged: [number, number][] = [];
  for (const w of windows.sort((a,b) => a[0] - b[0])) {
    const prev = merged.at(-1);
    if (prev && w[0] <= prev[1]) prev[1] = Math.max(prev[1], w[1]);
    else merged.push(w);
  }
  // One physical source line per window. Preserve duplicate line numbers for
  // disjoint windows of a long line. Avoid allocating a line array for large files.
  if (lines) {
    let n = firstLine, newline = text.indexOf("\n");
    for (const [from] of merged) {
      while (newline !== -1 && newline < from) {
        n++;
        newline = text.indexOf("\n", newline + 1);
      }
      lines.push(n);
    }
  }
  const snippet = merged.map(([a,b]) => text.slice(a,b).replace(/\r$/, "")).join("\n");
  return { snippet, missing, truncated };
}

// Only remember confirmed non-matches. No paths, contents, credentials, answers
// or original search strings are stored. File lists and positive hits stay live.
export class SearchMissCache {
  private readonly entries = new Map<string, number>();
  private closed = false;
  constructor(private readonly capacity = 4096, private readonly ttlMs = 30_000) {}
  get size() { return this.entries.size; }
  close() { this.closed = true; this.entries.clear(); }
  has(key: string, now = Date.now()) {
    const expiry = this.entries.get(key);
    if (expiry === undefined) return false;
    if (expiry > now) return true;
    this.entries.delete(key);
    return false;
  }
  remember(key: string, now = Date.now()) {
    if (this.closed || this.capacity < 1) return;
    this.entries.delete(key);
    if (this.entries.size >= this.capacity) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(key, now + this.ttlMs);
  }
}

export const fingerprint = (parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
