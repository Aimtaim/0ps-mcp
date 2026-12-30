import type { Scope } from "./scope.js";

// Exact ATX titles only. A heading of any level ends the preceding record.
function title(line: string): string | undefined {
  const prefix = /^ {0,3}#{1,6}(?=[ \t]|$)/.exec(line);
  if (!prefix) return;
  const body = line.slice(prefix[0].length).trimEnd();
  let i = body.length;
  while (i && body[i-1] === "#") i--;
  return (i && /[ \t]/.test(body[i-1]) ? body.slice(0,i) : body).trim().toLowerCase();
}

// A contiguous span is handed to the literal highlighter. Withhold it when a
// requested label could select a different field or an example in a code fence.
export function markdownScope(text: string, anchor: string, terms: string[]): Scope | undefined {
  const key = title(anchor) ?? anchor.trim().toLowerCase();
  if (!key) return;
  const needles = [...new Set(terms.map(t => t.toLowerCase()))].filter(t => t !== key);
  const labels = needles.filter(t => t.endsWith(":"));
  const headers: number[] = [], problems = new Set<number>(), conflicts = new Set<string>();
  const first = new Map<string,number>();
  let start = -1, end = text.length, active = false, fence = "", partial = false, headings = 0;
  const problem = (n: number) => { if (problems.size < 8) problems.add(n); };
  const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let pos = 0, n = 1; pos < text.length; n++) {
    const nl = text.indexOf("\n",pos), at = pos;
    pos = nl < 0 ? text.length : nl + 1;
    const line = text.slice(at || bom, nl < 0 ? text.length : nl).replace(/\r$/, "");
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (marker || fence) {
      if (active) {
        const lower = line.toLowerCase();
        if (needles.some(t => lower.includes(t))) problem(n);
      }
      if (!fence) fence = marker![1];
      else if (marker && marker[1].startsWith(fence) && !line.slice(marker[0].length).trim()) fence = "";
      else if (title(line) === key) partial = true;
      continue;
    }
    const heading = title(line);
    if (heading !== undefined) {
      headings++;
      if (active) end = at;
      active = heading === key;
      if (active) {
        if (headers.length < 8) headers.push(n);
        if (labels.some(t => heading.includes(t))) problem(n);
        start = at;
      } else if (heading.includes(key)) partial = true;
      continue;
    }
    if (!active || !labels.length || !line.includes(":")) continue;
    const lower = line.toLowerCase();
    const field = lower.replace(/^ {0,3}(?:[-*+][ \t]+)?/, "");
    for (const label of labels) {
      if (!lower.includes(label)) continue;
      if (!field.startsWith(label)) { problem(n); continue; }
      const previous = first.get(label);
      if (previous) {
        problem(previous);
        problem(n);
        conflicts.add(terms.find(t => t.toLowerCase() === label)!);
      } else first.set(label, n);
      if (!field.slice(label.length).trim() || field.includes(label, label.length)) problem(n);
    }
  }
  const empty = {kind:"section" as const, start:0, end:0};
  if (!headers.length) {
    if (partial || (headings && labels.length && !text.toLowerCase().includes(key)))
      return {...empty, state:"missing", lines:[]};
    if (headings > 1 && labels.length) return {...empty, state:"incomplete", lines:[]};
    return;
  }
  if (headers.length > 1) return {...empty, state:"ambiguous", lines:headers, conflicts:[anchor]};
  const lines = [...problems].sort((a,b) => a-b);
  if (conflicts.size) return {...empty, state:"ambiguous", lines, conflicts:[...conflicts]};
  if (lines.length) return {...empty, state:"incomplete", lines};
  return {kind:"section", state:"ok", start, end, lines:headers};
}
