// The network agent has only generic categories. A trusted local caller
// can supply its own checklist explicitly, never through a tool argument.
export interface CategoryRule { id: string; label: string; owner: string | null; patterns: RegExp[] }

export const CATEGORIES: readonly CategoryRule[] = [
  { id: "invoice", label: "Rechnungen", owner: null, patterns: [/\b(?:rechnung|invoice)\b/i] },
  { id: "receipt", label: "Quittungen", owner: null, patterns: [/\b(?:quittung|receipt)\b/i] },
  { id: "contract", label: "Verträge", owner: null, patterns: [/\b(?:vertrag|contract)\b/i] },
  { id: "report", label: "Berichte", owner: null, patterns: [/\b(?:bericht|report)\b/i] },
  { id: "letter", label: "Briefe", owner: null, patterns: [/\b(?:brief|letter)\b/i] },
];

export interface Classification { category: string; label: string; owner: string | null; confidence: number; reasons: string[] }

export function classifyDocument(fileName: string, textExcerpt = "", rules: readonly CategoryRule[] = CATEGORIES): Classification | null {
  let best: Classification | null = null;
  for (const cat of rules) {
    const reasons: string[] = [];
    let score = 0;
    for (const p of cat.patterns) {
      if (p.test(fileName)) { score += 0.6; reasons.push(`filename matches ${p.source}`); }
      else if (textExcerpt && p.test(textExcerpt)) { score += 0.35; reasons.push(`content matches ${p.source}`); }
    }
    if (score > 0 && (!best || score > best.confidence)) {
      best = { category: cat.id, label: cat.label, owner: cat.owner, confidence: Math.min(1, Math.round(score * 100) / 100), reasons };
    }
  }
  return best;
}

export interface OverviewFile { path: string; size?: number | null; mtime?: string | null; classification?: Classification | null; extractStatus?: string }

export function buildOverview(files: OverviewFile[], checklist?: readonly CategoryRule[]): { found: unknown[]; missing: unknown[]; unclassified: string[]; markdown: string } {
  const byCat = new Map<string, OverviewFile[]>();
  const unclassified: string[] = [];
  for (const f of files) {
    if (f.classification) {
      const arr = byCat.get(f.classification.category) ?? [];
      arr.push(f); byCat.set(f.classification.category, arr);
    } else unclassified.push(f.path);
  }
  const found = (checklist ?? CATEGORIES).filter(c => byCat.has(c.id)).map(c => ({
    category: c.id, label: c.label, owner: c.owner,
    files: byCat.get(c.id)!.map(f => ({ path: f.path, size: f.size ?? null, mtime: f.mtime ?? null, confidence: f.classification!.confidence, reasons: f.classification!.reasons, extractStatus: f.extractStatus ?? null })),
  }));
  const missing = (checklist ?? []).filter(c => !byCat.has(c.id)).map(c => ({ category: c.id, label: c.label, owner: c.owner }));
  const lines = ["# Unterlagen-Übersicht (lokal erzeugt, ohne Inhalte)", "", "## Gefunden"];
  for (const f of found as { label: string; files: { path: string; confidence: number }[] }[]) {
    lines.push(`- ${f.label}:`);
    for (const file of f.files) lines.push(`  - ${file.path} (Konfidenz ${file.confidence})`);
  }
  if (checklist) lines.push("", "## Fehlend / nicht gefunden");
  for (const m of missing as { label: string }[]) lines.push(`- ${m.label}`);
  if (unclassified.length) { lines.push("", "## Nicht klassifiziert"); for (const u of unclassified) lines.push(`- ${u}`); }
  lines.push("", "Dokumente anderer Personen nur mit deren Zustimmung verwenden oder kopieren.");
  return { found, missing, unclassified, markdown: lines.join("\n") };
}
