import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/cli.js";
import {
  DEFAULT_PERMISSION_RULES, grantCovers, normalizePermissionMode, permissionDecision,
  scopesForMode, strictestDecision, systemModeActive, toolCategory,
  type PermissionMode,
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

test("a call that names another mode than the device gets the stricter decision", () => {
  const rules = DEFAULT_PERMISSION_RULES;
  const action = (modes: (PermissionMode | undefined)[], tool: string, own = rules) =>
    strictestDecision(modes, own, tool).action;
  // One mode, or the same one twice: as permissionDecision decides.
  assert.equal(action(["folder-bypass", "folder-bypass"], "write_file"), "allow");
  assert.equal(action(["ask", undefined], "write_file"), "ask");
  assert.equal(action([undefined, "folder-bypass"], "execute_command"), "allow");
  // Two modes: the stricter one, in either order.
  for (const modes of [["ask", "folder-bypass"], ["folder-bypass", "ask"], ["system-bypass", "ask"]] as PermissionMode[][]) {
    assert.equal(action(modes, "write_file"), "ask");
    assert.equal(action(modes, "execute_command"), "ask");
    assert.equal(action(modes, "read_file"), "allow");
  }
  for (const modes of [["read-only", "folder-bypass"], ["system-bypass", "read-only"], ["ask", "read-only"]] as PermissionMode[][]) {
    assert.equal(action(modes, "write_file"), "deny");
    assert.equal(action(modes, "execute_command"), "deny");
    assert.equal(action(modes, "read_file"), "allow");
  }
  // Own rules are one of the two as well.
  const own = { read: "ask", write: "deny", shell: "allow" } as const;
  assert.equal(action(["custom", "folder-bypass"], "write_file", own), "deny");
  assert.equal(action(["custom", "folder-bypass"], "read_file", own), "ask");
  assert.equal(action(["custom", "ask"], "execute_command", own), "ask");
  assert.equal(action(["custom", "folder-bypass"], "execute_command", own), "allow");
  // The reason and the category belong to the decision that won.
  assert.deepEqual(strictestDecision(["folder-bypass", "ask"], rules, "write_file"),
    permissionDecision("ask", rules, "write_file"));
  // No mode at all is treated like asking.
  assert.deepEqual(strictestDecision([undefined, undefined], rules, "write_file"),
    permissionDecision("ask", rules, "write_file"));
});

test("rights for the whole system take system-bypass on the device and in the call", () => {
  assert.equal(systemModeActive("system-bypass", "system-bypass"), true);
  // Only one of the two is known: a local run without a gateway, or a call that names no mode.
  assert.equal(systemModeActive(undefined, "system-bypass"), true);
  assert.equal(systemModeActive("system-bypass", undefined), true);
  for (const [local, named] of [["ask", "system-bypass"], ["system-bypass", "ask"], ["folder-bypass", "system-bypass"],
    ["system-bypass", "read-only"], [undefined, "folder-bypass"], ["ask", undefined], [undefined, undefined]] as
    [PermissionMode | undefined, PermissionMode | undefined][]) {
    assert.equal(systemModeActive(local, named), false);
  }
  // A grant covers a tool by what the tool is for.
  assert.equal(grantCovers(["read", "write"], "execute_command", false), false);
  assert.equal(grantCovers(["read", "write", "shell"], "execute_command", false), true);
  assert.equal(grantCovers(["read"], "write_file", false), false);
  assert.equal(grantCovers(["read"], "read_file", false), true);
  // A right for the whole system counts where the system mode is active, and nowhere else.
  assert.equal(grantCovers(["read", "system-shell"], "execute_command", true), true);
  assert.equal(grantCovers(["read", "system-shell"], "execute_command", false), false);
  assert.equal(grantCovers(["system-read"], "read_file", false), false);
  assert.equal(grantCovers(["system-read"], "write_file", true), false);
});
