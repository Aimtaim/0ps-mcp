import { lstatSync, readFileSync } from "node:fs";
import { updateLock } from "./windows-update.js";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DEFAULT_GATEWAY } from "./cli.js";
import { downloadRelease, writeModules } from "./update-release.js";
import { prepareManagedUpdates, updateDirectory } from "./managed-updates.js";

type Manual = {
  config: string; entry: string; gateway: string; version: string;
  paired: boolean; personal: boolean; interactive: boolean;
  teamApproval?: () => Promise<boolean>;
  running: () => number | null;
  approve: () => Promise<boolean>;
  ready: (changed: number) => Promise<void>;
  download?: typeof downloadRelease;
  // Bind a prepared update to the exact profile read by the foreground CLI.
  profileSource?: string;
  handover?: {
    choose: (pid: number) => Promise<"prepare" | "browser" | "current" | "cancelled" | "running">;
    wait: (pid: number, lock: string) => Promise<"stopped" | "changed" | "timeout" | "cancelled">;
  };
};

// No signals to PIDs, service installation, configuration writes or silent
// changes of permissions. Older agents must be stopped by the local user.
// The foreground CLI must match the signed public release as well.
export async function manualUpdate(opts: Manual) {
  if (!opts.paired || opts.gateway !== DEFAULT_GATEWAY || !opts.interactive ||
      (!opts.personal && (!opts.profileSource || !opts.teamApproval || !await opts.teamApproval())))
    return "unavailable";
  const pid = opts.running();
  let lock: string | undefined;
  if (pid) {
    if (!opts.handover || opts.profileSource === undefined) return "running";
    try { lock = updateLock(opts.config); } catch { return "changed"; }
    if (!lock) return "changed";
    const action = await opts.handover.choose(pid);
    if (action !== "prepare") return action;
  }
  if (!await opts.approve()) return "cancelled";
  if (opts.running() !== pid) return "running";
  const sameProfile = async () => {
    try {
      if (!opts.personal && !await opts.teamApproval!()) return false;
      const f = lstatSync(opts.config);
      return f.isFile() && f.nlink === 1 && (opts.profileSource === undefined ||
        (f.size === Buffer.byteLength(opts.profileSource) && readFileSync(opts.config,"utf8") === opts.profileSource));
    } catch { return false; }
  };
  let tmp: string | undefined, tmpId: string | undefined, changed = 0;
  try {
    const root = dirname(opts.config);
    const parentId = updateDirectory(root);
    if (!await sameProfile()) return "changed";
    const files = await (opts.download ?? downloadRelease)(opts.version, AbortSignal.timeout(28000));
    for (const [module, bytes] of files) {
      const file = join(dirname(opts.entry),module);
      if (!(await lstat(file)).isFile() || !bytes.equals(await readFile(file))) return "unverified";
    }
    if (updateDirectory(root) !== parentId) return "unavailable";
    tmp = await mkdtemp(join(root,".0ps-manual-"));
    tmpId = updateDirectory(tmp);
    const dist = join(tmp,"verified");
    await writeModules(dist,files);
    const plan = await prepareManagedUpdates(opts.config, join(dist,"agent.js"),opts.version,tmp);
    if (pid && lock && opts.handover) {
      if (!await sameProfile() || updateLock(opts.config) !== lock || opts.running() !== pid) return "changed";
      const result = await opts.handover.wait(pid,lock);
      if (result !== "stopped") return result;
      const finalLock = updateLock(opts.config);
      if (finalLock && finalLock !== lock) return "changed";
    }
    if (!await sameProfile() || updateDirectory(root) !== parentId) return "changed";
    if (opts.running()) return "running";
    plan.activate();
    changed = plan.entries.length;
  } catch { return "unverified"; }
  finally {
    try {
      if (tmp && tmpId && updateDirectory(tmp) === tmpId) await rm(tmp,{recursive:true,force:true});
    } catch { /* Keep temporary files if the path changed. */ }
  }
  // Connection failures must not be confused with a failed file update.
  if (!await sameProfile()) return "changed";
  if (opts.running()) return "running";
  await opts.ready(changed);
  return "started";
}
