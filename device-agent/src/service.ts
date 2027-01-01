// Autostart/Hintergrunddienst pro Plattform:
//   Linux   systemd-User-Service (~/.config/systemd/user/localbridge.service)
//   Windows Scheduled Task (PowerShell-Script-Datei, wird ausgeführt oder
//           mit Registrierungs-Anleitung ausgegeben)
//   macOS   launchd-Plist (~/Library/LaunchAgents/ch.0ps.localbridge.plist)
// Die Generatoren sind reine Funktionen (testbar, enthalten nie ein Token:
// das Token bleibt in der Config-Datei mit 600).
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cliLang, type CliLang } from "./cli.js";

export interface ServiceSpec {
  nodePath: string;    // process.execPath
  agentPath: string;   // absoluter Pfad zu dist/agent.js
  gateway: string;
  configPath: string;
}

export const SYSTEMD_UNIT = "localbridge.service";
// Laufender Dienst kann auch so heissen (transient/manuell gestartet).
export const SYSTEMD_UNIT_CANDIDATES = [SYSTEMD_UNIT, "localbridge-agent.service"];
export const LAUNCHD_LABEL = "ch.0ps.localbridge";
export const WINDOWS_TASK = "LocalBridge";
const WINDOWS_TASK_STARTED = `Die Aufgabe "${WINDOWS_TASK}" startet 0ps bei der Anmeldung.`;

function agentArgs(spec: ServiceSpec): string[] {
  return [spec.agentPath, "run", "--gateway", spec.gateway, "--config", spec.configPath];
}

const systemdQuote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export function systemdUnit(spec: ServiceSpec): string {
  const exec = [spec.nodePath, ...agentArgs(spec)].map(systemdQuote).join(" ");
  return [
    "[Unit]",
    "Description=LocalBridge Device Agent",
    "After=network-online.target",
    "",
    "[Service]",
    `ExecStart=${exec}`,
    "Restart=on-failure",
    "RestartSec=5",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function launchdPlist(spec: ServiceSpec): string {
  const args = [spec.nodePath, ...agentArgs(spec)]
    .map((a) => `    <string>${xmlEscape(a)}</string>`)
    .join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${LAUNCHD_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    args,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function windowsTaskArguments(spec: ServiceSpec): string {
  return agentArgs(spec).map((a) => `"${a.replace(/"/g, '\\"')}"`).join(" ");
}

export const WINDOWS_TASK_SETTINGS = "$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Seconds 0)";
// CLI and account setup must create the same personal login task. A trigger
// without a user cannot safely be re-enabled by the account controls.
export const WINDOWS_TASK_LOGIN = [
  "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $me.Name",
  "$principal = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive -RunLevel Limited",
  WINDOWS_TASK_SETTINGS,
] as const;

// Pure predicate shared by CLI install and account controls. Read/disable may
// recognize legacy paths or a missing trigger user. Enable and install may not.
export const WINDOWS_TASK_MATCH = [
  "function OwnAccount($user) { return ($user -is [string] -and $user -and ($user -eq $me.Name -or $user -eq $me.User.Value)) }",
  "function Test-PersonalTask($t, $strict) {",
  "  if (@($t).Count -ne 1 -or $t.TaskPath -ne '\\' -or $t.TaskName -ne $name -or",
  "      $t.Actions.Count -ne 1 -or $t.Triggers.Count -ne 1 -or",
  "      !(OwnAccount $t.Principal.UserId) -or $t.Principal.LogonType -ne 'Interactive' -or",
  "      $t.Principal.RunLevel -ne 'Limited') { return $false }",
  "  $tr = $t.Triggers[0]; $a = $t.Actions[0]",
  "  if ($tr.CimClass.CimClassName -ne 'MSFT_TaskLogonTrigger' -or !$tr.Enabled -or",
  "      ($tr.UserId -and !(OwnAccount $tr.UserId))) { return $false }",
  "  $current = $a.Execute -eq $node -and $a.Arguments -ceq $arguments",
  "  if ($strict) { return ($current -and (OwnAccount $tr.UserId) -and",
  "      $a.CimClass.CimClassName -eq 'MSFT_TaskExecAction' -and !$a.WorkingDirectory) }",
  "  $tail = $arguments.Substring($arguments.IndexOf('\" \"run\"'))",
  "  return ($current -or ($a.Execute -match '\\\\node\\.exe$' -and $a.Arguments -match '^\"[^\"]+\\\\agent\\.js\" \"run\"' -and $a.Arguments.EndsWith($tail, [StringComparison]::Ordinal)))",
  "}",
] as const;

export function windowsTaskLookup(spec: ServiceSpec): string[] {
  // Windows PowerShell also treats typographic quotes as string delimiters.
  if ([...agentArgs(spec), spec.nodePath].some(s => /[\p{Cc}"\u2018-\u201f]/u.test(s))) throw Error("unsupported Windows task path");
  return [
    "$ErrorActionPreference = 'Stop'",
    "$name = " + psQuote(WINDOWS_TASK),
    "$me = [Security.Principal.WindowsIdentity]::GetCurrent()",
    "$node = " + psQuote(spec.nodePath),
    "$arguments = " + psQuote(windowsTaskArguments(spec)),
    ...WINDOWS_TASK_MATCH,
    "try { $t = Get-ScheduledTask -TaskName $name -TaskPath '\\' }",
    "catch { if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }; $t = $null }",
  ];
}

function windowsInstallCheck(spec: ServiceSpec): string[] {
  return [
    ...windowsTaskLookup(spec),
    "if ($null -ne $t) {",
    "  if (!(Test-PersonalTask $t $true)) { 'conflict'; return }",
    "  if ($t.Settings.Enabled) { 'existing' } else { 'disabled' }",
    "  return",
    "}",
  ];
}

// Register and start only a new task. Repeating install must not replace,
// start, stop or enable an existing task, including a prior CLI installation.
export function windowsTaskScript(spec: ServiceSpec): string {
  return [
    "# Geplante Aufgabe für den 0ps-Autostart registrieren.",
    "# Von Hand ausführen:  powershell -ExecutionPolicy Bypass -File install-task.ps1",
    ...windowsInstallCheck(spec),
    "$action = New-ScheduledTaskAction -Execute $node -Argument $arguments",
    ...WINDOWS_TASK_LOGIN,
    "$created = Register-ScheduledTask -TaskName $name -TaskPath '\\' -Action $action -Trigger $trigger -Settings $settings -Principal $principal",
    "Start-ScheduledTask -InputObject $created",
    `Write-Host ${psQuote(WINDOWS_TASK_STARTED)}`,
    "",
  ].join("\r\n");
}

export function serviceFilePath(platform: string, home: string, env: Record<string, string | undefined>): string {
  if (platform === "win32") {
    const base = env.APPDATA ?? join(home, "AppData", "Roaming");
    return join(base, "LocalBridge", "install-task.ps1");
  }
  if (platform === "darwin") return join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
  const base = env.XDG_CONFIG_HOME ?? join(home, ".config");
  return join(base, "systemd", "user", SYSTEMD_UNIT);
}

type Runner = (cmd: string, args: string[]) => Promise<{ stdout: string }>;
const run: Runner = (cmd, args) =>
  new Promise((resolveP, rejectP) => {
    execFile(cmd, args, { timeout: 30_000 }, (err, stdout) => {
      // systemctl is-enabled gibt z. B. "transient" mit Exit 1 aus:
      // Ausgabe zaehlt, nicht nur der Exit-Code.
      if (err && (cmd === "powershell.exe" || !String(stdout).trim())) rejectP(err);
      else resolveP({ stdout: String(stdout) });
    });
  });

type TaskIssue = "task_conflict" | "task_disabled" | "task_unavailable";
export interface ServiceResult { ok: boolean; messages: string[]; issue?: TaskIssue }

function taskIssue(state: string): TaskIssue {
  return state === "conflict" ? "task_conflict" : state === "disabled" ? "task_disabled" : "task_unavailable";
}

// Refuse a known conflict before pairing or writing an app copy. A later
// registration must still check again because the task can change meanwhile.
export async function windowsInstallIssue(spec: ServiceSpec, runner: Runner = run): Promise<TaskIssue | undefined> {
  try {
    const script = [...windowsInstallCheck(spec), "'missing'"].join("\r\n");
    const { stdout } = await runner("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
    const state = stdout.trim();
    return state === "missing" || state === "existing" ? undefined : taskIssue(state);
  } catch { return "task_unavailable"; }
}

export function windowsInstallHint(issue: TaskIssue | undefined, lang: CliLang): string {
  if (issue === "task_disabled") return lang === "de"
    ? "Die 0ps-Aufgabe «LocalBridge» ist deaktiviert. Prüfe in der Windows-Aufgabenplanung Konto und Programmpfad. Wähle dort bei Bedarf «Aktivieren» für die nächste Anmeldung."
    : "The 0ps task “LocalBridge” is disabled. Check its account and program path in Windows Task Scheduler. Choose Enable there if you want it to run at your next sign-in.";
  if (issue === "task_conflict") return lang === "de"
    ? "Die Aufgabe «LocalBridge» ist diesem Konto und Profil nicht eindeutig zugeordnet. Sie blieb unverändert. Prüfe die Aufgabenplanung."
    : "The existing “LocalBridge” task does not uniquely match this account and profile. It was left unchanged. Check Task Scheduler.";
  return lang === "de" ? "Prüfe die 0ps-Aufgabe «LocalBridge» in der Aufgabenplanung."
    : "Check the 0ps task “LocalBridge” in Task Scheduler.";
}

export async function installService(
  platform: string,
  spec: ServiceSpec,
  home = homedir(),
  env: Record<string, string | undefined> = process.env,
  runner: Runner = run,
): Promise<ServiceResult> {
  const file = serviceFilePath(platform, home, env);
  // Windows PowerShell 5.1 needs a BOM to read non-ASCII paths as UTF-8.
  const content = platform === "win32" ? "\uFEFF" + windowsTaskScript(spec)
    : platform === "darwin" ? launchdPlist(spec)
    : systemdUnit(spec);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
  const messages = [`Autostart-Datei geschrieben: ${file}`];

  if (platform === "linux") {
    try {
      await runner("systemctl", ["--user", "daemon-reload"]);
      await runner("systemctl", ["--user", "enable", SYSTEMD_UNIT]);
      // restart statt nur start: neue Unit/Code auch bei laufendem Dienst.
      await runner("systemctl", ["--user", "restart", SYSTEMD_UNIT]);
      messages.push(`systemd-User-Service aktiv: ${SYSTEMD_UNIT} (Status: systemctl --user status ${SYSTEMD_UNIT})`);
      return { ok: true, messages };
    } catch {
      messages.push(
        "systemctl --user ist hier nicht verfügbar oder fehlgeschlagen. Die Unit liegt bereit; " +
        `aktivieren mit: systemctl --user daemon-reload && systemctl --user enable --now ${SYSTEMD_UNIT}`);
      return { ok: false, messages };
    }
  }
  if (platform === "darwin") {
    const uid = typeof process.getuid === "function" ? process.getuid() : 501;
    try {
      // Evtl. alten Job erst entladen, damit neue Plist/Code greift.
      try { await runner("launchctl", ["bootout", `gui/${uid}/${LAUNCHD_LABEL}`]); } catch { /* war nicht geladen */ }
      await runner("launchctl", ["bootstrap", `gui/${uid}`, file]);
      messages.push(`launchd-Job geladen: ${LAUNCHD_LABEL}`);
      return { ok: true, messages };
    } catch {
      messages.push(
        `launchctl bootstrap fehlgeschlagen. Von Hand: ` +
        `launchctl bootout gui/${uid}/${LAUNCHD_LABEL}; launchctl bootstrap gui/${uid} ${file}`);
      return { ok: false, messages };
    }
  }
  if (platform === "win32") {
    try {
      const { stdout } = await runner("powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file]);
      const state = stdout.trim();
      if (state === "existing") return { ok: true, messages: [...messages, "0ps-Autostart bereits eingerichtet."] };
      if (state === "conflict" || state === "disabled") {
        messages.push("Die vorhandene Aufgabe wurde nicht geändert.");
        return { ok: false, messages, issue: taskIssue(state) };
      }
      if (state !== WINDOWS_TASK_STARTED) throw Error("unexpected task result");
      messages.push(`0ps-Aufgabe "${WINDOWS_TASK}" registriert und gestartet.`);
      return { ok: true, messages };
    } catch {
      messages.push(
        "PowerShell-Registrierung fehlgeschlagen oder powershell.exe fehlt. Von Hand registrieren: " +
        `powershell -ExecutionPolicy Bypass -File "${file}"`);
      return { ok: false, messages };
    }
  }
  messages.push(`Plattform ${platform}: kein Autostart-Mechanismus bekannt, Datei nur abgelegt.`);
  return { ok: false, messages };
}

export async function uninstallService(
  platform: string,
  home = homedir(),
  env: Record<string, string | undefined> = process.env,
  runner: Runner = run,
): Promise<ServiceResult> {
  const file = serviceFilePath(platform, home, env);
  const messages: string[] = [];
  let ok = true;
  if (platform === "linux") {
    try {
      await runner("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT]);
      messages.push(`systemd-User-Service gestoppt und deaktiviert: ${SYSTEMD_UNIT}`);
    } catch {
      ok = false;
      messages.push(`systemctl --user disable --now ${SYSTEMD_UNIT} fehlgeschlagen (Service evtl. nicht aktiv).`);
    }
  } else if (platform === "darwin") {
    const uid = typeof process.getuid === "function" ? process.getuid() : 501;
    try {
      await runner("launchctl", ["bootout", `gui/${uid}/${LAUNCHD_LABEL}`]);
      messages.push(`launchd-Job entladen: ${LAUNCHD_LABEL}`);
    } catch {
      ok = false;
      messages.push(`launchctl bootout gui/${uid}/${LAUNCHD_LABEL} fehlgeschlagen (Job evtl. nicht geladen).`);
    }
  } else if (platform === "win32") {
    try {
      await runner("powershell.exe", ["-NoProfile", "-Command",
        `Unregister-ScheduledTask -TaskName '${WINDOWS_TASK}' -Confirm:$false`]);
      messages.push(`0ps-Aufgabe "${WINDOWS_TASK}" entfernt.`);
    } catch {
      ok = false;
      messages.push(
        `Scheduled Task konnte nicht entfernt werden. Von Hand: ` +
        `Unregister-ScheduledTask -TaskName '${WINDOWS_TASK}' -Confirm:$false`);
    }
  }
  await rm(file, { force: true });
  messages.push(`Autostart-Datei entfernt: ${file}`);
  return { ok, messages };
}

export async function serviceStatus(
  platform: string,
  home = homedir(),
  env: Record<string, string | undefined> = process.env,
  runner: Runner = run,
  lang: CliLang = cliLang(env),
): Promise<string[]> {
  const de = lang === "de";
  const file = serviceFilePath(platform, home, env);
  const fileExists = await access(file).then(() => true, () => false);
  const lines = [fileExists
    ? `${"Autostart:".padEnd(13)}${file}`
    : `${"Autostart:".padEnd(13)}${de ? "keine" : "none"} (${file})`];
  try {
    if (platform === "linux") {
      let found: string | null = null;
      for (const unit of SYSTEMD_UNIT_CANDIDATES) {
        const probe = async (what: string) => {
          try { return (await runner("systemctl", ["--user", what, unit])).stdout.trim(); }
          catch { return ""; }
        };
        const active = await probe("is-active");
        const enabled = await probe("is-enabled");
        if (active === "active" || enabled === "enabled") {
          found = `${(de ? "Dienst:" : "Service:").padEnd(13)}${unit} (${active || "inactive"}, ${enabled || "disabled"})`;
          // systemd keeps what the agent prints. launchd and the Windows task keep nothing.
          lines.push(found, `${(de ? "Protokoll:" : "Log:").padEnd(13)}journalctl --user -u ${unit} -e`);
          break;
        }
      }
      if (!found) lines.push(`${(de ? "Dienst:" : "Service:").padEnd(13)}${de ? "nicht aktiv" : "not active"} (${SYSTEMD_UNIT_CANDIDATES.join(", ")})`);
    } else if (platform === "darwin") {
      const uid = typeof process.getuid === "function" ? process.getuid() : 501;
      const { stdout } = await runner("launchctl", ["print", `gui/${uid}/${LAUNCHD_LABEL}`]);
      lines.push(`launchd: ${de ? "geladen" : "loaded"} (${stdout.split("\n")[0].trim()})`);
    } else if (platform === "win32") {
      const { stdout } = await runner("schtasks.exe", ["/Query", "/TN", WINDOWS_TASK]);
      lines.push(`Scheduled Task: ${de ? "vorhanden" : "present"} (${stdout.trim().split("\n").pop()?.trim() ?? ""})`);
    } else {
      lines.push(de ? `Plattform ${platform}: Dienststatus unbekannt.` : `Platform ${platform}: service status unknown.`);
    }
  } catch {
    lines.push(de ? "Dienststatus: nicht aktiv oder Plattform-Tool nicht verfügbar." : "Service status: not active or platform tool unavailable.");
  }
  return lines;
}

// A background start (systemd, launchd) gets a bare search path, not the one
// of the user's shell. The commands the agent runs for a chat and the document
// tools would not be found there: node and npm, Homebrew, ~/.local/bin. The
// agent completes its own search path when it starts, so the autostart entry
// can stay byte for byte what earlier versions wrote and check.
export function completedPath(current: string | undefined, nodePath: string, home: string, os: string,
    exists: (dir: string) => boolean): string | undefined {
  if (os !== "linux" && os !== "darwin") return current;
  const entries = (current ?? "").split(":").filter(Boolean), nodeDir = dirname(nodePath);
  // The agent's own Node.js first, so that node, npm and npx are the same version.
  const out = entries.includes(nodeDir) ? entries : [nodeDir, ...entries];
  const usual = os === "darwin"
    ? ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", join(home, ".local", "bin"), join(home, "bin"), "/opt/local/bin"]
    : [join(home, ".local", "bin"), join(home, "bin"), "/usr/local/bin", "/snap/bin"];
  for (const dir of [...usual, "/usr/bin", "/bin", "/usr/sbin", "/sbin"]) if (!out.includes(dir) && exists(dir)) out.push(dir);
  return out.join(":");
}

// Autostart keeps the exact Node.js path of the day it was set up. A version
// manager stores every version in its own folder, so removing or replacing
// that version later leaves an entry that no longer starts.
const VERSIONED_NODE_RE = /[\\/](?:\.nvm[\\/]versions|nvm[\\/]v\d[^\\/]*|\.fnm|fnm_multishells|fnm[\\/]node-versions|\.volta|\.asdf|\.nodenv|\.local[\\/]share[\\/]mise|Cellar[\\/]node(?:@\d+)?|n[\\/]versions)[\\/]/i;
export const versionedNodePath = (nodePath: string) => VERSIONED_NODE_RE.test(nodePath);

/** Whether the user's services keep running without an open session. */
export async function lingerEnabled(user: string, os: string = process.platform, runner: Runner = probeUnit): Promise<boolean | undefined> {
  if (os !== "linux" || !/^[A-Za-z0-9._-]{1,64}$/.test(user)) return;
  try {
    const value = (await runner("loginctl", ["show-user", user, "--property=Linger", "--value"])).stdout.trim();
    return value === "yes" ? true : value === "no" ? false : undefined;
  } catch { return undefined; }
}

/** Things a working autostart depends on later. Shown once after setup. */
export function startupNotes(info: { platform: string; nodePath: string; linger?: boolean }, lang: CliLang): string[] {
  const de = lang === "de", notes: string[] = [];
  if (versionedNodePath(info.nodePath)) notes.push(de
    ? "Der Autostart nutzt genau dieses Node.js: " + info.nodePath + "\nWenn du diese Version entfernst oder ersetzt, richte den Autostart erneut ein: npx @0ps/mcp install"
    : "Autostart uses exactly this Node.js: " + info.nodePath + "\nIf you remove or replace that version, set autostart up again: npx @0ps/mcp install");
  if (info.platform === "linux" && info.linger === false) notes.push(de
    ? "Der Dienst läuft, solange du angemeldet bist. Für einen Rechner ohne offene Sitzung (Server, SSH): loginctl enable-linger"
    : "The service runs while you are signed in. For a machine without an open session (server, SSH): loginctl enable-linger");
  return notes;
}

/** Identify the running Linux unit, not just an installed service with a
 * familiar name. A status query must never start or stop the agent. */
export async function runningSystemdUnit(
  pid: number, os: string = process.platform, runner: Runner = probeUnit,
): Promise<string | undefined> {
  if (os !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return;
  const owners = await Promise.all(SYSTEMD_UNIT_CANDIDATES.map(async unit => {
    try {
      const info = await runner("systemctl", ["--user", "show", "--property=MainPID", "--value", unit]);
      return info.stdout.trim() === String(pid) ? unit : undefined;
    } catch { return undefined; }
  }));
  return owners.find(Boolean);
}

const probeUnit: Runner = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 1500, maxBuffer: 1024 }, (err, stdout) => {
    if (err) reject(err);
    else resolve({ stdout });
  });
});
