import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleRecovery } from "../src/recovery.js";
import { prepareRecovery, recoverySettings, type RecoveryChange, type RecoverySummary } from "../src/recovery-store.js";
import { decryptRawPayload } from "../src/verlauf-crypto.js";

const deviceId = "fixture-device";
const settings = { enabled: true, days: 5, maxMiB: 12 };
const change = (path: string, before: string | null, after: string | null): RecoveryChange => ({
  path, before: before === null ? null : Buffer.from(before).toString("base64"), mode: 0o640,
  afterSha256: after === null ? null : createHash("sha256").update(after).digest("hex"),
});

async function fixture(t: TestContext, enable = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "0ps-private-restore-")));
  const env = {
    LOCALBRIDGE_CONFIG_DIR: join(root, "config"),
    LOCALBRIDGE_VERLAUF_PASSWORT: "test-only",
    LOCALBRIDGE_VERLAUF_PASSWORT_FILE: join(root, "unused"),
    LOCALBRIDGE_VERLAUF_SALT_FILE: join(root, "fixture-salt"),
  };
  const previous = Object.keys(env).map(key => [key, process.env[key]]);
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  const dir = join(root, "work"), a = join(dir, "personal-note.txt"), b = join(dir, "second.txt");
  await mkdir(dir);
  await writeFile(env.LOCALBRIDGE_VERLAUF_SALT_FILE, Buffer.alloc(32, 1).toString("base64url"));
  const prompts: string[] = [];
  const ctx = {
    deviceId, allowedDirs: [dir], trashDir: join(root, "trash"), canWrite: true,
    active: (): boolean => true,
    confirm: async (message: string): Promise<boolean> => { prompts.push(message); return true; },
  };
  const run = (action: string, ids?: string[], more: Record<string, unknown> = {}) =>
    handleRecovery({ action, ids, allowedDirs: [dir], ...more }, ctx);
  if (enable) {
    assert.deepEqual(await run("configure", undefined, { settings }), { ok: true });
    prompts.length = 0;
  }
  const add = async (changes: RecoveryChange[], group?: string) => {
    const result = await prepareRecovery(deviceId, "edit_file", changes, group);
    assert.ok(result);
    await result.commit();
    return result.id;
  };
  return { root, dir, a, b, prompts, ctx, run, add };
}

test("settings are validated and confirmed locally, including when write access is unavailable", async t => {
  const { ctx, run, prompts } = await fixture(t, false);
  const initial = await run("list");
  assert.deepEqual(initial, { ok: true, settings: { enabled: false, days: 7, maxMiB: 100 } });
  await assert.rejects(run("configure", undefined, { settings: { ...settings, days: 0 } }), { code: "BAD_ARGS" });
  assert.equal(prompts.length, 0);
  ctx.canWrite = false;
  await run("configure", undefined, { settings, deviceId: "wrong-device" });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /5 Tage, 12 MiB/);
  assert.deepEqual(await recoverySettings(deviceId), settings);
  assert.equal((await recoverySettings("wrong-device")).enabled, false);
  ctx.confirm = async () => false;
  await assert.rejects(run("configure", undefined, { settings: { ...settings, enabled: false } }), { code: "PERMISSION_DENIED" });
  ctx.confirm = async () => { ctx.active = () => false; return true; };
  await assert.rejects(run("configure", undefined, { settings: { ...settings, enabled: false } }), { code: "FORBIDDEN" });
  assert.deepEqual(await recoverySettings(deviceId), settings);
});

test("only encrypted summaries and previews leave the device and restore needs local confirmation", async t => {
  const { a, prompts, run, add, ctx } = await fixture(t);
  await writeFile(a, "new content");
  const id = await add([change(a, "old content", "new content")]);
  const list = await run("list"), preview = await run("preview", [id]);
  for (const response of [list, preview]) {
    assert.equal(response.ok, true);
    assert.equal(typeof response.blob, "string");
    assert.doesNotMatch(JSON.stringify(response), /personal-note|old content|new content/);
  }
  const { records } = await decryptRawPayload<{ records: RecoverySummary[] }>(list.blob as string);
  assert.equal(records[0].id, id);
  assert.deepEqual(records[0].paths, [a]);
  assert.ok(!("changes" in records[0]));
  const decoded = await decryptRawPayload<{ preview: string }>(preview.blob as string);
  assert.match(decoded.preview, /- new content\n\+ old content/);
  assert.equal(prompts.length, 0);
  assert.equal(await readFile(a, "utf8"), "new content");
  ctx.canWrite = false;
  await assert.rejects(run("restore", [id]), { code: "FORBIDDEN" });
  assert.equal(prompts.length, 0);
  ctx.canWrite = true;
  assert.deepEqual(await run("restore", [id]), { ok: true });
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].includes(decoded.preview));
  assert.equal(await readFile(a, "utf8"), "old content");
  if (process.platform !== "win32") assert.equal((await lstat(a)).mode & 0o777, 0o640);
  await assert.rejects(run("restore", [id]), { code: "CONFLICT" });
});

test("undoing a move recreates its source and sends the created destination to trash", async t => {
  const { a, b, ctx, add, run } = await fixture(t);
  await writeFile(b, "moved");
  const id = await add([change(a, "moved", null), change(b, null, "moved")]);
  await run("restore", [id]);
  assert.equal(await readFile(a, "utf8"), "moved");
  await assert.rejects(lstat(b), { code: "ENOENT" });
  assert.equal(await readFile(join(ctx.trashDir, "second.txt"), "utf8"), "moved");
});

test("the recorded order folds repeated paths and refuses incomplete or mixed groups", async t => {
  const { a, b, add, run, prompts } = await fixture(t);
  await writeFile(a, "v3");
  await writeFile(b, "unrelated");
  const first = await add([change(a, "v0", "v1")], "group-a");
  await new Promise(resolve => setTimeout(resolve, 3));
  const second = await add([change(a, "v1", "v2")], "group-a");
  await new Promise(resolve => setTimeout(resolve, 3));
  const third = await add([change(a, "v2", "v3")], "group-a");
  const other = await add([change(b, null, "unrelated")], "group-b");
  for (const ids of [[first, second], [third, third], [first, second, third, other], []])
    await assert.rejects(run("restore", ids), { code: "BAD_ARGS" });
  assert.equal(prompts.length, 0);
  await run("restore", [first, third, second]);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /- v3\n\+ v0/);
  assert.doesNotMatch(prompts[0], /v1|v2/);
  assert.equal(await readFile(a, "utf8"), "v0");
  assert.equal(await readFile(b, "utf8"), "unrelated");
});

test("a broken chain cannot overwrite an intervening change", async t => {
  const { a, run, add, prompts } = await fixture(t);
  await writeFile(a, "current");
  const first = await add([change(a, "initial", "before")], "break");
  const last = await add([change(a, "external", "current")], "break");
  await assert.rejects(run("restore", [first, last]), { code: "CONFLICT" });
  assert.equal(prompts.length, 0);
  assert.equal(await readFile(a, "utf8"), "current");
});

test("both grant sets and secret restrictions apply to summaries, previews and restores", async t => {
  const { dir, a, add, run, ctx, prompts } = await fixture(t);
  const other = join(dir, "other");
  await mkdir(other);
  await writeFile(a, "now");
  const id = await add([change(a, "before", "now")]);
  const secret = await add([change(join(dir, ".env"), "private", null)]);
  for (const allowedDirs of [[other], [], undefined]) {
    assert.ok(!("blob" in await run("list", undefined, { allowedDirs })));
    await assert.rejects(run("preview", [id], { allowedDirs }), { code: "FORBIDDEN" });
  }
  await assert.rejects(run("restore", [secret]), { code: "FORBIDDEN" });
  ctx.allowedDirs = [other];
  assert.ok(!("blob" in await run("list")));
  await assert.rejects(run("restore", [id]), { code: "FORBIDDEN" });
  assert.equal(prompts.length, 0);
});

test("re-checks after confirmation prevent any write if one of the paths or access changes", async t => {
  const { a, b, add, run, ctx } = await fixture(t);
  await writeFile(a, "new a");
  await writeFile(b, "new b");
  const id = await add([change(a, "old a", "new a"), change(b, "old b", "new b")]);
  ctx.confirm = async () => false;
  await assert.rejects(run("restore", [id]), { code: "PERMISSION_DENIED" });
  ctx.confirm = async () => { ctx.active = () => false; return true; };
  await assert.rejects(run("restore", [id]), { code: "FORBIDDEN" });
  ctx.active = () => true;
  ctx.confirm = async () => { await writeFile(b, "external"); return true; };
  await assert.rejects(run("restore", [id]), { code: "CONFLICT" });
  assert.equal(await readFile(a, "utf8"), "new a");
  assert.equal(await readFile(b, "utf8"), "external");
  if (process.platform !== "win32") {
    await rm(b);
    await symlink(a, b);
    await assert.rejects(run("restore", [id]), { code: "FORBIDDEN" });
    assert.equal(await readFile(a, "utf8"), "new a");
  }
});

test("a later trash failure rolls back already restored bytes", async t => {
  const { a, b, add, run, ctx } = await fixture(t);
  await writeFile(a, "new a");
  await writeFile(b, "new b");
  await writeFile(ctx.trashDir, "file blocking the synthetic trash directory");
  const id = await add([change(a, "old a", "new a"), change(b, null, "new b")]);
  await assert.rejects(run("restore", [id]));
  assert.equal(await readFile(a, "utf8"), "new a");
  assert.equal(await readFile(b, "utf8"), "new b");
});
