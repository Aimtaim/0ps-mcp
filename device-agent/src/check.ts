// Update-Check + Verbindungs-Test: reine Logik, I/O wird injiziert.
// Kein Auto-Update, offline still (null statt Fehler).
import { AGENT_VERSION } from "./permissions.js";
import { UPDATE_COMMAND, type CliLang } from "./cli.js";
import { certificateAdvice, gatewayMessage, type GatewayIssue } from "./doctor.js";
import { nextStep, paintOk, statusBadge, statusLine, styledTerminal, terminalText, TERM_WIDTH, wrapText, type ColorOpts } from "./format.js";

export const NPM_LATEST_URL = "https://registry.npmjs.org/@0ps%2Fmcp/latest";

/** "0.4.10" > "0.4.9"; ungueltig = 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

export function parseLatestVersion(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const v = (data as Record<string, unknown>).version;
  return typeof v === "string" && /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/.test(v) ? v : null;
}

// Compare the CLI being invoked. An existing agent may run a different version.
export function updateNotice(current: string, latest: string | null, lang: CliLang): string | null {
  if (!latest || compareVersions(latest, current) <= 0) return null;
  return latest + (lang === "de" ? " verfügbar" : " available") + " (CLI " + current + ")";
}

export function updateAction(running: boolean, lang: CliLang, platform = process.platform, teamLocal=false): string {
  const de = lang === "de";
  if (running && teamLocal && platform==="linux") return (de ?
    "Der Teamagent meldet kein Browser-Update. Lass ihn laufen und prüfe das Update in einem zweiten Terminal." :
    "The team agent does not report browser updates. Leave it running and check the update in a second terminal.") + "\n" + UPDATE_COMMAND;
  if (running && platform === "win32") return (de ?
    "Öffne ein zweites Fenster und wähle dort eine verfügbare Update-Option." :
    "Open a second window and choose an available update option there.") + "\n" + UPDATE_COMMAND;
  if (running) return (de
    ? "Öffne «Meine Geräte». Wähle «Aktualisieren» oder folge dort der Anleitung fürs Terminal."
    : "Open My devices. Select Update or follow the terminal instructions there.") + "\nnpx @0ps/mcp open devices";
  return (de ? "Bestätige das Update im Terminal. Danach startet der Agent."
             : "Confirm the update in this terminal. The agent will start afterwards.") + "\n" + UPDATE_COMMAND;
}

type FetchLike = (url: string, init?: { signal?: AbortSignal }) =>
  Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Offline/Fehler = still null, nie werfen. */
export async function fetchLatestVersion(
  fetchFn: FetchLike, timeoutMs = 2500,
): Promise<string | null> {
  try {
    const res = await fetchFn(NPM_LATEST_URL, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return parseLatestVersion(await res.json());
  } catch { return null; }
}

export interface CheckInput {
  gateway: string;
  gatewayOk: boolean;
  gatewayIssue?: GatewayIssue;
  loginEmail: string | null;
  loginExpired?: boolean;
  loginIssue?: "storage" | "unverified" | "unsupported";
  paired: boolean;
  deviceName: string;
  mode?: string;
  rawSet: boolean;
  runningPid?: number | null;
  runtime?: { version: string; matches: boolean; ownerTeamUpdate?:boolean };
  team?: boolean;
  updateLine?: string | null;
  canUpdate?: boolean;
  localCommand?: boolean;
  /** The gateway is reached through the proxy from the environment. The lines name no host. */
  proxy?: boolean;
}

/** Local state only. A PID says nothing about the live gateway connection. */
export function localStatus(paired: boolean, pid: number | null, lang: CliLang, opts: ColorOpts): string {
  const de = lang === "de";
  const device = paired ? (de ? "Lokal gekoppelt" : "Paired locally") : (de ? "Nicht gekoppelt" : "Not paired");
  const agent = pid ? (de ? "Agent läuft" : "Agent running") + " (PID " + pid + ")"
    : de ? "Kein laufender Agent für dieses Profil erkannt" : "No running agent detected for this profile";
  if (paired && pid) return statusLine("ok", "OK", device + " · " + agent, opts);
  if (pid) return statusLine("warn", de ? "Prüfen" : "Check", device + " · " + agent, opts);
  return statusLine("info", "Info", device + " · " + agent, opts);
}

/** Plain markers remain stable for scripts. Align by visible cell width. */
export function connectionCheckLines(input: CheckInput, lang: CliLang, opts: ColorOpts = {}): string[] {
  const de = lang === "de";
  const width = Math.min(96, Math.max(24, opts.columns || TERM_WIDTH));
  const lines: string[] = [];
  const styled = width >= 36 && styledTerminal(opts);
  const row = (status: "ok" | "!" | "i", label: string, value: string) => {
    const badge = status === "ok" ? statusBadge("ok", "OK", opts)
      : status === "!" ? statusBadge("warn", de ? "Prüfen" : "Check", opts) : statusBadge("info", "Info", opts);
    const mark = styled ? badge.text + " ".repeat(11 - badge.width)
      : status === "ok" ? "[" + paintOk("ok", opts) + "]" : "[" + status + "] ";
    const offset = styled ? 11 : 4;
    const head = (label + ":").padEnd(width < 48 ? 0 : 9);
    const indent = " ".repeat(width < 48 ? 2 : offset + 12);
    const parts = wrapText(terminalText(value), width, " ".repeat(offset + 2) + head, indent).split("\n");
    parts[0] = mark + parts[0].slice(offset).trimEnd();
    lines.push(...parts);
  };
  const run = input.localCommand ? "0ps" : "npx @0ps/mcp";
  if (input.loginIssue === "storage") {
    row("!", "Gateway", de ? "Speicher vorübergehend nicht verfügbar" : "storage temporarily unavailable");
  } else if (input.gatewayOk) {
    row("ok", "Gateway", (de ? "erreichbar" : "reachable") + (input.proxy ? (de ? " über den Proxy" : " through the proxy") : "") + " · " + input.gateway);
  } else {
    row("!", "Gateway", input.gateway + " " + gatewayMessage(input.gatewayIssue ?? "network", lang)
      + (input.proxy ? (de ? " (über den Proxy)" : " (through the proxy)") : ""));
  }
  if (input.loginIssue === "unsupported") {
    row("!", "Login", de ? "Dieses Gateway unterstützt keine Terminal-Anmeldung" : "Terminal sign-in unavailable on this gateway");
  } else if (input.loginIssue) {
    row("!", "Login", de ? "Sitzung nicht prüfbar" : "unable to verify session");
  } else if (input.loginEmail && !input.loginExpired) {
    row("ok", "Login", (de ? "angemeldet als " : "signed in as ") + input.loginEmail);
  } else if (input.loginExpired) {
    row(input.paired ? "i" : "!", "Login", de ? "Terminal-Sitzung abgelaufen" : "terminal session expired");
  } else {
    row("i", "Login", input.paired ? (de ? "Terminal-Anmeldung optional" : "terminal sign-in optional")
                                    : (de ? "Anmeldung beim Koppeln möglich" : "sign in during pairing"));
  }
  const device = de ? "Gerät" : "Device";
  if (input.paired) row("ok", device, input.deviceName + (de ? " lokal gekoppelt" : " paired locally"));
  else row("!", device, de ? "nicht gekoppelt" : "not paired");
  if (input.mode) row("i", de ? "Modus" : "Mode", input.mode + (de ? " (lokal gespeichert)" : " (saved locally)"));
  else row("!", de ? "Modus" : "Mode", de ? "noch nicht gewählt" : "not chosen yet");
  if (input.rawSet) row("ok", "RAW", de ? "Passwort gesetzt (nur lokal)" : "password set (local only)");
  else row("i", "RAW", de ? "Passwort fehlt (optional)" : "password missing (optional)");
  if (input.runningPid) row("ok", "Agent", (de ? "läuft lokal" : "running locally") + " (PID " + input.runningPid + ")");
  else row("!", "Agent", de ? "läuft nicht" : "not running");
  if (input.runningPid && input.runtime) {
    const { version, matches } = input.runtime;
    const diff = compareVersions(version, AGENT_VERSION);
    if (diff || !matches) row("!", "Version", "Agent " + version + " · CLI " + AGENT_VERSION +
      (!matches ? (de ? " · Profil weicht ab" : " · profile differs") : ""));
  }
  if (input.updateLine) row("i", "Update", input.updateLine);

  // Only one command. Offer account actions separately from local setup.
  const next = (text: string, command?: string) => {
    const body = command ? text + "\n" + command : text;
    lines.push("", ...nextStep(body, lang, { ...opts, columns: width }).split("\n"));
  };
  if (input.loginIssue === "storage") {
    next(de ? "Warte einige Minuten und prüfe erneut." : "Wait a few minutes and check again.", run + " check");
  } else if (input.gatewayIssue === "invalid" || input.gatewayIssue === "dns") {
    next(de ? "Prüfe die gespeicherte Gateway-Adresse." : "Check the saved gateway address.", run + " status");
  } else if (input.gatewayIssue === "busy") {
    next(de ? "Warte kurz und prüfe erneut." : "Wait a moment and retry.", run + " check");
  } else if (input.gatewayIssue === "certificate") {
    next(certificateAdvice(lang), run + " check");
  } else if (!input.gatewayOk) {
    next(input.proxy ? (de ? "Prüfe die Proxy-Adresse in HTTPS_PROXY und die Gateway-Adresse. Teste danach erneut."
                           : "Check the proxy address in HTTPS_PROXY and the gateway address, then retry.")
      : de ? "Prüfe Netzwerk und Gateway-Adresse. Teste danach erneut." : "Check your network and gateway address, then retry.", run + " check");
  } else if (input.loginIssue === "unsupported") {
    if (input.paired || input.runningPid)
      next(de ? "Prüfe die Gateway-Adresse im lokalen Profil." : "Check the gateway address in your local profile.", run + " status");
    else next(de ? "Wähle beim Koppeln die Bestätigung im Browser." : "Choose browser confirmation when pairing.", run);
  } else if (input.loginIssue) {
    next(de ? "Prüfe die Sitzung später erneut." : "Check the session again later.", run + " check");
  } else if (!input.paired && input.runningPid) {
    next(de ? "Prüfe das Gerät und den laufenden Dienst." : "Check the device and running service.", run + " status");
  } else if (!input.paired) {
    next(de ? "Kopple dieses Gerät im Terminal." : "Pair this device in a terminal.", run);
  } else if (input.runningPid && !input.mode) {
    next(de ? "Wähle den Zugriffsmodus für den nächsten Start." : "Choose an access mode for the next start.", run + " mode");
  } else if (input.canUpdate && (input.updateLine || (input.runningPid &&
      input.runtime?.matches && compareVersions(input.runtime.version, AGENT_VERSION) < 0))) {
    next(updateAction(Boolean(input.runningPid), lang, opts.platform,
      !!input.team && !(input.runtime?.matches && input.runtime.ownerTeamUpdate)));
  } else if (!input.runningPid) {
    next(de ? "Starte den Agenten und lass das Terminal offen." : "Start the agent and keep the terminal open.", run);
  } else if (input.runningPid && input.runtime && (!input.runtime.matches || input.runtime.version !== AGENT_VERSION)) {
    next(de ? "Prüfe, mit welchen Einstellungen der Agent verbunden ist." : "Check the connected agent’s settings.", run + " folders check");
  } else if (input.loginExpired) {
    const title = de ? "Optional · Erneut anmelden" : "Optional · Sign in again";
    const detail = de ? "Dein Gerät bleibt auch ohne Terminal-Anmeldung gekoppelt." :
      "Your device stays paired without a terminal sign-in.";
    lines.push("", ...nextStep([{ title, body: detail + "\n" + run + " login" }], lang, { ...opts, columns: width }).split("\n"));
  }
  return lines;
}

/** A second launch leaves the agent alone. Don't prescribe an upgrade or removal. */
export function alreadyRunningText(pid: number, lang: CliLang, installed = false, columns = process.stderr.columns): string {
  const de = lang === "de";
  const run = installed ? "0ps" : "npx @0ps/mcp";
  const width = Math.min(TERM_WIDTH, Math.max(24, columns || TERM_WIDTH));
  return [
    wrapText((de ? "0ps läuft schon für dieses Gerät" : "0ps is already running for this device") + " (PID " + pid + ").", width),
    wrapText(de ? "Die CLI-Version gilt nur hier. Der laufende Agent wurde nicht ersetzt."
                : "The CLI version applies to this run. The running agent was not replaced.", width),
    "",
    de ? "Live-Protokoll ansehen" : "View live activity",
    "  " + run + " watch",
    de ? "Verbindung prüfen" : "Check the connection",
    "  " + run + " check",
    wrapText(de ? "Zum Beenden im ursprünglichen Terminal Strg+C drücken."
                : "To stop, press Ctrl+C in the original terminal.", width),
    wrapText(de ? "Bei Autostart zuerst den Dienst prüfen" : "For autostart, check the service first", width),
    "  " + run + " status",
  ].join("\n");
}
