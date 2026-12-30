import { test } from "node:test";
import assert from "node:assert";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import {
  commandDetail, encryptRawPayload, encryptVerlaufEntry, redactedDetail, redactedTarget,
} from "../src/verlauf-crypto.js";

function decrypt(password: string, blob: string): Record<string, unknown> {
  const h = JSON.parse(blob) as { salt: string; iter: number; iv: string; ct: string };
  const key = pbkdf2Sync(password, Buffer.from(h.salt, "base64url"),
    h.iter, 32, "sha256");
  const ct = Buffer.from(h.ct, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key,
    Buffer.from(h.iv, "base64url"));
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([
    decipher.update(ct.subarray(0, ct.length - 16)), decipher.final(),
  ]);
  return JSON.parse(plain.toString("utf8")) as Record<string, unknown>;
}

test("internal poll sampling flags are excluded from encrypted history details", () => {
  assert.equal(commandDetail({taskId:"test",_statusSample:true}),commandDetail({taskId:"test"}));
  assert.equal(redactedDetail({status:"running",__statusSample:"first"}),redactedDetail({status:"running"}));
});

test("verlauf-raw: Blob ohne Klartext, falsches Passwort scheitert", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lb-verlauf-"));
  process.env.LOCALBRIDGE_CONFIG_DIR = dir;
  process.env.LOCALBRIDGE_VERLAUF_PASSWORT = "test-passwort-nur-test";
  try {
    const blob = await encryptVerlaufEntry({
      ts: 1, sessionId: "s1", platform: "Claude", deviceName: "pop-os",
      tool: "execute_command", target: "git", ok: true, durationMs: 5,
      command: "git status", output: "alles ok",
    });
    assert.ok(blob);
    for (const needle of ["execute_command", "git status", "Claude",
      "pop-os", "test-passwort"]) {
      assert.ok(!blob.includes(needle), needle);
    }
    const payload = decrypt("test-passwort-nur-test", blob);
    assert.equal(payload.tool, "execute_command");
    assert.equal(payload.platform, "Claude");
    assert.throws(() => decrypt("falsch", blob));
  } finally {
    delete process.env.LOCALBRIDGE_VERLAUF_PASSWORT;
    delete process.env.LOCALBRIDGE_CONFIG_DIR;
  }
});

test("verlauf-raw: ohne Passwort kein Eintrag, Redaction bleibt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lb-verlauf-"));
  process.env.LOCALBRIDGE_CONFIG_DIR = dir;
  delete process.env.LOCALBRIDGE_VERLAUF_PASSWORT;
  try {
    assert.equal(await encryptVerlaufEntry({
      ts: 1, platform: "Muse", tool: "read_file", ok: true, durationMs: 1,
    }), null);
    assert.equal(redactedTarget({ path: "/home/demo/.env" }), "Secret-Datei");
    assert.ok(!redactedDetail("token=geheim123")?.includes("geheim123"));
  } finally {
    delete process.env.LOCALBRIDGE_CONFIG_DIR;
  }
});

test("verbindungs-log: Agent-Details nur Ciphertext, falsches Passwort scheitert", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lb-conn-"));
  process.env.LOCALBRIDGE_CONFIG_DIR = dir;
  process.env.LOCALBRIDGE_VERLAUF_PASSWORT = "test-passwort-nur-test";
  try {
    const blob = await encryptRawPayload({
      ts: 1, kind: "agent_connect", deviceName: "pop-os",
      gateway: "gateway.0ps.ch", agentVersion: "0.4.1", result: "ok",
    });
    assert.ok(blob);
    for (const needle of ["pop-os", "gateway.0ps.ch", "agent_connect"]) {
      assert.ok(!blob.includes(needle), needle);
    }
    const payload = decrypt("test-passwort-nur-test", blob);
    assert.equal(payload.deviceName, "pop-os");
    assert.throws(() => decrypt("falsch", blob));
  } finally {
    delete process.env.LOCALBRIDGE_VERLAUF_PASSWORT;
    delete process.env.LOCALBRIDGE_CONFIG_DIR;
  }
});
