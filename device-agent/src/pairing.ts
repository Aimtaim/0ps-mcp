import type { WaitProgress, WaitState } from "./confirmation.js";
import { gatewayAddress } from "./cli.js";
// Device-Flow-Kopplung (RFC-8628-artig) gegen das Gateway:
//   POST /device/start {deviceId,name,os,allowedDirs,scopes}
//     -> {deviceCode,userCode,verificationUrl,expiresInSec,intervalSec}
//   POST /device/token {deviceCode}
//     -> {status:pending|slow_down|denied|expired|revoked|consumed}
//      | {status:approved,deviceToken,deviceId,scopes,allowedDirs}
// Fetch/Sleep/Clock sind injizierbar, damit Polling ohne Netz testbar ist.

export interface DeviceStart {
  /** Local correlation only. A response cannot replace this device's identity. */
  expectedDeviceId?: string;
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresInSec: number;
  intervalSec: number;
}

import type { PermissionMode } from "./permissions.js";
import { deviceGrant, isCredential, responseObject } from "./terminal-response.js";

export interface DeviceStartPayload {
  deviceId: string;
  name: string;
  os: string;
  allowedDirs: string[];
  scopes: string[];
  permissionMode?: PermissionMode;
}

export type FetchFn = (url: string, init: {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  redirect?: "manual";
}) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class PairingError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

function gatewayBase(gateway: string): string {
  try { return gatewayAddress(gateway); }
  catch { throw new PairingError("gateway", "Ungültige Gateway-Adresse. HTTPS oder lokalen Server verwenden."); }
}

async function postJson(fetchFn: FetchFn, url: string, body: unknown, timeout = 15_000) {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
    redirect: "manual",
  });
  if (res.status >= 300 && res.status < 400) {
    throw new PairingError("redirect", "Gateway leitet die Anfrage um. Adresse prüfen und erneut starten.");
  }
  const data = await responseObject(res);
  if (res.status === 503 && data?.code === "STORAGE_UNAVAILABLE") {
    throw new PairingError("STORAGE_UNAVAILABLE", "Gateway-Speicher vorübergehend nicht verfügbar. Bitte einige Minuten warten.");
  }
  return { status: res.status, data };
}

export async function startDeviceFlow(fetchFn: FetchFn, gateway: string, payload: DeviceStartPayload): Promise<DeviceStart> {
  const base = gatewayBase(gateway);
  const { status, data } = await postJson(fetchFn, `${base}/device/start`, payload);
  if (status === 404) throw new PairingError("unsupported", "Gateway unterstützt die Browser-Kopplung nicht (HTTP 404).");
  if (status === 429) throw new PairingError("rate_limit", "Zu viele Kopplungsversuche. Bitte später erneut versuchen.");
  if (status < 200 || status >= 300) {
    throw new PairingError("start_failed", `Kopplung konnte nicht gestartet werden (HTTP ${status}).`);
  }
  const { deviceCode, userCode } = data;
  if (!isCredential(deviceCode) ||
      typeof userCode !== "string" || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(userCode)) {
    throw new PairingError("bad_response", "Gateway hat keinen gültigen Kopplungs-Code geliefert.");
  }
  // Never pass an arbitrary URL from the response to the browser or shell.
  const path = "/device?code=" + encodeURIComponent(userCode);
  const verificationUrl = base + path;
  if (data.verificationUrl !== path && data.verificationUrl !== verificationUrl) {
    throw new PairingError("bad_response", "Bestätigungslink passt nicht zum Gateway oder zum angezeigten Code.");
  }
  return {
    expectedDeviceId: payload.deviceId,
    deviceCode,
    userCode,
    verificationUrl,
    expiresInSec: seconds(data.expiresInSec, 600),
    intervalSec: seconds(data.intervalSec, 5),
  };
}

// Avoid timer overflow and tight loops on malformed hints.
function seconds(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 86400 ? value : fallback;
}

export type PollAction =
  | { action: "wait"; intervalSec: number }
  | { action: "approved" }
  | { action: "fail"; code: string; message: string };

/** Reine Statuslogik: was bedeutet eine /device/token-Antwort? */
export function pollAction(status: string, intervalSec: number): PollAction {
  switch (status) {
    case "pending":
      return { action: "wait", intervalSec };
    case "slow_down":
      // Wie RFC 8628: Intervall erhoehen statt weiter zu haeufern.
      return { action: "wait", intervalSec: intervalSec + 5 };
    case "approved":
      return { action: "approved" };
    case "denied":
      return { action: "fail", code: "denied",
        message: "Kopplung wurde im Browser abgelehnt. Erneut starten mit npx @0ps/mcp" };
    case "expired":
      return { action: "fail", code: "expired",
        message: "Der Kopplungs-Code ist abgelaufen. Erneut starten mit npx @0ps/mcp" };
    case "revoked":
      return { action: "fail", code: "revoked",
        message: "Kopplung wurde widerrufen (Gerät evtl. schon mit anderem Konto gekoppelt). Im Gateway prüfen und npx @0ps/mcp erneut starten." };
    case "consumed":
      return { action: "fail", code: "consumed",
        message: "Dieser Kopplungs-Code wurde schon eingelöst. Erneut starten mit npx @0ps/mcp" };
    default:
      return { action: "fail", code: "unknown_status",
        message: "Unbekannter Kopplungsstatus vom Gateway." };
  }
}

export interface PollDeps {
  fetchFn: FetchFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onWait?: (intervalSec: number) => void;
  onProgress?: WaitProgress;
  startedAt?: number;
}

export interface PollResult {
  deviceToken: string;
  deviceId?: string;
  scopes?: string[];
  allowedDirs?: string[];
  permissionMode?: PermissionMode;
}

export async function pollDeviceToken(
  deps: PollDeps,
  gateway: string,
  start: DeviceStart,
): Promise<PollResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const base = gatewayBase(gateway);
  const deadline = (deps.startedAt ?? now()) + seconds(start.expiresInSec, 600) * 1000;
  let state: WaitState = "pending";
  let intervalSec = seconds(start.intervalSec, 5);
  while (now() < deadline) {
    deps.onProgress?.(state, deadline);
    await sleep(Math.min(intervalSec * 1000, Math.max(0, deadline - now())));
    const remaining = deadline - now();
    if (remaining <= 0) break;
    let res: Awaited<ReturnType<typeof postJson>>;
    try {
      res = await postJson(deps.fetchFn, `${base}/device/token`,
        { deviceCode: start.deviceCode }, Math.min(remaining, 15_000));
    } catch (e) {
      if (e instanceof PairingError) throw e;
      state = "network";
      deps.onWait?.(intervalSec);
      continue;
    }
    const { status: http, data } = res;
    if (http === 404) throw new PairingError("unsupported", "Gateway unterstützt die Kopplungsabfrage nicht (HTTP 404).");
    const status = typeof data.status === "string" ? data.status : "";
    if ((http < 200 || http >= 300) &&
        !(http === 429 && status === "slow_down") && !(http === 409 && status === "revoked")) {
      throw new PairingError("poll_failed", `Kopplung konnte nicht geprüft werden (HTTP ${http}).`);
    }
    const decision = pollAction(status, intervalSec);
    if (decision.action === "wait") {
      state = status === "slow_down" ? "slow" : "pending";
      intervalSec = Math.max(decision.intervalSec, seconds(data.intervalSec, 0));
      deps.onWait?.(intervalSec);
      continue;
    }
    if (decision.action === "fail") throw new PairingError(decision.code, decision.message);
    const grant = deviceGrant(data, start.expectedDeviceId, "browser");
    if (!grant) {
      throw new PairingError("bad_response", "Gerät oder Rechte der Bestätigung sind ungültig. Bitte im Gateway prüfen.");
    }
    return grant;
  }
  throw new PairingError("expired", "Der Kopplungs-Code ist abgelaufen. Erneut starten mit npx @0ps/mcp");
}
