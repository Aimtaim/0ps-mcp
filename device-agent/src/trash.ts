import { cp, lstat, mkdir, realpath, rename, stat, writeFile as fsWriteFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { sha256File } from "./fs-helpers.js";
import { err } from "./guard.js";

export async function moveToTrash(src: string, dirs: string[], trashDir?: string, verify?: () => Promise<void>) {
  const lst = await lstat(src);
  for (const d of dirs) {
    const root = await realpath(resolve(d)).catch(() => null);
    if (root && src === root) throw err("FORBIDDEN", "refusing to trash an allowed root directory");
  }
  if (src === homedir() || src === sep) throw err("FORBIDDEN", "refusing to trash home/root");
  const trashBase = trashDir ?? (platform() === "linux"
    ? join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "Trash")
    : join(homedir(), ".localbridge-trash"));
  const filesDir = platform() === "linux" && !trashDir ? join(trashBase, "files") : trashBase;
  const infoDir = platform() === "linux" && !trashDir ? join(trashBase, "info") : null;
  if (src === filesDir || src.startsWith(filesDir + sep)) throw err("FORBIDDEN", "already in trash");
  await mkdir(filesDir, { recursive: true });
  if (infoDir) await mkdir(infoDir, { recursive: true });
  let dest = join(filesDir, basename(src));
  if (await stat(dest).catch(() => null)) {
    dest = join(filesDir, `${basename(src)}.${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`);
  }
  const sha256 = lst.isFile() ? await sha256File(src).catch(() => null) : null;
  await verify?.();
  try { await rename(src, dest); }
  catch (e) {
    if ((e as { code?: string }).code !== "EXDEV") throw e;
    // Anderes Dateisystem: kopieren, Hash pruefen, erst dann Quelle entfernen.
    await cp(src, dest, { recursive: true, errorOnExist: true });
    if (sha256 && (await sha256File(dest)) !== sha256) throw err("ERROR", "trash copy hash mismatch; source kept");
    const { rm } = await import("node:fs/promises");
    await verify?.();
    await rm(src, { recursive: true });
  }
  if (infoDir) {
    const info = `[Trash Info]\nPath=${src.split(sep).map(encodeURIComponent).join("/")}\nDeletionDate=${new Date().toISOString().slice(0, 19)}\n`;
    await fsWriteFile(join(infoDir, `${basename(dest)}.trashinfo`), info, { flag: "wx" }).catch(() => undefined);
  }
  return { path: src, trashed: true, hardDeleted: false, trashPath: dest,
    type: lst.isDirectory() ? "dir" : "file", bytes: lst.isFile() ? lst.size : null, sha256,
    audit: "delete_file im Agent-Audit und Gateway-Audit vermerkt" };
}
