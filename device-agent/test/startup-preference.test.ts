import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { launchdPlist, serviceFilePath, systemdUnit, WINDOWS_TASK_SETTINGS } from "../src/service.js";
import { startupPreference } from "../src/startup-preference.js";

const yes = async () => true;
const noPrompt = async () => { assert.fail("unexpected confirmation"); };
const failed = (code: string) => ({ ok: false, code: "startup_" + code });
const result = (enabled: boolean) => ({ ok: true, enabled });

async function fixture(t: TestContext, platform = "linux") {
  const home = await mkdtemp(join(tmpdir(), "0ps-login-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const spec = {
    nodePath: "/opt/node/bin/node", agentPath: "/opt/0ps app/agent.js",
    gateway: "https://gateway.0ps.ch", configPath: "/home/test/my config.json",
  };
  const file = serviceFilePath(platform, home, {});
  const changes: string[] = [];
  const state = { enabled: false, alternate: "", overrides: "" };
  const opts = {
    home, env: {}, platform,
    async run(command: string, args: string[]) {
      if (platform === "darwin") {
        assert.equal(command, "launchctl");
        assert.equal(args[0], "print-disabled");
        return state.overrides;
      }
      assert.equal(command, "systemctl");
      assert.equal(args[0], "--user");
      if (args[1] === "list-unit-files") {
        const exists = await access(file).then(() => true, () => false);
        return (exists ? "localbridge.service " + (state.enabled ? "enabled" : "disabled") + "\n" : "") + state.alternate;
      }
      if (args[1] === "show") return state.overrides;
      assert.deepEqual(args, ["--user", "--no-reload", state.enabled ? "disable" : "enable", "localbridge.service"]);
      changes.push(args[2]);
      state.enabled = args[2] === "enable";
      return "";
    },
  };
  return { home, file, spec, opts, changes, state };
}

test("startup: querying, declining and no-op leave the user directory untouched", async t => {
  const { file, spec, opts, changes } = await fixture(t);
  assert.deepEqual(await startupPreference("status", spec, noPrompt, opts), result(false));
  assert.deepEqual(await startupPreference("disable", spec, noPrompt, opts), result(false));
  assert.deepEqual(await startupPreference("enable", spec, async () => false, opts), failed("declined"));
  assert.deepEqual(await startupPreference("enable", spec, async () => undefined, opts), failed("declined"));
  await assert.rejects(access(dirname(file)), { code: "ENOENT" });
  assert.deepEqual(changes, []);
});

test("startup: only change the personal systemd login setting after approval", async t => {
  const { file, spec, opts, changes } = await fixture(t);
  let approvals = 0;
  const approve = async () => {
    assert.equal(approvals, changes.length);
    approvals++;
    return true;
  };
  assert.deepEqual(await startupPreference("enable", spec, approve, opts), result(true));
  assert.equal(await readFile(file, "utf8"), systemdUnit(spec));
  assert.deepEqual(await startupPreference("enable", spec, noPrompt, opts), result(true));
  assert.deepEqual(await startupPreference("status", spec, noPrompt, opts), result(true));
  const next = { ...spec, agentPath: "/opt/new/agent.js", nodePath: "/opt/new/node" };
  assert.deepEqual(await startupPreference("disable", next, approve, opts), result(false));
  assert.equal(approvals, 2);
  assert.deepEqual(changes, ["enable", "disable"]);
  assert.equal(await readFile(file, "utf8"), systemdUnit(spec));
});

test("startup: Linux unit stays byte-compatible with the strict 0.4.68 profile check", async t => {
  const { file, spec, opts, changes } = await fixture(t);
  // Do not derive this fixture from the generator. Older agents compare every
  // byte, including the description, quoting, blank lines and final newline.
  const original = `[Unit]
Description=LocalBridge Device Agent
After=network-online.target

[Service]
ExecStart="/opt/node/bin/node" "/opt/0ps app/agent.js" "run" "--gateway" "https://gateway.0ps.ch" "--config" "/home/test/my config.json"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
  assert.equal(systemdUnit(spec), original);
  assert.deepEqual(await startupPreference("enable", spec, yes, opts), result(true));
  assert.equal(await readFile(file, "utf8"), original);
  assert.deepEqual(await startupPreference("status", spec, noPrompt, opts), result(true));
  assert.deepEqual(await startupPreference("disable", spec, yes, opts), result(false));
  assert.deepEqual(await startupPreference("status", spec, noPrompt, opts), result(false));
  assert.equal(await readFile(file, "utf8"), original);
  for (const changed of [original.replace("LocalBridge", "0ps MCP"), original + "ExecStartPost=/bin/true\n",
      original.replace(spec.configPath, "/tmp/other.json")]) {
    await writeFile(file, changed);
    assert.deepEqual(await startupPreference("status", spec, noPrompt, opts), failed("conflict"));
    assert.deepEqual(await startupPreference("enable", spec, noPrompt, opts), failed("conflict"));
    assert.equal(await readFile(file, "utf8"), changed);
  }
  assert.deepEqual(changes, ["enable", "disable"]);
});

test("startup: reject another profile, foreign units, overrides and symlinks", async t => {
  const { home, file, spec, opts, state, changes } = await fixture(t);
  state.alternate = "localbridge-agent.service enabled";
  assert.deepEqual(await startupPreference("enable", spec, noPrompt, opts), failed("conflict"));
  state.alternate = "localbridge-agent.service transient";
  await mkdir(dirname(file), { recursive: true });
  const other = systemdUnit({ ...spec, configPath: "/tmp/elsewhere.json" });
  await writeFile(file, other);
  assert.deepEqual(await startupPreference("disable", spec, noPrompt, opts), failed("conflict"));
  assert.equal(await readFile(file, "utf8"), other);
  await writeFile(file, systemdUnit(spec));
  state.overrides = "/etc/systemd/user/localbridge.service.d/extra.conf";
  assert.deepEqual(await startupPreference("enable", spec, noPrompt, opts), failed("conflict"));
  await rm(file);
  state.overrides = "";
  await symlink(join(home, "does-not-exist"), file);
  assert.deepEqual(await startupPreference("enable", spec, noPrompt, opts), failed("conflict"));
  await rm(file);
  await rm(dirname(file), { recursive: true });
  await symlink(home, dirname(file), "dir");
  assert.deepEqual(await startupPreference("enable", spec, noPrompt, opts), failed("conflict"));
  assert.deepEqual(changes, []);
});

test("startup: another installation during confirmation is never replaced", async t => {
  const { file, spec, opts, changes } = await fixture(t);
  const approve = async () => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "changed");
    return true;
  };
  assert.deepEqual(await startupPreference("enable", spec, approve, opts), failed("conflict"));
  assert.equal(await readFile(file, "utf8"), "changed");
  assert.deepEqual(changes, []);
});

test("startup: macOS changes the plist without loading or unloading the job", async t => {
  const { file, spec, opts, state } = await fixture(t, "darwin");
  state.overrides = '"ch.0ps.localbridge" => disabled';
  assert.deepEqual(await startupPreference("enable", spec, noPrompt, opts), failed("conflict"));
  state.overrides = "";
  assert.deepEqual(await startupPreference("enable", spec, yes, opts), result(true));
  assert.equal(await readFile(file, "utf8"), launchdPlist(spec));
  assert.deepEqual(await startupPreference("disable", spec, async () => false, opts), failed("declined"));
  assert.deepEqual(await startupPreference("status", spec, noPrompt, opts), result(true));
  assert.deepEqual(await startupPreference("disable", spec, yes, opts), result(false));
  await assert.rejects(access(file), { code: "ENOENT" });
});

test("startup: Windows uses an interactive personal login trigger and no forced replacements", async t => {
  const { opts, spec } = await fixture(t, "win32");
  const windows = { ...spec, agentPath: "C:\\User's apps\\agent.js", nodePath: "C:\\node.exe", configPath: "C:\\cfg\\agent.json" };
  const actions: string[] = [];
  let enabled = false;
  opts.run = async (cmd, args) => {
    assert.equal(cmd, "powershell.exe");
    assert.deepEqual(args.slice(0, -1), ["-NoProfile", "-NonInteractive", "-Command"]);
    const script = args.at(-1)!;
    assert.doesNotMatch(script, /(?:Start|Stop|Unregister)-ScheduledTask|-Force|-ExecutionPolicy/i);
    assert.match(script, /OwnAccount \$t\.Principal\.UserId/);
    assert.match(script, /User''s apps/);
    if (!script.includes("'changed'")) {
      assert.doesNotMatch(script, /(?:Register|Enable|Disable|New)-ScheduledTask/);
      return enabled ? "on" : "off";
    }
    enabled = script.includes("Enable-ScheduledTask");
    if (enabled) {
      assert.match(script, /-AtLogOn -User \$me\.Name/);
      assert.match(script, /-LogonType Interactive -RunLevel Limited/);
      assert.ok(script.includes(WINDOWS_TASK_SETTINGS));
    } else assert.match(script, /Disable-ScheduledTask/);
    actions.push(enabled ? "enable" : "disable");
    return "changed";
  };
  assert.deepEqual(await startupPreference("enable", windows, async () => false, opts), failed("declined"));
  assert.deepEqual(actions, []);
  assert.deepEqual(await startupPreference("enable", windows, yes, opts), result(true));
  assert.deepEqual(await startupPreference("disable", windows, yes, opts), result(false));
  assert.deepEqual(actions, ["enable", "disable"]);
  assert.deepEqual(await startupPreference("enable", { ...windows, configPath: "C:\\Bad’path\\agent.json" }, yes, opts), failed("unsupported"));
  opts.run = async () => "conflict";
  assert.deepEqual(await startupPreference("disable", windows, noPrompt, opts), failed("conflict"));
});

test("startup: reject unsupported paths and temporary installs, keep diagnostic output local", async t => {
  const { spec, opts } = await fixture(t);
  for (const configPath of ["relative", "/path\nx", "/path/%u", "/path/$HOME"]) {
    assert.deepEqual(await startupPreference("enable", { ...spec, configPath }, noPrompt, opts), failed("unsupported"));
  }
  assert.deepEqual(await startupPreference("enable", { ...spec, agentPath: "/a/_npx/b/agent.js" }, noPrompt, opts), failed("install_required"));
  assert.deepEqual(await startupPreference("enable", spec, noPrompt, { ...opts, platform: "other" }), failed("unsupported"));
  opts.run = async () => { throw new Error("diagnostics"); };
  assert.deepEqual(await startupPreference("status", spec, noPrompt, opts), failed("failed"));
});
