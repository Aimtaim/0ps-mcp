import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { copyFile, link, lstat, open, rename, unlink } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { prepareChange, writeBytes, type PreparedChange } from "./change-preview.js";
import { replaceBytes, withChangeLock } from "./change-lock.js";
import { err, guardNewPath, type GuardOptions } from "./guard.js";
import { prepareRecovery, recoveryRoot } from "./recovery-store.js";
import { moveToTrash } from "./trash.js";
import { sha256File } from "./fs-helpers.js";
import type { ToolContext } from "./tools.js";

type Args = Record<string, unknown>;
export const isChangeTool = (tool: string) =>
  ["write_file","edit_file","copy_file","move_file","delete_file"].includes(tool);

// A read-only proposal cannot turn into a write on agents predating preview.
export async function previewProposal(args: Args, dirs: string[], opts: GuardOptions) {
  const proposal = args.proposal as Args;
  if (!proposal || typeof proposal.tool !== "string" || !isChangeTool(proposal.tool))
    throw err("BAD_ARGS", "File operation required");
  const p = await prepareChange(proposal.tool, {
    ...proposal, path: args.path, source: args.path, confirm: true,
  }, dirs, opts);
  await p.verify();
  return { path: p.paths[0], preview: p.preview, sha256: p.sha256,
    destinationSha256: p.destinationSha256, noChange: p.noChange, backupEligible: !!p.changes };
}

// Stage copies before replacing an existing destination. A failed copy never
// truncates the previous file. Exclusive links also protect new destinations.
async function publishCopy(p: PreparedChange, overwrite: boolean, mode: number) {
  const [source, dest] = p.paths;
  if (p.data) return replaceBytes(dest, p.data, mode, !overwrite, p.verify);
  const tmp = join(dirname(dest), ".0ps-stage-" + randomUUID());
  await copyFile(source, tmp, constants.COPYFILE_EXCL);
  try {
    await p.verify();
    if (overwrite) await rename(tmp, dest);
    else await link(tmp, dest);
  } finally { await unlink(tmp).catch(() => undefined); }
}

async function applyChange(tool: string, args: Args, p: PreparedChange, dirs: string[], ctx: ToolContext,
  published: () => void) {
  const [path, dest] = p.paths;
  if (tool === "delete_file") return moveToTrash(path, dirs, ctx.trashDir, p.verify);
  const src = await lstat(path).catch(e => { if (e.code !== "ENOENT") throw e; return null; });
  if (tool === "write_file" || tool === "edit_file") {
    const append = args.append === true;
    if (!p.noChange && p.data) {
      await replaceBytes(path, p.data, src?.mode, !src, p.verify);
      published();
    } else if (!p.noChange && append && src) {
      // Oversized append only. Don't read the entire file into the journal.
      const handle = await open(path, constants.O_APPEND | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const current = await handle.stat();
        if (current.ino !== src.ino || current.dev !== src.dev) throw err("CONFLICT", "File changed");
        await p.verify();
        published();
        await handle.writeFile(writeBytes(args));
      } finally { await handle.close(); }
    } else if (!p.noChange) throw err("BAD_ARGS", "No prepared content");
    const bytes = p.data?.length ?? (await lstat(path)).size;
    const sha256 = await sha256File(path);
    if (tool === "edit_file") return { path, replacements: p.replacements, bytes, sha256 };
    return { path, encoding: String(args.encoding ?? "utf8").toLowerCase(), bytes,
      writtenBytes: append ? bytes - (src?.size ?? 0) : bytes,
      append, overwritten: args.overwrite === true && !!src, sha256 };
  }
  const existed = await lstat(dest).then(() => true, e => { if (e.code !== "ENOENT") throw e; return false; });
  if (existed && args.overwrite !== true) throw err("CONFLICT", "Destination changed");
  if (tool === "copy_file") {
    if (!p.noChange) {
      await publishCopy(p, existed, src.mode);
      published();
    }
    const sha256 = await sha256File(dest), sourceSha256 = p.sha256 ?? await sha256File(path);
    return { source: path, destination: dest, bytes: src.size, sha256, sourceSha256,
      verified: sha256 === sourceSha256, overwritten: existed };
  }
  await p.verify();
  try {
    // A same-volume rename replaces the destination directly, never pre-unlink.
    await rename(path, dest);
  } catch (e) {
    if (e.code !== "EXDEV" || !src.isFile()) throw e;
    const sourceHash = p.sha256 ?? await sha256File(path);
    await publishCopy(p, existed, src.mode);
    published();
    if (await sha256File(dest) !== sourceHash || await sha256File(path) !== sourceHash)
      throw err("CONFLICT", "Copy changed during cross-volume move. Source kept");
    await unlink(path);
  }
  return { source: path, destination: dest, type: src.isDirectory() ? "dir" : "file",
    bytes: src.isFile() ? src.size : null, overwritten: existed };
}

export async function runChange(tool: string, args: Args, dirs: string[], opts: GuardOptions, ctx: ToolContext) {
  if (tool === "delete_file" && !ctx.scopes?.includes("write") && !opts.system)
    throw err("FORBIDDEN", "delete_file requires write grant");
  const p = await prepareChange(tool, args, dirs, opts);
  if (p.paths.some(path => recoveryRoot().startsWith(path + sep)))
    throw err("FORBIDDEN", "Cannot move local recovery storage");
  if (ctx.confirmation !== undefined && !await ctx.confirmTool?.(tool, args, ctx.confirmation + "\n" + p.preview + "\n"))
    throw err("PERMISSION_REQUIRED", "Lokale Bestätigung nötig");
  const verify = p.verify;
  p.verify = async () => {
    await verify();
    if (ctx.changeActive && !ctx.changeActive()) throw err("FORBIDDEN", "Connection or permissions changed");
  };
  return withChangeLock(async () => {
    await p.verify();
    let eligible = Boolean(ctx.recoveryDevice && p.changes && !p.noChange);
    if (eligible) {
      // Even a system-scope operation may only archive private folder files.
      for (const path of p.paths) {
        if (await guardNewPath(dirs, path).catch(() => null) !== path ||
            await guardNewPath(ctx.recoveryDirs ?? dirs, path).catch(() => null) !== path) eligible = false;
      }
    }
    const reservation = eligible ? await prepareRecovery(ctx.recoveryDevice, tool, p.changes, ctx.recoveryGroup) : null;
    let result, published = false;
    try {
      await p.verify();
      result = await applyChange(tool, args, p, dirs, ctx, () => { published = true; });
    } catch (error) {
      if (published) {
        await reservation?.commit();
        throw err("RECOVERY_PARTIAL", "Datei möglicherweise geändert. Vor dem nächsten Schritt den Dateistand prüfen.");
      }
      await reservation?.abort();
      throw error;
    }
    try { await reservation?.commit(); }
    catch { throw err("RECOVERY_PENDING", "Datei geändert. Die lokale Sicherung konnte nicht abgeschlossen werden."); }
    return ctx.recoveryDevice ? { ...result, recovery: reservation ? "saved" :
      p.noChange ? "unchanged" : eligible ? "disabled" : "unsupported" } : result;
  });
}
