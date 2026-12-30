import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { pickFolder } from "../src/folder-picker.js";

const down = "\x1b[B", up = "\x1b[A", left = "\x1b[D", right = "\x1b[C";
async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "0ps-picker-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "App", "With  spaces"), { recursive: true });
  await mkdir(join(root, "Beta"));
  return root;
}

function terminal(root: string, keys: string, columns = 80, rows = 24) {
  const input = Object.assign(new PassThrough(), {
    isTTY:true, isRaw:false, setRawMode(raw: boolean) { this.isRaw = raw; return this; }
  }) as unknown as typeof process.stdin;
  const output = Object.assign(new PassThrough(), { isTTY:true, columns, rows }) as unknown as typeof process.stderr;
  const frames: string[] = [];
  output.on("data", buf => {
    const text = buf.toString();
    if (text.includes("\n")) frames.push(text);
    if (frames.length === 1 && keys) {
      const data = keys;
      keys = "";
      input.write(data);
    }
  });
  const run = (lang: "de" | "en" = "de", env: NodeJS.ProcessEnv = { NO_COLOR: "1" }) =>
    pickFolder(lang, {isTty:true, env}, {input, output, start: () => root});
  function clean() {
    assert.equal(input.isRaw, false);
    assert.equal(input.isPaused(), true);
    assert.equal(input.listenerCount("keypress"), 0);
    assert.equal(output.listenerCount("resize"), 0);
  }
  return {run, clean, frames, input, output};
}

test("arrows navigate, left restores the child highlight, Enter preserves the exact path", async t => {
  const root = await fixture(t);
  const tty = terminal(root, down + right + left + down + up + right + down + "\r");
  assert.equal(await tty.run(), join(root, "App", "With  spaces"));
  assert.match(tty.frames[0], /> Diesen Ordner/);
  assert.match(tty.frames[3], /> App/);
  tty.clean();
});

test("Ctrl+C, Esc and EOF cancel without leaving stdin raw or a prompt handler behind", async t => {
  const root = await fixture(t);
  for (const keys of ["\x03", "\x1b", ""]) {
    const tty = terminal(root, keys);
    if (!keys) tty.output.once("data", () => tty.input.end());
    assert.equal(await tty.run("en"), undefined);
    assert.match(tty.frames[0], /Enter pick/);
    tty.clean();
  }
});

test("resize cancels safely and restores the previous raw mode", async t => {
  const tty = terminal(await fixture(t), "");
  tty.input.isRaw = true;
  tty.output.once("data", () => tty.output.emit("resize"));
  assert.equal(await tty.run(), undefined);
  assert.equal(tty.input.isRaw, true);
  assert.equal(tty.input.listenerCount("keypress"), 0);
});

test("arrow picker hides links, files, private and untrusted names", async t => {
  const root = await fixture(t);
  await writeFile(join(root, "not-a-folder"), "");
  await mkdir(join(root, ".hidden"));
  await mkdir(join(root, "secrets"));
  if (process.platform !== "win32") {
    await mkdir(join(root, "bad\x1b[2J"));
    await mkdir(join(root, "bad\u202e"));
    await symlink(join(root, "Beta"), join(root, "link"));
  }
  const tty = terminal(root, down + "\r");
  assert.equal(await tty.run(), join(root, "App"));
  assert.doesNotMatch(tty.frames.join(""), /not-a-folder|\.hidden|secrets|bad|link|\x1b/);
});

test("a link swapped in after enumeration cannot be selected", { skip: process.platform === "win32" }, async t => {
  const root = await fixture(t);
  const tty = terminal(root, "");
  tty.output.once("data", async () => {
    await rm(join(root, "App"), {recursive:true});
    await symlink(join(root, "Beta"), join(root, "App"));
    tty.input.write(down + "\r" + "q");
  });
  assert.equal(await tty.run(), undefined);
  assert.match(tty.frames.at(-1)!, /nicht verfügbar/);
  tty.clean();
});

test("narrow terminals scroll and truncate wide labels without altering the selected path", async t => {
  const root = await fixture(t);
  const path = join(root, "Z" + "日".repeat(24));
  await mkdir(path);
  const tty = terminal(root, "\x1b[F\r", 24, 7);
  assert.equal(await tty.run(), path);
  assert.match(tty.frames.at(-1)!, /> Z日.*\.\.\./);
  for (const frame of tty.frames) {
    const lines = frame.split("\n");
    assert.ok(lines.length < 7);
    for (const line of lines) assert.ok(line.replaceAll("日", "..").length < 24);
  }
});

test("no raw input or path output in a pipe, plain output or a tiny terminal", async t => {
  const root = await fixture(t);
  const pipe = terminal(root, "");
  pipe.input.isTTY = false;
  assert.equal(await pipe.run(), undefined);
  assert.equal(pipe.frames.length, 0);
  for (const cols of [20, 80]) {
    const tty = terminal(root, "", cols);
    const raw = t.mock.method(tty.input, "setRawMode");
    assert.equal(await tty.run("de", { NO_COLOR:"1", TERM:cols === 80 ? "dumb" : "xterm" }), undefined);
    assert.equal(raw.mock.callCount(), 0);
    assert.match(tty.frames[0], /Ordnerpfad/);
    assert.ok(!tty.frames.join("").includes(root));
  }
});
