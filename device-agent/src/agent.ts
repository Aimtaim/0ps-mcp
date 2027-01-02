#!/usr/bin/env node
// LocalBridge Device Agent: koppeln + verbinden in einem Befehl.
// Keep the marker above for managed updates from earlier releases.
//   npx @0ps/mcp           -> Browser-Kopplung (falls kein Token), dann verbinden
//   npx @0ps/mcp install   -> koppeln + Autostart (systemd/launchd/Scheduled Task)
// Beide Gerätearten verbinden sich ausgehend. Die Gastseite und die Projektverwaltung
// nutzen kurzzeitig Loopback. Das Gerätetoken liegt nur in der
// Config-Datei (600, wo die Plattform das hergibt), nie in Argumenten/Units.
import { spawn } from "node:child_process";
import { constants, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { access, chmod, cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, hostname, platform, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  browserCommand, DEFAULT_GATEWAY, UPDATE_COMMAND, checkGatewayForAccount, checkProjectDevice, CliError, configPathFor, defaultAllowedDir, effectiveLang, helpText, COMMANDS,
  languageChoiceText, languageName, languageSavedText, legacyConfigPath, terminalLogo, normalizeLang,
  parseArgs, parseLanguageAnswer, resolveGateway, tipsText, webAddress, type CliOptions, type LangCode, type Command, type CliLang,
} from "./cli.js";
import { commandPlan, hasLocalCommand, removeCommand } from "./local-command.js";
import { canOfferSetup, rememberChoice, terminalSetup } from "./terminal-setup.js";
import { chooseDisplay, displayStatus, restoreDisplay } from "./terminal-display.js";
import { chooseTerminalCommand } from "./terminal-menu.js";
import { loadTerminalPreferences, editTerminalPreferences, liveSettings } from "./terminal-preferences.js";
import { setThemeDefault } from "./format.js";
import { setLogoDefault } from "./terminal-logo.js";
import { serveActivity, watchActivity } from "./live-watch.js";
import { LiveHistory, LiveLog, liveSupported, failedState, resultState, type LiveMode } from "./live-log.js";
import { wslSession } from "./terminal-logo.js";
import { manageLogoFont } from "./logo-font.js";
import { manageFolders } from "./folders.js";
import { inspectFolders, versionLabel } from "./folder-access.js";
import { bindOwnerTeamUpdate, folderRuntime, recordFolderRuntime, ownerUpdatePreference } from "./folder-runtime.js";
import { hasTeam } from "./folder-view.js";
import { isCredential, needsLocalReview } from "./terminal-response.js";
import { withConfirmation } from "./confirmation.js";
import { pollDeviceToken, startDeviceFlow, type FetchFn, type DeviceStartPayload } from "./pairing.js";
import {
  getSession, LoginError, logoutSession, pairWithSession, pollGoogleSession, unpairDevice,
  startGoogleTerminal, startOtp, verifyOtp, type SessionInfo,
} from "./login.js";
import { desktopStartupConsent, startupHandler, startupQuestion } from "./startup-handler.js";
import { failureText, runningAdvice } from "./guidance.js";
import { installProxyFetch, proxyFor } from "./proxy.js";
import { completedPath, runningSystemdUnit, installService, lingerEnabled, serviceStatus, startupNotes, uninstallService, windowsInstallIssue, windowsInstallHint } from "./service.js";
import { certificateCodes, doctorReport, doctorExitCode, probeGateway, runDoctor, serviceHealth } from "./doctor.js";
import {
  alreadyRunningText, compareVersions, connectionCheckLines, fetchLatestVersion, localStatus, updateAction, updateNotice,
} from "./check.js";
import { terminalDemo, errorBlock, flowHeading, kvLine, loginComparisonBlock, okBlock, pairingCodeBlock, paintHeading, paintLogo, statusLine, styledTerminal, nextStep, warnText, wrapText, clearTerminal, terminalOnlyNotice, terminalText } from "./format.js";
import { runTool, observeCommand, configureCommandJournal, hasRunningChildren, stopRunningCommands, listRunningCommands, stopRunningCommand, helloCapabilities } from "./tools.js";
import { isChangeTool } from "./file-changes.js";
import { handleRecovery } from "./recovery.js";
import { pruneRecovery } from "./recovery-store.js";
import { desktopRecoveryConsent, recoveryQuestion, recoveryCode } from "./startup-handler.js";
import { desktopUpdateConsent, desktopOwnerUpdateConsent, ownerUpdateQuestion, updateQuestion, stageStartupAgent } from "./startup-handler.js";
import { chooseLinuxUpdate, chooseWindowsUpdate, waitInTerminal } from "./windows-update.js";
import { manualUpdate } from "./manual-update.js";
import { automaticUpdateSchedule, updateGate, type Candidate, type Resume } from "./agent-update.js";
import { upgradeable } from "./update-release.js";
import { configuredDocuments } from "./adaptive-documents.js";
import { configuredSearch } from "./adaptive-search.js";
import { SearchMissCache, fingerprint } from "./context.js";
import { ReadSequenceHistory } from "./read-sequence-history.js";
import {
  commandDetail as verlaufCommand, encryptRawPayload, encryptVerlaufEntry,
  redactedDetail as verlaufDetail, redactedTarget as verlaufTarget,
  loadVerlaufPassword, verlaufPasswordPath,
} from "./verlauf-crypto.js";
import { createToolScheduler, writeKeysFor } from "./scheduler.js";
import { runTeamFile, teamWriteKeys } from "./team-io.js";
import {
  AGENT_VERSION, DEFAULT_PERMISSION_RULES, describeAction, grantCovers, knownToolName,
  normalizePermissionMode, normalizePermissionRules, permissionDecision, permissionModeLabel,
  scopesForMode, strictestDecision, systemModeActive, type PermissionMode, type PermissionRules,
} from "./permissions.js";
import { nextBackoffMs, reconnectDelayMs, startHeartbeat, wsConnect } from "./ws.js";
import { applyBind, bindTargets, BindError, validateBindUrl, type BindTarget } from "./bind.js";
import { supportTerminal } from "./support.js";
import { chooseConnection, confirmTeamFolder, disableTeam, enableTeam, teamGuide, teamHello, teamSetupUrl } from "./team-setup.js";

interface Config {
  deviceId: string;
  name: string;
  token?: string;
  allowedDirs: string[];
  /** Local opt-in for one approved folder. Never supplied by the gateway. */
  teamFolder?: string;
  teamEpoch?: string;
  gateway?: string;
  scopes?: string[];
  permissionMode?: PermissionMode;
  permissionRules?: PermissionRules;
  // Last completed stop only. The key binds one request to this pairing.
  stopReceipt?: { key: string; stopped: number };
  /** Terminal-Login-Session (Token nur hier, Config 600). */
  session?: SessionInfo;
  /** Gespeicherte Sprache, nach Login gewählt. */
  language?: LangCode;
}

const fetchFn: FetchFn = (url, init) => fetch(url, init);

function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(homedir(), p.slice(2));
  return resolve(p);
}

async function loadConfig(path: string, snapshot?: (source: string) => void): Promise<Config | null> {
  try {
    const source = await readFile(path, "utf8");
    const raw = JSON.parse(source) as Partial<Config>;
    snapshot?.(source);
    if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
        [raw.deviceId, raw.name, raw.gateway, raw.token].some(x => x != null && typeof x !== "string") ||
        [raw.allowedDirs, raw.scopes].some(list => list != null &&
          (!Array.isArray(list) || list.some(item => typeof item !== "string")))) throw Error();
    return {
      deviceId: raw.deviceId ?? randomUUID(),
      name: raw.name ?? hostname(),
      token: raw.token,
      allowedDirs: Array.isArray(raw.allowedDirs) ? raw.allowedDirs : [],
      teamFolder: raw.token && typeof raw.teamFolder === "string" ? raw.teamFolder : undefined,
      teamEpoch: raw.token && typeof raw.teamEpoch === "string" ? raw.teamEpoch : undefined,
      gateway: raw.gateway,
      scopes: Array.isArray(raw.scopes) ? raw.scopes : undefined,
      permissionMode: normalizePermissionMode(raw.permissionMode),
      stopReceipt: raw.permissionMode==="read-only" && typeof raw.stopReceipt?.key==="string" &&
        /^[0-9a-f]{64}$/.test(raw.stopReceipt.key) && Number.isSafeInteger(raw.stopReceipt.stopped) &&
        raw.stopReceipt.stopped>=0 ? {key:raw.stopReceipt.key,stopped:raw.stopReceipt.stopped} : undefined,
      language: normalizeLang(typeof raw.language === "string" ? raw.language : undefined),
      permissionRules: raw.permissionRules ? normalizePermissionRules(raw.permissionRules) : undefined,
      session: raw.session && typeof raw.session.token === "string" &&
          typeof raw.session.email === "string"
        ? {
            token: raw.session.token, email: raw.session.email,
            method: raw.session.method === "google" ? "google" : "otp",
            expiresAt: Number(raw.session.expiresAt) || 0,
          }
        : undefined,
    };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new CliError(tr("Cannot read the configuration file.", "Die Konfiguration ist nicht lesbar.") +
      " " + path.replace(/[\p{Cc}\p{Cf}]/gu, " "),
      tr("Check file permissions and JSON syntax. Keep the original file. Then check your settings.",
        "Prüfe Dateirechte und JSON-Format. Behalte die Originaldatei. Prüfe danach die Einstellungen.") +
      "\nnpx @0ps/mcp status");
  }
}

// Create in the same directory. A failed or interrupted write must leave the
// previous pairing usable, including when running from the npm cache.
async function saveConfig(path: string, cfg: Config): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(cfg, null, 2), { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, {force:true}).catch(() => {});
  }
}

class Cancelled extends Error {}
async function ask(question: string, hidden = false, deadline?: number, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return "";
  const quiet = hidden && isInteractive();
  if (quiet) process.stderr.write(question);
  const output = quiet ? new Writable({ write(_buf, _encoding, done) { done(); } }) : process.stderr;
  const rl = createInterface({input:process.stdin, output, terminal:isInteractive()});
  let cancelPrompt: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await new Promise<string>((resolve, reject) => {
      const abort = () => reject(new Cancelled(tr("Cancelled.", "Abgebrochen.")));
      if (signal) {
        cancelPrompt = () => {
          process.stderr.write("\n" + tr("Request cancelled.", "Anfrage abgebrochen.") + "\n");
          resolve("");
        };
        signal.addEventListener("abort", cancelPrompt, {once:true});
      }
      rl.once("SIGINT", abort);
      rl.once("close", abort);
      if (deadline !== undefined) {
        if (deadline <= Date.now()) return resolve("");
        timer = setTimeout(() => {
          process.stderr.write("\n" + tr("Request expired.", "Anfrage abgelaufen.") + "\n");
          resolve("");
        }, deadline - Date.now());
      }
      rl.question(quiet ? "" : question, resolve);
    });
    return hidden ? answer : answer.trim();
  } catch (error) {
    // Readline leaves a cancelled question on the same line. A normal
    // answer already has a newline, and hidden prompts get one below.
    if (error instanceof Cancelled && !quiet && isInteractive()) process.stderr.write("\n");
    throw error;
  } finally {
    if (cancelPrompt) signal?.removeEventListener("abort", cancelPrompt);
    clearTimeout(timer);
    rl.close();
    if (quiet) process.stderr.write("\n");
  }
}

let currentLang: LangCode = "en";
let activeCommand: Command = "connect";
const terminalLang = (): CliLang => currentLang === "de" ? "de" : "en";
const tr = (en: string, de: string) => (currentLang === "de" ? de : en);
/** Sprache einmal nach Login fragen, speichern, danach übernehmen. */
async function chooseLanguage(cfg: Config, configPath: string, force = false): Promise<void> {
  if (!isInteractive()) return;
  if (!force && (cfg.language || process.env.OPS_LANG || process.env["0PS_LANG"])) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    const suggested = cfg.language ?? currentLang;
    const [head, ...rest] = languageChoiceText(suggested).split("\n");
    console.error(`\n${head}`);
    for (const line of rest.slice(0, -1)) console.error(line);
    const answer = await ask(rest[rest.length - 1]);
    const chosen = answer.trim() ? parseLanguageAnswer(answer) : suggested;
    if (chosen) {
      cfg.language = chosen;
      currentLang = effectiveLang(process.env, chosen);
      await saveConfig(configPath, cfg);
      console.error(languageSavedText(chosen));
      return;
    }
    console.error(tr("Enter a listed number or language code.", "Bitte eine Nummer oder ein Sprachkürzel aus der Liste eingeben."));
  }
}
const isInteractive = () => Boolean(process.stdin.isTTY && process.stderr.isTTY);
async function choosePermissionMode(current?: PermissionMode): Promise<PermissionMode> {
  const modes: PermissionMode[] = ["ask", "read-only", "custom", "folder-bypass", "system-bypass"];
  const descriptions = [
    tr("Ask before changes or commands", "Vor Änderungen und Befehlen fragen"),
    tr("Read only", "Nur lesen"),
    tr("Set individual rules", "Eigene Regeln festlegen"),
    tr("Folder access without prompts", "Ordnerzugriff ohne Rückfrage"),
    tr("System access without prompts", "Systemzugriff ohne Rückfrage"),
  ];
  const def = current ?? "ask";
  for (let i=0; i<modes.length; i++) console.error("  " + (i+1) + "  " + descriptions[i]);
  for (;;) {
    const answer = (await ask(tr("Access", "Zugriff") + " [" + (modes.indexOf(def)+1) + "]  ")).toLowerCase();
    if (!answer) return def;
    const mode = /^[1-5]$/.test(answer) ? modes[Number(answer)-1] : normalizePermissionMode(answer);
    if (mode) return mode;
    console.error(tr("Enter a number from 1 to 5.", "Bitte eine Zahl von 1 bis 5 eingeben."));
  }
}
async function chooseCustomRules(current?: PermissionRules): Promise<PermissionRules> {
  const rules = { ...(current ?? DEFAULT_PERMISSION_RULES) };
  for (const key of ["read", "write", "shell"] as const) {
    for (;;) {
      const answer = (await ask(key + "  allow | ask | deny [" + rules[key] + "]  ")).toLowerCase();
      if (!answer) break;
      if (answer === "allow" || answer === "ask" || answer === "deny") {
        rules[key] = answer;
        break;
      }
      console.error(tr("Enter allow, ask or deny.", "Gib allow, ask oder deny ein."));
    }
  }
  return rules;
}
async function resolvePermissionMode(opts: CliOptions, cfg: Config): Promise<void> {
  const chosen = opts.mode ?? opts.modeArg;
  if (chosen) cfg.permissionMode = chosen;
  else if (opts.command === "mode" && isInteractive()) cfg.permissionMode = await choosePermissionMode(cfg.permissionMode);
  else if (!cfg.permissionMode) cfg.permissionMode = isInteractive() ? await choosePermissionMode() : "ask";
  if (cfg.permissionMode === "custom" && (!cfg.permissionRules || chosen === "custom" || opts.command === "mode") && isInteractive()) {
    cfg.permissionRules = await chooseCustomRules(cfg.permissionRules);
  }
  cfg.permissionRules = normalizePermissionRules(cfg.permissionRules);
  if (cfg.permissionMode === "folder-bypass") {
    console.error(wrapText(tr("Mode: folder bypass (allowed folders only; shell only if granted separately).", "Modus: Ordner-Bypass (nur erlaubte Ordner; Shell nur separat freigegeben).")));
  } else if (cfg.permissionMode === "system-bypass") {
    console.error(warnText(tr("Mode: system bypass. Whole computer only with confirmed system scopes. Secret files only with system-secrets. Sudo stays blocked.", "Modus: System-Bypass. Ganzer Rechner nur mit bestätigten System-Scopes. Secret-Dateien nur mit system-secrets. Sudo bleibt blockiert.")));
  } else {
    if (!isInteractive()) console.error(tr("Access  " + cfg.permissionMode, "Zugriff  " + permissionModeLabel(cfg.permissionMode)));
  }
}
async function confirmLocalAction(tool: string, args: Record<string, unknown>, reason: string, deadline?: number, signal?: AbortSignal): Promise<boolean> {
  if (!isInteractive()) return false;
  const proposal = tool === "get_file_info" ? args.proposal as {destination?:unknown} : undefined;
  const target = proposal ? {...args,destination:proposal.destination} : args;
  const summary = describeAction(tool, target).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");
  const answer = (await ask(tr("Allow ", "Erlauben  ") + summary + " (" + reason + ")" + tr("? [y/N] ", "? [j/N] "), false, deadline, signal)).toLowerCase();
  return answer === "j" || answer === "ja" || answer === "y" || answer === "yes";
}

/** Freigabeordner bestimmen: Flag > Config > interaktive Abfrage > Default. */
async function resolveAllowedDirs(opts: CliOptions, cfg: Config): Promise<string[]> {
  // An empty list on a paired device is intentional. Reconnecting must never
  // silently re-enable a default directory after the last root was removed.
  if (!opts.allow.length && cfg.token) return cfg.allowedDirs;
  const interactive = isInteractive() && !opts.allow.length;
  const standard = defaultAllowedDir(homedir(), existsSync);
  const defaults = cfg.allowedDirs.length ? cfg.allowedDirs : standard === homedir() ? [] : [standard];
  for (;;) {
    let dirs = opts.allow.length ? opts.allow.map(expandHome) : defaults;
    if (interactive) {
      const hint = defaults.length ? " [" + defaults.map(terminalText).join(", ") + "]" : "";
      const answer = await ask(tr("Folder", "Ordner") + hint + "  ");
      if (answer) dirs = answer.split(",").map(v=>v.trim()).filter(Boolean).map(expandHome);
    }
    const message = tr("Choose an existing folder or pass --allow PATH.", "Vorhandenen Ordner wählen oder --allow PFAD angeben.");
    if (dirs.length && (await Promise.all(dirs.map(d => stat(d).then(v=>v.isDirectory(),()=>false)))).every(Boolean))
      return [...new Set(dirs)];
    if (!interactive) throw new CliError(message, "npx @0ps/mcp " + opts.command + " --help");
    console.error(message);
  }
}

function openBrowser(url: string): Promise<boolean> {
  const cmd = browserCommand(platform(), url);
  if (!cmd) return Promise.resolve(false);
  return new Promise((resolveP) => {
    try {
      const child = spawn(cmd.command, cmd.args, { detached: true, stdio: "ignore" });
      child.once("error", () => resolveP(false));
      child.once("exit", code => resolveP(code === 0));
      child.unref();
      // Kurz warten, ob der Spawn sofort scheitert (z. B. kein xdg-open).
      setTimeout(() => resolveP(true), 300);
    } catch {
      resolveP(false);
    }
  });
}

// Device pairing already includes a selectable URL with its code.
async function openDeviceConfirmation(url: string, opts: CliOptions): Promise<void> {
  if (!opts.noBrowser && await openBrowser(url)) return;
  console.error(statusLine(opts.noBrowser ? "info" : "warn", opts.noBrowser ? "Info" : "Browser",
    opts.noBrowser ? tr("Open the link above manually.", "Öffne den Link oben selbst im Browser.") :
      tr("Could not open the browser. Copy the link above into your browser.",
        "Browser konnte nicht geöffnet werden. Kopiere den Link oben in deinen Browser.")));
}

function showAccess(gateway: string, cfg: Config, mode: PermissionMode, scopes: string[], dirs: string[], email?: string) {
  console.error(kvLine("Gateway", gateway));
  if (email) console.error(kvLine(tr("Account", "Konto"), email));
  console.error(kvLine(tr("Device", "Gerät"), cfg.name));
  console.error(kvLine(tr("Mode", "Modus"), tr(mode, permissionModeLabel(mode))));
  console.error(kvLine(tr("Access", "Rechte"), scopes.join(", ")));
  if (!dirs.length) console.error(kvLine(tr("Folders", "Ordner"), tr("None", "Keine")));
  for (const dir of dirs) console.error(kvLine(tr("Folder", "Ordner"), dir));
  if (mode === "folder-bypass" || mode === "system-bypass") console.error(warnText(tr(
    "Allowed actions can run without individual confirmation.",
    "Erlaubte Aktionen können ohne einzelne Rückfrage ausgeführt werden.")));
}

/** Kurzer Flow: Code anzeigen, Browser öffnen, auf Bestätigung pollen. */
async function pairWithBrowser(gateway: string, cfg: Config, opts: CliOptions): Promise<void> {
  const scopes = scopesForMode(cfg.permissionMode ?? "ask", normalizePermissionRules(cfg.permissionRules), opts.scopes);
  const proposal: DeviceStartPayload = {
    deviceId: cfg.deviceId,
    name: cfg.name,
    os: platform(),
    allowedDirs: cfg.allowedDirs,
    scopes,
    permissionMode: cfg.permissionMode ?? "ask",
  };
  const start = await startDeviceFlow(fetchFn, gateway, proposal);
  const startedAt = Date.now();
  console.error(pairingCodeBlock(start.userCode, start.verificationUrl,
    start.expiresInSec, currentLang === "de" ? "de" : "en"));
  await openDeviceConfirmation(start.verificationUrl, opts);
  const result = await withConfirmation("pair", terminalLang(), onProgress =>
    pollDeviceToken({ fetchFn, startedAt, onProgress }, gateway, start));
  // A browser may narrow the proposal. Review any expansion on the actual
  // device before writing the token or attempting a connection.
  if (needsLocalReview(proposal, result)) {
    const stop = new CliError(tr(
      "Changed permissions were not activated locally. The gateway may already list this device.",
      "Geänderte Rechte wurden lokal nicht aktiviert. Das Gerät kann am Gateway bereits eingetragen sein."),
      tr("Review the device and remove it if necessary.", "Prüfe das Gerät und entferne es bei Bedarf.") +
      "\nnpx @0ps/mcp open devices");
    if (!isInteractive()) throw stop;
    console.error(statusLine("warn", tr("Review", "Prüfen"), tr(
      "The browser changed your selection. Check the final permissions on this device.",
      "Die Freigabe im Browser weicht von deiner Auswahl ab. Prüfe die endgültigen Rechte auf diesem Gerät.")));
    showAccess(gateway, cfg, result.permissionMode ?? proposal.permissionMode ?? "ask",
      result.scopes ?? scopes, result.allowedDirs ?? proposal.allowedDirs);
    const answer = await ask(tr("Activate this access locally? [y/N] ", "Diese Freigabe lokal aktivieren? [j/N] "))
      .catch(error => { if (error instanceof Cancelled) throw stop; throw error; });
    if (!/^(j|ja|y|yes)$/i.test(answer)) throw stop;
  }
  cfg.token = result.deviceToken;
  if (result.deviceId) cfg.deviceId = result.deviceId;
  if (result.scopes) cfg.scopes = result.scopes;
  if (result.allowedDirs !== undefined) cfg.allowedDirs = result.allowedDirs;
  if (result.permissionMode) cfg.permissionMode = result.permissionMode;
  console.error(statusLine("ok", "OK", tr("Device approved. Connecting …", "Gerät bestätigt. Verbindung wird aufgebaut …"), {}, ""));
}

function sessionExpiredNotice() {
  return statusLine("warn", tr("Sign-in", "Anmeldung"), tr(
    "Your terminal session expired. Please sign in again.",
    "Deine Terminal-Sitzung ist abgelaufen. Bitte melde dich erneut an."));
}

/** Anmeldeweg wählen (interaktiv). Browser-Kopplung nur im Onboarding. */
async function chooseLoginMethod(includeBrowser: boolean, projects = false): Promise<"google" | "otp" | "browser" | "local"> {
  const width = process.stderr.columns || 78;
  console.error("\n" + paintHeading(wrapText(tr("How do you want to sign in?", "Wie möchtest du dich anmelden?"), width)));
  const choices = [
    tr("Google in your browser", "Mit Google im Browser"),
    tr("Six-digit code by email", "Mit 6-stelligem E-Mail-Code"),
  ];
  if (includeBrowser) choices.push(tr("Pair this device directly in your browser", "Gerät direkt im Browser koppeln"));
  if (projects) choices.push(tr("Prepare locally without an account (separate list)", "Ohne Konto lokal vorbereiten (separate Liste)"));
  choices.forEach((label, index) => {
    const number = paintHeading((index + 1) + ")");
    console.error("  " + number + " " + wrapText(label, width, "     ").trimStart());
  });
  for (;;) {
    const answer = (await ask(tr("Choice [1]  ", "Auswahl [1]  "))).toLowerCase();
    if (!answer || answer === "1" || answer === "google") return "google";
    if (answer === "2" || answer === "otp" || answer === "email" || answer === "e-mail") return "otp";
    if (includeBrowser && (answer === "3" || answer === "browser")) return "browser";
    if (projects && (answer === "3" || answer === "local" || answer === "lokal")) return "local";
    console.error(includeBrowser || projects ? tr("Choose 1, 2 or 3.", "Wähle 1, 2 oder 3.") : tr("Choose 1 or 2.", "Wähle 1 oder 2."));
  }
}

// A successful launch only means the OS accepted the request. Offer a
// manual retry without leaving the private sign-in URL in scrollback.
async function showLoginConfirmation(authUrl: string, comparisonCode: string | undefined, opts: CliOptions) {
  if (!isInteractive()) return;
  const width = process.stderr.columns || 78;
  if (comparisonCode) console.error("\n" + loginComparisonBlock(comparisonCode, terminalLang()));
  if (!opts.noBrowser && await openBrowser(authUrl)) {
    const simple = opts.command === "login" && !opts.config && !opts.email && !opts.gateway;
    const hint = simple
      ? tr("No browser window? Press Ctrl+C and try again.", "Kein Browserfenster? Mit Strg+C abbrechen und neu starten.")
      : tr("No browser window? Press Ctrl+C and repeat your command with --no-browser.",
          "Kein Browserfenster? Drücke Strg+C und wiederhole deinen Befehl mit --no-browser.");
    console.error("\n" + wrapText(hint, width));
    if (simple) {
      const command = "npx @0ps/mcp login --no-browser";
      console.error(styledTerminal({}) ? paintLogo(command) : command);
    }
  } else {
    const hint = opts.noBrowser
      ? paintHeading(wrapText(tr("Open this link in your browser", "Link im Browser öffnen"), width))
      : statusLine("warn", "Browser", tr("Could not open the link. Copy it into your browser.",
          "Der Link liess sich nicht öffnen. Kopiere ihn in deinen Browser."));
    // The validated URL must stay intact when copied, even on narrow screens.
    console.error("\n" + hint + "\n" + authUrl);
  }
  console.error();
}

async function loginWithGoogle(gateway: string, cfg: Config, opts: CliOptions): Promise<void> {
  const start = await startGoogleTerminal(fetchFn, gateway);
  const startedAt = Date.now();
  await showLoginConfirmation(start.authUrl, start.comparisonCode, opts);
  cfg.session = await withConfirmation("login", terminalLang(), onProgress =>
    pollGoogleSession({ fetchFn, startedAt, onProgress }, gateway, start));
}

async function loginWithOtp(gateway: string, cfg: Config, opts: CliOptions): Promise<void> {
  const email = (opts.email ?? await ask(tr("Email  ", "E-Mail  "))).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new CliError(
    tr("Enter a valid email address.", "Gib eine gültige E-Mail-Adresse ein."), "npx @0ps/mcp login");
  const { challengeId } = await startOtp(fetchFn, gateway, email, currentLang);
  console.error(tr("Check your inbox for the six-digit code.", "Prüfe dein Postfach auf den sechsstelligen Code."));
  const code = (await ask(tr("Email code (hidden)  ", "E-Mail-Code (verdeckt)  "), true)).trim();
  cfg.session = await withConfirmation("login", terminalLang(), onProgress => verifyOtp(fetchFn, gateway, challengeId, email, code, {
    onProgress,
    confirm: (authUrl, comparisonCode) => showLoginConfirmation(authUrl, comparisonCode, opts),
  }));
}

function loginResult(cfg: Config, already = false): string {
  const session = cfg.session!;
  const method = session.method === "google" ? "Google" : tr("email code", "E-Mail-Code");
  const account = terminalText(session.email) + " (" + method + ").";
  const message = already && !process.stdout.isTTY ? tr("Already signed in.", "Bereits angemeldet.") :
    (already ? tr("Already signed in as ", "Bereits angemeldet als ") :
    tr("Signed in as ", "Angemeldet als ")) + account;
  const command = zeroPsInstalled() ? "0ps" : "npx @0ps/mcp";
  const next = [
    cfg.token
      ? {title: tr("Device already paired. Check its status", "Gerät bereits gekoppelt. Status prüfen"), body: command + " status"}
      : {title: tr("Choose a folder and pair this device", "Ordner wählen und dieses Gerät koppeln"), body: command},
    {title: tr("Set up a folder for yourself or your team", "Ordner für dich oder dein Team einrichten"), body: command + " projects"},
    ...(cfg.token ? [{title: tr("Manage teams in your browser", "Teams im Browser verwalten"), body: command + " open team"}] : []),
  ];
  return okBlock(message, next, terminalLang(), {isTty: Boolean(already ? process.stdout.isTTY : process.stderr.isTTY)});
}

/**
 * Terminal-Login ausführen. Rueckgabe "browser" = User hat im Onboarding
 * die Browser-Kopplung gewählt oder Terminal-Login ist am Gateway aus
 * (404): dann klar erklaeren und mit Browser weiterfahren.
 */
async function performLogin(
  gateway: string, cfg: Config, opts: CliOptions,
  configPath: string, includeBrowser: boolean, projectSnapshot?: {source?:string; deviceOwner?:string},
): Promise<"session" | "browser" | "local"> {
  if (!isInteractive()) throw new CliError(tr(
    "Sign in directly in your terminal so codes stay private. No code requested.",
    "Melde dich direkt im Terminal an, damit Codes privat bleiben. Es wurde kein Code angefordert."),
    "npx @0ps/mcp login" + (opts.noBrowser ? " --no-browser" : ""));
  const method = opts.email ? "otp" : await chooseLoginMethod(includeBrowser, !!projectSnapshot && !opts.preferredTeamId);
  if (method === "local") return "local";
  if (method === "browser") return "browser";
  try {
    if (method === "google") await loginWithGoogle(gateway, cfg, opts);
    else await loginWithOtp(gateway, cfg, opts);
  } catch (e) {
    if (e instanceof LoginError && e.code === "not_enabled" && includeBrowser) {
      console.error(tr("Terminal sign-in is unavailable on this gateway.", "Terminal-Anmeldung auf diesem Gateway nicht verfügbar."));
      console.error(tr("Continuing with browser pairing …", "Weiter mit der Browser-Kopplung …"));
      return "browser";
    }
    throw e;
  }
  if (projectSnapshot) {
    if (projectSnapshot.deviceOwner && projectSnapshot.deviceOwner !== cfg.session?.email) throw new CliError(tr(
      "Sign in with the account of the selected device.","Melde dich mit dem Konto des gewählten Geräts an."),"npx @0ps/mcp status");
    // Another process may have paired this device during the sign-in dialog.
    const current = await readFile(configPath, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (current !== projectSnapshot.source) throw new CliError(tr(
      "The local profile changed. Restart project setup.",
      "Das lokale Profil hat sich geändert. Starte die Projekte erneut."), "npx @0ps/mcp projects");
  }
  await saveConfig(configPath, cfg);
  clearTerminal(Boolean(process.stderr.isTTY), (t) => process.stderr.write(t));
  if (!includeBrowser && !projectSnapshot) console.error(loginResult(cfg));
  else console.error(statusLine("ok", "OK", tr("Signed in. Continue setup here.", "Angemeldet. Die Einrichtung geht hier weiter.")));
  return "session";
}

/** Mit Session direkt koppeln; bei 401 Session löschen + Login erneut. */
async function pairWithLogin(
  gateway: string, cfg: Config, opts: CliOptions, configPath: string,
): Promise<void> {
  const scopes = scopesForMode(cfg.permissionMode ?? "ask",
    normalizePermissionRules(cfg.permissionRules), opts.scopes);
  for (let attempt = 0; ; attempt++) {
    if (!cfg.session) throw new CliError(tr("Sign in first.", "Melde dich zuerst an."), "npx @0ps/mcp login");
    // Confirm again after a fresh login. The user may have switched accounts.
    if (isInteractive()) {
      showAccess(gateway, cfg, cfg.permissionMode ?? "ask", scopes, cfg.allowedDirs, cfg.session.email);
      const answer = await ask(tr("Pair with these permissions? [y/N] ", "Mit diesen Rechten koppeln? [j/N] "));
      if (!/^(j|ja|y|yes)$/i.test(answer)) throw new Cancelled(tr("Pairing cancelled.", "Kopplung abgebrochen."));
    }
    try {
      const result = await pairWithSession(fetchFn, gateway, cfg.session.token, {
        deviceId: cfg.deviceId, name: cfg.name, os: platform(),
        allowedDirs: cfg.allowedDirs, scopes,
        permissionMode: cfg.permissionMode ?? "ask",
      });
      cfg.token = result.deviceToken;
      if (result.deviceId) cfg.deviceId = result.deviceId;
      if (result.scopes) cfg.scopes = result.scopes;
      if (result.allowedDirs !== undefined) cfg.allowedDirs = result.allowedDirs;
      if (result.permissionMode) cfg.permissionMode = result.permissionMode;
      console.error(statusLine("ok", "OK", tr("Device approved. Connecting …", "Gerät bestätigt. Verbindung wird aufgebaut …"), {}, ""));
      return;
    } catch (e) {
      if (e instanceof LoginError && e.code === "session_expired" && attempt === 0) {
        console.error(sessionExpiredNotice());
        cfg.session = undefined;
        await saveConfig(configPath, cfg);
        if (!isInteractive()) throw e;
        const next = await performLogin(gateway, cfg, opts, configPath, true);
        if (next === "browser") { await pairWithBrowser(gateway, cfg, opts); return; }
        continue;
      }
      if (e instanceof LoginError && e.code === "not_enabled") {
        console.error(tr("Terminal sign-in is unavailable on this gateway.", "Terminal-Anmeldung auf diesem Gateway nicht verfügbar."));
        console.error(tr("Continuing with browser pairing …", "Weiter mit der Browser-Kopplung …"));
        cfg.session = undefined;
        await pairWithBrowser(gateway, cfg, opts);
        return;
      }
      throw e;
    }
  }
}

async function ensurePaired(
  gateway: string, cfg: Config, opts: CliOptions, configPath: string,
  loginChoice: "session" | "browser",
): Promise<void> {
  if (cfg.token) return;
  if (loginChoice === "session") {
    await pairWithLogin(gateway, cfg, opts, configPath);
    return;
  }
  await pairWithBrowser(gateway, cfg, opts);
}

async function connect(gateway: string, cfg: Config, configPath: string,
  {teamSetup, previousEntry, updateApproval, liveMode, showLinks}: {
    teamSetup?: CliOptions; previousEntry?: string; updateApproval?: () => Promise<boolean>;
    liveMode?: LiveMode; showLinks?: boolean;
  }): Promise<void> {
  const entry = previousEntry ?? fileURLToPath(import.meta.url);
  if (!isInteractive()) console.error("[0ps] " + AGENT_VERSION);
  // An updated agent that resumes and 0ps Connect start here, not in main().
  installProxyFetch();
  const proxy = proxyFor(new URL(gateway));
  if (proxy && !isInteractive()) console.error("[0ps] proxy " + proxy.host);
  // Started in the background, the agent has a bare search path. See completedPath.
  const searchPath = completedPath(process.env.PATH, process.execPath, homedir(), platform(), existsSync);
  if (searchPath !== undefined) process.env.PATH = searchPath;
  // Doppelstart-Schutz: Zwei Agenten für dasselbe Gerät werfen sich
  // gegenseitig aus der Gateway-Verbindung (Schleife ohne Grund).
  const lockPath = join(dirname(configPath), "agent.lock");
  try {
    const other = Number(readFileSync(lockPath, "utf8").trim());
    if (other && other !== process.pid) {
      try {
        process.kill(other, 0);
        console.error(alreadyRunningText(other, currentLang === "de" ? "de" : "en", zeroPsInstalled()));
        return;
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
    }
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  writeFileSync(lockPath, String(process.pid) + "\n", { mode: 0o600 });
  if (!previousEntry) process.on("exit", () => {
    try { if (readFileSync(lockPath, "utf8").trim() === String(process.pid)) unlinkSync(lockPath); } catch {}
  });
  configureCommandJournal(configPath,cfg.deviceId);
  // Include work queued behind writes and children surviving a reconnect.
  const updateChecks = automaticUpdateSchedule();
  let working = 0;
  async function track<T>(job: () => Promise<T>) {
    working++;
    try { return await job(); } finally { working--; updateChecks.activity(); }
  }
  let mode: PermissionMode = cfg.permissionMode ?? "ask";
  // Serialize mode and receipt replacements. A welcome saving the new
  // mode must never overwrite a newer, acknowledged receipt.
  let modeWrite = Promise.resolve();
  const persistMode = () => {
    const snapshot = {...cfg};
    const saved = modeWrite.then(() => saveConfig(configPath,snapshot));
    modeWrite = saved.catch(() => undefined);
    return saved;
  };
  let reportFolders = () => {};
  // Keep a request bound to the socket and permission state on which it
  // arrived, even if the user later switches back to the same mode.
  let approvals = new AbortController();
  function retireApprovals() {
    approvals.abort();
    approvals = new AbortController();
  }
  const rules = normalizePermissionRules(cfg.permissionRules);
  // Parallel connections share the agent: up to 4 tool calls run at once,
  // the rest queue. Only local confirmations and writes to the same path
  // stay serialized.
  const scheduler = createToolScheduler(4);
  // Both the queue and running commands survive reconnects. Retire queued
  // mutations even if the owner later grants access again.
  const commandId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  let stopEpoch = 0;
  let stopping: Promise<void> | undefined;
  let nextRetentionCheck = 0;
  const checkRetention = (isTeam: boolean, live: LiveLog) => {
    if (isTeam || cfg.teamFolder || cfg.teamEpoch || Date.now() < nextRetentionCheck) return;
    nextRetentionCheck = Date.now() + 3600_000;
    void pruneRecovery(cfg.deviceId).catch(() => {
      live.notice(tr("Could not check local backup retention.", "Lokale Aufbewahrungsfrist konnte nicht geprüft werden."));
    });
  };
  let confirmChain: Promise<unknown> = Promise.resolve();
  // deviceId als Query: das Gateway waehlt damit das Durable Object pro
  // Gerät, bevor das hello mit dem Token kommt. Die ID ist kein Secret.
  const wsUrl = gateway.replace(/^http/, "ws") +
    `/agent?deviceId=${encodeURIComponent(cfg.deviceId)}`;
  let backoff = 1000;
  let retryHintShown = false;
  const connState = {
    connected: false, gateway,
    lastConnectedAt: null as string | null,
    lastDisconnectedAt: null as string | null,
    reconnects: 0, connectAttempts: 0, backoffMs: backoff,
    everConnected: false,
  };
  const history = new LiveHistory(terminalLang());
  history.offline(Date.now(),true);
  let summarize=false;
  const settings = liveSettings(cliLocation().config,liveMode);
  const viewers = serveActivity(cfg,history);
  try {
    while (await connectOnce() === "retry") backoff = nextBackoffMs(backoff);
  } finally {
    viewers.close();
    if (summarize) console.error("\n"+history.summary());
  }

  async function connectOnce():Promise<"retry" | void> {
    let handoff: {candidate: Candidate, resume: Resume} | undefined;
    let rejected = false;
    let welcomeTimeout: ReturnType<typeof setTimeout> | undefined;
    connState.connectAttempts++;
    const live = new LiveLog(terminalLang(), isInteractive() && !!process.stdout.isTTY, process.stderr, settings.env, settings.mode, history);
    const liveAsk = (...args: Parameters<typeof ask>) => live.during(() => ask(...args), true);
    try {
      const folderSession = randomUUID();
      const team = await teamHello(cfg);
      // A team update must never fall through to a personal connection if
      // the approved folder or saved pairing changed during the handoff.
      if (updateApproval && !connState.everConnected && (!team || !await updateApproval())) {
        console.error(errorBlock(tr("The team profile changed. Check it before reconnecting.",
          "Das Teamprofil hat sich geändert. Prüfe es vor dem erneuten Verbinden."),
          "npx @0ps/mcp folders list", terminalLang()));
        return;
      }
      if (!team && hasTeam(cfg)) {
        console.error(errorBlock(tr("The approved team folder is unavailable. Check the folder or turn off team mode.",
          "Der bestätigte Teamordner fehlt. Prüfe den Ordner oder beende den Teammodus."),
          "npx @0ps/mcp folders list",terminalLang()));
        return;
      }
      let onClosed: () => void = () => {};
      const closed = new Promise<void>((r) => { onClosed = r; });
      let socketActive = true;
      const searchMisses = new SearchMissCache();
      const adaptiveSearch = configuredSearch();
      const documentReuse = configuredDocuments();
      const readHistory = process.env.LOCALBRIDGE_READ_HISTORY === "0" ? undefined : new ReadSequenceHistory();
      const teamApproval = await bindOwnerTeamUpdate(configPath, cfg, team);
      const personalUpdate = !team && !hasTeam(cfg);
      const managedTeam = !!teamApproval && gateway === DEFAULT_GATEWAY;
      const startup = startupHandler({
        sourceEntry: fileURLToPath(import.meta.url),
        spec: {nodePath:process.execPath, agentPath:entry, gateway, configPath:resolve(configPath)},
        active: () => socketActive && connState.connected && (managedTeam || (!team && !hasTeam(cfg))),
        verifyTeam: teamApproval,
        approve: (action, deadline) => {
          const signal = approvals.signal;
          const result = confirmChain.then(async () => {
            if (signal.aborted || !socketActive || !connState.connected || Date.now() >= deadline) return false;
            if (!isInteractive()) {
              const answer = await desktopStartupConsent(action, currentLang === "de", deadline);
              return signal.aborted ? false : answer;
            }
            const answer = await liveAsk(startupQuestion(action,currentLang === "de") + tr(" [y/N] ", " [j/N] "), false, deadline, signal);
            return !signal.aborted && /^(y|yes|j|ja)$/i.test(answer);
          });
          confirmChain = result.catch(() => false);
          return result;
        },
      });

      let preference = gateway===DEFAULT_GATEWAY && (personalUpdate || managedTeam)
        ? await ownerUpdatePreference(configPath,cfg,teamApproval).catch(()=>undefined) : undefined;
      let ownerWebUpdate=false;
      let automaticUpdates: boolean | undefined;
      const busy = () => working > 0 || hasRunningChildren() || scheduler.active() > 0 || scheduler.queued() > 0;
      const automaticAllowed = async () => {
        if (!automaticUpdates || !preference) return false;
        const current = preference;
        const consent = await current.automatic();
        if (!socketActive || !connState.connected || !automaticUpdates || preference !== current) return false;
        if (!consent) {
          automaticUpdates = false;
          conn.send({type:"update-preference",automaticUpdates:false});
        }
        return consent;
      };
      const updates = updateGate({
        progress: state => { if (socketActive && connState.connected) history.setUpdate(state); },
        current: AGENT_VERSION, site: {entry, config:resolve(configPath), gateway},
        active: () => socketActive && connState.connected && (personalUpdate || !!teamApproval),
        teamApproval,
        withoutPrompt: async () => preference?.enabled() ?? false,
        ownerWebUpdate: async () => ownerWebUpdate && await preference?.mode()==="web",
        automatic: automaticAllowed,
        busy,
        approve: (version, deadline) => {
          const signal = approvals.signal;
          const result = confirmChain.then(async () => {
            if (signal.aborted || !socketActive || !connState.connected || Date.now() >= deadline) return false;
            const de = currentLang === "de";
            if (!isInteractive()) {
              const answer = await desktopUpdateConsent(version, de, deadline);
              return signal.aborted ? false : answer;
            }
            const answer = await liveAsk(updateQuestion(version, de) + tr(" [y/N] ", " [j/N] "), false, deadline, signal);
            return !signal.aborted && /^(y|yes|j|ja)$/i.test(answer);
          }).catch(() => false);
          confirmChain = result;
          return result;
        },
        ready: (candidate, resume) => { handoff = {candidate, resume}; },
      });
      let updateWithoutPrompt: boolean | undefined;
      let modeRevision = 0;
      const applyMode = async (next: PermissionMode, source: string): Promise<void> => {
        if (next === mode && cfg.permissionMode === next) return;
        if (next !== mode) history.permission(next);
        const rebind = next !== mode && updateWithoutPrompt !== undefined;
        const revision = ++modeRevision;
        retireApprovals();
        mode = next; cfg.permissionMode = next;
        reportFolders();
        if (mode !== "read-only") delete cfg.stopReceipt;
        live.notice(tr("Access changed · "+next,"Rechte geändert · "+permissionModeLabel(next))+" ("+source+")");
        if (rebind) preference = undefined;
        const saving = persistMode();
        if (rebind && (updateWithoutPrompt || ownerWebUpdate)) {
          automaticUpdates = false;
          ownerWebUpdate = false;
          updateWithoutPrompt = false;
          conn.send({type:"update-preference", updateWithoutPrompt});
        }
        await saving.catch(() => undefined);
        // Rebind only the latest saved access profile. A mode change cannot
        // preserve or restore a previous unattended installation consent.
        const current = () => revision === modeRevision && socketActive;
        if (rebind && current()) {
          const policy = await ownerUpdatePreference(configPath,cfg,teamApproval,current).catch(()=>undefined);
          if (current()) preference = policy;
        }
      };
      let heartbeat: ReturnType<typeof startHeartbeat> | undefined;
      let helloSent = false;
      const conn = await wsConnect(wsUrl, async (text) => {
        if (!helloSent || !socketActive || heartbeat?.stale()) return;
        let msg: { type?: string; code?: string; requestId?: string; taskId?: string; tool?: string; args?: Record<string, unknown>; permissionMode?: unknown };
        try { msg = JSON.parse(text); } catch { conn.close(); return; }
        if (!msg || typeof msg.type !== "string") { conn.close(); return; }
        if (msg.type === "pong") {
          const ms=heartbeat?.pong();
          if (ms!==undefined) history.latency(ms);
          return;
        }
        if (msg.type === "error") {
          rejected = msg.code === "AUTH_FAILED" || msg.code === "AUTH_REQUIRED";
          conn.close();
          return;
        }
        if (!connState.connected && msg.type !== "welcome") return;
        const signal = approvals.signal;
        if (msg.type === "list-commands" || msg.type === "stop-command") {
          const requestId = msg.requestId;
          const list = msg.type === "list-commands";
          if (team || cfg.teamFolder || cfg.teamEpoch || typeof requestId !== "string" ||
              !commandId.test(requestId) ||
              Object.keys(msg).some(k => k !== "type" && k !== "requestId" && (list || k !== "taskId"))) return;
          const reply = (result:object) => {
            if (socketActive && connState.connected) {
              conn.send({type:list ? "list-commands-ack" : "stop-command-ack", requestId, ...result});
            }
          };
          if (list) { reply(listRunningCommands()); return; }
          const taskId = msg.taskId;
          if (typeof taskId !== "string" || !commandId.test(taskId)) {
            reply({ok:false, code:"NOT_RUNNING"}); return;
          }
          if (stopping || updates.updating()) { reply({ok:false,code:"BUSY"}); return; }
          // Outside the scheduler so a full command queue cannot block cancellation.
          void track(async () => {
            try { reply(await stopRunningCommand(taskId)); }
            catch { reply({ok:false,code:"command_failed"}); }
          });
          return;
        }
        if (msg.type === "emergency-stop") {
          const requestId = msg.requestId;
          if (team || cfg.teamFolder || cfg.teamEpoch || typeof requestId !== "string" ||
              !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId) ||
              Object.keys(msg).some(k => k !== "type" && k !== "requestId")) return;
          const reply = (result:object) => {
            if (socketActive) conn.send({type:"emergency-stop-ack",requestId,...result});
          };
          // A reconnect may overtake the first attempt. Wait only for the
          // previous stop, never for a tool or a local approval.
          if (stopping) {
            await stopping;
            if (!socketActive || !connState.connected) return;
            if (stopping) { reply({ok:false,code:"BUSY"}); return; }
          }
          stopEpoch++;
          retireApprovals();
          stopping = track(async () => {
            try {
              const key = createHash("sha256").update(JSON.stringify([cfg.deviceId,cfg.token,requestId])).digest("hex");
              const previous = cfg.stopReceipt?.key===key ? cfg.stopReceipt.stopped : 0;
              const closing = stopRunningCommands();
              const saving = applyMode("read-only", "Not-Aus");
              adaptiveSearch?.reset();
              documentReuse?.reset();
              readHistory?.reset();
              const [counts] = await Promise.all([closing, saving]);
              if (mode!=="read-only") throw Error("mode changed");
              const stopped = previous + counts.stopped;
              // Retain partial progress as well. Each delivery still checks
              // current children and the journal before returning remaining.
              cfg.stopReceipt = {key,stopped};
              await persistMode();
              reply({ok:true,stopped,remaining:counts.remaining});
            } catch { reply({ok:false,code:"stop_failed"}); }
          }).finally(() => { stopping = undefined; });
          return;
        }
        if (msg.type === "update-target") {
          if (!automaticUpdates || !updateChecks.accept(msg)) return;
          const version = (msg as {version?: unknown}).version;
          if (!upgradeable(AGENT_VERSION, version)) {
            updateChecks.complete();
            return;
          }
          const result = await updates.automatic(version);
          if (result.ok) {
            live.close();
            console.error(tr("Automatic update", "Automatisches Update") + " · " + version);
            onClosed();
          } else if (socketActive && "code" in result && result.code === "BUSY") {
            updateChecks.complete(true);
          }
          return;
        }
        if (msg.type === "update") {
          const requestId = msg.requestId;
          if (typeof requestId !== "string" || !/^[a-f0-9-]{36}$/i.test(requestId)) return;
          const result = await updates.handle(msg);
          try {
            if (socketActive) conn.send({type:"update-ack", requestId, ...result});
          } finally {
            if (result.ok) setTimeout(onClosed, 250);
          }
          return;
        }
        if (updates.updating()) {
          if (msg.type === "tool" && msg.requestId) {
            live.begin(msg.tool)?.("busy");
            conn.send({type:"result",requestId:msg.requestId,error:{code:"BUSY",message:"Update pending"}});
          }
          if (msg.type === "startup") conn.send({type:"startup-ack",requestId:msg.requestId,ok:false,code:"BUSY"});
          if (msg.type === "set-mode") { socketActive=false; conn.close(); }
          return;
        }
        if (msg.type === "startup") {
          const requestId = msg.requestId;
          if (typeof requestId !== "string" || !/^[a-f0-9-]{36}$/i.test(requestId) ||
              Object.keys(msg).some(k=>!["type","requestId","action"].includes(k))) return;
          const action = (msg as {action?:unknown}).action;
          const automatic = action==="updates-enable" || action==="updates-disable";
          const result = await track(async () => {
            if(!automatic && action!=="updates-auto" && action!=="updates-ask")return startup(action);
            if(!preference || !updates.supported)return {ok:false,code:"startup_unsupported"};
            const deadline=Date.now()+45000;
            const active=()=>!signal.aborted && socketActive && connState.connected && !updates.updating() && Date.now()<deadline;
            if(automatic){
              if(automaticUpdates===undefined || (action==="updates-enable" && !ownerWebUpdate && !updateWithoutPrompt))
                return {ok:false,code:"startup_conflict"};
              return preference.setAutomatic(action==="updates-enable",active);
            }
            return preference.set(action==="updates-auto",active,()=>{
              const result=confirmChain.then(async()=>{
                if(!active())return false;
                const de=currentLang==="de";
                if(!isInteractive())return desktopOwnerUpdateConsent(de,deadline);
                const answer=await liveAsk(ownerUpdateQuestion(de)+tr(" [y/N] "," [j/N] "),false,deadline,signal);
                return active() && /^(y|yes|j|ja)$/i.test(answer);
              }).catch(()=>false);
              confirmChain=result;
              return result;
            });
          });
          if (socketActive) {
            if ((automatic || action==="updates-auto" || action==="updates-ask") && result.ok) {
              if (signal.aborted) {
                conn.send({type:"startup-ack",requestId,ok:false,code:"startup_conflict"});
                return;
              }
              if (automatic) {
                automaticUpdates = result.enabled;
              } else {
                ownerWebUpdate = false;
                updateWithoutPrompt = result.enabled;
                if (!result.enabled) automaticUpdates = false;
              }
            }
            conn.send({type:"startup-ack", requestId, ...result});
          }
          return;
        }
        if (msg.type === "set-mode") {
          if (stopping && msg.permissionMode !== "read-only") {
            const epoch = stopEpoch;
            await stopping;
            if (!socketActive || !connState.connected || epoch!==stopEpoch || stopping) return;
          }
          adaptiveSearch?.reset();
          documentReuse?.reset();
          readHistory?.reset();
          const next = normalizePermissionMode(msg.permissionMode);
          if (next) {
            void track(() => applyMode(next, "Admin")).then(() =>
              conn.send({ type: "mode-ack", permissionMode: next }));
          }
          return;
        }
        if (msg.type === "welcome") {
          if (connState.connected) return;
          clearTimeout(welcomeTimeout);
          history.online(connState.everConnected);
          const welcomeMode = normalizePermissionMode(msg.permissionMode);
          if (welcomeMode) void track(() => applyMode(welcomeMode, "Gateway"));
          console.error("\n" + statusLine("ok", "Online", terminalText(cfg.name) + "  ·  " + gateway, {}, "Online "));
          if (!connState.everConnected && isInteractive()) {
            const width = process.stderr.columns || 78;
            console.error(kvLine(tr("Access", "Modus"), tr(mode, permissionModeLabel(mode)), 10, width));
            console.error(kvLine(tr("Folders", "Ordner"), cfg.allowedDirs.join(", ") || "–", 10, width));
            console.error(wrapText(tr("Keep open. Ctrl+C disconnects.", "Offen lassen. Strg+C trennt die Verbindung."),width));
            if (showLinks && !team) {
              console.error(tr("Connect a chat", "KI-Chat verbinden") + "  " + gateway + "/anleitung");
              console.error(tr("Device and access", "Gerät und Rechte") + "  " + gateway + "/geraete");
            }
          }
          backoff = 1000; connState.backoffMs = backoff;
          retryHintShown = false;
          connState.connected = true;
          updateChecks.activity();
          heartbeat = startHeartbeat(() => {
            conn.send({ type: "ping" });
            if (automaticUpdates && updateChecks.ready() && !updates.updating() && !busy()) {
              void automaticAllowed().then(allowed => {
                if (allowed && socketActive && !updates.updating() && !busy() && updateChecks.request())
                  conn.send({type:"update-check"});
              }).catch(() => {});
            }
            checkRetention(!!team,live);
          }, () => {
            socketActive = false;
            conn.close();
          });
          reportFolders = () => {
            if (socketActive && connState.connected) void recordFolderRuntime(configPath, cfg, folderSession,
              isInteractive(), !!teamApproval && updates.supported);
          };
          reportFolders();
          checkRetention(!!team,live);
          connState.lastConnectedAt = new Date().toISOString();
          if (connState.everConnected) connState.reconnects++;
          else if (team && teamSetup) void live.during(() => showTeams(gateway, cfg, teamSetup)).catch(() => {
            live.notice(tr("Open Teams in your browser.", "Öffne Teams im Browser.") + "\nnpx @0ps/mcp open team");
          });
          live.open(connState.everConnected);
          summarize=live.enabled;
          connState.everConnected = true;
        }
        if (msg.type === "tool" && msg.requestId && msg.tool) {
          const requestId = msg.requestId, tool = msg.tool, args = msg.args ?? {};
          const finish = live.begin(tool);
          const personal = !team && !cfg.teamFolder && !cfg.teamEpoch;
          const receivedEpoch = stopEpoch;
          const current = () => !signal.aborted && receivedEpoch === stopEpoch && socketActive && connState.connected;
          const confirmSerialized = (op: string, detail: Record<string, unknown>, reason: string, deadline?: number) => {
            const result = confirmChain.then(() => current()
              ? live.during(() => confirmLocalAction(op, detail, reason, deadline, signal), true) : false);
            confirmChain = result.catch(() => undefined);
            return result;
          };
          if (tool === "device_recovery") {
            const deadline = Date.now() + 80_000, initialMode = mode;
            const active = () => personal && current() && mode === initialMode &&
              !updates.updating() && Date.now() < deadline;
            const grant = Array.isArray(args.grantScopes) ? args.grantScopes : [];
            const permitted = (scope: string) => {
              const has = (list: string[]) => list.includes(scope) ||
                (mode === "system-bypass" && list.includes("system-" + scope));
              return has(grant) && (!cfg.scopes || has(cfg.scopes)) &&
                permissionDecision(mode, rules, scope === "read" ? "read_file" : "write_file").action !== "deny";
            };
            const confirm = (question: string, preview?: string) => {
              const result = confirmChain.then(async () => {
                if (!active()) return false;
                if (!isInteractive()) return await desktopRecoveryConsent(args, currentLang === "de", deadline, preview) === true;
                const code = preview ? tr("Code ", "Prüfcode ") + recoveryCode(preview) + "\n" : "";
                const answer = await liveAsk(code + question + tr(" [y/N] ", " [j/N] "), false, deadline, signal);
                return !signal.aborted && /^(j|ja|yes|y)$/i.test(answer);
              }).catch(() => false);
              confirmChain = result;
              return result;
            };
            finish?.queued();
            void track(() => scheduler.schedule([], async () => {
              finish?.started();
              let result: Record<string,unknown> = {ok:false,code:"FORBIDDEN"};
              try {
                if (active() && permitted("read") && args.permissionMode === mode) {
                  if ((args.action === "list" || args.action === "preview") &&
                      permissionDecision(mode, rules, "read_file").action === "ask" &&
                      !await confirm(recoveryQuestion(args, currentLang === "de")))
                    throw Object.assign(Error("Local confirmation required"), {code:"PERMISSION_DENIED"});
                  const dirs = args.allowedDirs === undefined ? cfg.allowedDirs : args.allowedDirs;
                  result = await handleRecovery({...args, allowedDirs:dirs}, {
                    deviceId:cfg.deviceId, allowedDirs:cfg.allowedDirs, active, confirm, canWrite:permitted("write"),
                  });
                }
              } catch (error) {
                // No local path, content or diagnostic message crosses the socket.
                result = {ok:false,code:(error as {code?:string}).code ?? "RECOVERY_FAILED"};
              }
              finish?.(resultState(result));
              if (socketActive) conn.send({type:"result",requestId,result});
            }));
            return;
          }
          // Internal RPC only. No generic tool forwarding, inherited owner
          // bypass, plan execution or encrypted personal history for a team.
          if (tool === "team_file") {
            if (!team || args.teamEpoch !== team.teamEpoch) {
              finish?.("denied");
              conn.send({ type: "result", requestId,
                error: { code: "FORBIDDEN", message: "Team access denied" } });
              return;
            }
            finish?.queued();
            void scheduler.schedule(teamWriteKeys(args), async () => {
              finish?.started();
              try {
                const result = await runTeamFile(args, {
                  teamFolder: cfg.teamFolder, allowedDirs: cfg.allowedDirs, scopes: cfg.scopes,
                  mode: () => mode, rules,
                  confirm: (op, detail, reason) => confirmSerialized(op, detail, reason, Number(args.expiresAt)),
                  connected: () => current() && cfg.teamEpoch === team.teamEpoch,
                });
                finish?.(resultState(result));
                if (socketActive) conn.send({ type: "result", requestId, result });
              } catch (e) {
                const err = e as Error & { code?: string };
                finish?.(failedState(err.code));
                if (socketActive) conn.send({ type: "result", requestId,
                  error: { code: err.code ?? "FORBIDDEN", message: err.message } });
              }
            });
            return;
          }
          // Status/Abbruch duerfen nicht hinter einem laufenden Befehl warten.
          // Alles andere läuft begrenzt parallel (Scheduler, max. 4).
          const immediate = ["get_task_status","cancel_task","health_check"].includes(tool)
            && permissionDecision(mode, rules, tool).action !== "ask";
          const meta = (args._verlaufMeta ?? {}) as
            { sessionId?: string; platform?: string; focusOwner?: string; searchOwner?: string; documentOwner?: string; sequenceOwner?: string };
          delete args._verlaufMeta;
          const searchOwner = meta.searchOwner ?? meta.focusOwner;
          // No adjacent-call inference for session-less traffic. Client-side
          // planners can still learn from their own declared read groups.
          const sequenceScope = readHistory && typeof meta.sequenceOwner === "string" &&
            /^[a-f0-9]{64}$/.test(meta.sequenceOwner) && typeof meta.sessionId === "string" && meta.sessionId.trim()
            ? fingerprint([meta.sequenceOwner,cfg.deviceId,mode,rules,cfg.allowedDirs]) : undefined;
          const finishRead = readHistory?.begin(sequenceScope,tool);
          const t0 = Date.now();
          const blobFor = async (ok: boolean, errorCode: string | undefined,
              output: unknown): Promise<string | undefined> => {
            // Interne Plan-Tools: kein Verlauf-Eintrag mit Plan-Args;
            // ausgeführte Schritte erzeugen eigene RAW-Blobs.
            if (["get_audit_log","plan_encrypt","plan_run","plan_cancel",
              "agent_encrypt","agent_advance","agent_cancel",
              "agent_generate_plan"].includes(tool)) return undefined;
            try {
              return await encryptVerlaufEntry({
                ts: t0, sessionId: meta.sessionId,
                platform: meta.platform || "MCP-Client",
                deviceName: cfg.name, tool,
                target: verlaufTarget(args), ok, errorCode,
                durationMs: Date.now() - t0,
                command: verlaufCommand(args),
                output: verlaufDetail(output),
              }) ?? undefined;
            } catch { return undefined; }
          };
          const run = async () => {
            finish?.started();
            let observed = false;
            try {
              const initialMode = mode;
              // The call names the mode the gateway has stored for this device. Where it
              // differs from the mode the device runs in, the stricter of the two decides.
              const named = normalizePermissionMode(args.permissionMode);
              const decision = strictestDecision([mode, named], rules, tool);
              const mutable = decision.category !== "read" || tool === "plan_run" || tool === "agent_advance";
              const ensureCurrent = () => {
                if (mutable && (!current() || stopping || mode !== initialMode)) {
                  throw Object.assign(new Error("Auftrag nach Rechtewechsel gestoppt."), {code:"PERMISSION_DENIED"});
                }
              };
              ensureCurrent();
              // The gateway checks the grant before it forwards a call. The device holds a
              // catalogue tool to the grant as well, before anything is asked or run.
              const granted = Array.isArray(args.grantScopes) ? args.grantScopes.map(String) : cfg.scopes;
              if (granted && knownToolName(tool) && !grantCovers(granted, tool, systemModeActive(mode, named))) {
                throw Object.assign(new Error(`no ${decision.category} grant for device`), { code: "FORBIDDEN" });
              }
              if (decision.action === "deny") {
                throw Object.assign(new Error(`${decision.reason}: ${tool} abgelehnt`), { code: "PERMISSION_DENIED" });
              }
              // read_bundle confirms individual validated targets inside runReadBundle.
              if (decision.action === "ask" && tool !== "read_bundle" && !isChangeTool(tool) && !(await confirmSerialized(tool, args, decision.reason))) {
                throw Object.assign(new Error(isInteractive()
                  ? `Lokal abgelehnt: ${tool}` : `Lokale Bestätigung nötig, aber kein Terminal: ${tool}`),
                  { code: "PERMISSION_REQUIRED" });
              }
              ensureCurrent(); // A local confirmation may have waited during the stop.
              const result = await runTool(tool, args, cfg.allowedDirs, {
                deviceId: cfg.deviceId, name: cfg.name,
                ...(personal ? {recoveryDevice:cfg.deviceId, recoveryDirs:cfg.allowedDirs} : {}),
                confirmation: isChangeTool(tool) && decision.action === "ask" ? decision.reason : undefined,
                changeActive: () => current() && mode === initialMode,
                localPermissionMode: mode,
                permissionMode: named ?? mode,
                permissionRules: rules, scopes: Array.isArray(args.grantScopes) ? args.grantScopes.map(String) : cfg.scopes,
                confirmTool: (stepTool, stepArgs, reason) =>
                  confirmSerialized(stepTool, stepArgs, reason),
                connection: { ...connState },
                ...(tool === "get_capabilities" ? { adaptiveSearch, documentReuse,
                  frequentReads:readHistory?.suggestions(sequenceScope) } : {}),
                ...(documentReuse && typeof meta.documentOwner === "string" && /^[a-f0-9]{64}$/.test(meta.documentOwner)
                  ? { documentReuse, documentOwner:meta.documentOwner, focusSession:meta.sessionId,
                      searchPlatform:meta.platform } : {}),
                ...((tool === "search_file_contents" || tool === "read_bundle") &&
                    typeof searchOwner === "string" && /^[a-f0-9]{64}$/.test(searchOwner)
                  ? { searchMisses, adaptiveSearch, focusOwner: searchOwner,
                      focusSession: meta.sessionId, searchPlatform: meta.platform } : {}),
              });
              // execute_command may return a snapshot while its child is still running.
              // Observe before sending so a dropped socket cannot hide the final outcome.
              if (finish && tool === "execute_command") {
                const task = result as {taskId?:string; startedAt?:string; status?:string};
                if (typeof task?.taskId==="string") {
                  finish.background(Date.parse(task.startedAt ?? ""));
                  observed = observeCommand(task.taskId,finish);
                }
              }
              if (!observed) finish?.(resultState(result));
              conn.send({ type: "result", requestId, result,
                verlauf: await blobFor(true, undefined, result) });
              const status=result as {ok?:boolean;status?:string};
              finishRead?.(!!result && status.ok!==false &&
                (!status.status || status.status==="ok" || status.status==="empty"));
            } catch (e) {
              finishRead?.(false);
              const err = e as Error & { code?: string };
              if (!observed) finish?.(failedState(err.code));
              conn.send({ type: "result", requestId,
                error: { code: err.code ?? "ERROR", message: err.message },
                verlauf: await blobFor(false, err.code ?? "ERROR", err.message) });
            }
          };
          if (!immediate) finish?.queued();
          void track(() => immediate ? run() : scheduler.schedule(writeKeysFor(tool, args), run));
        }
      }, () => { socketActive = false; heartbeat?.stop(); adaptiveSearch?.close(); documentReuse?.close(); readHistory?.close(); searchMisses.close(); onClosed(); });
      // Verbindungs-Log RAW: Details lokal verschlüsseln (gleiches
      // RAW-Passwort wie Verlauf), Gateway speichert nur Ciphertext.
      // Ohne Passwort kein Blob, nur das minimale Gateway-Ereignis.
      const connectionBlob = await encryptRawPayload({
        ts: Date.now(), kind: "agent_connect", deviceName: cfg.name,
        gateway: (() => { try { return new URL(gateway).host; }
          catch { return "gateway"; } })(),
        agentVersion: AGENT_VERSION, result: "ok",
      }).catch(() => null);
      if (preference && updates.supported) {
        const policy = await preference.mode();
        updateWithoutPrompt = policy === "auto";
        ownerWebUpdate = policy === "web";
        automaticUpdates = policy !== "ask" && await preference.automatic();
      }
      conn.send({ type: "hello", deviceId: cfg.deviceId, token: cfg.token, permissionMode: mode, agentVersion: AGENT_VERSION, folderSession,
        ...team,
        ...helloCapabilities(personalUpdate, updates.supported),
        ...(teamApproval && updates.supported ? {ownerTeamUpdate:true,ownerTeamStartup:true} : {}),
        ...(updateWithoutPrompt !== undefined ? {updateWithoutPrompt} : {}),
        ...(automaticUpdates !== undefined ? {automaticUpdates} : {}),
        ...(ownerWebUpdate ? {ownerWebUpdate:true} : {}),
        ...(connectionBlob ? { connectionBlob } : {}) });
      helloSent = true;
      if (!connState.connected) welcomeTimeout = setTimeout(() => conn.close(), 20000);
      const signalled = await new Promise<boolean>((r) => {
        const done = (v: boolean) => {
          process.removeListener("SIGTERM", onSig);
          process.removeListener("SIGINT", onSig);
          r(v);
        };
        const onSig = () => done(true);
        process.once("SIGTERM", onSig);
        process.once("SIGINT", onSig);
        void closed.then(() => done(false));
      });
      live.close();
      socketActive = false;
      retireApprovals();
      adaptiveSearch?.close();
      documentReuse?.close();
      readHistory?.close();
      searchMisses.close();
      heartbeat?.stop();
      clearTimeout(welcomeTimeout);
      conn.close();
      connState.connected = false;
      connState.lastDisconnectedAt = new Date().toISOString();
      if (signalled) await stopRunningCommands();
      if (handoff) {
        const {candidate, resume} = handoff;
        if (signalled) { await candidate.dispose(); return; }
        summarize=false;
        viewers.close();
        return resume(gateway, cfg, configPath, entry, currentLang, teamApproval, liveMode).finally(() => candidate.dispose());
      }
      if (signalled) return;
      throw new Error(tr("Gateway closed the connection", "Gateway hat die Verbindung geschlossen"));
    } catch (e) {
      live.close();
      history.offline();
      clearTimeout(welcomeTimeout);
      if (rejected) await stopRunningCommands();
      if (rejected) throw new CliError(tr("Device access rejected.", "Gerätezugriff abgelehnt."),
        tr("Review My devices before pairing again.", "Prüfe vor dem erneuten Koppeln «Meine Geräte».") + "\nnpx @0ps/mcp open devices");
      connState.connected = false;
      connState.lastDisconnectedAt = new Date().toISOString();
      const delay = reconnectDelayMs(backoff);
      connState.backoffMs = delay;
      const seconds = Math.max(1, Math.ceil(delay / 1000));
      const code = (e as NodeJS.ErrnoException)?.code;
      const reason = code === "PROXY_UNREACHABLE" ? tr("Proxy not reachable", "Proxy nicht erreichbar") :
        code === "PROXY_TIMEOUT" ? tr("Proxy does not answer", "Proxy antwortet nicht") :
        code === "PROXY_SIGN_IN" ? tr("Proxy asks for a sign-in", "Proxy verlangt eine Anmeldung") :
        code === "PROXY_REFUSED" ? tr("Proxy refuses the connection", "Proxy lehnt die Verbindung ab") :
        certificateCodes.has(String(code)) ? tr("Certificate not trusted", "Zertifikat nicht vertrauenswürdig") :
        code === "ENOTFOUND" || code === "EAI_AGAIN" ? tr("Gateway name not resolved", "Gateway-Name nicht auflösbar") :
        code === "ECONNREFUSED" ? tr("Connection refused", "Verbindung abgelehnt") :
        code === "ETIMEDOUT" || (e as Error)?.message === "websocket handshake timeout" ? tr("Connection timed out", "Zeitüberschreitung") :
        (e as Error)?.message === "WebSocket upgrade rejected" ? tr("WebSocket connection refused", "WebSocket-Verbindung abgelehnt") :
        tr("Connection lost", "Verbindung unterbrochen");
      console.error(statusLine("warn", "Offline", reason + " · " +
        tr("Retrying in " + seconds + " s", "Neuer Versuch in " + seconds + " s"), {}, "Offline ·"));
      if (isInteractive() && !retryHintShown) {
        retryHintShown = true;
        console.error(nextStep(tr("Check the connection in another terminal.", "Prüfe die Verbindung in einem zweiten Terminal.") +
          "\nnpx @0ps/mcp check", terminalLang()));
      }
      const cancelled=await new Promise<boolean>(resolve=>{
        const finish=(cancelled:boolean)=>{
          clearTimeout(timer);
          process.off("SIGINT",stop);
          process.off("SIGTERM",stop);
          resolve(cancelled);
        };
        const stop=()=>finish(true);
        const timer=setTimeout(()=>finish(false),delay);
        process.once("SIGINT",stop);
        process.once("SIGTERM",stop);
      });
      if (cancelled) { await stopRunningCommands(); return; }
      return "retry";
    }
  }
}

/** RAW-Passwort gesetzt? Nur Existenz, nie Wert lesen/zeigen. */
function rawPasswordSet(): boolean {
  if (process.env.LOCALBRIDGE_VERLAUF_PASSWORT) return true;
  try { return readFileSync(verlaufPasswordPath(), "utf8").trim().length > 0; }
  catch { return false; }
}
function runningAgentPid(configPath: string, requireStopped = false): number | null {
  try {
    const pid = Number(readFileSync(join(dirname(configPath), "agent.lock"), "utf8").trim());
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) {
      if (requireStopped) throw new Error("Invalid lock");
      return null;
    }
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    if (requireStopped && !["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw new CliError(tr("Cannot verify that the agent has stopped.", "Der Agentenstatus ist unklar."), "npx @0ps/mcp status");
    return null;
  }
}
async function cliUpdateNotice(lang: CliLang): Promise<string | null> {
  if (process.env.OPS_NO_UPDATE_CHECK) return null;
  return updateNotice(AGENT_VERSION, await fetchLatestVersion(fetchFn), lang);
}

const cliLocation = () => ({
  home: homedir(), config: configPathFor(platform(), homedir(), process.env), pathEnv: process.env.PATH,
});
const zeroPsInstalled = () => hasLocalCommand(cliLocation());

async function setupTerminal(action: "offer" | "setup" | "remove", opts: CliOptions) {
  const interactive = isInteractive() && !!process.stdout.isTTY;
  if (action === "offer" && !canOfferSetup(opts,interactive)) return true;
  if (!interactive) throw new CliError(tr("Setup needs an interactive terminal for your confirmation.",
    "Für die Bestätigung brauchst du ein interaktives Terminal."),
    "npx @0ps/mcp setup" + (action === "remove" ? " remove" : ""));
  const location = cliLocation();
  try {
    return await terminalSetup({
      action, location, source:fileURLToPath(import.meta.url), version:AGENT_VERSION, lang:terminalLang(),
      style:{isTty:true, columns:process.stderr.columns, rows:process.stderr.rows},
      running:()=>!!runningAgentPid(location.config,true), ask, show:line=>console.error(line),
    });
  } catch (error) {
    if (error instanceof Cancelled) throw error;
    console.error(warnText(tr("Check your user directory and file permissions.",
      "Prüfe deinen Benutzerordner und die Dateirechte.")) + "\nnpx @0ps/mcp setup");
    return false;
  }
}

async function showTeams(gateway: string, cfg: Config, opts: CliOptions,
  check?: () => ReturnType<typeof inspectFolders>): Promise<number> {
  const url = teamSetupUrl(gateway, cfg.deviceId);
  const needsLogin = !cfg.session?.token || cfg.session.expiresAt <= Date.now();
  console.error("\n" + teamGuide(terminalLang(), cfg.teamFolder!, url, !!check, needsLogin));
  if (!isInteractive() || opts.noBrowser) return 0;
  if (!await openBrowser(url)) console.error(statusLine("warn", "Browser",
    tr("Browser unavailable. Open the link above.", "Browser nicht verfügbar. Öffne den Link oben.")));

  // Only a second terminal may ask. The agent's own stdin is reserved for
  // access requests. Opening the browser alone never triggers a lookup.
  if (!check || needsLogin || opts.yes) return 0;
  const answer = await ask("\n" + wrapText(tr("Done in the browser? Check access now? [y/N]",
    "Im Browser fertig? Zugriff jetzt prüfen? [j/N]"), process.stderr.columns) + " ", false, Date.now() + 300_000);
  if (!/^(j|ja|y|yes)$/i.test(answer)) return 0;
  const result = await check();
  console.error("\n" + result.text);
  return result.verified ? 0 : 1;
}

async function startProjects(opts: CliOptions): Promise<number> {
  activeCommand = "projects";
  if (!opts.projectDemo && !isInteractive()) throw new CliError(terminalOnlyNotice(terminalLang()), "npx @0ps/mcp projects");
  const { serveProjects } = await import("./project-browser.js");
  const configPath = configPathFor(platform(), homedir(), process.env);
  const snapshot: { source?: string } = {};
  const profile = opts.projectDemo ? null : await loadConfig(configPath, source => { snapshot.source = source; });
  currentLang = opts.lang ?? effectiveLang(process.env, profile?.language);
  const gateway = opts.projectDemo ? DEFAULT_GATEWAY : resolveGateway(undefined, process.env, profile?.gateway, terminalLang());
  if (profile?.session || profile?.token) checkGatewayForAccount(gateway, profile.gateway, terminalLang());
  checkProjectDevice(opts.projectDeviceId, profile, terminalLang());
  let session = profile?.session;
  if (!opts.projectDemo) {
    console.error(wrapText(opts.preferredTeamId
      ? tr("Team project · Check the team and folder in the browser. No access is granted by this command.",
          "Teamprojekt · Prüfe Team und Ordner im Browser. Dieser Befehl gibt noch keinen Zugriff frei.")
      : tr("In the browser, choose My devices or Team devices for the folder. This does not pair your entire device.",
          "Wähle für den Ordner im Browser «Meine Geräte» oder «Teamgeräte». Dein Gerät wird dabei nicht als Ganzes gekoppelt.")));
    if (session && (session.expiresAt <= Date.now() ||
        await getSession(fetchFn, gateway, session.token, 5000).catch(() => undefined) === null)) {
      console.error(sessionExpiredNotice());
      session = undefined;
    }
    if (!session) {
      console.error(wrapText(tr("Sign in to see your teams and connect a folder to your account.",
        "Melde dich an, um deine Teams zu sehen und einen Ordner mit deinem Konto zu verbinden.")));
      const cfg: Config = { ...(profile ?? { deviceId: randomUUID(), name: hostname(), allowedDirs: [] }), gateway, session };
      const result = await performLogin(gateway, cfg, { ...opts, command: "projects" }, configPath, false,
        { ...snapshot, deviceOwner: opts.projectDeviceId ? profile?.session?.email : undefined });
      session = result === "session" ? cfg.session : undefined;
    }
  }
  if (opts.preferredTeamId && !session)
    throw new CliError(tr("Sign in to use team projects.", "Melde dich für Teamprojekte an."), "npx @0ps/mcp login");
  const panel = await serveProjects(opts.projectDemo ? {demo:true} : {
    demo:false, gateway, configPath, session, preferredTeamId:opts.preferredTeamId,
    // The gateway has been checked above. The device token never leaves the profile.
    parentDeviceId: opts.projectDeviceId ?? (isCredential(profile?.token) && profile.session && profile.session.email === session?.email
      ? profile.deviceId : undefined),
    confirm:async(question,deadline)=>/^(j|ja|y|yes)$/i.test(await ask(question,false,deadline))
  },async url=>{
    console.error(wrapText(opts.projectDemo ? tr("Project demo · Ctrl+C to stop.", "Projektvorschau · Strg+C zum Beenden.") :
      tr("Keep this terminal open for confirmations. Ctrl+C ends the connection.",
        "Lass dieses Terminal für Bestätigungen offen. Strg+C beendet die Verbindung.")));
    if(opts.noBrowser||!await openBrowser(url))console.error(url);
  });
  const close=()=>panel.close();
  process.once("SIGINT",close);process.once("SIGTERM",close);
  return 0;
}

function logoFeedback(action: CliOptions["logoAction"], env = process.env) {
  const isTty = !!process.stdout.isTTY;
  const columns = process.stdout.columns || 78;
  const paragraph = (text: string) => wrapText(text, Math.min(78,columns));
  return manageLogoFont(action, terminalLang(), env, platform(), {
    isTty, columns, rows: process.stdout.rows || 24, paragraph,
    heading: text => paintHeading(paragraph(text), {env,isTty}),
  });
}

async function main(argv: string[], menuLang?: LangCode): Promise<number> {
  // Node.js itself does not send fetch through a proxy. See proxy.ts.
  installProxyFetch();
  let opts: CliOptions;
  try {
    const flag = argv.findIndex(a => a === "--lang" || a.startsWith("--lang="));
    const requested = flag < 0 ? undefined : normalizeLang(argv[flag] === "--lang" ? argv[flag+1] : argv[flag].slice(7));
    currentLang = requested ?? menuLang ?? effectiveLang(process.env);
    opts = parseArgs(argv, terminalLang());
    activeCommand = opts.command;
  } catch (e) {
    if (e instanceof CliError) {
      const command = COMMANDS.find(c => c === argv[0]);
      const next = command === "update" ? UPDATE_COMMAND :
        command && command !== "help" ? "npx @0ps/mcp " + command + " --help" : "npx @0ps/mcp help";
      const reason = command === "update" ? tr("Run the update without extra options.", "Starte das Update ohne weitere Optionen.") : e.message;
      console.error(errorBlock(reason, e.next ?? next, terminalLang()));
      return 2;
    }
    throw e;
  }
  if (opts.version) { console.log(`0ps ${AGENT_VERSION}`); return 0; }
  if (opts.lang) currentLang = opts.lang;
  const screen = {isTty:!!process.stdout.isTTY, columns:process.stdout.columns, rows:process.stdout.rows};
  // Interactive startup and the setup preview write to stderr. Redirecting
  // stdout must not discard the display preference of the interactive TTY.
  const interactiveScreen = {isTty:isInteractive(), columns:process.stderr.columns, rows:process.stderr.rows};
  if (screen.isTty || interactiveScreen.isTty) {
    const config = cliLocation().config;
    const prefs = loadTerminalPreferences(config);
    setThemeDefault(process.env,prefs.theme==="auto" ? undefined : prefs.theme);
    if (opts.logo !== "sixel" && opts.logo !== "setup") {
      restoreDisplay(config,screen.isTty ? screen : interactiveScreen);
      if (prefs.logo && prefs.logo!=="auto" && !process.env.OPS_LOGO?.trim())
        setLogoDefault(process.env,{mode:prefs.logo});
    }
  }
  // The setup and preview commands run before loading the pairing profile.
  // A missing or broken profile must never stop local help or a preview.
  if (!menuLang && !opts.lang && !process.env.OPS_LANG && !process.env["0PS_LANG"] &&
      (opts.command === "menu" || opts.command === "display" || opts.logo === "setup" || opts.logoAction === "status" || ((platform() === "win32" || wslSession(process.env)) &&
        (opts.command === "setup" || opts.logoAction || opts.logo === "demo" || opts.logo === "sixel")))) {
    const profile = await loadConfig(cliLocation().config).catch(() => null);
    currentLang = effectiveLang(process.env, profile?.language);
  }
  if (opts.command === "menu" || opts.command === "display") {
    if (!isInteractive() || !screen.isTty) {
      console.error(terminalOnlyNotice(terminalLang()));
      return 1;
    }
    // Keep the full language for mail even when the menu itself falls back to English.
    const selectedLang = currentLang;
    const dialog = {lang:terminalLang(),ask,show:(line:string)=>console.error(line)};
    if (opts.command === "display") {
      const screen = () => ({columns:process.stderr.columns,rows:process.stderr.rows,isTty:isInteractive()});
      return await editTerminalPreferences({config:cliLocation().config,screen,...dialog}) ? 0 : 1;
    }
    const next = await chooseTerminalCommand({...dialog,dispatch:async args=>{
      try { await main(args,selectedLang); }
      catch (error) {
        if (error instanceof Cancelled) throw error;
        console.error(failureText(error,activeCommand,terminalLang()));
      } finally {
        activeCommand = "menu";
        currentLang = selectedLang;
      }
    }});
    return next ? main(next,selectedLang) : 0;
  }
  if (opts.logo === "setup") {
    if (!isInteractive() || !screen.isTty) {
      console.error(tr("Run --logo-setup directly in an interactive terminal.",
        "Starte --logo-setup direkt in einem interaktiven Terminal."));
      return 1;
    }
    const ok = await chooseDisplay({config:cliLocation().config,style:interactiveScreen,lang:terminalLang(),
      ask,show:line=>console.error(line)});
    return ok ? 0 : 1;
  }
  if (opts.logo) {
    const env = opts.logo === "sixel" ? { ...process.env, OPS_LOGO: "sixel" } : process.env;
    const tty = Boolean(process.stdout.isTTY);
    const output = opts.logo === "demo" ? terminalDemo(terminalLang(), { env, isTty:tty,
      columns: process.stdout.columns, rows: process.stdout.rows }) : terminalLogo({ env });
    console.log(output);
    if (tty && (platform() === "win32" || wslSession(env)) && opts.logo === "sixel") {
      if (!output.startsWith("\x1bP")) console.log("\n" + logoFeedback("status",env).message);
      else console.log(tr("If the image looks right, enable it for this window.",
        "Wenn das Bild stimmt, kannst du es für dieses Fenster aktivieren.") +
        (wslSession(env) ? "\n  export OPS_LOGO=sixel" :
          `\n  CMD          set "OPS_LOGO=sixel"\n  PowerShell   $env:OPS_LOGO='sixel'`));
    }
    return 0;
  }
  if (opts.logoAction) {
    const display = opts.logoAction === "status" && displayStatus(cliLocation().config,screen,terminalLang());
    if (display) {
      console.log(display.summary);
      if (!display.includeDiagnostics) return 0;
      console.log("");
    }
    const result = logoFeedback(opts.logoAction);
    if (result.ok && opts.logoAction === "remove" && isInteractive() && platform() === "linux" && !process.env.WT_SESSION && !wslSession(process.env))
      rememberChoice(cliLocation().config,"fonts");
    if (result.ok) console.log(result.message);
    else console.error(result.message);
    return result.ok ? 0 : 1;
  }
  if (opts.command === "setup") return await setupTerminal(opts.removeCommand ? "remove" : "setup",opts) ? 0 : 1;
  if (opts.command === "raw-passwort" || opts.command === "verlauf-passwort") {
    // Passwort nur lokal setzen (Datei 600), nie ans Gateway.
    // Verlust = Verlauf/Pläne nicht mehr lesbar, keine Hintertür.
    if (process.stdin.isTTY && !process.stderr.isTTY) throw new CliError(tr(
      "Enter the password directly in your terminal so it stays hidden.",
      "Gib das Passwort direkt im Terminal ein, damit die Eingabe verdeckt bleibt."), "npx @0ps/mcp raw-passwort");
    if (isInteractive()) console.error(wrapText(tr(
      "Keep your old password for earlier backups and history.",
      "Bewahre dein bisheriges Passwort für ältere Sicherungen und Verlaufsdaten auf.")));
    const pw1 = await ask(tr("Local RAW password (hidden)  ", "Lokales RAW-Passwort (verdeckt)  "), true);
    const pw2 = await ask(tr("Repeat  ", "Wiederholen  "), true);
    if (!pw1 || pw1 !== pw2) {
      console.error(errorBlock(
        tr("RAW passwords do not match, nothing saved.", "RAW-Passwörter stimmen nicht überein, nichts gespeichert."),
        "npx @0ps/mcp raw-passwort",
        currentLang === "de" ? "de" : "en"));
      return 1;
    }
    const path = verlaufPasswordPath();
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, pw1 + "\n", { mode: 0o600 });
    await chmod(path, 0o600).catch(() => {});
    console.error(okBlock(tr("RAW password saved locally. Keep it for your history, plans and backups.",
      "RAW-Passwort lokal gespeichert. Bewahre es für Verlauf, Pläne und Sicherungen auf."),
      tr("Restart the agent to use the password. Check the running service first.",
        "Starte den Agenten neu, damit das Passwort wirkt. Prüfe zuerst den laufenden Dienst.") + "\nnpx @0ps/mcp status", terminalLang()));
    return 0;
  }

  const language = currentLang === "de" ? "de" : "en";
  if (["support","gast","diagnose"].includes(opts.command)) return supportTerminal(opts, language, openBrowser);
  if (opts.command === "projects") return startProjects(opts);
  const configPath = opts.config ? expandHome(opts.config)
    : configPathFor(platform(), homedir(), process.env);
  // Offer support before opening any existing private configuration.
  const fresh = opts.command === "connect" && !existsSync(configPath) &&
    (opts.config || !existsSync(legacyConfigPath(homedir())));
  // The browser assistant has its own folder selection and uses the default profile.
  const offerProjects = !opts.config && !opts.gateway && !opts.name && !opts.email && !opts.mode &&
    !opts.allow.length && !opts.scopes.length && !opts.yes && !opts.purge;
  const choice = fresh ? await chooseConnection(opts.command, true, isInteractive(), language, ask, true, offerProjects) : undefined;
  if (choice === "projects") return startProjects(opts);
  if (choice === "support") {
    activeCommand = "support";
    return supportTerminal(opts, language, openBrowser);
  }
  let cfg: Config | null = null;
  let profileSource: string | undefined;
  try {
    cfg = await loadConfig(configPath, ["folders", "update", "team"].includes(opts.command) ? source => { profileSource = source; } : undefined);
    if (!cfg && !opts.config) cfg = await loadConfig(legacyConfigPath(homedir()));
  } catch (error) {
    // Even with a broken local profile, help must still work.
    if (opts.command !== "help" || !(error instanceof CliError)) throw error;
  }
  const profileExists = cfg !== null;
  cfg ??= { deviceId: randomUUID(), name: hostname(), allowedDirs: [] };
  if (opts.name) cfg.name = opts.name;
  if (opts.lang) cfg.language = opts.lang;
  currentLang = opts.lang ?? menuLang ?? effectiveLang(process.env, cfg.language);
  const lang = terminalLang();
  if (opts.config && !["help","open"].includes(opts.command)) {
    console.error(wrapText(tr("You are using a custom profile. Add the same --config option to the suggested commands.",
      "Du verwendest ein eigenes Profil. Ergänze bei den vorgeschlagenen 0ps-Befehlen wieder dieselbe Option --config.")));
  }
  if (opts.command === "help") {
    console.log(helpText(lang, screen, opts.helpTopic, opts.helpAll ? "all" : "overview"));
    return 0;
  }
  const watchFits = () => process.stderr.columns >= 20 && process.stderr.rows >= 5;
  const watch = (pid:number) => {
    const settings = liveSettings(cliLocation().config,opts.live,true);
    return watchActivity(cfg,pid,lang,settings.env,settings.mode);
  };
  if (opts.command === "watch") {
    if (!isInteractive() || !screen.isTty) {
      console.error(terminalOnlyNotice(lang));
      return 1;
    }
    if (!watchFits()) {
      console.error(tr("Enlarge the terminal to at least 20 x 5 cells.","Vergrössere das Terminal auf mindestens 20 x 5 Zeichen."));
      return 1;
    }
    const pid = runningAgentPid(configPath);
    if (!pid || !cfg.token) {
      console.error(tr("No running agent for this profile. Check the local status.",
        "Für dieses Profil läuft kein Agent. Prüfe den lokalen Status.")+"\nnpx @0ps/mcp status");
      return 1;
    }
    return watch(pid);
  }
  const runtime = () => folderRuntime(configPath, cfg, runningAgentPid(configPath));
  const profileUnchanged = async () => !!profileSource && await readFile(configPath, "utf8").catch(() => null) === profileSource;
  const currentRuntime = async () => await profileUnchanged() ? runtime() : undefined;
  if (opts.command === "folders") {
    const interactive = !opts.foldersList && !opts.foldersCheck && isInteractive() && !!process.stdout.isTTY;
    const output = interactive ? process.stderr : process.stdout;
    const style = { isTty: !!output.isTTY, columns: output.columns, rows: output.rows };
    const inspect = (path?: string) => inspectFolders(cfg, path ? expandHome(path) : undefined, lang, style, currentRuntime);
    if (opts.foldersCheck) {
      const check = await inspect(opts.folderPath);
      console.log(check.text);
      return check.verified ? 0 : 1;
    }
    const local = await runtime();
    await manageFolders(cfg, {
      lang, interactive, configPath, source: profileSource, ask, expand: expandHome, style,
      running: () => runningAgentPid(configPath, true),
      runtime: local && versionLabel(local.version, lang) + (local.matches ? "" :
        tr(" · saved settings differ", " · gespeicherte Einstellungen weichen ab")),
      inspect: async path => (await inspect(path?.replace(/^(["'])(.*)\1$/, "$2"))).text,
      show: text => output.write(text + "\n"),
    });
    return 0;
  }
  if (cfg.token && opts.email && ["connect", "run", "install"].includes(opts.command)) {
    throw new CliError(tr("--email only applies during setup. This device is already paired.",
      "--email gilt hier nur bei der Einrichtung. Das Gerät ist bereits gekoppelt."),
      tr("To sign in separately in your terminal", "Für eine separate Anmeldung im Terminal") + "\nnpx @0ps/mcp login");
  }
  // --scope proposes permissions during pairing. A saved device token
  // keeps its existing grants, even if a narrower scope was passed.
  if (cfg.token && opts.scopes.length && ["connect", "run", "install"].includes(opts.command)) {
    throw new CliError(tr("--scope only applies when pairing. Existing permissions are unchanged.",
      "--scope gilt nur beim Koppeln. Die bisherigen Rechte bleiben bestehen."),
      tr("Review the device permissions in your browser.", "Prüfe die Geräterechte im Browser.") + "\nnpx @0ps/mcp open devices");
  }
  if (isInteractive() && ["connect", "run", "team", "install", "login", "update"].includes(opts.command)) {
    const logo = terminalLogo({ isTty: !!process.stderr.isTTY, columns: process.stderr.columns, rows: process.stderr.rows });
    console.error(logo + (logo === "0ps" ? "  " : "\n") +
      terminalText(cfg.name) + "  ·  CLI " + AGENT_VERSION);
  }
  // Läuft der Agent schon, hier kurz stoppen: Logo + Läuft-schon-Meldung
  // mit Tipps genau einmal, statt Tipps erst beim Start und dann noch
  // einmal in der Doppelstart-Meldung zu zeigen.
  if (opts.command === "connect" || opts.command === "run") {
    const runningPid = runningAgentPid(configPath);
    if (runningPid) {
      if (opts.allow.length || opts.mode || opts.scopes.length || opts.name) {
        const reason = tr("The agent is already running", "Der Agent läuft bereits") + " (PID " + runningPid + "). " +
          tr("No settings were changed.", "Einstellungen unverändert.");
        const hint = tr("Check your settings and startup service. Once tasks finish, press Ctrl+C in the original terminal or stop the service. Then retry.",
          "Prüfe Einstellungen und Autostart. Wenn alle Aufgaben erledigt sind, drücke im ursprünglichen Terminal Strg+C oder beende den Dienst. Wiederhole dann den Befehl.");
        console.error(errorBlock(reason, hint + "\nnpx @0ps/mcp status", lang));
        return 1;
      }
      console.error(alreadyRunningText(runningPid, lang, zeroPsInstalled()));
      if (isInteractive() && !opts.config && !opts.gateway &&
          cfg.token && (!hasTeam(cfg) || await teamHello(cfg)) && (cfg.gateway ?? DEFAULT_GATEWAY) === DEFAULT_GATEWAY) {
        const runtime = await folderRuntime(configPath, cfg, runningPid);
        if (!runtime || compareVersions(runtime.version, AGENT_VERSION) < 0)
          console.error("\n" + (runtime ? versionLabel(runtime.version,lang) :
            tr("The running version is unknown.", "Die laufende Version ist unbekannt.")) + "\n" +
            (platform()==="win32" || platform()==="linux"?tr("To check the update in this window, leave the old agent running.",
              "Lass den bisherigen Agenten laufen und prüfe das Update in diesem Fenster."):
              tr("Check Updates in My devices. For a manual update, finish tasks and stop the original agent first.",
                "Prüfe die Updates unter «Meine Geräte». Beende für ein manuelles Update zuerst die Aufgaben und den laufenden Agenten.")) +
            "\n  " + UPDATE_COMMAND);
      }
      // Only a plain second start may offer to attach. No custom profile,
      // gateway, permissions, service options or redirected streams.
      const simple = argv.every((arg,i)=>arg===opts.command || arg==="--lang" ||
        arg.startsWith("--lang=") || argv[i-1]==="--lang");
      if (simple && !process.env.LB_GATEWAY && cfg.token && isInteractive() && screen.isTty &&
          watchFits() && liveSupported(process.env)) {
        const answer = await ask(tr("Open the read-only live view here? [y/N] ",
          "Live-Protokoll hier nur ansehen? [j/N] "));
        if (/^(j|ja|y|yes)$/i.test(answer.trim())) return watch(runningPid);
      }
      return 0;
    }
  }
  const gateway = resolveGateway(opts.gateway, process.env, cfg.gateway, lang);
  if ((cfg.session || cfg.token) && opts.command !== "bind") checkGatewayForAccount(gateway, cfg.gateway, lang);
  const ownProfile = !opts.config && !!cfg.token && gateway === DEFAULT_GATEWAY && existsSync(configPath);
  const updateTeam = ownProfile && hasTeam(cfg) && ["update","status","check"].includes(opts.command)
    ? await teamHello(cfg) : undefined;
  const canUpdate = ownProfile && (!hasTeam(cfg) || !!updateTeam);
  if (opts.command === "update") {
    const teamApproval = await bindOwnerTeamUpdate(configPath, cfg, updateTeam);
    const os = platform();
    const running = () => runningAgentPid(configPath, true);
    const show = (text: string) => console.error(text.split("\n")
      .map(line => wrapText(line, Math.min(process.stderr.columns || 78,78))).join("\n"));
    const result = await manualUpdate({
      config:configPath,entry:fileURLToPath(import.meta.url),gateway,version:AGENT_VERSION,
      paired:ownProfile,personal:!hasTeam(cfg),teamApproval,
      interactive:isInteractive(), running, profileSource,
      handover: (os === "win32" || os === "linux") && canUpdate && !process.env.CI ? {
        choose: async pid => {
          const options = {pid,lang,version:AGENT_VERSION,team:!!updateTeam,
            runtime:await folderRuntime(configPath,cfg,pid),ask,show,open:openBrowser};
          return os==="linux" ? chooseLinuxUpdate(options,await runningSystemdUnit(pid)) : chooseWindowsUpdate(options);
        },
        wait: (pid,lock) => waitInTerminal({platform:os,pid,lock,config:configPath,lang,show,running}),
      } : undefined,
      approve:async()=>/^(j|ja|y|yes)$/i.test(await ask(tr(
        "Verify 0ps "+AGENT_VERSION+", update existing local copies and connect in this terminal? [y/N] ",
        "0ps "+AGENT_VERSION+" prüfen, vorhandene lokale Kopien aktualisieren und in diesem Terminal verbinden? [j/N] "))),
      ready:async count=>{
        if(count)console.error(tr("Existing local copies updated.","Vorhandene lokale Kopien aktualisiert."));
        console.error(tr("Connecting …","Verbindung wird aufgebaut …"));
        await connect(gateway,cfg,configPath,{updateApproval:teamApproval});
      },
    });
    if (result === "started" || result === "browser" || result === "current") return 0;
    if (result === "timeout" || result === "changed") {
      console.error(errorBlock(result === "timeout" ?
        tr("Wait timed out. Check the original window and try again.", "Wartezeit abgelaufen. Prüfe das bisherige Fenster und versuche es erneut.") :
        tr("The agent or profile changed. Check your status before trying again.",
           "Agent oder Profil hat sich geändert. Prüfe vor einem neuen Versuch den Status."),
        "npx @0ps/mcp status" + "\n" + UPDATE_COMMAND, lang));
      return 1;
    }
    if(result==="cancelled"){
      console.error(tr("Update cancelled.","Update abgebrochen."));
      return 0;
    }
    if (result === "running") {
      const pid = runningAgentPid(configPath);
      const local = pid && await folderRuntime(configPath,cfg,pid);
      const canWebUpdate = updateTeam ? !!(local && local.matches && local.ownerTeamUpdate) :
        !local || compareVersions(local.version,"0.4.35")>=0;
      console.error(pid ? runningAdvice("update", pid, await runningSystemdUnit(pid), lang,os,{canWebUpdate})
        : errorBlock(tr("The agent just stopped.", "Der Agent wurde gerade beendet."), UPDATE_COMMAND, lang));
      return 1;
    }
    if (result === "unavailable") {
      if (!isInteractive()) console.error(errorBlock(tr("Updates need confirmation in an interactive terminal.",
        "Bestätige das Update in einem interaktiven Terminal."), UPDATE_COMMAND, lang));
      else if (!cfg.token) console.error(errorBlock(tr("This device is not paired yet.", "Dieses Gerät ist noch nicht gekoppelt."),
        "npx @0ps/mcp", lang));
      else if (ownProfile && hasTeam(cfg)) console.error(errorBlock(tr(
        "Check the saved team folder and its read permission before updating.",
        "Prüfe vor dem Update den gespeicherten Team-Ordner und sein Leserecht."),
        "npx @0ps/mcp folders list", lang));
      else console.error(errorBlock(tr("Manual updates require your own device on the official gateway with a saved local profile.",
        "Manuelle Updates sind für eigene Geräte mit lokalem Profil am offiziellen Gateway verfügbar."),
        "npx @0ps/mcp status", lang));
    } else console.error(errorBlock(tr("Could not verify or install the release.", "Die Version konnte nicht geprüft oder installiert werden."),
      tr("Check your connection, then retry.", "Prüfe die Verbindung und versuche es erneut.") + "\n" + UPDATE_COMMAND, lang));
    return 1;
  }
  if (opts.command === "open") {
    const url = webAddress(gateway, opts.webPage);
    console.log(url);
    if (!opts.noBrowser && isInteractive() && !await openBrowser(url)) {
      console.error(tr("Open the link above in your browser.", "Öffne den Link oben in deinem Browser."));
    }
    return 0;
  }
  cfg.gateway = gateway;

  if (opts.command === "team") {
    const running = runningAgentPid(configPath);
    const activeFolder = running && await teamHello(cfg) ? cfg.teamFolder : undefined;
    if (activeFolder && !opts.teamOff && (!opts.allow.length ||
        (opts.allow.length === 1 && expandHome(opts.allow[0]) === activeFolder))) {
      return showTeams(gateway, cfg, opts, async () => {
        if (!await profileUnchanged()) throw new CliError(tr(
          "Your profile changed. Check access again.", "Dein Profil hat sich geändert. Prüfe den Zugriff erneut."),
          "npx @0ps/mcp folders check");
        return inspectFolders(cfg, activeFolder, lang, { isTty: true, columns: process.stderr.columns }, currentRuntime);
      });
    }
    if (running) {
      const goal = opts.teamOff ? "team off" : activeFolder ? "switch" : "team";
      console.error(runningAdvice(goal, running, await runningSystemdUnit(running), lang));
      return 1;
    }
    if (opts.teamOff) {
      if (cfg.teamFolder !== undefined || cfg.teamEpoch !== undefined) {
        disableTeam(cfg);
        await saveConfig(configPath, cfg);
      }
      console.log(okBlock(tr("Local team access is off. Pairing unchanged.", "Lokale Team-Freigabe beendet. Kopplung unverändert."),
        tr("Manage existing approvals in the browser", "Bestehende Freigaben im Browser verwalten") +
        "\nnpx @0ps/mcp open team", lang, { isTty: Boolean(process.stdout.isTTY) }));
      return 0;
    }
    if (cfg.token && (opts.mode || opts.scopes.length || opts.email || opts.name)) {
      throw new CliError(tr("Keep the current device settings.", "Behalte die Geräteeinstellungen bei."), "npx @0ps/mcp team");
    }
  }

  if (opts.command === "doctor") {
    const [folders, rawConfigured, serviceLines] = await Promise.all([
      Promise.all(cfg.allowedDirs.map(async path => {
        try { await access(path, constants.R_OK); return (await stat(path)).isDirectory(); }
        catch { return false; }
      })),
      loadVerlaufPassword().then(value => Boolean(value)),
      serviceStatus(platform()),
    ]);
    const checks = await runDoctor({
      lang, nodeVersion: process.version, gateway, paired: Boolean(cfg.token),
      mode: cfg.permissionMode, directoryCount: cfg.allowedDirs.length,
      accessibleDirectories: folders.filter(Boolean).length, rawConfigured,
      serviceStatus: serviceHealth(serviceLines), proxy: !!proxyFor(new URL(gateway)),
    });
    console.log(`0ps doctor • ${AGENT_VERSION}`);
    console.log(doctorReport(checks, lang, process.stdout.columns));
    return doctorExitCode(checks);
  }

  if (opts.command === "status") {
    const de = currentLang === "de";
    const output = { isTty: Boolean(process.stdout.isTTY), columns: process.stdout.columns, rows: process.stdout.rows };
    const styled = styledTerminal(output);
    const pid = runningAgentPid(configPath);
    // On a short screen keep the state and recommended command in the same viewport.
    const summary = styled && output.rows < 32;
    console.log(summary ? flowHeading(tr("Local status", "Lokaler Status"), 0, 0, "CLI " + AGENT_VERSION, output) : terminalLogo(output));
    if (!summary) console.log("");
    if (styled) console.log(localStatus(Boolean(cfg.token), pid, lang, output));
    const group = (label: string) => { if (styled) console.log("\n" + paintHeading(label, output)); };
    const item = (label: string, value: string) => console.log(kvLine(label, value, 12, output.columns));
    if (!summary) item("CLI", AGENT_VERSION);
    const local = await folderRuntime(configPath, cfg, pid);
    if (local) item(tr("Versions", "Versionen"), versionLabel(local.version, lang));
    item(tr("Device", "Gerät"), cfg.name + (profileExists ? " (" + cfg.deviceId + ")" : ""));
    item("Gateway", gateway);
    if (!styled) {
      item(tr("Paired", "Gekoppelt"), cfg.token ? tr("yes, token saved locally", "ja, Token lokal gespeichert") : tr("no", "nein"));
      item("Agent", pid ? tr("running", "läuft") + " (PID " + pid + ")" : tr("not running", "läuft nicht"));
    }
    if (cfg.session) {
      const { email, method, expiresAt } = cfg.session;
      const expiry = expiresAt && expiresAt <= Date.now() ? tr(", expired", ", abgelaufen") :
        tr(", saved locally, unverified", ", lokal gespeichert, ungeprüft") +
        (expiresAt ? tr(", local expiry ", ", lokaler Ablauf ") + new Date(expiresAt).toLocaleString(de ? "de-CH" : "en-GB") : "");
      item("Login", email + " (" + (method === "google" ? "Google" : tr("email code", "E-Mail-Code")) + ")" + expiry);
    } else item("Login", cfg.token ? tr("optional, device stays paired", "optional, Gerät bleibt gekoppelt") :
      tr("not signed in", "nicht angemeldet"));
    item(tr("Language", "Sprache"), languageName(currentLang) + " (" + currentLang + ")");
    item("Config", styled && !profileExists && !opts.config
      ? tr("Created during setup", "Wird beim Einrichten angelegt") : configPath);
    group(tr("Saved access settings", "Gespeicherte Zugriffsrechte"));
    item(tr("Shared", "Freigegeben"), cfg.allowedDirs.join(", ") || tr("nothing yet", "noch nichts"));
    if (cfg.teamFolder) item(tr("Team folder", "Team-Ordner"), await teamHello(cfg) ? cfg.teamFolder : tr("inactive", "inaktiv"));
    if (cfg.scopes) item(tr("Rights", "Rechte"), cfg.scopes.join(", ") || tr("none", "keine"));
    item(tr("Saved mode", "Modus lokal"), cfg.permissionMode ? cfg.permissionMode + (de ? " (" + permissionModeLabel(cfg.permissionMode) + ")" : "") :
      tr("choose on start, default ask", "Auswahl beim Start, Standard ask"));
    if (cfg.permissionMode === "custom") item(tr("Rules", "Regeln"), JSON.stringify(normalizePermissionRules(cfg.permissionRules)));
    item("RAW", rawPasswordSet() ? tr("password set locally", "Passwort lokal gesetzt") : tr("optional, not set", "optional, nicht gesetzt"));
    group(tr("Background service for this user", "Hintergrunddienst des Benutzers"));
    for (const line of await serviceStatus(platform(), undefined, process.env, undefined, lang)) console.log(terminalText(line));
    const update = await cliUpdateNotice(lang);
    if (update) item("Update", update);
    const action = !cfg.token && pid ? tr("Check the running agent and its profile in the original terminal. Review devices in the browser.",
      "Prüfe im ursprünglichen Terminal, mit welchem Profil der Agent läuft. Öffne die Geräteübersicht.") + "\nnpx @0ps/mcp open devices" :
      !cfg.token ? tr("Pair this device", "Dieses Gerät koppeln") + "\nnpx @0ps/mcp" :
      canUpdate && (update || (pid && local?.matches &&
        compareVersions(local.version,AGENT_VERSION) < 0)) ? updateAction(Boolean(pid), lang,platform(),
          !!updateTeam && !(local?.matches && local.ownerTeamUpdate)) :
      !pid ? tr("Start the agent", "Agent starten") + "\nnpx @0ps/mcp" :
      tr("Check the gateway and sign-in", "Gateway und Anmeldung prüfen") + "\nnpx @0ps/mcp check";
    console.log("\n" + nextStep(action, lang, { isTty: Boolean(process.stdout.isTTY), columns: process.stdout.columns }));
    return 0;
  }

  if (opts.command === "check") {
    const output = { isTty: Boolean(process.stdout.isTTY), columns: process.stdout.columns, rows: process.stdout.rows };
    console.log(terminalLogo(output));
    console.log("");
    // Independent, bounded reads. A failed session check is different from a signed-out device.
    const [gatewayIssue, session, updateLine] = await Promise.all([
      probeGateway(gateway),
      cfg.session ? getSession(fetchFn, gateway, cfg.session.token, 5000)
        .then(current => ({ email: current?.email ?? null, expired: current === null, issue: undefined }))
        .catch(error => ({ email: null, expired: false,
          issue: error instanceof LoginError && error.code === "STORAGE_UNAVAILABLE" ? "storage" as const :
            error instanceof LoginError && error.code === "not_enabled" ? "unsupported" as const : "unverified" as const }))
        : { email: null, expired: false, issue: undefined },
      cliUpdateNotice(lang),
    ]);
    const runningPid = runningAgentPid(configPath);
    const local = await folderRuntime(configPath, cfg, runningPid);
    for (const line of connectionCheckLines({
      gateway, gatewayOk: !gatewayIssue, gatewayIssue,
      loginEmail: session.email, loginExpired: session.expired, loginIssue: session.issue,
      paired: Boolean(cfg.token), deviceName: cfg.name,
      mode: cfg.permissionMode, rawSet: rawPasswordSet(),
      runningPid, runtime: local, updateLine, canUpdate, team:!!updateTeam, localCommand: zeroPsInstalled(),
      proxy: !!proxyFor(new URL(gateway)),
    }, lang, output)) console.log(line);
    return !gatewayIssue && !session.issue ? 0 : 1;
  }

  if (opts.command === "language") {
    const chosen = opts.langArg ?? opts.lang;
    if (chosen) {
      cfg.language = chosen;
      currentLang = effectiveLang(process.env, chosen);
      await saveConfig(configPath, cfg);
      console.log(languageSavedText(chosen));
    } else if (isInteractive()) {
      await chooseLanguage(cfg, configPath, true);
    } else {
      console.log(kvLine(tr("Language", "Sprache"), languageName(currentLang)));
      console.log(nextStep("npx @0ps/mcp language --help", lang, {isTty: false}));
    }
    return 0;
  }

  if (opts.command === "login") {
    if (cfg.session && !opts.email) {
      const current = await getSession(fetchFn, gateway, cfg.session.token);
      if (current) {
        console.log(loginResult({ ...cfg, session: { ...cfg.session, email: current.email, method: current.method } }, true));
        return 0;
      }
      console.error(sessionExpiredNotice());
      cfg.session = undefined;
      await saveConfig(configPath, cfg);
    }
    await setupTerminal("offer",opts);
    await performLogin(gateway, cfg, opts, configPath, false);
    return 0;
  }

  if (opts.command === "logout") {
    const output = {isTty: Boolean(process.stdout.isTTY), columns: process.stdout.columns};
    let result = tr("Already signed out locally.", "Lokal bereits abgemeldet.");
    let confirmed = true;
    if (cfg.session) {
      confirmed = await logoutSession(fetchFn, gateway, cfg.session.token);
      cfg.session = undefined;
      await saveConfig(configPath, cfg);
      result = confirmed ? tr("Signed out. Gateway session revoked.", "Abgemeldet. Sitzung am Gateway widerrufen.") :
        tr("Signed out locally. Gateway revocation unconfirmed.", "Lokal abgemeldet. Widerruf am Gateway nicht bestätigt.");
    }
    if (cfg.token) result += tr(" This device stays paired.", " Das Gerät bleibt gekoppelt.");
    if (!confirmed) {
      console.log(statusLine("warn", tr("Review", "Prüfen"), result, output));
      console.log(nextStep(tr("Check terminal sessions in the browser and revoke this session if still active.",
        "Prüfe die Terminal-Sitzungen im Browser und widerrufe die Sitzung, falls sie noch aktiv ist.") +
        "\nnpx @0ps/mcp open sessions", lang, output));
      return 1;
    }
    console.log(okBlock(result, tr("Sign in again", "Wieder anmelden") + "\nnpx @0ps/mcp login" +
      (cfg.token ? "\n\n" + tr("Remove this device after confirmation", "Gerät nach Bestätigung entfernen") +
        "\nnpx @0ps/mcp unpair" : ""), lang, output));
    return 0;
  }

  if (opts.command === "unpair") {
    if (!cfg.token) {
      console.log(tr("This device is not paired – nothing to remove.",
        "Dieses Gerät ist nicht gekoppelt – nichts zu entfernen."));
      console.log("");
      console.log(tipsText(currentLang === "de" ? "de" : "en", zeroPsInstalled()));
      return 0;
    }
    console.log(tr(`Remove this device: ${terminalText(cfg.name)}`, `Gerät entfernen: ${terminalText(cfg.name)}`));
    console.log(tr("  Gateway:  device is revoked (if signed in)",
      "  Gateway:  Gerät wird widerrufen (falls angemeldet)"));
    console.log(tr("  Here:     token is deleted, autostart is removed",
      "  Hier:     Token wird gelöscht, Autostart wird entfernt"));
    console.log(tr("  Kept:     folders, mode and language (for pairing again)",
      "  Bleibt:   Ordner, Modus und Sprache (fürs erneute Koppeln)"));
    if (!cfg.session) console.log(tr(
      "  Note:     not signed in – gateway cannot confirm.\n" +
      "            Sign in first to revoke access online.\n  npx @0ps/mcp login",
      "  Hinweis:  nicht angemeldet – Gateway kann nicht bestätigen.\n" +
      "            Für einen vollständigen Widerruf zuerst anmelden.\n  npx @0ps/mcp login"));
    if (!opts.yes) {
      if (!isInteractive()) {
        console.error(errorBlock(tr("Nothing changed. Confirm the removal in an interactive terminal.",
          "Nichts geändert. Bestätige das Entfernen im interaktiven Terminal."), "npx @0ps/mcp unpair", lang));
        return 1;
      }
      const answer = (await ask(tr("Continue? [yes/no] ", "Weiter? [ja/nein] ")))
        .trim().toLowerCase();
      if (!["ja", "j", "yes", "y"].includes(answer)) {
        console.log(tr("Cancelled – nothing changed.",
          "Abgebrochen – nichts geändert."));
        return 0;
      }
    }
    const result = cfg.session ? await unpairDevice(fetchFn, gateway, cfg.session.token, cfg.deviceId) : "unauthorized";
    const confirmed = result === "revoked";
    const output = {isTty: Boolean(process.stdout.isTTY), columns: process.stdout.columns};
    cfg.token = undefined;
    disableTeam(cfg);
    await saveConfig(configPath, cfg);
    const service = await uninstallService(platform());
    console.log("");
    if (confirmed) {
      console.log(statusLine("ok", "OK", tr("Device revoked at the gateway. Local device token removed.",
        "Gerät am Gateway widerrufen. Lokales Gerätetoken gelöscht."), output));
    } else {
      console.log(statusLine("warn", tr("Review", "Prüfen"), tr(
        "Local device token removed. Gateway revocation unconfirmed.",
        "Lokales Gerätetoken gelöscht. Widerruf am Gateway nicht bestätigt."), output));
      console.log(nextStep(tr("Check your devices in the browser and remove this device if it is still listed.",
        "Prüfe deine Geräte im Browser und entferne dieses Gerät, falls es noch aufgeführt ist.") +
        "\nnpx @0ps/mcp open devices", lang, output));
    }
    if (!service.ok) {
      console.error(errorBlock(tr("Could not confirm that autostart was removed.", "Entfernen des Autostarts nicht bestätigt."),
        "npx @0ps/mcp status", lang));
    } else console.log(tr("Autostart removed.", "Autostart entfernt."));
    const runningPid = runningAgentPid(configPath);
    if (runningPid) console.log(tr("The agent is still running", "Der Agent läuft noch") + " (PID " + runningPid + "). " +
      tr("Stop it in the original terminal with Ctrl+C or stop its service.", "Drücke im ursprünglichen Terminal Strg+C oder stoppe den Dienst."));
    if (!confirmed || !service.ok) return 1;
    if (cfg.session) console.log(tr("Still signed in. To sign out", "Noch angemeldet. Zum Abmelden") + "\nnpx @0ps/mcp logout");
    console.log(tr("To pair again", "Zum erneuten Koppeln") + "\nnpx @0ps/mcp");
    return 0;
  }


  if (opts.command === "bind") {
    const mcpUrl = gateway + "/mcp";
    validateBindUrl(mcpUrl);
    console.log(paintLogo("[0ps]", {isTty:!!process.stdout.isTTY}) + "  MCP  ·  " + mcpUrl);
    const manual = () => {
      console.log(tr("Claude or hosted chat · Add a custom connector using the URL above.",
                     "Claude oder Web-Chat · Die URL oben als eigenen Connector hinzufügen."));
      console.log(tr("Use OAuth with your device account, then run list_devices in chat.",
                     "OAuth mit demselben 0ps-Konto wählen. Im Chat list_devices aufrufen."));
      console.log(gateway + "/anleitung");
    };
    if (opts.bindArg === "claude") { manual(); return 0; }
    const all = bindTargets(platform(), homedir(), process.env, existsSync);
    const wanted = opts.bindArg && opts.bindArg !== "all"
      ? all.filter(t => t.id === opts.bindArg) : all.filter(t => t.detected);
    if (!wanted.length) {
      console.log(tr("No local app detected. No files changed.", "Keine lokale App erkannt. Dateien unverändert."));
      console.log(tr("Choose an app", "App wählen") + "  npx @0ps/mcp bind chatgpt  (chatgpt, codex, cursor)");
      manual();
      return 0;
    }
    const byPath = new Map<string, { target: BindTarget; labels: string[] }>();
    for (const t of wanted) {
      const hit = byPath.get(t.configPath);
      if (hit) hit.labels.push(t.label);
      else byPath.set(t.configPath, { target: t, labels: [t.label] });
    }
    const jobs = [...byPath.values()];
    for (const job of jobs) {
      const shared = job.target.format === "toml";
      console.log("  " + (shared ? "ChatGPT Desktop + Codex" : job.labels.join(" + ")));
      console.log("  " + job.target.configPath);
      if (!job.target.detected) console.log(tr("  App not detected. This will create its settings.",
          "  App nicht erkannt. Die Konfiguration wird angelegt."));
    }
    console.log(tr("Existing files are backed up before changes. OAuth happens in the app.",
                   "Vor Änderungen gibt es eine Sicherung. Die OAuth-Anmeldung folgt in der App."));
    if (!opts.yes) {
      if (!isInteractive()) {
        console.error(errorBlock(tr("No files changed. Confirm the selection in an interactive terminal.",
          "Dateien unverändert. Bestätige die Auswahl im interaktiven Terminal."),
          "npx @0ps/mcp bind" + (opts.bindArg ? " " + opts.bindArg : ""), lang));
        return 1;
      }
      const answer = await ask(tr("Add this server? [y/N] ", "Diesen Server eintragen? [j/N] "));
      if (!/^(ja|j|yes|y)$/i.test(answer)) {
        console.log(tr("Cancelled. No files changed.", "Abgebrochen. Dateien unverändert."));
        return 0;
      }
    }
    let failed = 0;
    for (const job of jobs) {
      try {
        const result = await applyBind(job.target, mcpUrl);
        if (result.status === "already") {
          console.log(tr(
            `${job.labels.join(" + ")}: already bound, nothing changed.`,
            `${job.labels.join(" + ")}: schon eingetragen, nichts geändert.`));
        } else {
          console.log(tr(
            `${job.labels.join(" + ")}: bound${result.created ? " (config created)" : ""}.`,
            `${job.labels.join(" + ")}: eingetragen${result.created ? " (Config neu angelegt)" : ""}.`));
          if (result.backupPath) console.log(tr(
            `  Backup: ${result.backupPath}`, `  Backup: ${result.backupPath}`));
        }
      } catch (e) {
        failed++;
        const reason = e instanceof BindError ?
          tr("The app configuration cannot be extended safely.", "Die App-Konfiguration lässt sich nicht sicher ergänzen.") :
          tr("Could not write the app configuration.", "Die App-Konfiguration konnte nicht gespeichert werden.");
        const detail = e instanceof BindError ?
          tr("Check the existing 0ps entry and file format or add the MCP address above in the app.",
            "Prüfe den vorhandenen 0ps-Eintrag und das Dateiformat oder trage die MCP-Adresse oben direkt in der App ein.") :
          tr("Check write permissions and free space.", "Prüfe Schreibrechte und freien Speicherplatz.");
        console.error(errorBlock(job.labels.join(" + ") + " · " + reason,
          detail + "\nnpx @0ps/mcp bind " + job.target.id, lang));
      }
    }
    if (failed < jobs.length) {
      console.log(tr("Reopen the app, sign in via OAuth and try list_devices.",
                     "App neu öffnen, per OAuth anmelden und list_devices testen."));
      if (!cfg.token) console.log(tr("Pair this device", "Dieses Gerät koppeln") + "  npx @0ps/mcp");
    }
    if (!opts.bindArg || opts.bindArg === "all") manual();
    return failed > 0 ? 1 : 0;
  }

  if (opts.command === "mode") {
    if (opts.mode || opts.modeArg || isInteractive()) {
      await resolvePermissionMode(opts, cfg);
      await saveConfig(configPath, cfg);
      const saved = tr("Mode saved for the next agent start.", "Modus für den nächsten Agentenstart gespeichert.") + " " + cfg.permissionMode;
      if (cfg.permissionMode === "custom") console.log(kvLine(tr("Rules", "Regeln"), JSON.stringify(cfg.permissionRules)));
      const pid = runningAgentPid(configPath);
      const unit = pid && await runningSystemdUnit(pid);
      const next = unit ? tr("Restart the service once active tasks finish", "Nach Abschluss laufender Aufgaben den Dienst neu starten") +
        "\nsystemctl --user restart " + unit : pid ?
        tr("Stop the agent with Ctrl+C in the original terminal and start it again. For autostart, check the service first.",
          "Im ursprünglichen Terminal mit Strg+C beenden und neu starten. Bei Autostart zuerst den Dienst prüfen.") +
        "\nnpx @0ps/mcp status" : "npx @0ps/mcp";
      console.log(okBlock(saved, next, lang, {isTty: Boolean(process.stdout.isTTY)}));
    } else {
      console.log(kvLine(tr("Mode", "Modus"), cfg.permissionMode ?? tr("not chosen yet (default ask)", "noch nicht gewählt (Standard ask)")));
      console.log(nextStep("npx @0ps/mcp mode --help", lang, {isTty: false}));
    }
    return 0;
  }

  if (opts.command === "uninstall") {
    const result = await uninstallService(platform());
    // Only the legacy npx shortcut belonged to autostart. The new command
    // is an independent installation, removed explicitly via setup remove.
    if (!opts.config) {
      try {
        const location = cliLocation(), plan = commandPlan(location);
        if (plan.action === "legacy") {
          removeCommand(location,plan,fileURLToPath(import.meta.url),AGENT_VERSION,true);
          console.error(tr("Removed the old npx shortcut.", "Alte npx-Kurzform entfernt."));
        } else if (plan.action === "ours") {
          console.error(tr("The local command stays installed. To remove it", "Der lokale Befehl bleibt installiert. Zum Entfernen") +
            "\nnpx @0ps/mcp setup remove");
        }
      } catch {
        console.error(tr("Could not check the old shortcut.", "Alte Kurzform konnte nicht geprüft werden."));
      }
    }
    if (opts.purge) {
      await rm(configPath, { force: true });
      await rm(join(dirname(configPath), "app"), { recursive: true, force: true });
      console.error(tr("Local configuration, token and app copy removed.", "Lokale Konfiguration, Token und App-Kopie gelöscht."));
    } else console.error(tr("Configuration and pairing kept.", "Konfiguration und Kopplung bleiben erhalten."));
    if (!result.ok) console.error(errorBlock(tr("Could not confirm removal of the startup service.",
      "Entfernen des Autostart-Dienstes nicht bestätigt."), "npx @0ps/mcp status", lang));
    else console.error(okBlock(tr("Autostart removed.", "Autostart entfernt."), opts.purge ?
      tr("Check My devices in the browser.", "Prüfe «Meine Geräte» im Browser.") + "\nnpx @0ps/mcp open devices" :
      tr("To connect manually", "Bei Bedarf im Terminal verbinden") + "\nnpx @0ps/mcp", lang));
    return result.ok ? 0 : 1;
  }

  const setup = !cfg.token;
  // Paired agents may run as a background service. Never start a new
  // browser challenge if its comparison code would be written to a log.
  if (setup && !process.stderr.isTTY) {
    const command = opts.command === "connect" ? "" : " " + opts.command;
    throw new CliError(terminalOnlyNotice(lang), "npx @0ps/mcp" + command + (opts.noBrowser ? " --no-browser" : ""));
  }
  const installSpec = opts.command === "install" ? {
    nodePath: process.execPath, agentPath: join(dirname(configPath), "app", basename(fileURLToPath(import.meta.url))),
    gateway, configPath,
  } : undefined;
  if (installSpec && platform() === "win32") {
    const issue = await windowsInstallIssue(installSpec);
    if (issue) throw new CliError(tr("Could not confirm autostart.", "Autostart nicht bestätigt."),
      windowsInstallHint(issue, lang) + "\nnpx @0ps/mcp status");
  }

  const connection = choice ?? await chooseConnection(opts.command, setup, isInteractive(), lang, ask, false, offerProjects);
  if (connection === "projects") return startProjects(opts);
  const team = connection === "team";
  if (team) activeCommand = "team";
  const unavailableTeam = () => new CliError(tr(
    "Team folder unavailable. Check the approved folder and read permission. To end team access explicitly, run team off.",
    "Teamordner nicht verfügbar. Prüfe den bestätigten Ordner und das Leserecht. Mit «team off» kannst du die Teamfreigabe beenden."),
    "npx @0ps/mcp folders list");
  if (team && cfg.token) {
    // Never re-pair or replace the owner's local access when enabling a team.
    if (!cfg.scopes?.includes("read")) throw new CliError(tr(
      "Team access requires a paired device with read permission.",
      "Team-Zugriff braucht ein gekoppeltes Gerät mit Leserecht."), "npx @0ps/mcp status");
    const existing = await teamHello(cfg) ? cfg.teamFolder : undefined;
    if (!existing && hasTeam(cfg)) throw unavailableTeam();
    if (existing && opts.allow.length && (opts.allow.length !== 1 || expandHome(opts.allow[0]) !== existing)) {
      throw new CliError(tr("Disable the previous team folder before choosing another one.",
        "Beende vor dem Ordnerwechsel die bisherige lokale Team-Freigabe."), "npx @0ps/mcp team off\nnpx @0ps/mcp team");
    }
    if (!existing) {
      if (isInteractive()) console.error("\n"+flowHeading(tr("Team devices","Teamgeräte"),0,0,
        tr("Choose a project folder","Projektordner wählen")));
      const folder = await confirmTeamFolder(opts.allow.map(expandHome), cfg.allowedDirs, isInteractive(), lang, ask, expandHome);
      enableTeam(cfg, folder);
      await saveConfig(configPath, cfg);
    }
    await connect(gateway, cfg, configPath, {teamSetup:opts, liveMode:opts.live});
    return 0;
  }
  const step = (n: number, title: string) => {
    if (setup && isInteractive()) console.error("\n" + flowHeading(team ? tr("Team devices","Teamgeräte") : tr("My devices","Eigene Geräte"),n,3,title));
  };
  if (team && ((opts.mode && !["ask", "read-only"].includes(opts.mode)) ||
      opts.scopes.some(scope => !["read", "write"].includes(scope)))) {
    throw new CliError(tr("Choose ask or read-only. Team setup supports read and write only.",
      "Wähle ask oder read-only. Für Teams sind nur Lesen und Schreiben vorgesehen."));
  }
  await setupTerminal("offer",opts);
  let loginChoice = setup && !team && opts.email ? await performLogin(gateway, cfg, opts, configPath, true) : undefined;
  step(1, team ? tr("Choose a team project", "Team-Projekt wählen") : tr("Choose which folder to share", "Ordner freigeben"));
  const project = team ? await confirmTeamFolder(opts.allow.map(expandHome), undefined, isInteractive(), lang, ask, expandHome) : undefined;
  cfg.allowedDirs = project ? [project] : await resolveAllowedDirs(opts, cfg);
  step(2, tr("Choose access", "Rechte festlegen"));
  if (team) {
    if (opts.mode) cfg.permissionMode = opts.mode;
    else {
      for (;;) {
        const answer = await ask(tr("1) Read only   2) Ask before writes   [1]  ",
          "1) Nur lesen   2) Vor Änderungen fragen   [1]  "));
        if (["", "1", "2"].includes(answer)) {
          cfg.permissionMode = answer === "2" ? "ask" : "read-only";
          break;
        }
        console.error(tr("Choose 1 or 2.", "Wähle 1 oder 2."));
      }
    }
  } else await resolvePermissionMode(opts, cfg);
  if (setup) {
    if (team && opts.email) loginChoice = await performLogin(gateway, cfg, opts, configPath, true);
    const useSession = !!cfg.session && isInteractive() && loginChoice !== "browser";
    step(3, useSession ? tr("Review permissions", "Kopplung prüfen") :
      tr("Confirm in your browser", "Im Browser bestätigen"));
    await ensurePaired(gateway, cfg, opts, configPath, useSession ? "session" : "browser");
  }
  if (project) enableTeam(cfg, project);
  // Never downgrade to a personal connection when the mount is late or
  // the approved scope was narrowed. Retain a newly issued pairing for recovery.
  if (hasTeam(cfg) && !await teamHello(cfg)) {
    if (setup && cfg.token) await saveConfig(configPath,cfg);
    throw unavailableTeam();
  }
  await saveConfig(configPath, cfg);
  if (cfg.teamFolder && !team) console.error(kvLine(tr("Team folder", "Team-Ordner"), cfg.teamFolder));

  if (installSpec) {
    // Agent in stabilen Ordner kopieren: bei npx liegt er sonst im
    // npm-Cache, der jederzeit geleert werden kann.
    const agentFile = fileURLToPath(import.meta.url);
    const appDir = dirname(installSpec.agentPath);
    if (resolve(dirname(agentFile)) !== resolve(appDir)) {
      const tmp = await mkdtemp(join(dirname(appDir), ".0ps-install-"));
      try {
        await stageStartupAgent(agentFile, join(tmp,"app","agent.js"));
        await cp(join(tmp,"app"), appDir, { recursive: true, force: true });
      } finally { await rm(tmp,{recursive:true,force:true}); }
      console.error(tr("Local copy", "Lokale Kopie") + "  " + appDir);
    }
    const result = await installService(platform(), installSpec);
    if (result.ok) {
      console.error(okBlock(tr("Autostart configured.", "Autostart eingerichtet."),
        tr("Check the connection", "Verbindung prüfen") + "\nnpx @0ps/mcp check", lang));
      if (!opts.config) console.error(tr("Optional local command", "Optionaler lokaler Befehl") + "\nnpx @0ps/mcp setup");
      // The entry works today. Say what it depends on later.
      let user = "";
      try { user = userInfo().username; } catch { /* no account database entry */ }
      for (const note of startupNotes({ platform: platform(), nodePath: installSpec.nodePath, linger: await lingerEnabled(user) }, lang === "de" ? "de" : "en"))
        console.error("\n" + note);
    } else {
      const hint = platform() === "linux" ? tr("Check your systemd user service.", "Prüfe deinen systemd-Benutzerdienst.") :
        platform() === "darwin" ? tr("Check your launchd job.", "Prüfe deinen launchd-Dienst.") :
        platform() === "win32" ? windowsInstallHint(result.issue, lang) :
        tr("Autostart is not supported on this platform.", "Diese Plattform unterstützt keinen 0ps-Autostart.");
      console.error(errorBlock(tr("Could not confirm autostart.", "Autostart nicht bestätigt."),
        hint + "\nnpx @0ps/mcp status\n\n" + tr("To start in a terminal instead", "Bei Bedarf manuell starten") + "\nnpx @0ps/mcp", lang));
    }
    return result.ok ? 0 : 1;
  }

  await connect(gateway, cfg, configPath, {teamSetup:team ? opts : undefined, liveMode:opts.live, showLinks:setup});
  return 0;
}

export const updateVersion = AGENT_VERSION;
// This build revalidates the original team profile before reconnecting.
export const supportsOwnerTeamUpdate = true;
export function resumeUpdatedAgent(gateway:string, cfg:Config, configPath:string, entry:string, lang:LangCode,
  teamApproval?:()=>Promise<boolean>, liveMode?:LiveMode) {
  currentLang = lang;
  return connect(gateway, cfg, configPath, {previousEntry:entry, updateApproval:teamApproval, liveMode});
}
if (new URL(import.meta.url).search !== "?0ps-update") main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e: unknown) => {
    if (e instanceof Cancelled) {
      console.error(e.message);
      process.exitCode = 130;
      return;
    }
    console.error(failureText(e, activeCommand, terminalLang()));
    process.exitCode = 1;
  },
);
