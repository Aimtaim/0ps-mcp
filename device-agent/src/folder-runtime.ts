import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { replaceBytes, withChangeLock } from "./change-lock.js";
import { parseLatestVersion } from "./check.js";
import type { FolderProfile } from "./folder-view.js";
import { AGENT_VERSION, normalizePermissionRules } from "./permissions.js";
import { directoryIdentity } from "./project-records.js";
import { teamHello } from "./team-setup.js";

export type RuntimeProfile = FolderProfile & { deviceId: string; gateway?: string };
export type FolderRuntime = { version: string; folderSession: string; interactive: boolean; matches: boolean; ownerTeamUpdate?: true };

const sessionId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digest = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// Bind the announcement to this profile, separately fingerprint the settings
// that affect access. No path, credential or account data leaves this function.
function identity(configPath: string, cfg: RuntimeProfile) {
  if (!cfg.deviceId || !cfg.token) throw Error();
  const path = resolve(configPath);
  const profile = digest([path, cfg.deviceId]);
  const access = digest([profile, cfg.token, cfg.gateway, cfg.allowedDirs, cfg.teamFolder,
    cfg.teamEpoch, cfg.scopes && [...cfg.scopes].sort(), cfg.permissionMode ?? "ask",
    normalizePermissionRules(cfg.permissionRules)]);
  return { profile, access, lock: join(dirname(path), "agent.lock"),
    sidecar: join(dirname(path), ".0ps-folder-runtime-" + profile + ".json") };
}

// Neither a pipe nor a symlink should cause a diagnostic to hang or read
// unrelated files. Compare the opened handle to the original directory entry.
async function smallFile(path: string, privateFile: boolean, limit = 1024) {
  const entry = await lstat(path, { bigint: true });
  if (!entry.isFile() || entry.nlink !== 1n || entry.size > BigInt(limit)) throw Error();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino || info.nlink !== 1n ||
        (process.platform !== "win32" && (Number(info.uid) !== process.geteuid?.() ||
          (info.mode & (privateFile ? 0o077n : 0o022n)) !== 0n))) throw Error();
    const data = Buffer.alloc(Number(entry.size) + 1);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    if (BigInt(bytesRead) !== entry.size || entry.size !== info.size) throw Error();
    return { text: data.toString("utf8", 0, bytesRead), stamp: [info.dev, info.ino, info.mtimeNs].join("/") };
  } finally { await file.close(); }
}

// Bind the owner's update to the locally approved directory, including a
// replacement at the same path. Re-check the saved access settings whenever
// consent or a download could have outlived that approval.
export async function bindOwnerTeamUpdate(path: string, cfg: RuntimeProfile,
  team: Awaited<ReturnType<typeof teamHello>>) {
  if (!team || !cfg.teamFolder || cfg.teamEpoch !== team.teamEpoch) return;
  const { deviceId, token, teamFolder } = cfg;
  const folder = await directoryIdentity(teamFolder).catch(() => undefined);
  if (!folder) return;
  const valid = async () => {
    try {
      if (cfg.deviceId !== deviceId || cfg.token !== token || cfg.teamFolder !== teamFolder ||
          cfg.teamEpoch !== team.teamEpoch || await directoryIdentity(teamFolder) !== folder) return false;
      const saved = JSON.parse((await smallFile(path, true, 1024 * 1024)).text);
      return identity(path, saved).access === identity(path, cfg).access &&
        (await teamHello(saved))?.teamRootHash === team.teamRootHash;
    } catch { return false; }
  };
  return await valid() ? valid : undefined;
}

async function lockStamp(path: string, pid: number) {
  const lock = await smallFile(path, false);
  if (lock.text.trim() !== String(pid)) throw Error();
  return lock.stamp;
}

async function readRecord(id: ReturnType<typeof identity>) {
  const file = await smallFile(id.sidecar, true);
  const data = JSON.parse(file.text);
  if (data?.kind !== "0ps.folder-runtime.v1" || data.profile !== id.profile ||
      typeof data.folderSession !== "string" || !sessionId.test(data.folderSession) ||
      typeof data.interactive !== "boolean" || !Number.isSafeInteger(data.pid) || data.pid < 1 ||
      typeof data.lock !== "string" || typeof data.access !== "string" || !/^[a-f0-9]{64}$/.test(data.access) ||
      !parseLatestVersion(data)) throw Error();
  return { data, stamp: file.stamp };
}

// Welcome and subsequent mode changes may arrive in the same turn. Capture
// their inputs immediately, then publish them in order without delaying tools.
let pending = Promise.resolve();
export async function recordFolderRuntime(configPath: string, profile: RuntimeProfile,
  folderSession: string, interactive: boolean, ownerTeamUpdate = false): Promise<void> {
  try {
    if (!sessionId.test(folderSession) || typeof interactive !== "boolean") return;
    const id = identity(configPath, profile);
    pending = pending.then(async () => {
      const pid = process.pid;
      const lock = await lockStamp(id.lock, pid);
      const previous = await readRecord(id).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      const data = { kind: "0ps.folder-runtime.v1", profile: id.profile, access: id.access,
        pid, lock, version: AGENT_VERSION, folderSession, interactive,
        ...(ownerTeamUpdate ? {ownerTeamUpdate:true} : {}) };
      await replaceBytes(id.sidecar, Buffer.from(JSON.stringify(data)), 0o600, !previous, async () => {
        if (await lockStamp(id.lock, pid) !== lock ||
            (previous && (await readRecord(id)).stamp !== previous.stamp)) throw Error();
      });
    }).catch(() => undefined);
    await pending;
  } catch { /* Diagnostic data must never affect the running agent. */ }
}

// This is evidence of the local process only. A live check additionally
// requires the gateway to report the same per-connection folderSession.
export async function folderRuntime(configPath: string, profile: RuntimeProfile,
  pid: number | null): Promise<FolderRuntime | undefined> {
  if (!pid || !Number.isSafeInteger(pid) || pid < 1) return;
  try {
    const id = identity(configPath, profile);
    const { data } = await readRecord(id);
    if (data.pid !== pid || data.lock !== await lockStamp(id.lock, pid)) return;
    return { version: data.version, folderSession: data.folderSession,
      interactive: data.interactive, matches: data.access === id.access,
      ...(data.ownerTeamUpdate === true ? {ownerTeamUpdate:true as const} : {}) };
  } catch { return; }
}

// "enabled" is the legacy permission for an owner's individual requests.
// Background checks always require separate consent on this exact pairing.
export async function ownerUpdatePreference(configPath:string,cfg:RuntimeProfile,
    teamCheck?:()=>Promise<boolean>, resetAfterModeChange?:()=>boolean) {
  const key=identity(configPath,cfg);
  const file=join(dirname(resolve(configPath)),".0ps-update-"+key.profile+".json");
  const scope=digest(["0ps.owner-updates.v1",key.access,
    cfg.teamFolder ? await directoryIdentity(cfg.teamFolder) : null]);
  const valid=async()=>{
    try {
      if(!!teamCheck!==!!(cfg.teamFolder||cfg.teamEpoch) || (teamCheck && !await teamCheck()))return false;
      const disk=JSON.parse((await smallFile(configPath,true,1024*1024)).text);
      return identity(configPath,disk).access===key.access && identity(configPath,cfg).access===key.access;
    }catch{return false;}
  };
  if(!await valid())return;
  const read=async()=>{
    try{
      const {text,stamp}=await smallFile(file,true);
      const saved=JSON.parse(text);
      if(saved?.kind!=="0ps.owner-updates.v1" || typeof saved.enabled!=="boolean" ||
          (saved.web!==undefined && (saved.web!==true || saved.enabled)) ||
          (saved.automatic!==undefined && (saved.automatic!==true || !(saved.enabled || saved.web))) ||
          typeof saved.scope!=="string" || !/^[a-f0-9]{64}$/.test(saved.scope))throw Error();
      const matches=saved.scope===scope;
      return {stamp,enabled:matches && saved.enabled===true,web:matches && saved.web===true,
        automatic:matches && saved.automatic===true, stored:saved.enabled===true || saved.web===true};
    }catch(e){
      if(e.code==="ENOENT")return {stamp:"",enabled:false,web:true,automatic:false,stored:false};
      throw e;
    }
  };
  const mode=async()=>{
    try{
      if(!await valid())return "ask";
      const saved=await read();
      return saved.web ? "web" : saved.enabled ? "auto" : "ask";
    }catch{return "ask";}
  };
  const enabled=async()=>await mode()==="auto";
  const automatic=async()=>{
    try{return await valid() && (await read()).automatic;}
    catch{return false;}
  };
  const save=async(before:Awaited<ReturnType<typeof read>>,active:()=>boolean,
      next:{enabled:boolean;web:boolean;automatic:boolean})=>{
    const record={kind:"0ps.owner-updates.v1",scope,enabled:next.enabled,
      ...(next.web ? {web:true} : {}),...(next.automatic ? {automatic:true} : {})};
    await withChangeLock(async()=>{
      await replaceBytes(file,Buffer.from(JSON.stringify(record)),0o600,!before.stamp,async()=>{
        if((await read()).stamp!==before.stamp || !await valid() || !active())throw Error();
      });
      const after=await read();
      if(!after.stamp || after.enabled!==next.enabled || after.web!==next.web ||
          after.automatic!==next.automatic || !await valid() || !active())throw Error();
    });
  };
  const setAutomatic=async(next:boolean,active:()=>boolean)=>{
    try{
      if(!active() || !await valid())return {ok:false as const,code:"startup_conflict"};
      const before=await read();
      if(!active())return {ok:false as const,code:"startup_conflict"};
      // The owner can opt in through the verified account only if the local
      // profile allows it. An explicit device prompt can never be overridden.
      if(next && !before.web && !before.enabled)return {ok:false as const,code:"startup_conflict"};
      if(before.automatic!==next || (!next && before.stored && !before.web && !before.enabled)){
        await save(before,active,{enabled:before.enabled,web:before.web,automatic:next});
      }
      return {ok:true as const,enabled:next};
    }catch{return {ok:false as const,code:"startup_conflict"};}
  };
  const set=async(next:boolean,active:()=>boolean,approve:()=>Promise<boolean|null>)=>{
    try{
      if(!active() || !await valid())return {ok:false as const,code:"startup_conflict"};
      const before=await read();
      if(!active())return {ok:false as const,code:"startup_conflict"};
      // An inactive consent for a different scope must also be revoked:
      // switching back to the old access settings must not restore it.
      // An explicit "ask" must also be saved on a previously unset profile.
      if(next ? before.enabled : before.stamp && !before.stored)return {ok:true as const,enabled:next};
      // Requiring a prompt again may be requested remotely. Removing it
      // always requires a fresh decision at this physical computer.
      if(next){
        const answer=await approve();
        if(answer!==true)return {ok:false as const,code:answer===null?"startup_interactive":"startup_declined"};
      }
      await save(before,active,{enabled:next,web:false,automatic:next && before.automatic});
      return {ok:true as const,enabled:next};
    }catch{return {ok:false as const,code:"startup_conflict"};}
  };
  if(resetAfterModeChange && !(await set(false,resetAfterModeChange,async()=>false)).ok)return;
  return {mode,enabled,set,automatic,setAutomatic};
}
