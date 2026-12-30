import { randomUUID } from "node:crypto";
import { chmod, link, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

// Restore and normal file mutations share a final commit queue. User
// confirmations, previews and unrelated reads never hold this lock.
let tail = Promise.resolve();
export function withChangeLock<T>(f: () => Promise<T>): Promise<T> {
  const result = tail.then(f);
  tail = result.then(() => undefined, () => undefined);
  return result;
}

export async function replaceBytes(path: string, data: Buffer, mode: number | undefined,
  exclusive: boolean, verify: () => Promise<void>): Promise<void> {
  const tmp = join(dirname(path), ".0ps-stage-" + randomUUID());
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await file.writeFile(data);
      await file.sync();
    } finally { await file.close(); }
    // Keep existing access bits. Never restore setuid/setgid/sticky.
    if (mode !== undefined) await chmod(tmp, mode & 0o777);
    await verify();
    if (exclusive) await link(tmp, path);
    else await rename(tmp, path);
  } finally { await unlink(tmp).catch(() => undefined); }
}
