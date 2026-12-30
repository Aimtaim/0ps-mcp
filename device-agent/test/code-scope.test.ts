import { test } from "node:test";
import assert from "node:assert/strict";
import { codeScope } from "../src/code-scope.js";

const scope = (source: string, ext = "ts") =>
  codeScope(source, "sample." + ext, "resolveTimeout", ["const timeoutMs"]);

test("a real declaration wins over calls, strings, comments and unrelated locals", async () => {
  const decl = "export function resolveTimeout() {\r\n  const timeoutMs = 2400; return timeoutMs;\r\n}";
  const source = 'const demo = "function resolveTimeout() {}"; // 😀\r\n' +
    "function legacy() { const timeoutMs = 9999; return resolveTimeout() }\r\n" +
    "// function resolveTimeout() {}\r\n" + decl + "\r\nresolveTimeout();";
  for (const ext of ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"]) {
    const s = await scope(source, ext);
    assert.equal(s?.state, "ok", ext);
    assert.deepEqual(s.lines, [4]);
    assert.equal(source.slice(s.start, s.end), decl);
  }
});

test("methods, arrows, typed overloads and JSX use the implementation only", async () => {
  const body = "{ const timeoutMs = 2400; return timeoutMs }";
  for (const source of [
    "class Env { resolveTimeout() " + body + " }",
    "const resolveTimeout = () => " + body,
    "const env = { resolveTimeout: function() " + body + " };",
    "function resolveTimeout(): number;\nfunction resolveTimeout() " + body,
    "const el = <div />;\nconst resolveTimeout = (): number => " + body
  ]) {
    const s = await codeScope(source, "view.tsx", "resolvetimeout", ["resolveTimeout", "const timeoutMs"]);
    assert.equal(s?.state, "ok");
    assert.ok(source.slice(s.start,s.end).endsWith(body));
  }
});

test("imports and calls are not definitions, duplicate methods remain ambiguous", async () => {
  const imported = await scope("import { resolveTimeout } from './other'; resolveTimeout();");
  assert.equal(imported?.state, "missing");
  assert.equal(imported.start, imported.end);
  const duplicate = await scope("class A { resolveTimeout() {} }\nclass B { resolveTimeout() {} }");
  assert.equal(duplicate?.state, "ambiguous");
  assert.deepEqual(duplicate.lines, [1, 2]);
  assert.equal(duplicate.start, duplicate.end);
});

test("do not certify a misleading field, invalid syntax or an oversized source", async () => {
  for (const prefix of ["/* const timeoutMs = 0; */", "function inner() { const timeoutMs = 0; }",
    'const message = "const timeoutMs = 0;";', "{ const timeoutMs = 0; }"]) {
    const s = await scope("function resolveTimeout() { " + prefix + " const timeoutMs = 1; }");
    assert.equal(s?.state,"ambiguous");
    assert.equal(s.start,s.end);
    assert.deepEqual(s.conflicts, ["const timeoutMs"]);
  }
  assert.equal((await scope("function resolveTimeout( {"))?.state, "incomplete");
  assert.equal((await scope(" ".repeat(524289)))?.state, "incomplete");
  assert.equal(await scope("def resolveTimeout(): pass", "py"), undefined);
  assert.equal(await codeScope("const note = 'hello world'", "demo.ts", "hello world", ["note"]), undefined);
});
