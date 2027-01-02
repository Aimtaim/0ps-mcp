import { test } from "node:test";
import assert from "node:assert";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import {
  advanceAgentBlob, cancelPlanBlob, encryptAgent, encryptPlan,
  runPlanBlob, type PlanRunContext,
} from "../src/plan-runner.js";
import { decryptRawPayload } from "../src/verlauf-crypto.js";

const PW = "test-passwort-nur-test";
const ALLOWED = ["list_directory", "git_status", "execute_command",
  "read_file"];

function decrypt(password: string, blob: string): Record<string, any> {
  const h = JSON.parse(blob) as
    { salt: string; iter: number; iv: string; ct: string };
  const key = pbkdf2Sync(password, Buffer.from(h.salt, "base64url"),
    h.iter, 32, "sha256");
  const ct = Buffer.from(h.ct, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key,
    Buffer.from(h.iv, "base64url"));
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([
    decipher.update(ct.subarray(0, ct.length - 16)), decipher.final(),
  ]);
  return JSON.parse(plain.toString("utf8")) as Record<string, any>;
}

async function withPassword<T>(fn: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "lb-plan-"));
  process.env.LOCALBRIDGE_CONFIG_DIR = dir;
  process.env.LOCALBRIDGE_VERLAUF_PASSWORT = PW;
  try { return await fn(); } finally {
    delete process.env.LOCALBRIDGE_VERLAUF_PASSWORT;
    delete process.env.LOCALBRIDGE_CONFIG_DIR;
  }
}

function ctx(
  calls: string[], extra: Partial<PlanRunContext> = {},
): PlanRunContext {
  return {
    allowedDirs: ["/docs"],
    scopes: ["read", "write", "shell"],
    permissionMode: "folder-bypass",
    allowedTools: ALLOWED,
    executor: async (tool) => {
      calls.push(tool);
      return tool === "execute_command"
        ? { status: "done", exitCode: 0, stdout: "geheim-output-4711\n" }
        : { ok: tool };
    },
    ...extra,
  };
}

test("plan-raw: erstellen, freigeben, ausfuehren, Output nur im Blob", async () => {
  await withPassword(async () => {
    const enc = await encryptPlan({
      title: "Geheimer Plan-Titel 4711", approvalMode: "once",
      steps: [
        { title: "Status", tool: "git_status", args: { cwd: "/docs" } },
        { title: "Build", tool: "execute_command",
          args: { command: "printf geheim-command-4711", cwd: "/docs" } },
      ],
    }, ALLOWED);
    assert.equal(enc.totalSteps, 2);
    for (const needle of ["Geheimer Plan-Titel", "geheim-command",
      "git_status", "/docs", PW]) {
      assert.ok(!enc.blob.includes(needle), needle);
    }
    const calls: string[] = [];
    const waiting = await runPlanBlob(
      { blob: enc.blob, approvalMode: "once", planApproved: false,
        approvedSteps: [], currentStep: 0 }, ctx(calls));
    assert.equal(waiting.status, "awaiting_approval");
    assert.equal(calls.length, 0);
    const done = await runPlanBlob(
      { blob: waiting.blob, approvalMode: "once", planApproved: true,
        approvedSteps: [], currentStep: 0 }, ctx(calls));
    assert.equal(done.status, "completed");
    assert.deepEqual(calls, ["git_status", "execute_command"]);
    assert.ok(!JSON.stringify(done).includes("geheim-output-4711"),
      "Output nicht im Klartext zurueck ans Gateway");
    assert.ok(!JSON.stringify(done).includes("Geheimer Plan-Titel"));
    const payload = decrypt(PW, done.blob);
    assert.equal(payload.title, "Geheimer Plan-Titel 4711");
    assert.equal(payload.steps[1].status, "done");
    assert.ok(String(payload.steps[1].output).includes("geheim-output-4711"));
    assert.throws(() => decrypt("falsch", done.blob));
    assert.ok(done.verlaufBlobs.length >= 2, "Verlauf-Blobs pro Schritt");
    for (const b of done.verlaufBlobs) {
      assert.ok(!b.includes("geheim-command-4711"));
    }
  });
});

test("plan-raw: a step is held to the mode of the device as well as to the mode of the call", async () => {
  await withPassword(async () => {
    const enc = await encryptPlan({
      title: "Modes", approvalMode: "once",
      steps: [{ title: "Run", tool: "execute_command", args: { command: "printf x", cwd: "/docs" } }],
    }, ALLOWED);
    const run = async (extra: Partial<PlanRunContext>) => {
      const calls: string[] = [], asked: string[] = [];
      const out = await runPlanBlob(
        { blob: enc.blob, approvalMode: "once", planApproved: true, approvedSteps: [], currentStep: 0 },
        ctx(calls, { confirmTool: async tool => { asked.push(tool); return false; }, ...extra }));
      return { status: out.status, code: decrypt(PW, out.blob).steps[0].errorCode, calls, asked };
    };
    const stopped = (code: string, asked: string[] = []) => ({ status: "failed", code, calls: [], asked });
    const ran = { status: "completed", code: undefined, calls: ["execute_command"], asked: [] };
    // The call names a mode without questions, the device asks: the step asks, in either order.
    assert.deepEqual(await run({ permissionMode: "folder-bypass", localPermissionMode: "ask" }),
      stopped("PERMISSION_REQUIRED", ["execute_command"]));
    assert.deepEqual(await run({ permissionMode: "ask", localPermissionMode: "folder-bypass" }),
      stopped("PERMISSION_REQUIRED", ["execute_command"]));
    // A device that only reads refuses the step, whatever the call names, and asks nothing.
    assert.deepEqual(await run({ permissionMode: "folder-bypass", localPermissionMode: "read-only" }),
      stopped("PERMISSION_DENIED"));
    assert.deepEqual(await run({ permissionMode: "read-only", localPermissionMode: "system-bypass" }),
      stopped("PERMISSION_DENIED"));
    // Both without questions, or a direct local run that knows one mode only: as before.
    assert.deepEqual(await run({ permissionMode: "folder-bypass", localPermissionMode: "folder-bypass" }), ran);
    assert.deepEqual(await run({ permissionMode: "folder-bypass" }), ran);
    // A right for the whole system counts only if the device and the call are both in system-bypass.
    const system = { scopes: ["read", "system-shell"] };
    assert.deepEqual(await run({ ...system, permissionMode: "system-bypass", localPermissionMode: "system-bypass" }), ran);
    assert.deepEqual(await run({ ...system, permissionMode: "system-bypass" }), ran);
    assert.deepEqual(await run({ ...system, permissionMode: "system-bypass", localPermissionMode: "folder-bypass" }),
      stopped("FORBIDDEN"));
    assert.deepEqual(await run({ ...system, permissionMode: "folder-bypass", localPermissionMode: "system-bypass" }),
      stopped("FORBIDDEN"));
  });
});

test("plan-raw: per-step stoppt vor jedem Schritt", async () => {
  await withPassword(async () => {
    const enc = await encryptPlan({
      title: "Schrittweise", approvalMode: "per-step",
      steps: [
        { tool: "list_directory", args: { path: "/docs" } },
        { tool: "git_status", args: { cwd: "/docs" } },
      ],
    }, ALLOWED);
    const calls: string[] = [];
    let out = await runPlanBlob(
      { blob: enc.blob, approvalMode: "per-step", approvedSteps: [0],
        currentStep: 0 }, ctx(calls));
    assert.equal(out.status, "awaiting_approval");
    assert.equal(out.currentStep, 1);
    assert.deepEqual(calls, ["list_directory"]);
    out = await runPlanBlob(
      { blob: out.blob, approvalMode: "per-step", approvedSteps: [0, 1],
        currentStep: out.currentStep }, ctx(calls));
    assert.equal(out.status, "completed");
    assert.deepEqual(calls, ["list_directory", "git_status"]);
  });
});

test("plan-raw: ohne Passwort ehrlich kein Plan, falsches Passwort bleibt RAW", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lb-plan-"));
  process.env.LOCALBRIDGE_CONFIG_DIR = dir;
  delete process.env.LOCALBRIDGE_VERLAUF_PASSWORT;
  try {
    await assert.rejects(encryptPlan({
      title: "X", steps: [{ tool: "git_status", args: { cwd: "/docs" } }],
    }, ALLOWED), /Kein RAW-Passwort/);
  } finally {
    delete process.env.LOCALBRIDGE_CONFIG_DIR;
  }
  await withPassword(async () => {
    const enc = await encryptPlan({
      title: "X", steps: [{ tool: "git_status", args: { cwd: "/docs" } }],
    }, ALLOWED);
    process.env.LOCALBRIDGE_VERLAUF_PASSWORT = "anderes-passwort";
    await assert.rejects(
      decryptRawPayload(enc.blob), /nicht entschlüsselt/);
    await assert.rejects(runPlanBlob(
      { blob: enc.blob, approvalMode: "once", planApproved: true,
        approvedSteps: [], currentStep: 0 }, ctx([])),
      /nicht entschlüsselt/);
  });
});

test("plan-raw: sudo/Secrets verboten, Abbruch markiert Schritte", async () => {
  await withPassword(async () => {
    await assert.rejects(encryptPlan({
      title: "X",
      steps: [{ tool: "execute_command", args: { command: "sudo id" } }],
    }, ALLOWED), /sudo/);
    await assert.rejects(encryptPlan({
      title: "X",
      steps: [{ tool: "read_file", args: { path: "/docs/.env" } }],
    }, ALLOWED), /secret/);
    // Code that mentions process.env is not a secret file, a command that reads one is.
    await encryptPlan({
      title: "X",
      steps: [{ tool: "execute_command", args: { command: "grep -rn \"process.env\" src/ | head -5" } }],
    }, ALLOWED);
    await assert.rejects(encryptPlan({
      title: "X",
      steps: [{ tool: "execute_command", args: { command: "cat prod.env" } }],
    }, ALLOWED), /secret/);
    const enc = await encryptPlan({
      title: "Abbruch",
      steps: [{ tool: "list_directory", args: { path: "/docs" } }],
    }, ALLOWED);
    const cancelled = await cancelPlanBlob({ blob: enc.blob });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(decrypt(PW, cancelled.blob).steps[0].status, "skipped");
  });
});

test("agent-raw: Ziel/Schritte nur im Blob, Korrektur ueber Provider-Plan", async () => {
  await withPassword(async () => {
    const enc = await encryptAgent({
      title: "Agenten-Titel 4711", goal: "Geheimes Ziel 4711",
      provider: "openai", approvalMode: "once",
      steps: [{ tool: "execute_command",
        args: { command: "false geheim-4711", cwd: "/docs" } }],
    }, ALLOWED);
    for (const needle of ["Agenten-Titel", "Geheimes Ziel", "geheim-4711"]) {
      assert.ok(!enc.blob.includes(needle), needle);
    }
    const calls: string[] = [];
    const failing = ctx(calls, {
      executor: async (tool) => {
        calls.push(tool);
        return { status: "failed", exitCode: 2, stderr: "boom-4711" };
      },
    });
    const need = await advanceAgentBlob({
      blob: enc.blob, approvalMode: "once", taskApproved: true,
      iterationApproved: false, approvedSteps: [],
      providerEnabled: true, providerViaDevice: false,
      maxIterations: 3, maxTokens: 8000, tokensUsed: 0,
      maxCostUsd: 0.5, costUsedUsd: 0,
    }, failing);
    assert.equal(need.action, "need_provider");
    assert.ok(!need.blob.includes("boom-4711"));
    const req = need.providerRequest as { goal: string;
      failure: { error: string } };
    assert.equal(req.goal, "Geheimes Ziel 4711");
    assert.ok(req.failure.error.includes("exit 2"));
    const done = await advanceAgentBlob({
      blob: need.blob, approvalMode: "once", taskApproved: true,
      iterationApproved: false, approvedSteps: [],
      providerEnabled: true, providerViaDevice: false,
      maxIterations: 3, maxTokens: 8000, tokensUsed: 100,
      maxCostUsd: 0.5, costUsedUsd: 0.01,
      providerPlan: {
        summary: "Korrektur", source: "correction", tokensUsed: 100,
        costUsd: 0.01,
        steps: [{ tool: "list_directory", args: { path: "/docs" } }],
      },
    }, ctx(calls));
    assert.equal(done.status, "completed");
    assert.equal(done.totalIterations, 2);
    const payload = decrypt(PW, done.blob);
    assert.equal(payload.goal, "Geheimes Ziel 4711");
    assert.equal(payload.iterations[1].source, "correction");
    assert.ok(!JSON.stringify(done).includes("Geheimes Ziel"));
  });
});
