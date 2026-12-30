import { createHash } from "node:crypto";
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, readlinkSync, renameSync, statSync, unlinkSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

// Passed only over the private parent/child channel, never to the shell.
export interface MarkerTicket { dir: string; id: string }
export interface CommandMarker {
  ticket: MarkerTicket;
  release(): void;
  started(pid?: number): void;
  complete(): void;
}

function syncDirectory(path: string) {
  if (process.platform === "win32") return; // Node cannot open Windows directories for fsync.
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

const uuid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const linuxMarker = new RegExp("^" + uuid + "\\.(" + uuid + ")\\.(\\d+)\\.(\\d+)\\.pending$");

function linuxIdentity() {
  if (process.platform !== "linux") return;
  try {
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    const ns = /^pid:\[(\d+)\]$/.exec(readlinkSync("/proc/self/ns/pid"))?.[1];
    if (ns && new RegExp("^" + uuid + "$").test(boot)) return { boot, ns };
  } catch { /* No reliable identity. Retain the marker across restarts. */ }
}

/**
 * One empty file per command. Its existence is the durable intent to launch.
 * A rename adds optional Linux evidence after spawn. Even a crash between the
 * two operations leaves an unconfirmed intent. No stored ID is a kill target.
 */
export class CommandJournal {
  private readonly dir: string;
  private readonly identity = linuxIdentity();
  private observed = false;
  private readonly owned = new Set<string>();

  constructor(configPath: string, deviceId: string) {
    const key = createHash("sha256").update(deviceId).digest("hex").slice(0, 32);
    this.dir = join(dirname(resolve(configPath)), ".0ps-commands-" + key);
  }

  private isPrivateDirectory(): boolean {
    const dir = lstatSync(this.dir);
    this.observed = true;
    return dir.isDirectory() && (process.platform === "win32" ||
      (dir.uid === process.geteuid?.() && (dir.mode & 0o077) === 0));
  }

  begin(id: string): CommandMarker {
    const host = this.identity;
    const prefix = host ? [id, host.boot, host.ns].join(".") : id;
    const name = prefix + (host ? ".0.pending" : ".pending");
    let created = false;
    try {
      if (!new RegExp("^" + uuid + "$").test(id)) throw new Error();
      try {
        mkdirSync(this.dir, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      if (!this.isPrivateDirectory()) throw new Error();
      syncDirectory(dirname(this.dir));
      const fd = openSync(join(this.dir, name), "wx", 0o600);
      created = true;
      try { fsyncSync(fd); } finally { closeSync(fd); }
      syncDirectory(this.dir);
    } catch {
      if (created) {
        try { unlinkSync(join(this.dir, name)); } catch { /* conservatively retained */ }
      }
      throw Object.assign(new Error("Command journal unavailable. Command was not started."), {code: "ERROR"});
    }
    this.owned.add(id);
    return markerFor({dir:this.dir,id},host,()=>this.owned.delete(id));
  }

  private ended(name: string) {
    const match = linuxMarker.exec(name);
    if (!match || !this.identity) return false;
    const [, boot, ns, group] = match;
    if (boot !== this.identity.boot) return true;
    if (ns !== this.identity.ns) return false;
    const pgid = Number(group);
    if (!Number.isSafeInteger(pgid) || pgid <= 1 || pgid > 0x7fffffff) return false;
    // Probe existence only, and only in the original PID namespace. PID
    // reuse, access denied and any other ambiguity must stay unconfirmed.
    try { process.kill(-pgid, 0); return false; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  }

  unconfirmed(): number {
    try {
      if (!this.isPrivateDirectory()) return 1;
    } catch (error) {
      // Windows also returns ENOENT when the parent is a file. Only a
      // never-observed journal under a usable profile can count as empty.
      if (this.observed || (error as NodeJS.ErrnoException).code !== "ENOENT") return 1;
      try { return statSync(dirname(this.dir)).isDirectory() ? 0 : 1; }
      catch { return 1; }
    }
    let count = 0;
    try {
      for (const entry of readdirSync(this.dir, {withFileTypes: true})) {
        // The watchdog can atomically bind the marker to the real shell
        // group before it sends anything back to the agent.
        const id=entry.name.slice(0,36);
        if (this.owned.has(id) && (entry.name===id+".pending" || linuxMarker.test(entry.name))) continue;
        if (entry.isFile() && this.ended(entry.name)) {
          try { unlinkSync(join(this.dir, entry.name)); } catch { /* retry on next read */ }
        } else count++;
      }
    } catch {
      // Once observed, an inaccessible or disappearing directory is uncertain.
      return Math.max(1, count);
    }
    return count;
  }
}

// Both processes see the same initial intent. The agent retains ownership
// for accounting. Only the process that launched the shell retires the file.
function markerFor(ticket:MarkerTicket, host:ReturnType<typeof linuxIdentity>, release:()=>void):CommandMarker {
  const {dir,id}=ticket;
  const prefix=host ? [id,host.boot,host.ns].join(".") : id;
  let name=prefix+(host ? ".0.pending" : ".pending");
  return {
    ticket, release,
    started(pid) {
      if (!host || !pid || pid<2 || !Number.isSafeInteger(pid)) return;
      const next=prefix+"."+pid+".pending";
      try {
        renameSync(join(dir,name),join(dir,next));
        name=next;
        syncDirectory(dir);
      } catch { /* The unbound intent remains sufficient to fail closed. */ }
    },
    complete() {
      release();
      try { unlinkSync(join(dir,name)); } catch { /* Unconfirmed until verified. */ }
    },
  };
}

export function adoptCommandMarker(ticket:MarkerTicket):CommandMarker {
  const {dir,id}=ticket;
  if (typeof id!=="string" || !new RegExp("^"+uuid+"$").test(id) ||
      typeof dir!=="string" || resolve(dir)!==dir || !/^\.0ps-commands-[0-9a-f]{32}$/.test(basename(dir))) {
    throw Error("Invalid command marker");
  }
  const stat=lstatSync(dir);
  if (!stat.isDirectory() || (process.platform!=="win32" &&
      (stat.uid!==process.geteuid?.() || (stat.mode & 0o077)!==0))) throw Error("Unsafe command directory");
  const host=linuxIdentity();
  const name=host ? [id,host.boot,host.ns,0,"pending"].join(".") : id+".pending";
  const file=lstatSync(join(dir,name));
  if (!file.isFile() || file.size!==0) throw Error("Missing command intent");
  return markerFor(ticket,host,()=>{});
}
