import { test, type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { completedPath, installService, launchdPlist, lingerEnabled, serviceFilePath, serviceStatus, startupNotes, systemdUnit, versionedNodePath, windowsInstallHint, windowsInstallIssue, windowsTaskScript, WINDOWS_TASK_MATCH, WINDOWS_TASK_SETTINGS } from "../src/service.js";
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
    assert.ok(script.includes("Test-PersonalTask $t " + (enabled ? "$true" : "$false")));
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
  assert.deepEqual(await startupPreference("enable", windows, yes, opts), result(true));
  assert.deepEqual(actions, ["enable", "disable", "enable"]);
  assert.deepEqual(await startupPreference("enable", { ...windows, configPath: "C:\\Bad’path\\agent.json" }, yes, opts), failed("unsupported"));
  opts.run = async () => "conflict";
  assert.deepEqual(await startupPreference("disable", windows, noPrompt, opts), failed("conflict"));
});

test("Windows CLI only creates a new task and preserves existing, disabled or conflicting ones", async t => {
  const { home, file, spec } = await fixture(t, "win32");
  const windows = { ...spec, nodePath:"C:\\Program Files\\node.exe", agentPath:"C:\\Test's Büro\\agent.js", configPath:"C:\\app\\config.json" };
  const ps = windowsTaskScript(windows);
  assert.ok(ps.includes("Get-ScheduledTask -TaskName $name -TaskPath '\\'"));
  assert.ok(ps.includes("if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }"));
  assert.ok(ps.includes("Test''s Büro"));
  assert.ok(ps.includes(WINDOWS_TASK_SETTINGS));
  assert.ok(ps.includes(WINDOWS_TASK_MATCH.join("\r\n")));
  assert.match(ps, /if \(\$null -ne \$t\)[^]*Test-PersonalTask \$t \$true[^]*'conflict'; return[^]*'existing'[^]*'disabled'[^]*return\r\n}\r\n\$action = New-ScheduledTaskAction/);
  assert.throws(() => windowsTaskScript({...windows, nodePath:"C:\\Test’s\\node.exe"}));
  for (const [stdout, issue] of [["existing",undefined],["disabled","task_disabled"],["conflict","task_conflict"]] as const) {
    const calls: string[][] = [];
    const result = await installService("win32", windows, home, {}, async (cmd, args) => {
      calls.push([cmd, ...args]);
      return {stdout:stdout+"\r\n"};
    });
    assert.deepEqual(calls, [["powershell.exe","-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",file]]);
    assert.equal(await readFile(file,"utf8"),"\uFEFF"+ps);
    assert.equal(result.ok, issue === undefined);
    assert.equal(result.issue, issue);
    assert.doesNotMatch(result.messages.join("\n"), /registriert und gestartet/);
  }
  for (const stdout of ["", "conflict\r\nexisting", 'Die Aufgabe "LocalBridge" startet 0ps bei der Anmeldung.']) {
    const result = await installService("win32", windows, home, {}, async () => ({stdout}));
    assert.equal(result.ok, stdout.startsWith("Die Aufgabe"));
  }
});

test("Windows preflight checks the exact CLI task without changing it and rejects ambiguous replies", async t => {
  const { spec, file } = await fixture(t, "win32");
  const windows = { ...spec, nodePath: "C:\\node.exe", agentPath: "C:\\profile\\app\\agent.js", configPath: "C:\\profile\\config.json" };
  const scripts: string[] = [];
  for (const [stdout, issue] of [
    ["missing", undefined], ["existing", undefined], ["disabled", "task_disabled"], ["conflict", "task_conflict"],
    ["missing\r\nconflict", "task_unavailable"], ["", "task_unavailable"],
  ] as const) {
    const result = await windowsInstallIssue(windows, async (cmd, args) => {
      assert.equal(cmd,"powershell.exe");
      assert.deepEqual(args.slice(0,-1),["-NoProfile","-NonInteractive","-Command"]);
      scripts.push(args.at(-1)!);
      return {stdout};
    });
    assert.equal(result, issue);
  }
  assert.equal(scripts.length, 6);
  for (const script of scripts) {
    assert.ok(script.includes(windows.agentPath));
    assert.match(script, /Get-ScheduledTask[^]*Test-PersonalTask \$t \$true[^]*'missing'$/);
    assert.doesNotMatch(script, /(?:New|Set|Start|Stop|Register|Unregister|Disable|Enable)-ScheduledTask|-Force/i);
    assert.ok(windowsTaskScript(windows).includes(script.slice(0,-"'missing'".length)));
  }
  assert.equal(await windowsInstallIssue(windows, async () => { throw Error("unavailable"); }), "task_unavailable");
  await assert.rejects(access(file), { code:"ENOENT" });
  for (const lang of ["de","en"] as const) {
    const hint = windowsInstallHint("task_disabled", lang);
    assert.match(hint, lang === "de" ? /Aufgabenplanung.*Aktivieren.*nächste Anmeldung/ : /Task Scheduler.*Enable.*next sign-in/);
    assert.doesNotMatch(hint, /0ps account|0ps-Konto/);
    for (const issue of ["task_conflict","task_unavailable"] as const) {
      assert.doesNotMatch(windowsInstallHint(issue, lang), /Aktivieren|Enable/i);
    }
  }
});

test("Windows startup rechecks task ownership after approval before enabling", async t => {
  const {opts, spec} = await fixture(t,"win32");
  const windows = {...spec,nodePath:"C:\\node.exe",agentPath:"C:\\app\\agent.js",configPath:"C:\\app\\config.json"};
  const scripts: string[] = [];
  opts.run = async (_cmd,args) => {
    scripts.push(args.at(-1)!);
    return scripts.length === 1 ? "off" : "conflict";
  };
  assert.deepEqual(await startupPreference("enable",windows,yes,opts),failed("conflict"));
  assert.equal(scripts.length,2);
  assert.ok(scripts.every(script => script.includes(WINDOWS_TASK_MATCH.join("\r\n"))));
  assert.match(scripts[1], /Get-ScheduledTask[^]*Test-PersonalTask \$t \$true[^]*'conflict'; exit[^]*Enable-ScheduledTask -InputObject \$t/);
});

// Only evaluate the pure match predicate against in-memory data. Never pass
// the service script, a task cmdlet, or the system identity to PowerShell.
test("Windows task ownership rejects a foreign account, ambiguous matches and unassigned triggers", {
  skip: process.platform !== "win32",
}, () => {
  const match = WINDOWS_TASK_MATCH.join("\r\n");
  assert.doesNotMatch(match, /ScheduledTask|WindowsIdentity|Invoke-|Start-|Stop-|Register-/i);
  const program = [
    "$ErrorActionPreference = 'Stop'",
    "$PSModuleAutoLoadingPreference = 'None'",
    "$name = 'LocalBridge'; $node = 'C:\\node.exe'; $arguments = '\"C:\\app\\agent.js\" \"run\" \"--config\" \"C:\\app\\config.json\"'",
    "$me = @{Name='DEMO\\Primary'; User=@{Value='S-1-5-21-1001'}}",
    match,
    "function Sample { return @{",
    "  TaskPath='\\'; TaskName=$name",
    "  Principal=@{UserId=$me.Name; LogonType='Interactive'; RunLevel='Limited'}",
    "  Actions=@(@{CimClass=@{CimClassName='MSFT_TaskExecAction'}; Execute=$node; Arguments=$arguments})",
    "  Triggers=@(@{CimClass=@{CimClassName='MSFT_TaskLogonTrigger'}; Enabled=$true; UserId=$me.User.Value})",
    "} }",
    "$t = Sample; if (!(Test-PersonalTask $t $true)) { throw 'own principal and SID' }",
    "$t = Sample; $t.Triggers[0].UserId = $null",
    "if ((Test-PersonalTask $t $true) -or !(Test-PersonalTask $t $false)) { throw 'legacy trigger' }",
    "$t = Sample; $t.Actions[0].Arguments = $arguments.Replace('C:\\app\\agent.js','C:\\startup-app\\agent.js')",
    "if ((Test-PersonalTask $t $true) -or !(Test-PersonalTask $t $false)) { throw 'different startup entry' }",
    "$t = Sample; $t.Actions[0].Execute = 'C:\\previous\\node.exe'",
    "if ((Test-PersonalTask $t $true) -or !(Test-PersonalTask $t $false)) { throw 'legacy path' }",
    "foreach ($change in @(",
    "  { $t.Principal.UserId='DEMO\\Other' }, { $t.Triggers[0].UserId='DEMO\\Other' },",
    "  { $t.Principal.RunLevel='Highest' }, { $t.Principal.LogonType='ServiceAccount' },",
    "  { $t.Triggers += $t.Triggers }, { $t.Actions += $t.Actions },",
    "  { $t.TaskPath='\\Other\\' }, { $t.Triggers[0].Enabled=$false },",
    "  { $t.Actions[0].Arguments += ' --other' }, { $t = @($t,$t) }",
    ")) {",
    "  $t = Sample; . $change",
    "  if ((Test-PersonalTask $t $true) -or (Test-PersonalTask $t $false)) { throw 'unexpected match' }",
    "}",
    "'ok'",
  ].join("\r\n");
  const shell = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  assert.equal(execFileSync(shell,["-NoProfile","-NonInteractive","-Command",program], {
    encoding:"utf8",timeout:10000,windowsHide:true,
  }).trim(),"ok");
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

test("autostart notes name a version-pinned Node.js and a Linux session without lingering", async () => {
  for (const path of [
    "/home/kim/.nvm/versions/node/v22.19.0/bin/node", "/Users/kim/.volta/tools/image/node/22.19.0/bin/node",
    "/opt/homebrew/Cellar/node/24.2.0/bin/node", "/usr/local/Cellar/node@22/22.19.0/bin/node",
    "/home/kim/.local/share/mise/installs/node/22/bin/node", "/home/kim/.asdf/installs/nodejs/22.19.0/bin/node",
    "/run/user/1000/fnm_multishells/123_456/bin/node", "/usr/local/n/versions/node/22.19.0/bin/node",
    "C:\\Users\\Kim\\AppData\\Roaming\\nvm\\v22.19.0\\node.exe", "C:\\Users\\Kim\\AppData\\Roaming\\fnm\\node-versions\\v22.19.0\\installation\\node.exe",
  ]) assert.equal(versionedNodePath(path), true, path);
  for (const path of ["/usr/bin/node", "/usr/local/bin/node", "/opt/homebrew/bin/node", "C:\\Program Files\\nodejs\\node.exe", "/snap/bin/node"])
    assert.equal(versionedNodePath(path), false, path);

  const nvm = "/home/kim/.nvm/versions/node/v22.19.0/bin/node";
  assert.deepEqual(startupNotes({ platform: "linux", nodePath: "/usr/bin/node", linger: true }, "en"), []);
  assert.deepEqual(startupNotes({ platform: "linux", nodePath: "/usr/bin/node" }, "en"), []);
  assert.deepEqual(startupNotes({ platform: "darwin", nodePath: "/opt/homebrew/bin/node", linger: false }, "de"), []);
  for (const lang of ["en", "de"] as const) {
    const [node, session, ...rest] = startupNotes({ platform: "linux", nodePath: nvm, linger: false }, lang);
    assert.deepEqual(rest, []);
    assert.ok(node.includes(nvm) && node.includes("npx @0ps/mcp install"));
    assert.ok(session.includes("loginctl enable-linger"));
  }
  assert.notEqual(startupNotes({ platform: "linux", nodePath: nvm }, "en")[0], startupNotes({ platform: "linux", nodePath: nvm }, "de")[0]);

  // Only Linux asks loginctl, with a plain account name, and an unclear answer stays undefined.
  const calls: string[][] = [];
  const answer = (stdout: string) => async (cmd: string, args: string[]) => { calls.push([cmd, ...args]); return { stdout }; };
  assert.equal(await lingerEnabled("kim", "linux", answer("yes\n")), true);
  assert.equal(await lingerEnabled("kim", "linux", answer("no\n")), false);
  assert.equal(await lingerEnabled("kim", "linux", answer("")), undefined);
  assert.equal(await lingerEnabled("kim", "linux", async () => { throw new Error("no loginctl"); }), undefined);
  assert.deepEqual(calls[0], ["loginctl", "show-user", "kim", "--property=Linger", "--value"]);
  calls.length = 0;
  assert.equal(await lingerEnabled("kim", "darwin", answer("no")), undefined);
  assert.equal(await lingerEnabled("kim; rm -rf", "linux", answer("no")), undefined);
  assert.deepEqual(calls, []);
});

test("a background start gets the folders of a normal shell, and the status names the log", async () => {
  const present = (dirs: string[]) => (dir: string) => dirs.includes(dir);
  const nvm = "/home/kim/.nvm/versions/node/v22.19.0/bin";
  // systemd: the bare path gains the agent's own Node.js in front and the usual folders that exist.
  assert.equal(completedPath("/usr/bin:/bin", nvm + "/node", "/home/kim", "linux",
    present(["/home/kim/.local/bin", "/usr/local/bin", "/snap/bin", "/usr/bin", "/bin", "/usr/sbin"])),
    nvm + ":/usr/bin:/bin:/home/kim/.local/bin:/usr/local/bin:/snap/bin:/usr/sbin");
  // launchd: Homebrew is found, also without any path at all.
  assert.equal(completedPath(undefined, "/opt/homebrew/bin/node", "/Users/kim", "darwin",
    present(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"])), "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");
  // A complete path from a terminal keeps its order, and nothing is added twice.
  const shell = nvm + ":/home/kim/.local/bin:/usr/local/bin:/usr/bin:/bin";
  assert.equal(completedPath(shell, nvm + "/node", "/home/kim", "linux", present(shell.split(":"))), shell);
  // Windows tasks get the user's own environment.
  assert.equal(completedPath("C:\\Windows", "C:\\node\\node.exe", "C:\\Users\\Kim", "win32", () => true), "C:\\Windows");
  assert.equal(completedPath(undefined, "C:\\node\\node.exe", "C:\\Users\\Kim", "win32", () => true), undefined);

  const runner = async (_cmd: string, args: string[]) => ({ stdout: args[1] === "is-active" ? "active\n" : "enabled\n" });
  const lines = await serviceStatus("linux", "/home/kim", {}, runner, "en");
  assert.ok(lines.includes("Log:         journalctl --user -u localbridge.service -e"), lines.join(" | "));
  const stopped = await serviceStatus("linux", "/home/kim", {}, async () => ({ stdout: "" }), "en");
  assert.equal(stopped.some(line => line.includes("journalctl")), false);
});
