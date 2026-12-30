import { createHash, randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, link, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validTeamFolder } from "./team-io.js";
import { isCredential } from "./terminal-response.js";
import type { SessionInfo } from "./login.js";

type Role = "reader" | "developer";
export type ProjectMinutes = number | "unlimited";
export type Limits = { minutes: ProjectMinutes; people: { id: string; role: Role; minutes?:ProjectMinutes }[] };
type AccountTerm={id:string;role:Role;minutes:ProjectMinutes;mode:"request"|"auto"};
export type AccountProject={id:string;name:string;enabled:boolean;receipt?:string;terms?:AccountTerm[];restricted?:string[]};
export type Team = { id: string; name: string; members:{id:string;name:string;role:Role}[];
  projects:AccountProject[] };
type FolderState={activeFolderIds:string[];revokedFolderIds:string[];linkedFolderIds:string[]};
export type Account = {email:string; teams:Team[]; folders?:FolderState};
export type Draft = {name:string; teamId?:string; limits?:Limits; privateRole?:Role; privateMinutes?:ProjectMinutes};
export type RecordEntry = Draft & { id:string; root:string; identity:string; created:number;
  replace?:{projectId:string;deviceId:string};
  /** Local rollback pointer only. Never include it in a project review URL or pairing. */
  privateSource?:string };
export type Step = {at:number; project:string; action:string; target:string; by:string; status:string};
export const digest = (value:string) => createHash("sha256").update(value).digest("hex");
export const uuid = (id:unknown):id is string => typeof id === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
const label=(s:unknown):s is string=>typeof s==="string" && s.length<=60 && !!s.trim() &&
  !/[@/\\\p{C}\p{Zl}\p{Zp}]/u.test(s.normalize("NFKC"));
// Keep display names intact. The account compares titles using the same key
// (gateway-worker/src/name-key.ts), so catch collisions before pairing.
export function projectNameKey(value:string){
  return value.normalize("NFKC")
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu,"")
    .replace(/\s+/gu," ").trim().toLowerCase()
    .replace(/ß/g,"ss").replace(/ς/g,"σ").normalize("NFC");
}
const fail=(msg:string):never=>{throw Error(msg)};
export const validProjectMinutes=(value:unknown):value is ProjectMinutes =>
  value==="unlimited" || (typeof value==="number" && Number.isSafeInteger(value) && value>=1 && value<=52_560_000);
function ids(items:unknown,max:number):items is {id:string}[]{
  return Array.isArray(items)&&items.length<=max&&items.every(i=>uuid(i?.id))&&new Set(items.map(i=>i.id)).size===items.length;
}

// Fetch only with the signed-in account. A device grant never authorises this request.
export async function accountProjects(gateway:string, session:SessionInfo, request=fetch, idsToCheck:string[]=[]):Promise<Account> {
  if(!session || session.expiresAt<=Date.now() || !isCredential(session.token))fail("LOGIN");
  const idsToSend=[...new Set(idsToCheck.filter(uuid))].slice(0,50);
  const response=await request(gateway+"/auth/projects",{method:"GET",redirect:"error",
    signal:AbortSignal.timeout(7000),headers:{authorization:"Bearer "+session.token,accept:"application/json","cache-control":"no-store",
      ...(idsToSend.length?{"x-0ps-folder-state":"1","x-0ps-folder-ids":idsToSend.join(",")}:{})}});
  if([401,403].includes(response.status))fail("LOGIN");
  if(!response.ok || !response.headers.get("content-type")?.startsWith("application/json"))fail("OFFLINE");
  const data=await response.json() as Account & Partial<FolderState>;
  if(data?.email!==session.email || !ids(data.teams,10))fail("LOGIN");
  // An absent ID is never evidence of deletion. Older gateways return only teams.
  const {activeFolderIds,revokedFolderIds,linkedFolderIds}=data;
  const valid=(list:unknown):list is string[]=>Array.isArray(list)&&list.length<=idsToSend.length&&
    list.every(id=>idsToSend.includes(id))&&new Set(list).size===list.length;
  const folders=idsToSend.length&&valid(activeFolderIds)&&valid(revokedFolderIds)&&valid(linkedFolderIds)&&
    // A revoked device can still be referenced by an offline team project.
    !revokedFolderIds.some(id=>activeFolderIds.includes(id))
    ?{activeFolderIds,revokedFolderIds,linkedFolderIds}:undefined;
  return {email:session.email,...(folders?{folders}:{}),teams:data.teams.map(t=>{
    if(!label(t.name)||!ids(t.members,24)||!ids(t.projects,10))fail("INVALID");
    return {id:t.id,name:t.name,members:t.members.map(m=>{
      if(!label(m.name)||!["reader","developer"].includes(m.role))fail("INVALID");
      return {id:m.id,name:m.name,role:m.role};
    }),projects:t.projects.map(p=>{
      if(!label(p.name)||typeof p.enabled!=="boolean")fail("INVALID");
      if(p.receipt!==undefined && (typeof p.receipt!=="string"||!/^[a-f0-9]{64}$/.test(p.receipt)))fail("INVALID");
      if(p.restricted!==undefined&&(!Array.isArray(p.restricted)||p.restricted.length>24||
         !p.restricted.every(id=>uuid(id)&&t.members.some(m=>m.id===id))))fail("INVALID");
      if(p.terms!==undefined&&(!ids(p.terms,24)||p.terms.some(term=>
         !t.members.some(m=>m.id===term.id)||p.restricted?.includes(term.id)||
         !["developer","reader"].includes(term.role)||!["request","auto"].includes(term.mode)||
         !validProjectMinutes(term.minutes))))fail("INVALID");
      return {id:p.id,name:p.name,enabled:p.enabled,...(p.receipt?{receipt:p.receipt}:{}),
        ...(p.restricted?{restricted:p.restricted}:{}),
        ...(p.terms?{terms:p.terms.map(({id,role,minutes,mode})=>({id,role,minutes,mode}))}:{})};
    })};
  })};
}

export function checkDraft(input:Draft, teams?:Team[]):Draft{
  if(!label(input?.name))fail("NAME");
  const name=input.name.trim();
  const {privateRole,privateMinutes}=input;
  if(input.teamId===undefined&&input.limits===undefined){
    if(privateRole!==undefined && privateRole!=="reader" && privateRole!=="developer")fail("INVALID");
    if(privateMinutes!==undefined && !validProjectMinutes(privateMinutes))fail("INVALID");
    // Absence preserves the original read-only record and its pairing.
    return {name,...(privateRole===undefined?{}:{privateRole}),...(privateMinutes===undefined?{}:{privateMinutes})};
  }
  if(privateRole!==undefined || privateMinutes!==undefined)fail("TEAM");
  const team=teams?.find(t=>t.id===input.teamId);
  if(!uuid(input.teamId)||(teams&&!team))fail("TEAM");
  const limits=input.limits;
  if(!limits||!validProjectMinutes(limits.minutes)||!ids(limits.people,24))fail("TEAM");
  const people=limits.people.map(p=>{
    const member=team?.members.find(m=>m.id===p.id);
    if(!["reader","developer"].includes(p.role)||(team&&(!member||
      (p.role==="developer"&&member.role!=="developer"))))fail("TEAM");
    if(p.minutes!==undefined && !validProjectMinutes(p.minutes))fail("TEAM");
    // A person's explicit choice replaces the default, including unlimited.
    return {id:p.id,role:p.role,...(p.minutes===undefined?{}:{minutes:p.minutes})};
  });
  return {name,teamId:input.teamId,limits:{minutes:limits.minutes,people}};
}

export async function directoryIdentity(root:string){
  if(typeof root!=="string"||root.length>1024||!await validTeamFolder(root))fail("FORBIDDEN");
  const stat=await lstat(root,{bigint:true});
  if(!stat.isDirectory()||stat.isSymbolicLink()||await realpath(root)!==root)fail("FORBIDDEN");
  return stat.dev+":"+stat.ino+":"+stat.birthtimeNs;
}
export async function verifyFolder(p:Pick<RecordEntry,"root"|"identity">){
  if(await directoryIdentity(p.root)!==p.identity)fail("CHANGED");
}

function replacement(entry:RecordEntry){
  if(entry.replace===undefined)return {};
  const {projectId,deviceId}=entry.replace??{};
  if(!entry.teamId||!uuid(projectId)||!uuid(deviceId)||entry.id===deviceId)fail("INVALID");
  return {replace:{projectId,deviceId}};
}

function localMapping(entry:RecordEntry){
  if(entry.privateSource===undefined)return replacement(entry);
  if(entry.replace!==undefined||!entry.teamId||!uuid(entry.privateSource)||entry.privateSource===entry.id)fail("INVALID");
  return {privateSource:entry.privateSource};
}

// Separate per account and gateway. Never add a folder to the existing agent profile.
// Each new mapping has its own path. An atomic link cannot overwrite another project.
export function projectFiles(dir:string){
  const path=(id:string)=>join(dir,(uuid(id)?id:fail("INVALID"))+".json");
  async function prepare(){
    await mkdir(dir,{mode:0o700,recursive:true});
    const stat=await lstat(dir);
    if(!stat.isDirectory()||stat.isSymbolicLink()||await realpath(dir)!==dir ||
      (process.platform!=="win32"&&(stat.mode&0o077 || stat.uid!==process.getuid?.())))fail("STORE");
  }
  return {
    async credentialIds(){
      await prepare();
      return new Set((await readdir(dir)).filter(f=>f.endsWith(".credential")).map(f=>f.slice(0,-11)).filter(uuid));
    },
    // Different terminals can open the same account. Reserve the folder mapping
    // for either a live connection or a short local change, never for browser input.
    // Publish before checking for peers. Each process removes only its own marker.
    async claim(id:string){
      await prepare();
      const prefix=(id==="new-folder"?join(dir,id):path(id))+".use.";
      const marker=prefix+process.pid+"."+randomUUID();
      await writeFile(marker,"",{flag:"wx",mode:0o600});
      const release=()=>{try{unlinkSync(marker)}catch{/* own marker only */}};
      try{
        for(const name of await readdir(dir)){
          const other=join(dir,name);
          if(other===marker||!other.startsWith(prefix))continue;
          const [pid,key]=other.slice(prefix.length).split(".");
          if(!uuid(key)||!/^\d{1,10}$/.test(pid)||Number(pid)<1)continue;
          try{process.kill(Number(pid),0)}
          catch(err){if(err.code==="ESRCH")continue}
          fail("BUSY");
        }
        return release;
      }catch(error){release();throw error}
    },
    async list(){
      await prepare();
      const entries:RecordEntry[]=[];
      for(const file of await readdir(dir)){
        const id=file.slice(0,-5);
        if(!file.endsWith(".json")||!uuid(id))continue;
        const st=await lstat(path(id));
        if(!st.isFile()||st.size>16384)fail("STORE");
        const entry=JSON.parse(await readFile(path(id),"utf8"));
        if(entry.id!==id||typeof entry.root!=="string"||typeof entry.identity!=="string"||
           !Number.isSafeInteger(entry.created))fail("STORE");
        entries.push({...checkDraft(entry),id,root:entry.root,identity:entry.identity,created:entry.created,...localMapping(entry)});
      }
      return entries.sort((a,b)=>b.created-a.created);
    },
    async add(entry:RecordEntry){
      const draft=checkDraft(entry);
      const {id,root,identity,created}=entry;
      if(typeof root!=="string"||typeof identity!=="string"||!Number.isSafeInteger(created))fail("STORE");
      await prepare();
      const target=path(id),tmp=target+"."+randomUUID()+".tmp";
      try{
        await writeFile(tmp,JSON.stringify({...draft,id,root,identity,created,...localMapping(entry)}),{flag:"wx",mode:0o600});
        await link(tmp,target);
      }finally{await rm(tmp,{force:true}).catch(()=>{})}
    },
    async remove(id:string){await prepare();path(id);await rm(join(dir,id+".credential"),{force:true});await rm(path(id))}
  };
}

export function setupReceipt(p:RecordEntry){
  const {teamId,limits}=checkDraft(p);
  if(!teamId||!uuid(p.id))fail("INVALID");
  const people=limits.people.map(m=>[m.id,m.role,...(m.minutes===undefined?[]:[m.minutes])]);
  return digest(JSON.stringify([teamId,p.id,p.root,limits.minutes,people]));
}

// Removing a member also removes that UUID from the account's limits. Only
// match the exact receipt or that same receipt without departed members.
// A name, folder name or a re-invited person's email is never an identifier.
export function linkedProject(p:RecordEntry,team:Team|undefined){
  if(!team||!p.teamId||p.teamId!==team.id)return;
  const people=p.limits.people.filter(row=>team.members.some(m=>m.id===row.id));
  const receipts=[setupReceipt(p)];
  if(people.length!==p.limits.people.length)
    receipts.push(setupReceipt({...p,limits:{...p.limits,people}}));
  const matched=team.projects.filter(row=>receipts.includes(row.receipt));
  if(matched.length===1&&(!p.replace||matched[0].id===p.replace.projectId))return matched[0];
}

export function projectReviewUrl(gateway:string, project:RecordEntry, deviceId:string) {
  const {name,teamId,limits}=checkDraft(project);
  if(!teamId||!uuid(deviceId)||deviceId!==project.id)fail("INVALID");
  const url=new URL("/teams",gateway);
  url.search=new URLSearchParams({team:teamId,view:"add",device:deviceId,einrichtung:"1"}).toString();
  const draft={name,teamId,deviceId,limits,rootHash:digest(project.root),...replacement(project)};
  url.hash="projekt="+Buffer.from(JSON.stringify(draft)).toString("base64url");
  return url.href;
}
