import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool, redactSecrets } from "../src/tools.js";

test("phase3 info tools", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-p3-"));
  const ctx = { deviceId: "dev1", name: "PC", permissionMode: "folder-bypass" as const, scopes: ["read", "write", "shell"] };
  const env = await runTool("get_environment", {}, [root], ctx) as { os: string };
  assert.ok(env.os);
  const perms = await runTool("get_permissions", {}, [root], ctx) as { scopes: string[] };
  assert.deepEqual(perms.scopes, ["read", "write", "shell"]);
  const dirs = await runTool("list_allowed_directories", {}, [root], ctx) as { directories: unknown[] };
  assert.equal(dirs.directories.length, 1);
  const health = await runTool("health_check", {}, [root], ctx) as { ok: boolean };
  assert.equal(health.ok, true);
  const res = await runTool("get_system_resources", {}, [root], ctx) as { memory: { totalBytes: number } };
  assert.ok(res.memory.totalBytes > 0);
  const procs = await runTool("list_processes", { limit: 5 }, [root], ctx) as { processes: unknown[] };
  assert.ok(procs.processes.length > 0);
});

test("phase3 write edit move guards", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-p3-"));
  const file = join(root, "a.txt");
  await runTool("write_file", { path: file, content: "hallo welt\n" }, [root]);
  await assert.rejects(runTool("write_file", { path: file, content: "x" }, [root]), /exists/);
  await runTool("edit_file", { path: file, oldText: "welt", newText: "LocalBridge" }, [root]);
  assert.equal(await readFile(file, "utf8"), "hallo LocalBridge\n");
  const dest = join(root, "b.txt");
  await runTool("move_file", { source: file, destination: dest }, [root]);
  assert.equal(await readFile(dest, "utf8"), "hallo LocalBridge\n");
  await assert.rejects(runTool("write_file", { path: "/etc/lb-test", content: "x" }, [root]), /outside/);
});

test("phase3 execute task cancel redaction sudo", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-p3-"));
  const done = await runTool("execute_command", { command: "printf 'ok token=abc123'", cwd: root, waitMs: 5000 }, [root]) as { status: string; stdout: string };
  assert.equal(done.status, "done");
  assert.ok(done.stdout.includes("token=***"));
  await assert.rejects(runTool("execute_command", { command: "sudo id", cwd: root }, [root]), /privilege/);
  await assert.rejects(runTool("execute_command", { command: "pwd", cwd: "/etc" }, [root]), /outside/);
  const slow = await runTool("execute_command", { command: "sleep 5", cwd: root, waitMs: 50, timeoutMs: 10000 }, [root]) as { taskId: string; status: string };
  assert.equal(slow.status, "running");
  const cancelled = await runTool("cancel_task", { taskId: slow.taskId }, [root]) as { status: string };
  assert.equal(cancelled.status, "cancelled");
  assert.equal(redactSecrets("Bearer abc.def password=hunter2"), "Bearer *** password=***");
  const audit = await runTool("get_audit_log", { limit: 5 }, [root]) as { entries: unknown[]; blobs: unknown[] };
  assert.equal(audit.entries.length, 0);
  assert.ok(Array.isArray(audit.blobs));
});

test("system access: scope getrennt, secret extra, sudo bleibt blockiert", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-allowed-"));
  const outside = await mkdtemp(join(tmpdir(), "lb-outside-"));
  await writeFile(join(outside, "sys.txt"), "system-ok\n");
  await writeFile(join(outside, ".env"), "SECRET=synthetic\n");
  const folderCtx = { permissionMode: "folder-bypass" as const, scopes: ["read", "write", "shell"] };
  await assert.rejects(runTool("read_file", { path: join(outside, "sys.txt") }, [root], folderCtx), /system scope/);
  const systemCtx = { permissionMode: "system-bypass" as const,
    scopes: ["read", "write", "shell", "system-read", "system-write", "system-shell"] };
  const read = await runTool("read_file", { path: join(outside, "sys.txt") }, [root], systemCtx) as { lines: string[] };
  assert.deepEqual(read.lines, ["system-ok", ""]);
  await assert.rejects(runTool("read_file", { path: join(outside, ".env") }, [root], systemCtx), /secret file blocked/);
  const secretCtx = { ...systemCtx, scopes: [...systemCtx.scopes, "system-secrets"] };
  const secret = await runTool("read_file", { path: join(outside, ".env") }, [root], secretCtx) as { lines: string[] };
  assert.ok(secret.lines[0].startsWith("SECRET="));
  await assert.rejects(runTool("execute_command", { command: "sudo id", cwd: outside }, [root], secretCtx), /privilege/);
  await assert.rejects(runTool("execute_command", { command: "cat /etc/hosts", cwd: root }, [root], folderCtx), /system-shell/);
});
