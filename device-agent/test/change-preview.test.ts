import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareChange, previewBytes } from "../src/change-preview.js";

const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "0ps-preview-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "a.txt"), other = join(root, "b.txt");
  const prepare = (tool: string, args: Record<string, unknown>) => prepareChange(tool, args, [root], {});
  return { root, path, other, prepare };
}

test("new writes preserve absent state, verify detects a file created during confirmation", async t => {
  const { root, path, prepare } = await fixture(t);
  const plan = await prepare("write_file", { path, content: "Hallo\n" });
  assert.deepEqual(plan.data, Buffer.from("Hallo\n"));
  assert.deepEqual(plan.changes, [{ path, before: null, afterSha256: sha("Hallo\n") }]);
  assert.match(plan.preview, /\+ Hallo/);
  await plan.verify();
  assert.deepEqual(await readdir(root), []);
  await writeFile(path, "other app");
  await assert.rejects(plan.verify(), { code: "CONFLICT" });
  assert.equal(await readFile(path, "utf8"), "other app");
});

test("append is byte exact, backs up mode and bytes, and produces a binary summary", async t => {
  const { path, prepare } = await fixture(t);
  const before = Buffer.from([0, 255]), part = Buffer.from([3, 0, 5]);
  const after = Buffer.concat([before, part]);
  await writeFile(path, before);
  await chmod(path, 0o640);
  const args = { path, append: true, encoding: "base64", content: part.toString("base64"), expectedSha256: sha(before) };
  const plan = await prepare("write_file", args);
  assert.deepEqual(plan.data, after);
  assert.match(plan.preview, /Binary/);
  assert.equal(plan.changes[0].before, before.toString("base64"));
  if (process.platform !== "win32") assert.equal(plan.changes[0].mode, 0o640);
  assert.equal(plan.changes[0].afterSha256, sha(after));
  assert.equal((await prepare("write_file", { ...args, content: "" })).noChange, true);
  await plan.verify();
  assert.deepEqual(await readFile(path), before);
  await writeFile(path, Buffer.from([0, 254]));
  await assert.rejects(plan.verify(), { code: "CONFLICT" });
});

test("edits use literal replacements, preserve UTF-8/BOM and reject ambiguous or missing matches", async t => {
  const { path, prepare } = await fixture(t);
  const original = "\uFEFFÜber\r\nalt alt\r\n";
  await writeFile(path, original);
  const args = { path, oldText: "alt", newText: "$& $$ $1", expectedSha256: sha(original) };
  await assert.rejects(prepare("edit_file", args), { code: "BAD_ARGS" });
  await assert.rejects(prepare("edit_file", { ...args, oldText: "unknown" }), { code: "NOT_FOUND" });
  const plan = await prepare("edit_file", { ...args, replaceAll: true });
  assert.equal(plan.replacements, 2);
  assert.equal(plan.data.toString(), "\uFEFFÜber\r\n$& $$ $1 $& $$ $1\r\n");
  assert.match(plan.preview, /- alt alt/);
  assert.doesNotMatch(plan.preview, /Über/);
  const one = await prepare("edit_file", { ...args, oldText: "Über" });
  assert.equal(one.data.toString(), "\uFEFF$& $$ $1\r\nalt alt\r\n");
  assert.equal((await prepare("edit_file", { ...args, replaceAll: true, newText: "alt" })).noChange, true);
  assert.equal((await prepare("write_file", { path, overwrite: true, content: original })).noChange, true);
  assert.equal(await readFile(path, "utf8"), original);
});

test("copy and move verify both versions, but only move includes the source in rollback", async t => {
  const { path, other, prepare } = await fixture(t);
  await writeFile(path, "source");
  await writeFile(other, "target");
  const args = { source: path, destination: other, overwrite: true,
    expectedSha256: sha("source"), expectedDestinationSha256: sha("target") };
  for (const op of ["copy_file", "move_file"]) {
    await assert.rejects(prepare(op, { ...args, overwrite: false }), { code: "ALREADY_EXISTS" });
    await assert.rejects(prepare(op, { ...args, expectedSha256: sha("old") }), { code: "CONFLICT" });
    await assert.rejects(prepare(op, { ...args, expectedDestinationSha256: sha("old") }), { code: "CONFLICT" });
  }
  const copy = await prepare("copy_file", args);
  assert.deepEqual(copy.paths, [path, other]);
  assert.equal(copy.sha256, args.expectedSha256);
  assert.equal(copy.destinationSha256, args.expectedDestinationSha256);
  assert.equal(copy.data.toString(), "source");
  const move = await prepare("move_file", args);
  assert.deepEqual(move.changes.map(c => [c.path, Buffer.from(c.before, "base64").toString(), c.afterSha256]),
    [[path, "source", null], [other, "target", sha("source")]]);
  assert.deepEqual(copy.changes, move.changes.slice(1));
  await copy.verify();
  await move.verify();
  await writeFile(path, "edited");
  await assert.rejects(copy.verify(), { code: "CONFLICT" });
  await assert.rejects(move.verify(), { code: "CONFLICT" });
  await writeFile(path, "source");
  const next = await prepare("move_file", args);
  await rm(other);
  await assert.rejects(next.verify(), { code: "CONFLICT" });
  await assert.rejects(prepare("move_file", args), { code: "CONFLICT" });
});

test("replacement with identical content and a swapped parent are conflicts", async t => {
  const { root, path, other, prepare } = await fixture(t);
  await writeFile(path, "same");
  const plan = await prepare("delete_file", { path, confirm: true, expectedSha256: sha("same") });
  assert.equal(plan.changes[0].afterSha256, null);
  await rename(path, other);
  await writeFile(path, "same");
  await assert.rejects(plan.verify(), { code: "CONFLICT" });
  const dir = join(root, "folder");
  await mkdir(dir);
  const fresh = await prepare("write_file", { path: join(dir, "new"), content: "ok" });
  await rename(dir, join(root, "old-folder"));
  await mkdir(dir);
  await assert.rejects(fresh.verify(), { code: "CONFLICT" });
});

test("link, alias and outside paths are rejected", { skip: process.platform === "win32" }, async t => {
  const { root, path, other, prepare } = await fixture(t);
  await writeFile(path, "sample");
  await symlink(path, other);
  await assert.rejects(prepare("write_file", { path: other, overwrite: true, content: "x" }), { code: "FORBIDDEN" });
  await assert.rejects(prepare("move_file", { source: other, destination: path }), { code: "FORBIDDEN" });
  await rm(other);
  await symlink(root, other);
  await assert.rejects(prepare("write_file", { path: join(other, "new"), content: "x" }), { code: "FORBIDDEN" });
  await rm(other);
  await link(path, other);
  await assert.rejects(prepare("delete_file", { path, confirm: true }), { code: "FORBIDDEN" });
  await assert.rejects(prepare("write_file", { path: join(root, "..", "outside"), content: "x" }), { code: "FORBIDDEN" });
});

test("directories and oversized operations have metadata only, including unbounded append", async t => {
  const { root, path, other, prepare } = await fixture(t);
  const dir = join(root, "folder");
  await mkdir(dir);
  const move = await prepare("move_file", { source: dir, destination: other });
  const del = await prepare("delete_file", { path: dir, confirm: true });
  for (const plan of [move, del]) {
    assert.equal(plan.changes, null);
    assert.match(plan.preview, /Directory/);
    await plan.verify();
  }
  await writeFile(path, "not in preview");
  await truncate(path, 8 * 1024 * 1024 + 1);
  const append = await prepare("write_file", { path, append: true, content: "!" });
  assert.equal(append.changes, null);
  assert.equal(append.data, undefined);
  assert.match(append.preview, /8388609 B → 8388610 B/);
  assert.doesNotMatch(append.preview, /not in preview/);
  await append.verify();
  const copy = await prepare("copy_file", { source: path, destination: other });
  assert.equal(copy.changes, null);
  await truncate(path, 1);
  await assert.rejects(copy.verify(), { code: "CONFLICT" });
});

test("secret paths never yield rollback contents or preview text, even with an explicit grant", async t => {
  const { root, other, prepare } = await fixture(t);
  const path = join(root, ".env");
  await writeFile(path, "private marker");
  const args = { source: path, destination: other };
  await assert.rejects(prepare("copy_file", args), { code: "FORBIDDEN" });
  const plan = await prepareChange("copy_file", args, [root], { system: true, secrets: true });
  assert.equal(plan.changes, null);
  assert.doesNotMatch(plan.preview, /private marker/);
  assert.doesNotMatch(previewBytes(path, null, Buffer.from("private marker")), /private marker/);
});

test("previews are bounded, hide credentials before truncating and strip terminal controls", () => {
  for (const content of ['{"api_key":"private marker"}', "PASSWORD = private marker", "Bearer private marker",
    "-----BEGIN OPENSSH PRIVATE KEY-----\nprivate marker", "token:\n  private marker"]) {
    assert.doesNotMatch(previewBytes("a.txt", Buffer.from(content), Buffer.from("ok")), /private marker/);
  }
  const preview = previewBytes("a\u001b[2J.txt", Buffer.from("one"), Buffer.from(("x".repeat(300) + "\n").repeat(120) + "\u202e\u001b[2J"));
  assert.doesNotMatch(preview, /[\x00-\x09\x0b-\x1f\u202e]/);
  assert.ok(preview.length < 2300);
  assert.match(preview, /lines/);
  assert.match(previewBytes("b", Buffer.alloc(100_000), null), /Size only/);
});
