import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/cli.js";
import {
  DEFAULT_PERMISSION_RULES, normalizePermissionMode, permissionDecision,
  scopesForMode, toolCategory,
} from "../src/permissions.js";

test("Modi parsen: Flag, mode-Befehl, Fehler", () => {
  assert.equal(parseArgs(["--mode", "bypass"]).mode, "folder-bypass"); // Migration Altname
  assert.equal(parseArgs(["--mode=read-only"]).mode, "read-only");
  assert.equal(parseArgs(["mode", "ask"]).modeArg, "ask");
  assert.equal(parseArgs(["mode"]).command, "mode");
  assert.throws(() => parseArgs(["--mode", "alles"], "en"), /Unknown mode/);
  assert.equal(normalizePermissionMode("readonly"), "read-only");
});

test("Bypass erlaubt lokal, Ask fragt bei Write/Shell, Read-only blockiert", () => {
  const r = DEFAULT_PERMISSION_RULES;
  assert.equal(permissionDecision("folder-bypass", r, "copy_file").action, "allow");
  assert.equal(permissionDecision("folder-bypass", r, "execute_command").action, "allow");
  assert.equal(permissionDecision("ask", r, "read_file").action, "allow");
  assert.equal(permissionDecision("ask", r, "copy_file").action, "ask");
  assert.equal(permissionDecision("ask", r, "execute_command").action, "ask");
  assert.equal(permissionDecision("read-only", r, "read_file").action, "allow");
  assert.equal(permissionDecision("read-only", r, "copy_file").action, "deny");
  assert.equal(permissionDecision("read-only", r, "unbekannt").action, "deny");
});

test("Eigene Regeln und Scopes: Shell nie automatisch, Read-only ohne Write", () => {
  const rules = { read: "ask", write: "deny", shell: "ask" } as const;
  assert.equal(permissionDecision("custom", rules, "read_file").action, "ask");
  assert.equal(permissionDecision("custom", rules, "copy_file").action, "deny");
  assert.deepEqual(scopesForMode("read-only", DEFAULT_PERMISSION_RULES, ["read", "write"]), ["read"]);
  assert.deepEqual(scopesForMode("folder-bypass", DEFAULT_PERMISSION_RULES, []), ["read", "write"]);
  assert.equal(toolCategory("execute_command"), "shell");
  assert.deepEqual(scopesForMode("folder-bypass", DEFAULT_PERMISSION_RULES, ["read", "shell"]), ["read", "shell"]);
  assert.deepEqual(scopesForMode("read-only", DEFAULT_PERMISSION_RULES, ["read", "write", "shell"]), ["read"]);
});
test("System-Bypass: System-Scopes nur dort, Secrets nicht automatisch", () => {
  assert.equal(parseArgs(["--mode", "system-bypass"]).mode, "system-bypass");
  assert.deepEqual(scopesForMode("system-bypass", DEFAULT_PERMISSION_RULES, []),
    ["read", "write", "system-read", "system-write"]);
  assert.deepEqual(scopesForMode("folder-bypass", DEFAULT_PERMISSION_RULES,
    ["read", "system-read", "system-secrets"]), ["read"]);
  assert.equal(permissionDecision("system-bypass", DEFAULT_PERMISSION_RULES, "execute_command").action, "allow");
});
