// Private agent RPC. Only encrypted summaries/previews leave the device.
// Restore targets and bytes always come from the local, authenticated store.
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { replaceBytes, withChangeLock } from "./change-lock.js";
import { previewBytes, snapshotForRestore } from "./change-preview.js";
import { err, guardNewPath, guardPath, isSecretPath } from "./guard.js";
import {
  configureRecovery, listRecovery, loadRecovery, recoveryRoot, recoverySettings,
  type RecoverySettings, type RecoverySummary,
} from "./recovery-store.js";
import { moveToTrash } from "./trash.js";
import { encryptRawPayloadOrThrow } from "./verlauf-crypto.js";

type Context = {
  deviceId: string;
  allowedDirs: string[];
  active: () => boolean;
  confirm: (question: string, preview?: string) => Promise<boolean>;
  canWrite: boolean;
  trashDir?: string;
};
type Snapshot = Awaited<ReturnType<typeof snapshotForRestore>>;
type Target = {
  path: string; original: Snapshot; data: Buffer | null; mode?: number; sha256: string | null;
};
const MiB = 1024 * 1024;
const digest = (data: Buffer | null) => data === null ? null : createHash("sha256").update(data).digest("hex");
function invalid(): never { throw err("BAD_ARGS", "Invalid recovery request"); }
function deny(): never { throw err("FORBIDDEN", "Recovery access denied"); }
function changed(): never { throw err("CONFLICT", "The files or the selected recovery group changed"); }
function limit(): never { throw err("RECOVERY_LIMIT", "Recovery selection too large"); }
function check(ctx: Context, write = false) {
  if (!ctx.active() || (write && !ctx.canWrite)) deny();
}

async function confirm(ctx: Context, message: string, write = false, preview?: string) {
  check(ctx, write);
  const approved = preview === undefined ? await ctx.confirm(message) : await ctx.confirm(message, preview);
  if (!approved) throw err("PERMISSION_DENIED", "Local confirmation declined");
  check(ctx, write);
}

function settingsInput(input: unknown): RecoverySettings {
  const s = input as RecoverySettings;
  if (!s || typeof s.enabled !== "boolean" || !Number.isInteger(s.days) || s.days < 1 || s.days > 90 ||
    !Number.isInteger(s.maxMiB) || s.maxMiB < 1 || s.maxMiB > 1024) invalid();
  return { enabled: s.enabled, days: s.days, maxMiB: s.maxMiB };
}

// Both current grants and local roots must allow this exact canonical path.
// A missing file is expected for undoing a deletion. Check its parent instead.
async function allowed(path: string, ctx: Context, grants: string[]) {
  const root = recoveryRoot();
  if (!path || path.length > 4096 || isSecretPath(path) || path === root || path.startsWith(root + sep)) deny();
  for (const dirs of [ctx.allowedDirs, grants]) {
    if (!dirs?.length || await guardNewPath(dirs, path) !== path) deny();
    const st = await lstat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") deny();
      return null;
    });
    if (st && (!st.isFile() || st.nlink !== 1)) deny();
    const existing = st ? path : dirname(path);
    if (await guardPath(dirs, existing) !== existing) deny();
  }
}

async function visible(records: RecoverySummary[], ctx: Context, grants: string[]) {
  const result: RecoverySummary[] = [], incomplete = new Set<string>();
  if (!grants.length || !ctx.allowedDirs?.length) return result;
  for (const record of records) {
    check(ctx);
    try {
      for (const path of record.paths) await allowed(path, ctx, grants);
      result.push(record);
    } catch {
      if (record.group) incomplete.add(record.group);
    }
  }
  // Do not offer a group action for a subset whose other members are hidden.
  return result.map(r => r.group && incomplete.has(r.group) ? { ...r, group: undefined } : r);
}

function select(records: RecoverySummary[], ids: unknown) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== "string" || id.length !== 36)) invalid();
  // listRecovery is newest first. Never use the order supplied by the browser.
  const selected = records.filter(r => ids.includes(r.id));
  if (selected.length !== ids.length) throw err("NOT_FOUND", "Recovery record not found");
  if (selected.length > 1) {
    const group = selected[0].group;
    if (!group || selected.some(r => r.group !== group) ||
      records.filter(r => r.group === group).length !== selected.length) invalid();
  }
  return selected;
}

async function plan(selected: RecoverySummary[], ctx: Context, grants: string[]) {
  const targets = new Map<string, Target>();
  let total = 0;
  for (const summary of selected) {
    check(ctx);
    const record = await loadRecovery(ctx.deviceId, summary.id);
    if (record.group !== summary.group || record.ts !== summary.ts) changed();
    for (const change of record.changes) {
      const path = change.path;
      let target = targets.get(path);
      if (!target) {
        if (targets.size >= 64) limit();
        await allowed(path, ctx, grants);
        const original = await snapshotForRestore(path, ctx.allowedDirs);
        total += original.data?.length ?? 0;
        target = { path, original, data: original.data, mode: original.mode, sha256: original.sha256 };
        targets.set(path, target);
      }
      // A path touched twice must form an uninterrupted chain of versions.
      if (target.sha256 !== change.afterSha256) changed();
      if (change.before !== null && change.before.length > Math.ceil(8 * MiB / 3) * 4) limit();
      const before = change.before === null ? null : Buffer.from(change.before, "base64");
      if (before && before.length > 8 * MiB) limit();
      total += before?.length ?? 0;
      if (total > 64 * MiB) limit();
      target.data = before;
      target.mode = change.mode === undefined ? undefined : change.mode & 0o777;
      target.sha256 = digest(before);
    }
  }
  // Recreate originals before trashing files created by a copy or move.
  return [...targets.values()].sort((a, b) => Number(a.data === null) - Number(b.data === null));
}

function render(targets: Target[]) {
  const budget = Math.floor(30000 / targets.length);
  return targets.map(t => {
    const preview = previewBytes(t.path, t.original.data, t.data);
    return preview.length <= budget ? preview : preview.slice(0, budget - 32) + "\n… gekürzt / truncated";
  }).join("\n\n");
}

async function commit(targets: Target[], ctx: Context, grants: string[]) {
  async function verify(path: string, snapshot: Snapshot) {
    check(ctx, true);
    await allowed(path, ctx, grants);
    await snapshot.verify();
    check(ctx, true);
  }
  async function apply(path: string, current: Snapshot, data: Buffer | null, mode?: number) {
    const recheck = () => verify(path, current);
    if (data === null) await moveToTrash(path, ctx.allowedDirs, ctx.trashDir, recheck);
    else await replaceBytes(path, data, mode, current.data === null, recheck);
  }
  // Preflight every file before making the first change. The second check is
  // performed by each atomic writer immediately before publishing the result.
  for (const t of targets) await verify(t.path, t.original);
  const applied: Target[] = [];
  try {
    for (const t of targets) {
      if (t.sha256 === t.original.sha256 && (t.data === null || t.mode === undefined || t.mode === t.original.mode)) continue;
      await verify(t.path, t.original);
      await apply(t.path, t.original, t.data, t.mode);
      applied.push(t);
    }
  } catch (failure) {
    // Compensate completed operations only while they still match our writes.
    // Never overwrite a newer external change or a revoked scope.
    let partial = false;
    for (const t of applied.reverse()) {
      try {
        check(ctx, true);
        await allowed(t.path, ctx, grants);
        const current = await snapshotForRestore(t.path, ctx.allowedDirs);
        if (current.sha256 !== t.sha256) changed();
        await apply(t.path, current, t.original.data, t.original.mode);
      } catch { partial = true; }
    }
    if (partial) throw err("RECOVERY_PARTIAL", "Partial restore. Check the affected files before retrying.");
    throw failure;
  }
}

export async function handleRecovery(args: Record<string, unknown>, ctx: Context): Promise<Record<string, unknown>> {
  const { action } = args;
  check(ctx, action === "restore");
  if (action === "configure") {
    const s = settingsInput(args.settings);
    await confirm(ctx, "Lokale Sicherungen " + (s.enabled ? "aktivieren" : "deaktivieren") +
      " (" + s.days + " Tage, " + s.maxMiB + " MiB)? Kleinere Grenzen können ältere Sicherungen entfernen.\n" +
      (s.enabled ? "Enable" : "Disable") + " local backups (" + s.days + " days, " + s.maxMiB +
      " MiB)? Lower limits may remove older backups.");
    await withChangeLock(async () => {
      check(ctx);
      await configureRecovery(ctx.deviceId, s);
    });
    return { ok: true };
  }
  if (action !== "list" && action !== "preview" && action !== "restore") invalid();
  const grants: string[] = Array.isArray(args.allowedDirs) && args.allowedDirs.every(d => typeof d === "string" && d)
    ? [...args.allowedDirs] : [];
  if (action === "list") {
    const settings = await recoverySettings(ctx.deviceId);
    const records = await visible(await listRecovery(ctx.deviceId), ctx, grants);
    const blob = records.length ? await encryptRawPayloadOrThrow({ records }) : undefined;
    check(ctx);
    return { ok: true, settings, ...(blob ? { blob } : {}) };
  }
  if (!grants.length || !ctx.allowedDirs?.length) deny();
  const selected = select(await listRecovery(ctx.deviceId), args.ids);
  const targets = await plan(selected, ctx, grants);
  const preview = render(targets);
  if (action === "preview") {
    const blob = await encryptRawPayloadOrThrow({ preview });
    check(ctx);
    return { ok: true, blob };
  }
  await confirm(ctx, preview + "\nDiese Änderungen rückgängig machen? / Undo these changes?", true, preview);
  await withChangeLock(async () => {
    check(ctx, true);
    const latest = select(await listRecovery(ctx.deviceId), selected.map(r => r.id));
    if (latest.some((r, i) => r.id !== selected[i].id)) changed();
    await commit(targets, ctx, grants);
  });
  return { ok: true };
}
