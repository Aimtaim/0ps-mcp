import { normalizePermissionMode, SCOPES, type PermissionMode } from "./permissions.js";

// Grant and session credentials are opaque. Do not coerce JSON values, trim
// tokens, or let whitespace or control codes reach an HTTP header or a log.
export function isCredential(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
}

export async function responseObject(response: { json(): Promise<unknown> }): Promise<Record<string,unknown>> {
  try {
    const value = await response.json();
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string,unknown>;
  } catch {
    // A parser error can contain fragments of the response, including secrets.
  }
  return {};
}

function safeText(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
}

// Older direct-pair responses can omit the ID and grant fields. Browser
// approvals always identify the device and state the final approved scopes.
export function deviceGrant(data: Record<string,unknown>, expectedId: string | undefined, source: "browser" | "direct") {
  const {deviceToken,deviceId,ownerId,scopes,allowedDirs,permissionMode:mode} = data;
  if (!isCredential(deviceToken)) return;
  if (deviceId !== undefined && (typeof deviceId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(deviceId)
      || (expectedId !== undefined && expectedId !== deviceId))) return;
  if (source === "browser" && (deviceId === undefined || scopes === undefined)) return;
  if (ownerId !== undefined && !safeText(ownerId)) return;
  if (scopes !== undefined && (!Array.isArray(scopes) || !scopes.length ||
      !scopes.every(scope => SCOPES.includes(scope)))) return;
  // An explicitly empty list removes all folder grants. Missing means unchanged.
  if (allowedDirs !== undefined && (!Array.isArray(allowedDirs) || allowedDirs.length > 32 ||
      !allowedDirs.every(dir => safeText(dir) && dir.length <= 1024))) return;
  const permissionMode = safeText(mode) ? normalizePermissionMode(mode) : undefined;
  if (mode !== undefined && !permissionMode) return;
  return {
    deviceToken,
    deviceId: typeof deviceId === "string" ? deviceId : undefined,
    scopes: Array.isArray(scopes) ? scopes as string[] : undefined,
    allowedDirs: Array.isArray(allowedDirs) ? allowedDirs as string[] : undefined,
    permissionMode,
  };
}

type Access = { scopes: string[]; allowedDirs: string[]; permissionMode?: PermissionMode };

// Only exact subsets are unambiguous. A different path can resolve through
// a symlink. A custom mode can change the prompting policy independently.
export function needsLocalReview(proposed: Access, granted: Partial<Access>): boolean {
  if (granted.scopes?.some(scope => !proposed.scopes.includes(scope)) ||
      granted.allowedDirs?.some(dir => !proposed.allowedDirs.includes(dir))) return true;
  const before = proposed.permissionMode ?? "ask";
  const after = granted.permissionMode ?? before;
  if (after === before || after === "read-only") return false;
  if (before === "system-bypass" && after === "folder-bypass") return false;
  return !(after === "ask" && (before === "folder-bypass" || before === "system-bypass"));
}
