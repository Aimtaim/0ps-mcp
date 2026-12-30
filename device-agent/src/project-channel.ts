import { randomUUID } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { AGENT_VERSION, DEFAULT_PERMISSION_RULES } from "./permissions.js";
import { pairWithSession, type SessionInfo } from "./login.js";
import { isCredential } from "./terminal-response.js";
import { wsConnect } from "./ws.js";
import { runTeamFile } from "./team-io.js";
import { checkDraft, digest, setupReceipt, uuid, verifyFolder, type RecordEntry } from "./project-records.js";

export type LogStep = (action:string,target:string,status:string,by?:string)=>void;
export type AskProject = (question:string,deadline:number)=>Promise<boolean>;
const reads=["list_directory","get_file_info","read_file"];
const actions:Record<string,string>={list_directory:"Ordner auflisten",get_file_info:"Datei prüfen",
  read_file:"Datei lesen",write_file:"Datei schreiben",edit_file:"Datei ändern",create_directory:"Ordner erstellen"};
type Grant = { id:string; token:string; binding:string };
const deny=():never=>{throw Error("FORBIDDEN")};
const writing=(item:RecordEntry)=>item.teamId
  ? item.limits?.people.some(p=>p.role==="developer")===true
  : item.privateRole==="developer";
const deviceMode=(item:RecordEntry)=>writing(item)?"ask":"read-only";

// A timed private session must have a valid absolute deadline. No individual
// request or confirmation may restart its clock. Team leases are per request.
function inWindow(item:RecordEntry,expiresAt?:number){
  if(item.teamId)return true;
  const duration=item.privateMinutes,now=Date.now();
  if(expiresAt===undefined)return typeof duration!=="number";
  return Number.isSafeInteger(expiresAt)&&expiresAt>now&&
    (typeof duration!=="number"||expiresAt-now<=duration*60_000);
}

// Project connections have their own pairing. A saved mapping cannot replace the
// personal device, widen its directory list or inherit its shell permissions.
function folderLabels(item:RecordEntry,parentDeviceId?:string){
  return {
    ...(item.teamId ? {folderKind:"team" as const,folderTeamId:item.teamId} : {folderKind:"private" as const}),
    ...(uuid(parentDeviceId)&&parentDeviceId!==item.id?{parentDeviceId}:{})
  };
}
async function pairing(dir:string,item:RecordEntry,gateway:string,session:SessionInfo,parentDeviceId?:string) {
  const file=join(dir,item.id+".credential");
  // Preserve the six original fields for existing read-only and team pairings.
  const rights=item.privateRole===undefined&&item.privateMinutes===undefined
    ? [] : [item.privateRole??"reader",item.privateMinutes??"unlimited"];
  const binding=digest(JSON.stringify([gateway,session.email,item.root,item.identity,item.teamId,item.limits,...rights]));
  const st=await lstat(file).catch(e=>{if(e.code!=="ENOENT")throw e;return null});
  if(st){
    if(!st.isFile()||st.size>4096||(process.platform!=="win32"&&(st.mode&0o077)))deny();
    const existing=JSON.parse(await readFile(file,"utf8")) as Grant;
    if(existing.binding!==binding||existing.id!==item.id||!isCredential(existing.token))deny();
    return existing;
  }
  const scopes=writing(item)?["read","write"]:["read"];
  const permissionMode=deviceMode(item);
  const reply=await pairWithSession(fetch,gateway,session.token,{deviceId:item.id,...folderLabels(item,parentDeviceId),
    name:(item.teamId?"Projekt · ":"Ordner · ")+item.name,os:process.platform,allowedDirs:[item.root],permissionMode,scopes});
  if(reply.deviceId!==item.id||reply.ownerId!==session.email||reply.allowedDirs?.length!==1||
    reply.allowedDirs[0]!==item.root||reply.permissionMode!==permissionMode||
    reply.scopes?.length!==scopes.length||!scopes.every(s=>reply.scopes.includes(s)))deny();
  const grant:Grant={id:item.id,token:reply.deviceToken,binding};
  await writeFile(file,JSON.stringify(grant),{mode:0o600,flag:"wx"});
  return grant;
}

export interface ProjectIO {
  item:RecordEntry; email:string; epoch:string; expiresAt?:number;
  active:()=>boolean; confirm:AskProject; log:LogStep;
  verifyWrite:(memberId:string,accessId:string,deadline:number)=>Promise<boolean>;
}

// Both scopes use the narrow, relative-path-only file handler. No runTool,
// general device RPCs, command execution, caller-chosen roots or implicit grants.
export async function projectCall(ctx:ProjectIO,tool:string,args:Record<string,any>){
  const {item,epoch,expiresAt,log}=ctx;
  const active=()=>ctx.active()&&inWindow(item,expiresAt);
  const team=!!item.teamId;
  const op=team?args?.op:tool;
  const title=typeof op==="string"&&Object.hasOwn(actions,op)?actions[op]:"Anfrage";
  let target=item.name,by="MCP";
  try{
    checkDraft(item);
    if(!active()||!args||typeof op!=="string"||!Object.hasOwn(actions,op))deny();
    let envelope:Record<string,unknown>;
    if(team){
      const person=item.limits.people.find(p=>p.id===args.memberId);
      if(tool!=="team_file"||args.teamEpoch!==epoch||args.teamId!==item.teamId||args.root!==item.root||
        !person||(!reads.includes(op)&&(person.role!=="developer"||!uuid(args.accessId))))deny();
      by="Team · "+person.id.slice(0,8);
      envelope=args;
    }else{
      const write=!reads.includes(tool);
      if(!Array.isArray(args.grantScopes)||!args.grantScopes.includes("read")||
        !Array.isArray(args.allowedDirs)||!args.allowedDirs.includes(item.root))deny();
      if(write && (!writing(item)||args.permissionMode!=="ask"||args.allowedDirs.length!==1||
        args.grantScopes.length!==2||!args.grantScopes.includes("write")))deny();
      let path=args.path;
      if(typeof path!=="string")deny();
      if(isAbsolute(path))path=relative(item.root,path).split(sep).join("/")||".";
      const {offset,limit,encoding,content,overwrite,append,expectedSha256,oldText,newText,replaceAll}=args;
      const input=write ? {path,content,encoding,overwrite,append,expectedSha256,oldText,newText,replaceAll}
        : {path,offset,limit,encoding};
      envelope={actor:ctx.email,root:item.root,role:write?"developer":"reader",op,input,
        expiresAt:Math.min(Date.now()+30_000,expiresAt??Infinity)};
    }
    const path=(envelope.input as {path?:string})?.path;
    if(typeof path==="string"&&path.length<281&&!/[\p{C}]/u.test(path)&&
      (path==="."||!path.split("/").some(p=>!p||p.startsWith(".")||/[\\:]/.test(p))))target=path;
    await verifyFolder(item);
    const result=await runTeamFile(envelope,{allowedDirs:[item.root],teamFolder:item.root,
      scopes:writing(item)?["read","write"]:["read"],mode:()=>deviceMode(item),rules:DEFAULT_PERMISSION_RULES,
      connected:active,confirm:async(_,detail,reason)=>{
        log(title,target,"Bestätigung nötig",by);
        const subject=team?reason:"Meine Geräte · Ordner · "+item.name;
        const deadline=Number(envelope.expiresAt);
        const accepted=await ctx.confirm(subject+" · "+title+" · "+detail.path+" · Erlauben? [j/N] ",deadline);
        if(!accepted||!active()||Date.now()>=deadline)return false;
        if(team&&!reads.includes(op)&&!await ctx.verifyWrite(args.memberId,args.accessId,deadline))return false;
        await verifyFolder(item);
        return active()&&Date.now()<deadline;
      }});
    log(title,target,"Erledigt",by);
    return result;
  }catch(error){
    log(title,target,"Abgelehnt",by);
    throw error;
  }
}

export async function projectChannel(dir:string,item:RecordEntry,gateway:string,session:SessionInfo,
  confirm:AskProject,log:LogStep,ended:()=>void,signal:AbortSignal,expiresAt?:number,parentDeviceId?:string){
  checkDraft(item);
  const valid=()=>!signal.aborted&&inWindow(item,expiresAt);
  if(!uuid(item.id)||!valid())deny();
  await verifyFolder(item);
  if(!valid())deny();
  const grant=await pairing(dir,item,gateway,session,parentDeviceId);
  await verifyFolder(item);
  if(!valid())deny();
  const epoch=randomUUID(),mode=deviceMode(item);
  let ready=false,closed=false,busy=false,heartbeat:ReturnType<typeof setInterval>;
  let accept:()=>void,reject:()=>void;
  const welcome=new Promise<void>((yes,no)=>{accept=yes;reject=()=>no(Error("OFFLINE"))});
  // A failed upgrade can call onClose before wsConnect returns.
  welcome.catch(()=>{});
  const stop=()=>{
    if(closed)return;
    closed=true;
    clearInterval(heartbeat);
    if(ready)ended();else reject();
  };
  const active=()=>ready&&!closed&&valid();
  // No paths, file contents or account names leave the device for this check.
  // Reject expired sessions, unavailable gateways and old account-list replies.
  const verifyWrite:ProjectIO["verifyWrite"]=async(memberId,accessId,deadline)=>{
    const remaining=Math.min(5000,deadline-Date.now(),session.expiresAt-Date.now());
    const ids=[item.teamId,memberId,item.id,epoch,accessId];
    if(!active()||!Number.isSafeInteger(remaining)||remaining<=0||!ids.every(uuid)||!isCredential(session.token))return false;
    const reply=await fetch(gateway+"/auth/projects",{method:"GET",redirect:"error",
      signal:AbortSignal.any([signal,AbortSignal.timeout(remaining)]),
      headers:{"cache-control":"no-store",authorization:"Bearer "+session.token,"x-0ps-project-write":ids.join(":")}}).catch(()=>null);
    await reply?.body?.cancel().catch(()=>{});
    return reply?.status===204&&reply.headers.get("x-0ps-project-write")===accessId&&
      Date.now()<session.expiresAt&&active();
  };
  const ctx={item,epoch,email:session.email,active,confirm,log,expiresAt,verifyWrite};
  let ws:Awaited<ReturnType<typeof wsConnect>>;
  ws=await wsConnect(gateway.replace(/^http/,"ws")+"/agent?deviceId="+item.id,raw=>{
    if(!ws){stop();return}
    let msg;
    try{msg=JSON.parse(raw)}catch{ws.close();stop();return}
    if(closed||!msg)return;
    if(!valid()){ws.close();stop();return}
    if(msg.type==="error"||msg.type==="set-mode"){ws.close();stop();return}
    if(!ready){
      if(msg.type!=="welcome"||msg.deviceId!==item.id||msg.permissionMode!==mode){ws.close();stop();return}
      ready=true;accept();return;
    }
    if(msg.type!=="tool"||typeof msg.requestId!=="string")return;
    const reply={type:"result",requestId:msg.requestId};
    const fail=(error?:unknown)=>{
      if(!active())return;
      // Expose only fixed, actionable chat outcomes, never native error
      // messages, paths or approval failures. Other RPCs stay opaque.
      const chat=item.teamId&&msg.tool==="team_file"&&msg.args?.op==="write_file"&&
        (msg.args.chatImport===true||msg.args.chatSave===true);
      const reason=chat&&error instanceof Error&&"code" in error?error.code:undefined;
      const code=reason==="ALREADY_EXISTS"||reason==="TOO_LARGE"||
        (reason==="BAD_ARGS"&&msg.args.chatImport===true)?reason:"FORBIDDEN";
      ws.send({...reply,error:{code,message:"Project request unavailable"}});
    };
    if(busy){fail();return}
    busy=true;
    void projectCall(ctx,msg.tool,msg.args).then(result=>{
      if(active())ws.send({...reply,result});
    },fail).finally(()=>{busy=false});
  },stop,{signal,maxFrameBytes:2_000_000});
  try{
    if(closed||!valid())throw Error("OFFLINE");
    ws.send({type:"hello",deviceId:item.id,...folderLabels(item,parentDeviceId),token:grant.token,agentVersion:AGENT_VERSION,permissionMode:mode,
      ...(item.teamId?{teamRootHash:digest(item.root),teamEpoch:epoch,localProjectReceipt:setupReceipt(item)}:{privateProjectRootHash:digest(item.root)})});
    const timeout=setTimeout(reject,15_000);
    try{await welcome}finally{clearTimeout(timeout)}
    if(!active())throw Error("OFFLINE");
    heartbeat=setInterval(()=>ws.send({type:"ping"}),25_000);
    return ()=>{stop();ws.close()};
  }catch(error){stop();ws.close();throw error}
}
