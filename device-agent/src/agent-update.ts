import type {UpdateActivity} from "./live-log.js";
import {isManagedEntry,prepareManagedUpdates,updateDirectory} from "./managed-updates.js";
import {mkdtemp,rm} from "node:fs/promises";
import {dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {DEFAULT_GATEWAY} from "./cli.js";
import {stageStartupAgent} from "./startup-handler.js";
import {downloadRelease,upgradeable,writeModules} from "./update-release.js";

export type UpdateSite={entry:string;config:string;gateway:string};
export function updateSite(site:UpdateSite) {
  if(site.gateway!==DEFAULT_GATEWAY)return;
  const file=resolve(site.entry);
  if(isManagedEntry(site.config,file))return "managed";
  if(/[\\/]_npx[\\/][a-zA-Z0-9_-]+[\\/]node_modules[\\/]@0ps[\\/]mcp[\\/]dist[\\/]agent\.js$/.test(file))return "npx";
}

export type Resume=(gateway:string,config:unknown,configPath:string,entry:string,lang:string,
  teamApproval?:()=>Promise<boolean>,liveMode?:import("./live-log.js").LiveMode)=>Promise<void>;
export type Candidate={supportsOwnerTeamUpdate?:boolean;activate:()=>Resume;dispose:()=>Promise<void>};

export async function prepareUpdate(site:UpdateSite,version:string,signal:AbortSignal):Promise<Candidate>{
  const kind=updateSite(site);
  if(!kind)throw Error("unsupported");
  const files=await downloadRelease(version,signal);
  signal.throwIfAborted();
  return prepareModules(site,version,files,signal);
}

// Runtime files use a new directory so Node never mixes module caches across
// releases. Existing local launch paths are updated together. The npx
// cache remains untouched, including after the in-process handoff.
// No service units, permissions or account settings change.
export async function prepareModules(site:UpdateSite,version:string,files:Map<string,Buffer>,signal:AbortSignal):Promise<Candidate>{
  const kind=updateSite(site);
  if(!kind)throw Error("unsupported");
  const parent=dirname(resolve(site.config));
  const parentId=updateDirectory(parent);
  const tmp=await mkdtemp(join(parent,".0ps-update-"));
  const tempId=updateDirectory(tmp);
  const dispose=async()=>{
    try{
      if(updateDirectory(parent)===parentId && updateDirectory(tmp)===tempId)
        await rm(tmp,{force:true,recursive:true});
    }catch{ /* Never clean up through a changed directory. */ }
  };
  const source=join(tmp,"dist"), session=join(tmp,"session","agent.js");
  try{
    await writeModules(source,files);
    await stageStartupAgent(join(source,"agent.js"),session);
    const installations=await prepareManagedUpdates(site.config,join(source,"agent.js"),version,tmp,
      kind==="managed" ? site.entry : undefined);
    signal.throwIfAborted();
    // An older release without the handoff contract must never run its CLI
    // when imported. Only a package with the contract is eligible.
    if(!files.get("agent.js")?.includes("resumeUpdatedAgent") ||
       !files.get("agent.js")?.includes("?0ps-update"))throw Error("manual upgrade required");
    const next=await import(pathToFileURL(session).href+"?0ps-update");
    if(next.updateVersion!==version || typeof next.resumeUpdatedAgent!=="function")throw Error("version");
    return {dispose,supportsOwnerTeamUpdate:next.supportsOwnerTeamUpdate===true,activate:()=>{
      signal.throwIfAborted();
      installations.activate();
      return next.resumeUpdatedAgent as Resume;
    }};
  }catch(err){await dispose();throw err;}
}

type Options={
  progress?:(state:UpdateActivity)=>void;
  current:string; site:UpdateSite; active:()=>boolean; busy:()=>boolean;
  teamApproval?:()=>Promise<boolean>;
  withoutPrompt?:()=>Promise<boolean>;
  ownerWebUpdate?:()=>Promise<boolean>;
  automatic?:()=>Promise<boolean>;
  approve:(version:string,deadline:number)=>Promise<boolean|null>;
  prepare?:typeof prepareUpdate;
  ready:(candidate:Candidate,resume:Resume)=>void;
};
const fail=(code:string)=>({ok:false as const,code});

// Reuse the existing heartbeat as a clock. Only an opted-in, idle agent
// sends a separate check. A reconnect cancels pending replies, not backoff.
export function automaticUpdateSchedule(now=Date.now){
  const minute=60_000, hour=60*minute;
  let idleAfter=now()+minute, due=0, replyUntil=0;
  function activity(){
    const time=now();
    idleAfter=time+minute;
    if(time<replyUntil)due=idleAfter;
    replyUntil=0;
  }
  const ready=()=>now()>=Math.max(idleAfter,due);
  function request(){
    if(!ready())return false;
    const time=now();
    replyUntil=time+30_000;
    due=time+hour; // No response, unsupported gateway or failed download.
    return true;
  }
  function accept(msg:Record<string,unknown>){
    const time=now();
    if(!replyUntil || time>=replyUntil || msg.type!=="update-target" ||
      typeof msg.version!=="string" || Object.keys(msg).length!==2)return false;
    replyUntil=0;
    return true;
  }
  function complete(busy=false){
    due=now()+(busy ? minute : 6*hour+Math.floor(Math.random()*15*minute));
  }
  return {activity,ready,request,accept,complete};
}
export function updateGate(options:Options){
  let updating=false,lastPrompt=0;
  const progress=(state:UpdateActivity)=>{
    try { options.progress?.(state); } catch { /* display is independent of consent */ }
  };
  const seen=new Set<string>();
  const supported=!!updateSite(options.site);
  async function handle(msg:Record<string,unknown>){
    const version=msg.version,id=msg.requestId;
    const web=Object.hasOwn(msg,"ownerVerified");
    if(!supported || !options.active() || msg.type!=="update" || typeof id!=="string" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) || seen.has(id) ||
      (web && (msg.ownerVerified!==true || !options.ownerWebUpdate)) ||
      !upgradeable(options.current,version) || Object.keys(msg).some(k=>!["type","requestId","version","ownerVerified"].includes(k)))
      return fail("update_unsupported");
    if(updating)return fail("BUSY");
    if(options.busy()){progress("waiting");return fail("BUSY");}
    if(lastPrompt && Date.now()-lastPrompt<5000)return fail("BUSY");
    if(seen.size>=64)seen.delete(seen.values().next().value);
    seen.add(id);
    return install(version,web ? options.ownerWebUpdate : options.withoutPrompt,web);
  }
  async function automatic(version:unknown){
    if(!supported || !options.active() || !options.automatic || !upgradeable(options.current,version))
      return fail("update_unsupported");
    if(updating)return fail("BUSY");
    if(options.busy()){progress("waiting");return fail("BUSY");}
    if(lastPrompt && Date.now()-lastPrompt<5000)return fail("BUSY");
    return install(version,options.automatic,true);
  }
  async function install(version:string,allowed:(()=>Promise<boolean>)|undefined,required:boolean){
    lastPrompt=Date.now();
    updating=true;
    let candidate:Candidate|undefined;
    let accepted=false;
    progress("available");
    const reject=(code:string)=>{
      progress(code==="BUSY"?"waiting":code==="update_declined"?"declined":"failed");
      return fail(code);
    };
    const deadline=Date.now()+45000, expires=deadline+30000;
    try {
      if(options.teamApproval && (!await options.teamApproval() || !options.active() || Date.now()>=deadline))
        return reject("update_unavailable");
      if(options.busy())return reject("BUSY");
      // Web verification and background consent are independent. Neither
      // can fall back to the other's permission or to a local prompt.
      const unattended=await allowed?.()===true;
      if(required && !unattended)return reject("update_unavailable");
      if(!unattended)progress("approval");
      const ok=unattended || await options.approve(version,deadline);
      if(ok===null)return reject("update_unavailable");
      if(!ok || (options.teamApproval && !await options.teamApproval()) ||
          Date.now()>=deadline || !options.active())return reject("update_declined");
      if(options.busy())return reject("BUSY");
      progress("installing");
      candidate=await (options.prepare??prepareUpdate)(options.site,version,AbortSignal.timeout(28000));
      if((options.teamApproval && !await options.teamApproval()) ||
          Date.now()>=expires || !options.active())return reject("update_declined");
      if(options.busy())return reject("BUSY");
      if(unattended && (await allowed?.()!==true || !options.active() ||
          Date.now()>=expires || options.busy()))return reject("update_declined");
      if(options.teamApproval && candidate.supportsOwnerTeamUpdate!==true)return reject("update_unsupported");
      const resume=candidate.activate();
      options.ready(candidate,resume);
      accepted=true;
      return {ok:true as const};
    } catch{return reject("update_failed");}
    finally{
      if(!accepted){
        await candidate?.dispose();
        updating=false;
      }
    }
  }
  return {handle,automatic,supported,updating:()=>updating};
}
