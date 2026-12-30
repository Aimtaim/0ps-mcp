// Only the local agent and its CLI use this store. No path, file data or
// caller-supplied location is written into the unencrypted settings.
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  decryptRawPayload, encryptRawPayloadOrThrow, loadVerlaufPassword, passwordMissingError, verlaufConfigDir,
} from "./verlauf-crypto.js";

export type RecoverySettings = { enabled: boolean; days: number; maxMiB: number };
export type RecoveryChange = { path: string; before: string | null; mode?: number; afterSha256: string | null };
export type RecoveryRecord = {
  id: string; deviceId: string; ts: number; tool: string; group?: string; changes: RecoveryChange[];
};
export type RecoverySummary = Omit<RecoveryRecord, "changes" | "deviceId"> & {paths: string[]};

const defaults: RecoverySettings = {enabled:false, days:7, maxMiB:100};
const MiB = 1024 * 1024, maxRecords = 100, maxRecordBytes = 64 * MiB;
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const idPattern = new RegExp("^" + uuid + "$");
const entryPattern = new RegExp("^([0-9]{1,15})-(" + uuid + ")\\.(raw|pending)$");
const problem = (message = "Lokaler Wiederherstellungsspeicher ungültig oder unsicher.", code = "RECOVERY_INVALID") =>
  Object.assign(new Error(message), {code});
const capacity = () => problem("Zu wenig Platz für die verschlüsselte Sicherung.", "RECOVERY_LIMIT");
const notFound = () => problem("Sicherung nicht gefunden oder abgelaufen.", "NOT_FOUND");

export function recoveryRoot(): string { return resolve(verlaufConfigDir(), "recovery"); }

function validate(s: RecoverySettings): RecoverySettings {
  if (!s || typeof s.enabled !== "boolean" || !Number.isInteger(s.days) || s.days < 1 || s.days > 90 ||
      !Number.isInteger(s.maxMiB) || s.maxMiB < 1 || s.maxMiB > 1024) {
    throw problem("Erwartet werden 1 bis 90 Tage und 1 bis 1024 MiB.", "BAD_ARGS");
  }
  return {enabled:s.enabled, days:s.days, maxMiB:s.maxMiB};
}

function checkRecord(r: RecoveryRecord, deviceId: string, id: string, ts: number) {
  if (!r || r.id !== id || r.deviceId !== deviceId || r.ts !== ts || !Number.isSafeInteger(ts) ||
      typeof r.tool !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(r.tool) ||
      (r.group !== undefined && (typeof r.group !== "string" || !/^[^\p{Cc}]{1,256}$/u.test(r.group))) ||
      !Array.isArray(r.changes) || !r.changes.length || r.changes.length > 128) throw problem();
  const seen = new Set<string>();
  for (const c of r.changes) {
    if (!c || typeof c.path !== "string" || c.path.includes("\0") || !isAbsolute(c.path) ||
        resolve(c.path) !== c.path || seen.has(c.path) ||
        (c.before !== null && (typeof c.before !== "string" || c.before.length > maxRecordBytes ||
          Buffer.from(c.before,"base64").toString("base64") !== c.before)) ||
        (c.afterSha256 !== null && (typeof c.afterSha256 !== "string" || !/^[a-f0-9]{64}$/.test(c.afterSha256))) ||
        (c.mode !== undefined && (!Number.isInteger(c.mode) || c.mode < 0 || c.mode > 0xffff))) throw problem();
    seen.add(c.path);
  }
  return r;
}

// The agent can run several file jobs concurrently. Serialize reservations and
// history changes, never the actual user's writes or interactive confirmations.
let tail = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const task = tail.then(fn);
  tail = task.then(() => {}, () => {});
  return task;
}
async function info(path:string): Promise<Stats | undefined> {
  try { return await lstat(path); }
  catch (err) { if (err.code !== "ENOENT") throw err; }
}
function privateNode(s:Stats, directory=false) {
  if (!s || (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1) ||
      (process.platform !== "win32" && ((s.mode & 0o077) || (process.getuid && s.uid !== process.getuid())))) throw problem();
}
async function folder(deviceId:string, create=false):Promise<string | undefined> {
  if (typeof deviceId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(deviceId)) throw problem();
  const root = recoveryRoot(), base = dirname(root);
  const dir = join(root, createHash("sha256").update(deviceId).digest("hex"));
  for (const path of [base,root,dir]) {
    if (create) await mkdir(path,{recursive:true,mode:0o700});
    const s = await info(path);
    if (!s) return;
    if (!s.isDirectory()) throw problem();
    if (path !== base) privateNode(s,true);
  }
  return dir;
}
function same(a:Stats, b:Stats) {
  privateNode(b);
  if (a.ino !== b.ino || a.dev !== b.dev || a.size !== b.size || a.mtimeMs !== b.mtimeMs) throw problem();
}
async function read(path:string, expected:Stats, limit:number):Promise<string> {
  privateNode(expected);
  if (expected.size > limit || !expected.size) throw problem();
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    same(expected, await file.stat());
    return await file.readFile("utf8");
  } finally { await file.close(); }
}
async function save(path:string, data:string):Promise<Stats> {
  const f = await open(path,"wx",0o600);
  try {
    try {
      await f.writeFile(data,"utf8");
      await f.sync();
      return await f.stat();
    } finally { await f.close(); }
  } catch (e) {
    await unlink(path).catch(()=>{});
    throw e;
  }
}

async function settings(dir?:string):Promise<RecoverySettings> {
  if (!dir) return {...defaults};
  const path=join(dir,"settings.json"), s=await info(path);
  if (!s) return {...defaults};
  const text=await read(path,s,1024);
  try { return validate(JSON.parse(text)); } catch { throw problem(); }
}
export function recoverySettings(deviceId:string):Promise<RecoverySettings> {
  return serial(async()=>settings(await folder(deviceId)));
}

type Entry = { id:string; ts:number; path:string; stat:Stats; pending:boolean };
async function decode(deviceId:string, e:Entry):Promise<RecoveryRecord> {
  const blob=await read(e.path,e.stat,maxRecordBytes);
  const record=await decryptRawPayload<RecoveryRecord>(blob);
  return checkRecord(record,deviceId,e.id,e.ts);
}

// Count pending bytes too, but never evict an in-flight change. Before deleting
// anything authenticate the record, including its device, timestamp and UUID.
async function retained(dir:string, deviceId:string, opts:RecoverySettings, reserve=0):Promise<Entry[]> {
  const limit=opts.maxMiB*MiB;
  if (reserve>limit || reserve>maxRecordBytes) throw capacity();
  const cutoff=Date.now()-opts.days*86400000;
  const complete:Entry[]=[];
  let bytes=reserve, count=reserve ? 1 : 0;
  for (const name of await readdir(dir)) {
    const match=entryPattern.exec(name);
    if (!match) continue;
    const path=join(dir,name), stat=await info(path);
    if (!stat) continue;
    privateNode(stat);
    const entry={id:match[2], ts:Number(match[1]), path, stat, pending:match[3]==="pending"};
    if (entry.pending) { bytes+=stat.size; count++; }
    else complete.push(entry);
  }
  if (bytes>limit || count>maxRecords) throw capacity();
  complete.sort((a,b)=>b.ts-a.ts || b.stat.mtimeMs-a.stat.mtimeMs);
  const keep:Entry[]=[], remove:Entry[]=[];
  for (const e of complete) {
    if (e.ts<cutoff || count>=maxRecords || bytes+e.stat.size>limit) {
      await decode(deviceId,e);
      remove.push(e);
    } else {
      keep.push(e);
      bytes+=e.stat.size;
      count++;
    }
  }
  for (const e of remove) { same(e.stat,await lstat(e.path)); await unlink(e.path); }
  return keep;
}

export function configureRecovery(deviceId:string, value:RecoverySettings):Promise<RecoverySettings> {
  return serial(async()=>{
    const opts=validate(value);
    if (opts.enabled && !await loadVerlaufPassword()) throw passwordMissingError();
    const dir=await folder(deviceId,true);
    if (!dir) throw problem();
    await settings(dir);
    const tmp=join(dir,randomUUID()+".tmp");
    await save(tmp,JSON.stringify(opts)+"\n");
    try {
      if (opts.enabled) await retained(dir,deviceId,opts);
      await rename(tmp,join(dir,"settings.json"));
    } finally { await unlink(tmp).catch(()=>{}); }
    return opts;
  });
}

export function prepareRecovery(deviceId:string, tool:string, changes:RecoveryChange[], group?:string) {
  return serial(async()=>{
    const dir=await folder(deviceId), opts=await settings(dir);
    if (!opts.enabled) return null;
    const id=randomUUID(), ts=Date.now();
    const record=checkRecord({id,deviceId,ts,tool,group,changes},deviceId,id,ts);
    const data=await encryptRawPayloadOrThrow(record);
    await retained(dir,deviceId,opts,Buffer.byteLength(data));
    const stem=join(dir,ts+"-"+id), path=stem+".pending";
    const written=await save(path,data);
    let done=false;
    const finish=(commit:boolean)=>serial(async()=>{
      if (done) return;
      if (dir!==await folder(deviceId)) throw problem();
      same(written,await lstat(path));
      if (commit) {
        if (await info(stem+".raw")) throw problem();
        await rename(path,stem+".raw");
      } else await unlink(path);
      done=true;
    });
    return {id, commit:()=>finish(true), abort:()=>finish(false)};
  });
}

// No plaintext history index. Housekeeping checks filenames and sizes first
// and authenticates each expired record before deleting it.
export function pruneRecovery(deviceId:string):Promise<void> {
  return serial(async()=>{
    const dir=await folder(deviceId);
    if (dir) await retained(dir,deviceId,await settings(dir));
  });
}

export function listRecovery(deviceId:string):Promise<RecoverySummary[]> {
  return serial(async()=>{
    const dir=await folder(deviceId);
    if (!dir) return [];
    const result:RecoverySummary[]=[];
    for (const e of await retained(dir,deviceId,await settings(dir))) {
      const {id,ts,tool,group,changes}=await decode(deviceId,e);
      result.push({id,ts,tool,...(group!==undefined?{group}:{}), paths:changes.map(c=>c.path)});
    }
    return result;
  });
}

export function loadRecovery(deviceId:string,id:string):Promise<RecoveryRecord> {
  return serial(async()=>{
    if (typeof id!=="string" || !idPattern.test(id)) throw notFound();
    const dir=await folder(deviceId);
    if (!dir) throw notFound();
    const entry=(await retained(dir,deviceId,await settings(dir))).find(e=>e.id===id);
    if (!entry) throw notFound();
    return decode(deviceId,entry);
  });
}
