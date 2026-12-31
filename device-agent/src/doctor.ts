// Read-only support diagnostics. Never includes tokens, passwords, email,
// directory names, or raw server errors in the report.
import type { CliLang } from "./cli.js";
import { nextStep, statusBadge, styledTerminal, TERM_WIDTH, wrapText, type ColorOpts } from "./format.js";

export type DoctorCheck = {
  label: string;
  status: "ok" | "info" | "warn" | "fail";
  detail: string;
  next?: { text: string; command: string };
};
type HealthFetch = (url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "json"> & {status?: number}>;

export type GatewayIssue = "network" | "timeout" | "dns" | "certificate" | "invalid" | "busy";
const messages: Record<GatewayIssue, [string,string]> = {
  network: ["nicht erreichbar", "not reachable"],
  timeout: ["keine Antwort in 5 Sekunden", "no response within 5 seconds"],
  dns: ["Adresse nicht auflösbar", "cannot resolve hostname"],
  certificate: ["Zertifikat nicht vertrauenswürdig", "certificate not trusted"],
  invalid: ["keine gültige Antwort auf /health", "invalid /health response"],
  busy: ["vorübergehend nicht verfügbar", "temporarily unavailable"],
};
export function gatewayMessage(issue: GatewayIssue, lang: CliLang) {
  return messages[issue][lang === "de" ? 0 : 1];
}
/** What helps when the certificate is refused: a network that opens HTTPS traffic, or a wrong clock. */
export function certificateAdvice(lang: CliLang) {
  return lang === "de"
    ? "Untersucht dein Netz den HTTPS-Verkehr, verweise mit NODE_EXTRA_CA_CERTS auf das Zertifikat deiner Organisation. Prüfe sonst Datum und Uhrzeit."
    : "If your network inspects HTTPS traffic, point NODE_EXTRA_CA_CERTS to your organisation's certificate. Otherwise check the date and time.";
}
export const certificateCodes = new Set(["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "CERT_UNTRUSTED",
  "ERR_TLS_CERT_ALTNAME_INVALID"]);

export interface DoctorInput {
  lang?: CliLang;
  nodeVersion: string;
  gateway: string;
  paired: boolean;
  mode?: string;
  directoryCount: number;
  accessibleDirectories: number;
  rawConfigured: boolean;
  serviceStatus: "active" | "registered" | "unknown";
  /** The gateway is reached through the proxy from the environment. The report names no host. */
  proxy?: boolean;
}

// An HTML page or redirect does not prove that this is the configured API.
export async function probeGateway(gateway: string, fetchHealth: HealthFetch = fetch): Promise<GatewayIssue | undefined> {
  try {
    const url = new URL(gateway);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return "invalid";
    url.pathname = url.pathname.replace(/\/+$/, "") + "/health";
    const response = await fetchHealth(url.toString(), {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { accept: "application/json" },
    });
    if (!response.ok) return response.status === 429 || (response.status ?? 0) >= 500 ? "busy" : "invalid";
    const body = await response.json().catch(() => null);
    if (body === null || typeof body !== "object" || !("ok" in body) || body.ok !== true ||
        ("service" in body && body.service !== "localbridge-gateway")) return "invalid";
    return undefined;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    const code = (err?.cause as NodeJS.ErrnoException)?.code ?? err?.code;
    if (err?.name === "TimeoutError" || code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT") return "timeout";
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "dns";
    if (certificateCodes.has(String(code))) return "certificate";
    return "network";
  }
}

export async function gatewayHealth(gateway: string, fetchHealth: HealthFetch = fetch): Promise<boolean> {
  return !(await probeGateway(gateway, fetchHealth));
}

export function serviceHealth(lines: readonly string[]): DoctorInput["serviceStatus"] {
  // serviceStatus emits localised labels but keeps systemd states in English.
  // Ignore paths in the Autostart row, even if a folder name looks like a state.
  const services = lines.filter(line => /^(?:Dienst|Service):\s+\S+\.service \(/.test(line));
  if (services.some(line => /\(active, /.test(line)) ||
      lines.some(line => /^systemd: .*\bactive=active$/.test(line))) return "active";
  if (services.some(line => /, enabled\)$/.test(line)) ||
      lines.some(line => /^(?:systemd: enabled=enabled|launchd: (?:geladen|loaded)|Scheduled Task: (?:vorhanden|present))\b/.test(line))) return "registered";
  return "unknown";
}

export async function runDoctor(input: DoctorInput, fetchHealth: HealthFetch = fetch): Promise<DoctorCheck[]> {
  const de = input.lang === "de";
  const nodeOk = Number(input.nodeVersion.replace(/^v/, "").split(".")[0]) >= 20;
  const issue = await probeGateway(input.gateway, fetchHealth);
  const foldersOk = input.directoryCount > 0 && input.accessibleDirectories === input.directoryCount;
  const bypass = input.mode === "system-bypass";
  const mode = bypass ? (de ? "System-Bypass" : "System bypass") : input.mode;
  const active = input.serviceStatus === "active";
  const registered = input.serviceStatus === "registered";
  const status = "npx @0ps/mcp status";
  return [
    {
      label: "Node.js", status: nodeOk ? "ok" : "fail",
      detail: nodeOk ? input.nodeVersion : de ? "Node.js 20 oder neuer erforderlich" : "Node.js 20+ required",
      next: { text: de ? "Aktualisiere Node.js und prüfe die Version." : "Update Node.js and verify the version.", command: "node --version" },
    },
    {
      label: de ? "Gateway" : "Gateway health", status: issue ? "fail" : "ok",
      detail: (issue ? gatewayMessage(issue, input.lang ?? "en") : (de ? "Erreichbar" : "Health endpoint responds"))
        + (input.proxy ? (de ? " (über den Proxy)" : " (through the proxy)") : ""),
      next: issue === "busy" ? { text: de ? "Warte kurz und prüfe erneut." : "Wait a moment and retry.", command: "npx @0ps/mcp check" }
          : issue === "certificate" ? { text: certificateAdvice(input.lang ?? "en"), command: "npx @0ps/mcp check" }
          : input.proxy ? { text: de ? "Prüfe die Proxy-Adresse in HTTPS_PROXY und die angezeigte Gateway-Adresse."
                                     : "Check the proxy address in HTTPS_PROXY and the configured gateway address.", command: status }
          : { text: de ? "Prüfe die Netzwerkverbindung und die angezeigte Gateway-Adresse."
                       : "Check your connection and the configured gateway address.", command: status },
    },
    {
      label: de ? "Kopplung" : "Pairing", status: input.paired ? "ok" : "fail",
      detail: input.paired ? (de ? "Lokal gespeichert, am Gateway ungeprüft" : "Saved locally (remote validity not checked)")
                           : (de ? "Gerät nicht gekoppelt" : "Device not paired"),
      next: { text: de ? "Kopple dieses Gerät im Terminal." : "Pair this device in a terminal.", command: "npx @0ps/mcp" },
    },
    {
      label: de ? "Zugriffsmodus" : "Permission mode", status: !input.mode || bypass ? "warn" : "ok",
      detail: mode ? mode + (de ? " (lokal gespeichert)" : " (saved locally)") : (de ? "Noch nicht gewählt" : "Not selected"),
      next: bypass ? { text: de ? "Prüfe die gespeicherten Systemrechte." : "Review the saved system permissions.", command: status }
                   : { text: de ? "Wähle den Zugriffsmodus." : "Choose an access mode.", command: "npx @0ps/mcp mode" },
    },
    {
      label: de ? "Ordner" : "Allowed folders", status: foldersOk ? "ok" : "warn",
      detail: input.directoryCount ? input.accessibleDirectories + "/" + input.directoryCount + (de ? " lesbar" : " readable")
                                   : (de ? "Keine Ordner freigegeben" : "No folders shared"),
      next: { text: de ? "Prüfe die freigegebenen Ordner und ihre Leserechte." : "Review the shared folders and their read permissions.", command: status },
    },
    {
      label: de ? "RAW-Verschlüsselung" : "RAW encryption", status: input.rawConfigured ? "ok" : "info",
      detail: input.rawConfigured ? (de ? "Passwort vorhanden, Entschlüsselung ungeprüft" : "Local password configured, decryption untested")
                                  : (de ? "Kein Passwort hinterlegt (optional)" : "No password set (optional)"),
    },
    {
      label: "Autostart", status: active ? "ok" : registered ? "warn" : "info",
      detail: active ? (de ? "Dienst aktiv" : "Service active")
        : registered ? (de ? "Eingerichtet, Betrieb nicht bestätigt" : "Registered, running state unconfirmed")
                     : (de ? "Nicht erkannt, beim Start im Terminal optional" : "Not detected, optional in the foreground"),
      next: registered ? { text: de ? "Prüfe den Autostart-Dienst." : "Check the startup service.", command: status } : undefined,
    },
  ];
}

/** Preserve status markers for scripts. Only show the first actionable issue. */
export function doctorReport(checks: readonly DoctorCheck[], lang: CliLang, columns = TERM_WIDTH,
                             opts: ColorOpts = { isTty: Boolean(process.stdout.isTTY) }): string {
  const de = lang === "de";
  const width = Math.min(96, Math.max(24, columns || TERM_WIDTH));
  const lines = checks.map(check => {
    const marker = "[" + check.status.toUpperCase() + "]";
    const badge = check.status === "ok" ? statusBadge("ok", "OK", opts)
      : check.status === "info" ? statusBadge("info", "Info", opts)
      : check.status === "warn" ? statusBadge("warn", de ? "Prüfen" : "Check", opts)
      : statusBadge("error", de ? "Fehler" : "Error", opts);
    const styled = width >= 36 && styledTerminal(opts);
    const size = styled ? 11 : marker.length;
    const prefix = styled ? badge.text.padEnd(badge.text.length + size - badge.width) : marker;
    const head = width < 64 ? marker.padEnd(size)
      : " ".repeat(styled ? size + 2 : 8) + (check.label + ":").padEnd(21);
    const line = width < 64 ? wrapText(check.label + ": " + check.detail, width, head, "  ")
      : wrapText(check.detail, width, head, " ".repeat(head.length + 1));
    return prefix + line.slice(size);
  });
  lines.push("", wrapText(de ? "Nur Lesezugriffe. Gerätetoken und MCP-Verbindung wurden nicht geprüft."
                            : "Read-only diagnostic. No device token validation or MCP request was performed.", width));
  const first = checks.find(c => c.status === "fail") ?? checks.find(c => c.status === "warn");
  if (first?.next) {
    lines.push("", nextStep(first.next.text + "\n" + first.next.command, lang, { ...opts, columns: width }));
  }
  return lines.join("\n");
}

export function doctorExitCode(checks: readonly DoctorCheck[]): number {
  return checks.some(check => check.status === "fail") ? 1 : 0;
}
