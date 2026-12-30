// Login preference for the current personal profile. The install/uninstall
// commands also start or stop the agent and must never be called from here.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, win32 } from "node:path";
import { promisify } from "node:util";
import { gatewayAddress } from "./cli.js";
import {
  LAUNCHD_LABEL, SYSTEMD_UNIT, SYSTEMD_UNIT_CANDIDATES, WINDOWS_TASK, WINDOWS_TASK_SETTINGS,
  launchdPlist, psQuote, serviceFilePath, systemdUnit, windowsTaskArguments, type ServiceSpec,
} from "./service.js";

type Action = "status" | "enable" | "disable";
type Result = { ok: true; enabled: boolean } | { ok: false; code: string };
type Options = {
  platform: string;
  home: string;
  env: NodeJS.ProcessEnv;
  run: (command: string, args: string[]) => Promise<string>;
};

const defaults: Options = {
  platform: process.platform, home: homedir(), env: process.env,
  run: async (command, args) => (await promisify(execFile)(command, args, {
    timeout: 5000, windowsHide: true, maxBuffer: 128 * 1024,
  })).stdout.trim(),
};

class Conflict extends Error {}
const conflict = (): never => { throw new Conflict(); };

function validSpec(spec: ServiceSpec, platform: string): boolean {
  const paths = [spec.nodePath, spec.agentPath, spec.configPath];
  const path = platform === "win32" ? win32 : { isAbsolute };
  if (!paths.every(p => typeof p === "string" && path.isAbsolute(p) && !/[\p{Cc}"]/u.test(p))) return false;
  if (platform === "linux" && [...paths, spec.gateway].some(p => /[%$]/.test(p))) return false;
  // PowerShell treats typographic quotation marks as string delimiters.
  if (platform === "win32" && paths.some(p => /[\u2018-\u201f]/.test(p))) return false;
  try { return gatewayAddress(spec.gateway) === spec.gateway; } catch { return false; }
}

// A previous installation may use an older Node or agent path. Only accept
// the exact generated layout with this gateway and this configuration.
function sameProfile(text: string, spec: ServiceSpec, linux: boolean): boolean {
  const match = linux
    ? /^ExecStart="(\/[^"\n\\]+\/node)" "(\/[^"\n\\]+\/agent\.js)" /m.exec(text)
    : /<array>\n    <string>(\/[^<>\n&]+\/node)<\/string>\n    <string>(\/[^<>\n&]+\/agent\.js)<\/string>/.exec(text);
  if (!match) return false;
  const old = { ...spec, nodePath: match[1], agentPath: match[2] };
  return text === (linux ? systemdUnit(old) : launchdPlist(old));
}

// Only follow the locally configured home or XDG root. A redirected
// LaunchAgents or systemd/user directory may belong to another profile.
async function readDefinition(file: string): Promise<string | null> {
  for (const directory of [dirname(dirname(file)), dirname(file)]) {
    try {
      if (!(await lstat(directory)).isDirectory()) return conflict();
    } catch (err) {
      if (err.code === "ENOENT") return null;
      throw err;
    }
  }
  const found = await lstat(file).catch(err => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (!found) return null;
  if (!found.isFile() || found.nlink !== 1 || found.size > 64 * 1024 ||
      (process.getuid && found.uid !== process.getuid())) return conflict();
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (opened.dev !== found.dev || opened.ino !== found.ino) return conflict();
    return await handle.readFile("utf8");
  } finally { await handle.close(); }
}

async function unix(action: Action, spec: ServiceSpec, opts: Options): Promise<boolean> {
  const { platform, home, env, run } = opts;
  const linux = platform === "linux";
  const file = serviceFilePath(platform, home, env);
  if (!isAbsolute(file)) return conflict();
  const expected = linux ? systemdUnit(spec) : launchdPlist(spec);
  const content = await readDefinition(file);
  if (content !== null && content !== expected && !sameProfile(content, spec, linux)) return conflict();
  let enabled = content !== null;
  if (linux) {
    const rows = await run("systemctl", ["--user", "list-unit-files", "--no-legend", "--no-pager", ...SYSTEMD_UNIT_CANDIDATES]);
    const states = new Map(rows.trim().split("\n").map(row => row.trim().split(/\s+/, 2) as [string, string]));
    const state = states.get(SYSTEMD_UNIT);
    const legacy = states.get(SYSTEMD_UNIT_CANDIDATES[1]);
    if (legacy && !["disabled", "transient"].includes(legacy)) return conflict();
    if (content === null ? !!state : !["enabled", "disabled"].includes(state)) return conflict();
    if (state && await run("systemctl", ["--user", "show", "--property=DropInPaths", "--value", SYSTEMD_UNIT])) return conflict();
    enabled = state === "enabled";
  } else {
    const overrides = await run("launchctl", ["print-disabled", "gui/" + (process.getuid?.() ?? 501)]);
    if (overrides.split("\n").some(row => row.includes('"' + LAUNCHD_LABEL + '"') && /=>\s*(?:true|disabled)/i.test(row))) return conflict();
  }
  if (action === "status" || enabled === (action === "enable")) return enabled;
  if (action === "enable") {
    if (content !== null && content !== expected) return conflict();
    if (content === null) {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, expected, { flag: "wx", mode: 0o600 });
    }
  } else if (!linux) {
    // launchd reads this plist at login. Removing it leaves the loaded job alone.
    await unlink(file);
  }
  if (linux) await run("systemctl", ["--user", "--no-reload", action, SYSTEMD_UNIT]);
  return unix("status", spec, opts);
}

// Read and check the task in the same PowerShell invocation as any change.
// Only create absent tasks. Never replace an existing task or execute it.
async function windows(action: Action, spec: ServiceSpec, opts: Options): Promise<boolean> {
  const creating = action === "enable";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$name = " + psQuote(WINDOWS_TASK),
    "$me = [Security.Principal.WindowsIdentity]::GetCurrent()",
    "$node = " + psQuote(spec.nodePath),
    "$arguments = " + psQuote(windowsTaskArguments(spec)),
    "function OwnAccount($user) { return ($user -eq $me.Name -or $user -eq $me.User.Value) }",
    "try { $t = Get-ScheduledTask -TaskName $name -TaskPath '\\' }",
    "catch { if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }; $t = $null }",
    "if ($null -eq $t) {",
    ...(creating ? [
      "  $a = New-ScheduledTaskAction -Execute $node -Argument $arguments",
      "  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $me.Name",
      "  $principal = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive -RunLevel Limited",
      "  " + WINDOWS_TASK_SETTINGS,
      "  Register-ScheduledTask -TaskName $name -TaskPath '\\' -Action $a -Trigger $trigger -Settings $settings -Principal $principal | Out-Null",
    ] : ["  'off'; exit"]),
    "} else {",
    "  $tr = $t.Triggers[0]; $a = $t.Actions[0]",
    "  $current = $a.Execute -eq $node -and $a.Arguments -ceq $arguments",
    "  $tail = $arguments.Substring($arguments.IndexOf('\" \"run\"'))",
    "  $previous = $a.Execute -match '\\\\node\\.exe$' -and $a.Arguments -match '^\"[^\"]+\\\\agent\\.js\" \"run\"' -and $a.Arguments.EndsWith($tail, [StringComparison]::Ordinal)",
    "  if (!(OwnAccount $t.Principal.UserId) -or $t.Principal.LogonType -ne 'Interactive' -or",
    "      $t.Principal.RunLevel -ne 'Limited' -or $t.Actions.Count -ne 1 -or (!$current -and !$previous) -or",
    "      $t.Triggers.Count -ne 1 -or $tr.CimClass.CimClassName -ne 'MSFT_TaskLogonTrigger' -or !$tr.Enabled -or",
    "      ($tr.UserId -and !(OwnAccount $tr.UserId))) { 'conflict'; exit }",
    ...(action === "status" ? ["  if ($t.Settings.Enabled) { 'on' } else { 'off' }"] :
      creating ? [
        "  if (!$current -or !$tr.UserId) { 'conflict'; exit }",
        "  Enable-ScheduledTask -InputObject $t | Out-Null",
      ] : ["  Disable-ScheduledTask -InputObject $t | Out-Null"]),
    "}",
    action === "status" ? "" : "'changed'",
  ].join("\r\n");
  const out = await opts.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  if (out === "conflict") return conflict();
  if (out === "changed" && action !== "status") return windows("status", spec, opts);
  if (out !== "on" && out !== "off") throw new Error();
  return out === "on";
}

export async function startupPreference(
  action: Action, spec: ServiceSpec, approve: () => Promise<boolean>, options: Options = defaults,
): Promise<Result> {
  spec = { ...spec };
  if (!["linux", "darwin", "win32"].includes(options.platform) ||
      !["status", "enable", "disable"].includes(action) || !validSpec(spec, options.platform)) {
    return { ok: false, code: "startup_unsupported" };
  }
  const apply = options.platform === "win32" ? windows : unix;
  try {
    const enabled = await apply("status", spec, options);
    if (action === "status" || enabled === (action === "enable")) return { ok: true, enabled };
    if (action === "enable" && /[\\/]_npx[\\/]/i.test(spec.agentPath)) {
      return { ok: false, code: "startup_install_required" };
    }
    if (await approve() !== true) return { ok: false, code: "startup_declined" };
    // Re-check ownership and state after the local confirmation dialog.
    const actual = await apply(action, spec, options);
    if (actual !== (action === "enable")) return { ok: false, code: "startup_failed" };
    return { ok: true, enabled: actual };
  } catch (err) {
    return { ok: false, code: err instanceof Conflict ? "startup_conflict" : "startup_failed" };
  }
}
