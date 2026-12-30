import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool, isSecretPath } from "../src/tools.js";

test("security audit: secret path patterns cover dev vars", () => {
  assert.equal(isSecretPath("/x/.dev.vars"), true);
  assert.equal(isSecretPath("/x/.dev.vars.local"), true);
  assert.equal(isSecretPath("/x/.envrc"), true);
  assert.equal(isSecretPath("/x/.env"), true);
  assert.equal(isSecretPath("/x/readme.md"), false);
});

test("security audit: privilege escalation via absolute path blocked", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-sec-"));
  const ctx = { deviceId: "dev1", name: "PC", permissionMode: "folder-bypass" as const, scopes: ["read", "write", "shell"] };
  await assert.rejects(runTool("execute_command", { command: "/usr/bin/sudo id", cwd: root }, [root], ctx), /privilege/);
  await assert.rejects(runTool("execute_command", { command: "env sudo id", cwd: root }, [root], ctx), /privilege/);
  await assert.rejects(runTool("execute_command", { command: "cat .dev.vars", cwd: root }, [root], ctx), /secret/);
});
