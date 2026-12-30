import { createHash } from "node:crypto";
import { fingerprint } from "./context.js";
import { createRequire } from "node:module";
import type { Node } from "typescript";
import type { Scope } from "./scope.js";

export interface DefinitionMemo {
  // A null entry means parsing succeeded but found no definition or reference.
  get(digest: string): Scope | null | undefined;
  remember(digest: string, span: Scope | null): void;
}

// TypeScript ships CommonJS. Load it on demand without the ESM namespace scan.
const loadParser = createRequire(import.meta.url);
const identifier = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;
const maxChars = 512 * 1024;
const maxLines = 8;
const jsFile = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
export function isSymbolSearch(extensions: string[], query: string) {
  return extensions.length > 0 && extensions.every(ext => jsFile.test(ext)) && identifier.test(query.trim());
}

// Parse a single in-memory source file. No project, module resolution or code execution.
export async function codeScope(text: string, path: string, anchor: string, terms: string[], memo?: DefinitionMemo): Promise<Scope | undefined> {
  if (!jsFile.test(path)) return;
  const symbol = anchor.trim().replace(/^(?:async\s+)?(?:function|const|let|var)\s+/i, "")
    .replace(/\s*\(\s*\)?$/, "").toLowerCase();
  if (!identifier.test(symbol)) return; // generic literal, keep the lexical projection
  const empty = (state: Scope["state"], lines: number[] = [], conflicts?: string[]): Scope =>
    ({ kind: "definition", state, start: 0, end: 0, lines, ...(conflicts ? { conflicts } : {}) });
  if (text.length > maxChars) return empty("incomplete");
  // Always read and validate the file first. Reference-only and literal-only
  // results precede field analysis. Definitions also depend on ordered terms.
  let sourceKey: string | undefined, fieldsKey: string | undefined;
  if (memo) {
    sourceKey = fingerprint([path, anchor, createHash("sha256").update(text, "utf16le").digest("hex")]);
    const refs = memo.get(sourceKey);
    if (refs !== undefined) return refs ?? undefined;
    fieldsKey = fingerprint([sourceKey, terms]);
    const known = memo.get(fieldsKey);
    if (known) return known;
  }
  try {
    const ts: typeof import("typescript") = loadParser("typescript");
    const src = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    if ((src as typeof src & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length)
      return empty("incomplete");
    const line = (n: Node) => src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
    const matches = (n: Node | undefined) => !!n && (ts.isIdentifier(n) || ts.isStringLiteral(n))
      && n.text.toLowerCase() === symbol;
    const defs: { range: Node; fn: Node }[] = [];
    const refs: number[] = [];
    function find(n: Node) {
      if (defs.length >= maxLines) return;
      if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && matches(n.name)) {
        if (n.body) defs.push({ range: n, fn: n });
        else if (refs.length < maxLines) refs.push(line(n)); // overload or ambient declaration
      } else if ((ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n) || ts.isPropertyAssignment(n))
          && matches(n.name) && n.initializer) {
        const fn = n.initializer;
        if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
          const range = ts.isVariableDeclaration(n) && ts.isVariableDeclarationList(n.parent)
            && n.parent.declarations.length === 1 ? n.parent : n;
          defs.push({ range, fn });
        }
      } else if (refs.length < maxLines && (
          (ts.isCallExpression(n) && matches(ts.isPropertyAccessExpression(n.expression) ? n.expression.name : n.expression))
          || ((ts.isImportSpecifier(n) || ts.isImportClause(n)) && matches(n.name)))) refs.push(line(n));
      ts.forEachChild(n, find);
    }
    find(src);
    if (!defs.length) {
      const result = refs.length ? empty("missing", refs) : null;
      if (sourceKey) memo?.remember(sourceKey, result);
      return result ?? undefined;
    }
    if (defs.length > 1) return empty("ambiguous", defs.map(d => line(d.range)), [anchor]);
    const { range, fn } = defs[0];
    const start = range.getStart(src), end = range.end;
    const lower = text.slice(start, end).toLowerCase();
    // e.g. a query including () may name a call, but not match a typed declaration.
    if (!lower.includes(anchor.toLowerCase())) return empty("incomplete", [line(range)]);

    // The downstream projection picks the first literal. Never certify a declaration
    // marker from a comment, string, nested function or shadowed local as that field.
    const fields = terms.flatMap(term => {
      const key = term.toLowerCase(), name = key.replace(/^(?:const|let|var)\s+/, "");
      const at = lower.indexOf(key);
      return at >= 0 && key !== symbol && identifier.test(name)
        ? [{ term, name, explicit: key !== name, at, declarations: [] as Node[] }] : [];
    });
    function inspect(n: Node) {
      if (n !== fn && ts.isFunctionLike(n)) return;
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
        const name = n.name.text.toLowerCase();
        for (const f of fields) if (f.name === name && f.declarations.length < maxLines)
          f.declarations.push(f.explicit ? n.parent : n.name);
      }
      ts.forEachChild(n, inspect);
    }
    if (fields.length) inspect(fn);
    for (const f of fields) {
      const ds = f.declarations;
      if (!ds.length) {
        if (f.explicit) return empty("incomplete", [line(range)], [f.term]);
        continue;
      }
      if (ds.length !== 1 || text.slice(start, ds[0].getStart(src)).toLowerCase().length !== f.at)
        return empty("ambiguous", ds.map(line), [f.term]);
    }
    const result: Scope = { kind: "definition", state: "ok", start, end, lines: [line(range)] };
    if (fieldsKey) memo?.remember(fieldsKey, result);
    return result;
  } catch {
    // A missing parser or excessive nesting must never silently mix definitions.
    return empty("incomplete");
  }
}
