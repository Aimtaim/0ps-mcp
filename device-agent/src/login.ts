import type { WaitProgress, WaitState } from "./confirmation.js";
import { gatewayAddress, normalizeLang, type LangCode } from "./cli.js";
// Terminal-Login gegen das Gateway (siehe docs/terminal-login.md):
//   POST /auth/otp/start            {email,lang} -> {challengeId, expiresInSec}
//   POST /auth/otp/verify           {challengeId,email,code,terminalFactor} -> Session | 202
//   POST /auth/terminal/google/start -> {flowToken, authUrl, ...}
//   POST /auth/terminal/google/poll  {flowToken} -> pending|approved+Session
//   GET  /auth/session              Bearer -> {email, method, expiresAt}
//   POST /auth/logout               Bearer -> widerruft die Session
//   POST /auth/device/pair          Bearer -> Gerät direkt koppeln
//   POST /auth/device/unpair        Bearer-Session -> eigenes Geraet widerrufen
// Ist das Feature am Gateway aus (404), melden alle Funktionen
// LoginError "not_enabled" — der Agent erklaert das und faellt auf die
// Browser-Kopplung zurueck. Fetch/Sleep sind injizierbar (Tests ohne Netz).
import type { PermissionMode } from "./permissions.js";
import { deviceGrant, isCredential, needsLocalReview, responseObject } from "./terminal-response.js";

export interface LoginFetchFn {
  (url: string, init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    redirect?: "manual";
  }): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
}

export class LoginError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const NOT_ENABLED_MESSAGE =
  "Terminal-Login ist auf diesem Gateway noch nicht aktiviert " +
  "(TERMINAL_LOGIN_ENABLED ist aus). Browser-Kopplung geht weiterhin: " +
  "einfach `npx @0ps/mcp` starten und den Code im Browser bestätigen.";

export interface SessionInfo {
  token: string;
  email: string;
  method: "otp" | "google";
  expiresAt: number;
}

async function request(
  fetchFn: LoginFetchFn, gateway: string, path: string,
  init: { method: string; token?: string; body?: unknown; timeoutMs?: number },
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetchFn(`${gatewayAddress(gateway)}${path}`, {
    redirect: "manual",
    method: init.method,
    headers: {
      "content-type": "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
  });
  if (res.status >= 300 && res.status < 400)
    throw new LoginError("redirect", "Anmeldung gestoppt. Gateway-Adresse prüfen.", res.status);
  const data = await responseObject(res);
  if (res.status === 503 && data?.code === "STORAGE_UNAVAILABLE") {
    throw new LoginError("STORAGE_UNAVAILABLE", "Gateway-Speicher vorübergehend nicht verfügbar. Bitte einige Minuten warten.", 503);
  }
  return { status: res.status, data };
}

// The server's free-form detail, code and message never become local errors.
function fail(status: number, what: string): never {
  if (status === 404) throw new LoginError("not_enabled", NOT_ENABLED_MESSAGE, 404);
  throw new LoginError(status === 429 ? "rate_limit" : "login_failed",
    what + " fehlgeschlagen (HTTP " + status + ").", status);
}

function sessionView(data: Record<string, unknown>): Omit<SessionInfo, "token"> {
  const {email, method, expiresAt = 0} = data;
  if (typeof email !== "string" || !/^[^@\s\p{Cc}\p{Cf}]+@[^@\s\p{Cc}\p{Cf}]+$/u.test(email) ||
      (method !== undefined && method !== "otp" && method !== "google") ||
      typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt < 0 || expiresAt > 8.64e15) {
    throw new LoginError("bad_response", "Sitzung konnte nicht bestätigt werden.");
  }
  return {email, method: method === "google" ? "google" : "otp", expiresAt};
}

function toSession(data: Record<string, unknown>): SessionInfo {
  if (!isCredential(data.sessionToken)) {
    throw new LoginError("bad_response", "Ungültige Anmeldebestätigung.");
  }
  return {token: data.sessionToken, ...sessionView(data)};
}

export async function startOtp(
  fetchFn: LoginFetchFn, gateway: string, email: string, lang: LangCode = "en",
): Promise<{ challengeId: string; expiresInSec: number }> {
  const { status, data } = await request(fetchFn, gateway, "/auth/otp/start", {
    method: "POST", body: { email, lang: normalizeLang(lang) ?? "en" },
  });
  if (status < 200 || status >= 300) fail(status, "Anmeldecode anfordern");
  const challengeId = data.challengeId;
  if (!isCredential(challengeId)) throw new LoginError("bad_response", "Gateway-Antwort ohne challengeId.");
  return {
    challengeId,
    expiresInSec: validLifetime(data.expiresInSec),
  };
}

type OtpFactor = Omit<PollLoginDeps, "fetchFn"> & {
  // Only the public link and comparison number belong in the terminal.
  confirm: (authUrl: string, comparisonCode: string) => Promise<void>;
};

function comparison(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9]{6}$/.test(value)) {
    throw new LoginError("bad_response", "Ungültige Vergleichsnummer vom Gateway.");
  }
  return value;
}

function checkOtpAccount(data: Record<string, unknown>, email: string, allowLegacy = false) {
  if ((data.method !== "otp" && !(allowLegacy && data.method === undefined)) ||
      typeof data.email !== "string" || data.email.toLowerCase() !== email.trim().toLowerCase()) {
    throw new LoginError("bad_response", "Anmeldeart oder E-Mail-Adresse stimmt nicht überein.");
  }
}

export async function verifyOtp(
  fetchFn: LoginFetchFn, gateway: string,
  challengeId: string, email: string, code: string, factor?: OtpFactor,
): Promise<SessionInfo> {
  const { status, data } = await request(fetchFn, gateway, "/auth/otp/verify", {
    method: "POST", body: { challengeId, email, code, terminalFactor: true },
  });
  if (status === 401) {
    throw new LoginError("otp_invalid",
      "Code ungültig oder abgelaufen. Bitte erneut versuchen: 0ps login", 401);
  }
  if (status < 200 || status >= 300) fail(status, "Anmeldung");
  if (status === 202) {
    const { authUrl: path, flowToken, expiresInSec, intervalSec } = data;
    if (data.status !== "factor_required" || data.sessionToken !== undefined ||
        typeof path !== "string" || !/^\/auth\/terminal\/confirm\?id=otp_[A-Za-z0-9_-]{22}$/.test(path) ||
        !isCredential(flowToken) || path.endsWith("=" + flowToken) ||
        typeof expiresInSec !== "number" || !Number.isSafeInteger(expiresInSec) || expiresInSec <= 0 || expiresInSec > 300 ||
        typeof intervalSec !== "number" || !Number.isSafeInteger(intervalSec) || intervalSec <= 0) {
      throw new LoginError("bad_response", "Ungültige Browser-Bestätigung vom Gateway.");
    }
    const comparisonCode = comparison(data.comparisonCode);
    if (!factor) throw new LoginError("factor_required", "Bitte die Anmeldung im Browser bestätigen.");
    const authUrl = gatewayAddress(gateway) + path;
    const startedAt = (factor.now ?? Date.now)();
    await factor.confirm(authUrl, comparisonCode);
    return pollGoogleSession({ ...factor, fetchFn, startedAt }, gateway,
      { flowToken, authUrl, expiresInSec, intervalSec }, email);
  }
  if (data.status !== undefined && data.status !== "approved") throw new LoginError("bad_response", "Unerwartete Browser-Bestätigung.");
  checkOtpAccount(data, email, true);
  return toSession(data);
}

export interface GoogleFlowStart {
  comparisonCode?: string;
  flowToken: string;
  authUrl: string;
  expiresInSec: number;
  intervalSec: number;
}

export async function startGoogleTerminal(
  fetchFn: LoginFetchFn, gateway: string,
): Promise<GoogleFlowStart> {
  const { status, data } = await request(
    fetchFn, gateway, "/auth/terminal/google/start", { method: "POST", body: { terminalFactor: true } });
  if (status < 200 || status >= 300) fail(status, "Google-Anmeldung starten");
  const flowToken = data.flowToken;
  const rawUrl = typeof data.authUrl === "string" ? data.authUrl : "";
  gateway = gatewayAddress(gateway);
  const authUrl = rawUrl.startsWith("/") ? gateway + rawUrl : rawUrl;
  const base = gateway;
  if (!isCredential(flowToken) ||
      authUrl.endsWith("=" + flowToken) || !authUrl.startsWith(base + "/auth/google?terminalFlow=") ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(authUrl.slice((base + "/auth/google?terminalFlow=").length))) {
    throw new LoginError("bad_response", "Gateway-Antwort ohne Flow-Token/URL.");
  }
  return {
    flowToken, authUrl,
    ...(data.comparisonCode === undefined ? {} : { comparisonCode: comparison(data.comparisonCode) }),
    expiresInSec: validLifetime(data.expiresInSec),
    intervalSec: validSeconds(data.intervalSec) ?? 3,
  };
}

export async function pollGoogleTerminalOnce(
  fetchFn: LoginFetchFn, gateway: string, flowToken: string,
  otpEmail?: string, timeoutMs?: number,
): Promise<{ status: string; session?: SessionInfo; intervalSec?: number }> {
  const { status, data } = await request(
    fetchFn, gateway, "/auth/terminal/google/poll", {
      method: "POST", body: { flowToken }, timeoutMs,
    });
  if (status < 200 || status >= 300) fail(status, "Anmeldestatus abfragen");
  const flowStatus = typeof data.status === "string" ? data.status : "";
  if (flowStatus === "approved") {
    if (status !== 200) {
      throw new LoginError("bad_response", "Ungültige Anmeldebestätigung.");
    }
    if (otpEmail !== undefined) checkOtpAccount(data, otpEmail);
    else if (data.method !== "google") throw new LoginError("bad_response", "Anmeldeart stimmt nicht überein.");
  }
  return {
    status: flowStatus,
    session: flowStatus === "approved" ? toSession(data) : undefined,
    intervalSec: validSeconds(data.intervalSec),
  };
}

export interface PollLoginDeps {
  fetchFn: LoginFetchFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onWait?: () => void;
  onProgress?: WaitProgress;
  startedAt?: number;
}

function validSeconds(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 86400 ? value : undefined;
}

function validLifetime(value: unknown): number {
  return validSeconds(value) ?? 600;
}

export async function pollGoogleSession(
  deps: PollLoginDeps, gateway: string, start: GoogleFlowStart, otpEmail?: string,
): Promise<SessionInfo> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const deadline = (deps.startedAt ?? now()) + validLifetime(start.expiresInSec) * 1000;
  let state: WaitState = "pending";
  const expired = () => new LoginError("expired", "Anmeldung ist abgelaufen. Bitte 0ps login erneut starten.");
  let intervalSec = start.intervalSec;
  for (;;) {
    if (now() >= deadline) throw expired();
    deps.onProgress?.(state, deadline);
    const wait = Number.isSafeInteger(intervalSec) && intervalSec > 0 && intervalSec <= 86400 ? intervalSec : 3;
    await sleep(Math.min(wait * 1000, deadline - now()));
    const remaining = deadline - now();
    if (remaining <= 0) throw expired();
    let result: Awaited<ReturnType<typeof pollGoogleTerminalOnce>>;
    try {
      result = await pollGoogleTerminalOnce(deps.fetchFn, gateway, start.flowToken, otpEmail, Math.min(remaining, 15_000));
    } catch (e) {
      if (e instanceof LoginError) throw e;
      state = "network";
      deps.onWait?.(); // Netzfehler: bis zum Ablauf weiter versuchen
      continue;
    }
    if (result.status === "approved" && result.session) return result.session;
    if (result.status === "pending") {
      state = "pending";
      intervalSec = result.intervalSec ?? intervalSec;
      deps.onWait?.();
      continue;
    }
    if (result.status === "expired") throw expired();
    if (result.status === "consumed") {
      throw new LoginError("consumed",
        "Diese Anmeldung wurde abgebrochen oder bereits verwendet. Bitte 0ps login erneut starten.");
    }
    throw new LoginError("unknown_status",
      "Unerwarteter Anmeldestatus vom Gateway.");
  }
}

/** Session prüfen: null = ungültig/abgelaufen (401), 404 = nicht aktiviert. */
export async function getSession(
  fetchFn: LoginFetchFn, gateway: string, token: string, timeoutMs = 15_000,
): Promise<{ email: string; method: "otp" | "google"; expiresAt: number } | null> {
  const { status, data } = await request(fetchFn, gateway, "/auth/session", {
    method: "GET", token, timeoutMs,
  });
  if (status === 401) return null;
  if (status < 200 || status >= 300) fail(status, "Session prüfen");
  return sessionView(data);
}

/** Logout best effort: true = Server hat widerrufen/bestätigt. */
export async function logoutSession(
  fetchFn: LoginFetchFn, gateway: string, token: string,
): Promise<boolean> {
  try {
    const { status, data } = await request(fetchFn, gateway, "/auth/logout", {
      method: "POST", token, body: {},
    });
    return status === 200 && data.ok === true && data.revoked === true;
  } catch {
    return false;
  }
}

export type UnpairResult =
  | "revoked"       // Gateway hat das Geraet widerrufen
  | "unauthorized"  // Session ungueltig/abgelaufen
  | "unavailable";  // Gateway alt (404) / nicht erreicht / Fehler

/**
 * Eigenes Geraet am Gateway widerrufen (Terminal-Session).
 * Wirft nie: der Aufrufer loescht das Token lokal in jedem Fall
 * und meldet ehrlich, ob das Gateway bestaetigt hat.
 */
export async function unpairDevice(
  fetchFn: LoginFetchFn, gateway: string, token: string, deviceId: string,
): Promise<UnpairResult> {
  try {
    const { status, data } = await request(fetchFn, gateway, "/auth/device/unpair", {
      method: "POST", token, body: { deviceId },
    });
    if (status === 200 && data.ok === true && (data.revoked === undefined || data.revoked === true) &&
        (data.deviceId === undefined || data.deviceId === deviceId)) return "revoked";
    if (status === 401 || status === 403) return "unauthorized";
    return "unavailable";
  } catch {
    return "unavailable";
  }
}

export interface PairWithSessionPayload {
  deviceId: string;
  /** Owner-only grouping hints. They grant neither project access nor parent rights. */
  parentDeviceId?: string;
  folderKind?: "team" | "private";
  folderTeamId?: string;
  name: string;
  os: string;
  allowedDirs: string[];
  scopes: string[];
  permissionMode?: PermissionMode;
}

export interface PairWithSessionResult {
  deviceToken: string;
  deviceId?: string;
  ownerId?: string;
  scopes?: string[];
  allowedDirs?: string[];
  permissionMode?: PermissionMode;
}

export async function pairWithSession(
  fetchFn: LoginFetchFn, gateway: string, token: string,
  payload: PairWithSessionPayload,
): Promise<PairWithSessionResult> {
  const { status, data } = await request(fetchFn, gateway, "/auth/device/pair", {
    method: "POST", token, body: payload,
  });
  if (status === 401) {
    throw new LoginError("session_expired",
      "Session ungültig oder abgelaufen. Bitte erneut anmelden.", 401);
  }
  if (status === 409) {
    throw new LoginError("conflict",
      "Dieses Gerät ist schon mit einem anderen Konto gekoppelt. " +
      "Im Gateway prüfen oder Gerät dort widerrufen.", 409);
  }
  if (status < 200 || status >= 300) fail(status, "Koppeln");
  const grant = deviceGrant(data, payload.deviceId, "direct");
  // Only browser pairing allows editing a proposal. The direct flow is
  // already confirmed locally, so a response must not expand that choice.
  if (!grant || needsLocalReview(payload, grant)) {
    throw new LoginError("bad_response", "Gerät oder Rechte weichen von der Bestätigung ab.");
  }
  return {...grant, ownerId: typeof data.ownerId === "string" ? data.ownerId : undefined};
}
