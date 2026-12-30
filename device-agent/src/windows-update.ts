import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { compareVersions } from "./check.js";
import { DEFAULT_GATEWAY, UPDATE_COMMAND, webAddress, type CliLang } from "./cli.js";
import type { FolderRuntime } from "./folder-runtime.js";

type Options = {
  pid: number; lang: CliLang; runtime?: FolderRuntime; version: string; team?: boolean;
  ask: (question: string) => Promise<string>; show: (line: string) => void;
  open: (url: string) => Promise<boolean>;
};

// Works in both cmd.exe and PowerShell, including when PowerShell cannot run npx.ps1.
const windowsUpdate = UPDATE_COMMAND.replace(/^npx /, "npx.cmd ");

// For an explicit Linux update, prepare in this terminal and leave the old
// process running. manualUpdate still asks for local consent before downloading.
export function chooseLinuxUpdate(o: Pick<Options,"pid"|"lang"|"version"|"runtime"|"show">, unit?:string) {
  const t = (de:string,en:string) => o.lang === "de" ? de : en;
  if (!o.runtime?.matches) return "running";
  o.show(t("Agent läuft","Agent running")+" (PID "+o.pid+") · Agent "+o.runtime.version+" · CLI "+o.version);
  if (compareVersions(o.runtime.version,o.version)>=0) {
    o.show(t("Der laufende Agent ist bereits mindestens so aktuell wie diese CLI.",
      "The running agent is at least as new as this CLI."));
    return "current";
  }
  // A service may immediately restart. Only hand over an interactive agent
  // with a matching profile, original process and lock.
  if (unit || !o.runtime.interactive) return "running";
  o.show(t("Lass den bisherigen Agenten weiterlaufen. Nach deiner Bestätigung prüft 0ps zuerst das Paket. Warte auf «Paket geprüft».",
    "Leave the original agent running. After your confirmation, 0ps checks the package first. Wait for “Package verified”."));
  return "prepare";
}

// A running process can predate dashboard updates. Don't infer a version from
// the npx directory (it may have changed since that process started).
export async function chooseWindowsUpdate(o: Options) {
  const t = (de: string, en: string) => o.lang === "de" ? de : en;
  const active = o.runtime?.version;
  o.show(t("Agent läuft", "Agent running") + " (PID " + o.pid + ") · " +
    (active ? "Agent " + active : t("Version unbekannt", "version unknown")) + " · CLI " + o.version);
  if (active && compareVersions(active, o.version) >= 0) {
    o.show(t("Der Agent ist mindestens so aktuell wie diese CLI. Die Verbindung bleibt bestehen.",
      "The agent is at least as new as this CLI. It stays connected."));
    o.show(t("Neuere Versionen prüfen", "Check for newer versions") + "\nnpx.cmd @0ps/mcp@latest check");
    return "current";
  }
  o.show(t("Die PID ist die Prozessnummer. Lass den Agenten vorerst weiterlaufen.",
    "The PID is the process ID. Leave the agent running for now."));
  const web = o.team ? o.runtime?.matches && o.runtime.ownerTeamUpdate === true :
    !active || compareVersions(active, "0.4.35") >= 0;
  if (!web && o.team) o.show(t("Der Agent meldet kein Browser-Update im Teammodus. Wähle 2. Die Teamfreigaben bleiben erhalten.",
    "The agent does not report browser updates in team mode. Choose 2. Team access stays unchanged."));
  else if (!web) o.show(t("Deine Version unterstützt das Browser-Update noch nicht. Wähle 2.",
    "Your version does not support browser updates yet. Choose 2."));
  if (!active) o.show(t("Wenn du die Agentenversion nicht kennst, wähle 2.",
    "If you are unsure of the agent version, choose 2."));
  if (web) o.show(t("1) In «Meine Geräte» aktualisieren und deine Identität im Browser bestätigen. Danach verbindet sich der Agent neu.",
    "1) Update in My devices and verify your identity in the browser. The agent then reconnects."));
  o.show(t("2) Paket hier prüfen. Beende den alten Agenten erst, wenn hier «Paket geprüft» steht.",
    "2) Verify the package here. Wait for “Package verified” before stopping the old agent."));

  const prompt = web ? t("1 oder 2", "1 or 2") : "2";
  for (let attempt = 0; attempt < 3; attempt++) {
    const choice = (await o.ask(prompt + t(" [Enter zum Abbrechen]  ", " [Enter to cancel]  "))).trim();
    if (!choice) return "cancelled";
    if (choice === "2") return "prepare";
    if (choice !== "1" || !web) {
      o.show(t("Ungültige Auswahl.", "Invalid choice."));
      continue;
    }

    const url = webAddress(DEFAULT_GATEWAY, "devices");
    // Even successful shell launches may fail to show a browser window.
    const opened = await o.open(url).catch(() => false);
    if (!opened) o.show(t("Der Browser konnte nicht geöffnet werden. Öffne diesen Link selbst.",
      "Could not open the browser. Open this link manually."));
    o.show(url);
    o.show(t("Wähle unter «Meine Geräte» dieses Gerät und «Aktualisieren». Falls der Agent nachfragt, bestätige auch am Gerät.",
      "Under My devices choose this device and Update. If the agent prompts you, confirm on the device too."));
    o.show(t("Fehlt die Schaltfläche? Führe diesen Befehl erneut aus und wähle 2.",
      "No update button? Run this command again and choose 2.") + "\n" + windowsUpdate);
    return "browser";
  }
  o.show(t("Erneut versuchen", "Try again") + "\n" + windowsUpdate);
  return "cancelled";
}

// A PID identifies something to wait for. Never use it as a termination target.
// Check the original process even if its lock is removed prematurely.
export function updateLock(config: string) {
  const file = lstatSync(join(dirname(config), "agent.lock"), { bigint: true, throwIfNoEntry: false });
  if (!file) return;
  if (!file.isFile() || file.nlink !== 1n || file.size > 32n) throw Error("invalid lock");
  return [file.dev, file.ino, file.mtimeNs, file.ctimeNs].join("/");
}

function isAlive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") return false; throw e; }
}

export async function waitForExit(o: {
  pid: number; config: string; lock: string; running: () => number | null;
  signal: AbortSignal; alive?: typeof isAlive;
}) {
  while (!o.signal.aborted) {
    const lock = updateLock(o.config);
    if (lock && lock !== o.lock) return "changed";
    const pid = o.running();
    if (pid !== null && pid !== o.pid) return "changed";
    if (!pid && !(o.alive ?? isAlive)(o.pid)) return "stopped";
    try { await sleep(400, undefined, {signal:o.signal}); }
    catch (e) { if (!o.signal.aborted) throw e; }
  }
  return o.signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled";
}

export async function waitInTerminal(o: Pick<Options,"pid"|"lang"|"show"> & {
  platform: "linux" | "win32";
  config: string; lock: string; running: () => number | null;
}) {
  const interrupt = new AbortController();
  const cancel = () => interrupt.abort();
  const timeout = setTimeout(() => interrupt.abort(new DOMException("Timeout", "TimeoutError")), 180000);
  process.once("SIGINT", cancel);
  try {
    o.show(o.lang === "de" ?
      "Paket geprüft. Warte, bis alle Aufgaben abgeschlossen sind.\n" +
      "Bisheriges Fenster (PID " + o.pid + ") · Beende den Agenten dort mit Strg+C.\n" +
      (o.platform==="win32" ? "Bei Autostart beende stattdessen nur die 0ps-Aufgabe «LocalBridge» in der Aufgabenplanung.\n" : "") +
      "Lass dieses Fenster offen. Sobald der Agent stoppt, verbindet es sich automatisch.\nWartezeit bis zu 3 Minuten. Strg+C hier bricht ab." :
      "Package verified. Wait for all tasks to finish.\n" +
      "Original window (PID " + o.pid + ") · Stop the agent there with Ctrl+C.\n" +
      (o.platform==="win32" ? "For autostart, stop only the 0ps task “LocalBridge” in Task Scheduler instead.\n" : "") +
      "Leave this window open. It connects automatically when the agent stops.\nWaiting up to 3 minutes. Ctrl+C here cancels.");
    return await waitForExit({...o, signal:interrupt.signal});
  } finally { clearTimeout(timeout); process.removeListener("SIGINT", cancel); }
}
