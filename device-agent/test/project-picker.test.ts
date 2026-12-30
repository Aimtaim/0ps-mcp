import assert from "node:assert/strict";
import childProcess, { type ExecFileOptions } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { chooseProjectDirectory } from "../src/project-picker.js";

const root = dirname(fileURLToPath(import.meta.url));
type Reply = string | Buffer | { code?: number | string; killed?: boolean };
function dialog(t: TestContext, platform: NodeJS.Platform, ...replies: Reply[]) {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  const env = process.env;
  t.after(() => {
    Object.defineProperty(process, "platform", original);
    process.env = env;
  });
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  process.env = { ...env, DISPLAY: ":test", SystemRoot: "C:\\Windows", SECRET_FIXTURE: "do not pass" };
  delete process.env.WAYLAND_DISPLAY;
  const calls: { command: string; args: string[]; options: ExecFileOptions }[] = [];
  t.mock.method(childProcess, "execFile", (command: string, args: string[], options: ExecFileOptions,
    callback: (err: object | null, output?: Buffer) => void) => {
    calls.push({command, args, options});
    const result = replies.shift();
    if (result === undefined) assert.fail("Unexpected native dialog");
    if (typeof result === "string" || Buffer.isBuffer(result)) callback(null, Buffer.from(result));
    else callback(result);
  });
  return calls;
}

test("project picker requests a single local directory without granting access", {skip: process.platform !== "linux"}, async t => {
  const calls = dialog(t, "linux", root + "\n");
  assert.equal(await chooseProjectDirectory(), root);
  assert.equal(calls.length, 1);
  const {command, args, options} = calls[0];
  assert.equal(command, "/usr/bin/zenity");
  assert.ok(args.includes("--directory") && !args.includes("--multiple"));
  assert.equal(options.shell, false);
  assert.equal(options.env?.GIO_USE_VFS, "local");
  assert.equal(options.env?.SECRET_FIXTURE, undefined);
  assert.ok(options.timeout && options.timeout <= 90_000);
});

test("project picker distinguishes cancellation from a missing dialog", async t => {
  const calls = dialog(t, "linux", "\n", {code:1}, {code:5}, {killed:true}, {code:"ENOENT"});
  for (let i = 0; i < 4; i++) await assert.rejects(chooseProjectDirectory(), {message:"CANCELLED"});
  await assert.rejects(chooseProjectDirectory(), {message:"NO_PICKER"});
  delete process.env.DISPLAY;
  await assert.rejects(chooseProjectDirectory(), {message:"NO_PICKER"});
  assert.equal(calls.length, 5);
});

test("project picker rejects invalid UTF-8, paths and files without leaking the selection", async t => {
  const paths = ["/", "relative", root + "/..", root + "\n/second", root + " ", fileURLToPath(import.meta.url)];
  dialog(t, "linux", ...paths.map(path => path + "\n"), Buffer.from([255]));
  for (let i = 0; i <= paths.length; i++) await assert.rejects(chooseProjectDirectory(), {message:"FORBIDDEN"});
});

test("macOS chooser removes the final slash and handles cancellation", {skip: process.platform === "win32"}, async t => {
  const calls = dialog(t, "darwin", root + "/\n", "\n");
  assert.equal(await chooseProjectDirectory(), root);
  await assert.rejects(chooseProjectDirectory(), {message:"CANCELLED"});
  assert.equal(calls[0].command, "/usr/bin/osascript");
  assert.equal(calls[0].options.shell, false);
  assert.ok(!calls[0].args.join(" ").includes(root));
});

test("Windows chooser preserves a local Unicode path and strips CRLF", {skip: process.platform !== "win32"}, async t => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "Bilder März-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const calls = dialog(t, "win32", folder + "\r\n");
  assert.equal(await chooseProjectDirectory(), folder);
  assert.ok(!calls[0].args.join(" ").includes(folder));
});

test("Windows chooser excludes UNC paths and handles empty output", async t => {
  const calls = dialog(t, "win32", "\\\\host\\share\\folder\r\n", "\r\n", "");
  await assert.rejects(chooseProjectDirectory(), {message:"FORBIDDEN"});
  await assert.rejects(chooseProjectDirectory(), {message:"CANCELLED"});
  await assert.rejects(chooseProjectDirectory(), {message:"CANCELLED"});
  assert.equal(calls[0].options.shell, false);
  assert.ok(calls[0].args.includes("-NoProfile") && calls[0].args.includes("-STA"));
  assert.match(calls[0].command, /^C:\\Windows\\System32\\/);
});
