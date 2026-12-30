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

/**
 * PowerShell-Script, das die Scheduled Task registriert (bei Anmeldung,
 * Neustart bei Fehler). Registrierung von Hand:
 *   powershell -ExecutionPolicy Bypass -File <dieses Script>
 */
export function windowsTaskScript(spec: ServiceSpec): string {
  const argLine = windowsTaskArguments(spec);
  return [
    "# LocalBridge Autostart: Scheduled Task registrieren.",
    "# Von Hand ausführen:  powershell -ExecutionPolicy Bypass -File install-task.ps1",
    "$ErrorActionPreference = 'Stop'",
    `$action = New-ScheduledTaskAction -Execute ${psQuote(spec.nodePath)} -Argument ${psQuote(argLine)}`,
    "$trigger = New-ScheduledTaskTrigger -AtLogOn",
    WINDOWS_TASK_SETTINGS,
    `Register-ScheduledTask -TaskName ${psQuote(WINDOWS_TASK)} -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null`,
    `Stop-ScheduledTask -TaskName ${psQuote(WINDOWS_TASK)} -ErrorAction SilentlyContinue`,
    `Start-ScheduledTask -TaskName ${psQuote(WINDOWS_TASK)}`,
    `Write-Host 'LocalBridge läuft als Scheduled Task "${WINDOWS_TASK}" (Start bei Anmeldung).'`,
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
      if (err && !String(stdout).trim()) rejectP(err);
      else resolveP({ stdout: String(stdout) });
    });
  });

export interface ServiceResult { ok: boolean; messages: string[] }

export async function installService(
  platform: string,
  spec: ServiceSpec,
  home = homedir(),
  env: Record<string, string | undefined> = process.env,
  runner: Runner = run,
): Promise<ServiceResult> {
  const file = serviceFilePath(platform, home, env);
  const content = platform === "win32" ? windowsTaskScript(spec)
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
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file]);
      if (stdout.trim()) messages.push(stdout.trim());
      messages.push(`Scheduled Task "${WINDOWS_TASK}" registriert und gestartet.`);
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
      messages.push(`Scheduled Task "${WINDOWS_TASK}" entfernt.`);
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
          break;
        }
      }
      lines.push(found ?? `${(de ? "Dienst:" : "Service:").padEnd(13)}${de ? "nicht aktiv" : "not active"} (${SYSTEMD_UNIT_CANDIDATES.join(", ")})`);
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
