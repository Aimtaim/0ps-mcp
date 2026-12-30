import { extname } from "node:path";
import { focusText } from "./context.js";
import { markdownScope } from "./markdown-scope.js";
import { isSecretPath } from "./guard.js";
import { codeScope, isSymbolSearch, type DefinitionMemo } from "./code-scope.js";

export type Scope = {
  kind: "section" | "definition";
  state: "ok" | "ambiguous" | "missing" | "incomplete";
  start: number;
  end: number;
  lines: number[];
  conflicts?: string[];
};

// Only run after the normal per-file checks. The selectors receive text, never
// permission to resolve another file. Literal matches make no attribution claim.
export async function selectContext(path: string, text: string, terms: string[], query = "", limit = 1024, memo?: DefinitionMemo) {
  const anchor = query || terms[0];
  const ext = extname(path).toLowerCase();
  const span = ext === ".md" ? markdownScope(text, anchor, terms)
    : await codeScope(text, path, anchor, terms, memo && !isSecretPath(path) ? memo : undefined);
  if (span && span.state !== "ok") {
    return { snippet: "", scope: span.kind, state: span.state, lines: span.lines,
      missing: span.state === "missing" ? [anchor] : [], truncated: span.state === "incomplete",
      ...(span.conflicts ? { conflicts: span.conflicts } : {}) };
  }
  const selected = span ? text.slice(span.start, span.end) : text;
  const lines: number[] = [];
  const projected = focusText(selected, terms, query, limit, lines, span?.lines[0] ?? 1);
  const state = projected.truncated ? "incomplete" : projected.missing.length ? "missing" : "ok";
  return { ...projected, scope: span?.kind ?? "literal", state, lines };
}

// Rank a bounded prefix before applying pagination. Keep only short projections,
// never the AST or a source file. Beyond the prefix normal traversal order applies.
export function contextPage(extensions: string[], query: string, terms: string[], offset: number, limit: number, memo?: DefinitionMemo) {
  type Hit = Awaited<ReturnType<typeof selectContext>> & { path: string };
  const prefix: Hit[] = [], tail: Hit[] = [];
  const rank = isSymbolSearch(extensions, query);
  let matched = 0, remaining = 2 * 1024 * 1024;
  const isDefinition = (h:Hit) => h.scope === "definition" && h.snippet.length > 0;
  const score = (h:Hit) => isDefinition(h) ? (h.state === "ok" ? 0 : 1)
    : h.scope === "definition" && h.state === "ambiguous" ? 2 : 3;
  return {
    async add(path: string, text: string) {
      const index = matched++;
      const first = rank && index < 32 && (remaining -= text.length) >= 0;
      if (!first && (index < offset || index >= offset + limit)) return;
      const hit = {path, ...await selectContext(path, text, terms, query, 1024, memo)};
      (first ? prefix : tail).push(hit);
    },
    result() {
      const hits = prefix.sort((a,b) => score(a) - score(b)).slice(offset, offset + limit).concat(tail);
      const count = prefix.filter(isDefinition).length;
      return { total: matched, hits, truncated: offset + hits.length < matched,
        ...(rank && prefix.length < matched ? { rankedPrefix: prefix.length } : {}),
        ...(count > 1 ? { multipleDefinitions: true } : {}) };
    }
  };
}
