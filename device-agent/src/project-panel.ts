import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { hostname } from "node:os";
import { chooseProjectDirectory } from "./project-picker.js";
import { accountProjects, checkDraft, digest, directoryIdentity, linkedProject, projectFiles, projectReviewUrl, setupReceipt,
  projectNameKey, verifyFolder, type Account, type RecordEntry, type Step } from "./project-records.js";
import { projectChannel, type AskProject, type LogStep } from "./project-channel.js";
import type { SessionInfo } from "./login.js";

// Only the local preview harness can supply this in-memory account. No
// configuration, credentials, real directories or device channels are used.
type Preview = {
  origin:string;
  initial:RecordEntry[];
  account:()=>Promise<Account>;
  attach:(record:RecordEntry)=>Promise<()=>void>;
};
type Options = { demo:true; preview?:Preview } | {
  demo:false; session?:SessionInfo; configPath:string; gateway:string;
  confirm:AskProject; preferredTeamId?:string; parentDeviceId?:string;
};
const reject=(code:string):never=>{throw new Error(code)};
const timeLabel=(minutes?:number|"unlimited")=>typeof minutes==="number"
  ?minutes+(minutes===1?" Minute":" Minuten"):"Unbegrenzt bis zum Widerruf oder Trennen";
const accessLabel=(role?:string)=>role==="developer"?"Lesen & Schreiben":"Nur lesen";
const seed=():Account=>({email:"alex@example.invalid",teams:[{
  id:randomUUID(),name:"Werkstatt",members:[
    {id:randomUUID(),name:"Lea",role:"developer"},{id:randomUUID(),name:"Noah",role:"reader"},
    {id:randomUUID(),name:"Mira",role:"reader"}],
  projects:[{id:randomUUID(),name:"Kundenportal",enabled:true},{id:randomUUID(),name:"Handbuch",enabled:false}]
},{id:randomUUID(),name:"Atelier",members:[],projects:[]}]});

export async function createPanel(options:Options,pick=chooseProjectDirectory){
  const live=options.demo===false?options:undefined;
  const preview=options.demo?options.preview:undefined;
  if(preview&&!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(preview.origin))reject("INVALID");
  const standalone=!live&&!preview;
  const gateway=live?.gateway??preview?.origin;
  let account:Account=standalone?seed():{email:live?.session?.email||"",teams:[]};
  const dir=live?join(live.configPath+".projects",digest(JSON.stringify([live.gateway,account.email]))):"";
  const store=live?projectFiles(dir):null;
  let records:RecordEntry[]=store?await store.list():structuredClone(preview?.initial??[]);
  let source=live?"LOGIN":"DEMO", working=false,closed=false;
  let credentials=new Set<string>();
  let selected:{key:string;root:string;identity:string;sample:boolean;replace?:RecordEntry["replace"];privateSource?:string}|undefined;
  let current="",review="",synced=false,disconnect:(()=>void)|undefined;
  let confirmation:{id:string;until:number}|undefined;
  let expiresAt:number|undefined, timer:ReturnType<typeof setTimeout>|undefined;
  // Longer grants exceed Node's maximum timeout. Recheck the absolute deadline
  // in chunks. The channel separately enforces expiry for every operation.
  const scheduleExpiry=()=>{
    clearTimeout(timer);
    if(!expiresAt||closed||!disconnect)return;
    const left=expiresAt-Date.now();
    if(left<=0){disconnect();return}
    timer=setTimeout(scheduleExpiry, Math.min(left,2_147_483_647));
    timer.unref();
  };
  const controller=new AbortController();
  const events:Step[]=[];
  const device=live?hostname():"Pop!_OS";
  function step(project:string,action:string,target:string,status:string,by="Du",at=Date.now()){
    if(closed)return;
    events.push({at,project,action,target,status,by});
    if(events.length>500)events.shift();
  }
  if(standalone){
    const project="Medienproduktion",start=Date.now()-6*60000;
    const tasks=[
      ["Auftrag #43 gestartet","Kurzfassung · 10 Sekunden","Gestartet","ChatGPT"],
      ["Briefing gelesen","Briefing.md","Erledigt","MCP"],
      ["Film gekürzt","Abendlicht.webm","Erledigt","MCP"],
      ["Tonspur angepasst","Seemelodie.wav","Erledigt","MCP"],
      ["Titelbild zugeschnitten","Thunersee.png","Erledigt","MCP"],
      ["Ergebnis übergeben","Zurück an den Chat","Erledigt","0ps"]
    ];
    tasks.forEach(([action,target,status,by],i)=>step(project,action,target,status,by,start+i*48000));
    records.push({id:randomUUID(),root:"/Beispiel/Medienproduktion",identity:"example",name:project,created:start});
  }else if(live)for(const p of [...records].reverse())step(p.name,"Zuordnung gespeichert",basename(p.root),"Lokal","Du",p.created);

  const teamOf=(p:RecordEntry)=>account.teams.find(t=>t.id===p.teamId);
  const revoked=(p:RecordEntry)=>account.folders?.revokedFolderIds.includes(p.id);
  // An old receipt can outlive the folder pairing. Keep it for cleanup only.
  const linked=(p:RecordEntry)=>revoked(p)?undefined:linkedProject(p,teamOf(p));
  // A team can change between the local save and the browser confirmation.
  // Never offer a link that could only collide with an unrelated project.
  // A staged replacement has its own identity and capacity checks below.
  function handoffIssue(p:RecordEntry,matched=!!linked(p)){
    if(!p.teamId||p.replace||source!=="ACCOUNT"||matched)return;
    const team=teamOf(p);
    if(!team)return "TEAM";
    if(team.projects.some(other=>projectNameKey(other.name)===projectNameKey(p.name)))return "PROJECT_CONFLICT";
    if(team.projects.length>=10)return "LIMIT";
  }
  // Keep the previous mapping intact but inactive until the new device
  // has been confirmed for this exact project in the owner's account.
  const previous=(p:RecordEntry)=>(p.privateSource||p.replace)&&records.find(old=>old.root===p.root&&old.identity===p.identity&&
    (p.privateSource?old.id===p.privateSource&&!old.teamId:
      p.replace&&old.id===p.replace.deviceId&&old.teamId===p.teamId&&old.name===p.name));
  const superseded=(p:RecordEntry)=>records.some(r=>previous(r)===p);
  async function verifyCurrentFile(p:RecordEntry,successor?:RecordEntry,snapshot?:RecordEntry[]){
    if(!store)return;
    // Another local setup window may have staged, discarded or completed
    // this replacement while we were asking for confirmation.
    const items=snapshot??await store.list();
    const saved=items.find(r=>r.id===p.id&&r.identity===p.identity&&r.root===p.root&&r.name===p.name);
    if(!p.teamId){
      if(!saved||saved.teamId||saved.privateRole!==p.privateRole||saved.privateMinutes!==p.privateMinutes||
         items.some(r=>r.privateSource===p.id&&r.id!==successor?.id))reject("CHANGED");
      return;
    }
    if(!saved||!saved.teamId||saved.privateSource!==p.privateSource||setupReceipt(saved)!==setupReceipt(p)||
       items.some(r=>r.replace?.deviceId===p.id))reject("TEAM");
  }
  async function withPrivate(p:RecordEntry,commit?:()=>Promise<void>){
    if(!live||!store||p.teamId||current===p.id)reject("INVALID");
    const release=await store.claim(p.id);
    try{
      await verifyCurrentFile(p);
      await verifyFolder(p);
      if(closed)reject("CLOSED");
      await commit?.();
    }finally{release()}
  }
  function checkReplacement(p:RecordEntry){
    if(!p.replace||linked(p))return;
    const old=previous(p);
    const project=old&&linked(old);
    if(!project||project.enabled||project.id!==p.replace.projectId)reject("TEAM");
  }
  async function finishReplacements(){
    for(const p of records){
      const old=previous(p);
      if(!old||current===old.id||!linked(p))continue;
      if(p.privateSource){
        // Only retire the old mapping, never touch the folder. A second
        // window may already have observed the same account receipt.
        const release=await store.claim(old.id);
        try{
          const items=await store.list();
          await verifyCurrentFile(p,undefined,items);
          if(items.some(r=>r.id===old.id)){
            await verifyCurrentFile(old,p,items);
            await store.remove(old.id);
          }
        }finally{release()}
      }else if(store)await store.remove(old.id);
      records=records.filter(r=>r!==old);
      step(p.name,p.privateSource?"Teamzuordnung übernommen":"Teamrechte aktualisiert",teamOf(p).name,live?"Im Konto bestätigt":"Simuliert");
    }
  }
  function checkReceipt(){
    const p=records.find(r=>r.id===current);
    if(!p?.teamId||source!=="ACCOUNT"){review="";synced=false;return}
    const team=account.teams.find(t=>t.id===p.teamId);
    const matched=!!linked(p);
    if(matched&&!synced)step(p.name,"Teamzuordnung bestätigt",team.name,"Im Konto gespeichert","0ps");
    synced=matched;
    review=matched||!team||handoffIssue(p,matched)||(p.replace&&(!previous(p)||linked(previous(p))?.id!==p.replace.projectId))
      ?"":projectReviewUrl(gateway,p,p.id);
  }
  function folderStatus(p:RecordEntry){
    if(!store)return;
    const info=account.folders;
    if(revoked(p))return info.linkedFolderIds.includes(p.id)||linkedProject(p,teamOf(p))?"revoked-linked":"revoked";
    if(p.id===current||linked(p)||info?.linkedFolderIds.includes(p.id))return "linked";
    if(info?.activeFolderIds.includes(p.id))return "paired";
    // A missing receipt is common during handoff. Never treat it or a missing
    // device ID as revocation. A credential requires an explicit revocation.
    return credentials.has(p.id)?"unknown":"draft";
  }
  function ensureUsable(p:RecordEntry){
    if(revoked(p))reject(folderStatus(p)==="revoked-linked"?"REVOKED_LINKED":"REVOKED");
  }
  async function refresh(priority?:string){
    if(standalone)return;
    account={email:live?.session?.email||"",teams:[]};
    const ids=records.map(p=>p.id);
    if(current)ids.unshift(current);
    if(priority&&ids.includes(priority))ids.unshift(priority);
    try{account=preview?await preview.account():await accountProjects(live.gateway,live.session,fetch,ids);source="ACCOUNT"}
    catch(error){source=error.message==="LOGIN"?"LOGIN":"OFFLINE"}
    if(current&&account.folders?.revokedFolderIds.includes(current))disconnect?.();
    if(store)credentials=await store.credentialIds();
    if(!closed&&source==="ACCOUNT")await finishReplacements();
    checkReceipt();
  }
  await refresh();
  // Resolve portal links only after a verified welcome. A team review is
  // deliberately separate from a confirmed, receipt-matched assignment.
  function portalLink(){
    const p=records.find(r=>r.id===current);
    if(!gateway||!p||source!=="ACCOUNT")return "";
    if(!p.teamId)return new URL("/geraete#projekt="+p.id,gateway).href;
    if(!synced)return "";
    return new URL("/teams?team="+p.teamId+"&view=devices",gateway).href;
  }
  const state=()=>({portal:portalLink(),demo:!live,linkedDemo:!!preview,device,source,account:{email:account.email,teams:account.teams},current,review,synced,expiresAt,steps:events,
    ...(live?.preferredTeamId?{preferredTeamId:live.preferredTeamId}:{}),
    ...(confirmation?{confirmation}:{}),
    ...(gateway&&source==="ACCOUNT"?{teamSetup:new URL(account.teams.length?"/teams":"/teams?view=create",gateway).href}:{}),
    records:records.filter(p=>!superseded(p)).map(p=>{
      const {identity,replace,privateSource,...record}=p;
      const project=linked(p);
      const setupIssue=revoked(p)?undefined:handoffIssue(p,!!project);
      const members=gateway&&teamOf(p)?new URL("/teams?team="+p.teamId+"&view=members",gateway).href:undefined;
      return {...record,...(!live&&identity==="example"?{example:true}:{}),
        ...(store?{folderStatus:folderStatus(p)}:{}),
        ...(gateway&&revoked(p)&&teamOf(p)?{teamProjects:new URL("/teams?team="+p.teamId+"&view=projects",gateway).href}:{}),
        ...(store&&source==="ACCOUNT"?{folders:new URL("/geraete#ordner",gateway).href}:{}),
        ...(setupIssue?{setupIssue}:{}),
        ...(project?{projectId:project.id}:{}),...(previous(p)&&!project?{pending:true,...(privateSource?{fromPrivate:true}:{})}:{}),
        ...(members?{members}:{})};
    })});
  async function processAction(data:Record<string,any>){
    const only=(...keys:string[])=>{
      if(Object.keys(data).some(k=>k!=="action"&&!keys.includes(k)))reject("INVALID");
    };
    if(data.action==="refresh"){
      only();
      if(store&&!current)records=await store.list();
      await refresh();
      return state();
    }
    if(data.action==="discard"){only();selected=undefined;return state()}
    if(data.action==="prepare-team"){
      only("id");
      selected=undefined;
      if(!live)reject("INVALID");
      if(current)reject("BUSY");
      await refresh(data.id);
      if(source!=="ACCOUNT")reject(source);
      const p=records.find(r=>r.id===data.id);
      if(!p||p.teamId||superseded(p))reject("INVALID");
      ensureUsable(p);
      await withPrivate(p);
      selected={key:randomUUID(),root:p.root,identity:p.identity,sample:false,privateSource:p.id};
      return {key:selected.key,root:p.root,name:p.name,state:state()};
    }
    if(data.action==="reassign"){
      only("id");
      selected=undefined;
      if(current)reject("BUSY");
      await refresh(data.id);
      if(live?.session&&source!=="ACCOUNT")reject(source);
      const p=records.find(item=>item.id===data.id);
      if(!p?.teamId||superseded(p))reject("INVALID");
      ensureUsable(p);
      const project=linked(p);
      if(!project||project.enabled)reject("TEAM");
      if(live)await verifyFolder(p);
      if(closed)reject("CLOSED");
      selected={key:randomUUID(),root:p.root,identity:p.identity,sample:!live,
        replace:{projectId:project.id,deviceId:p.id}};
      return {key:selected.key,state:state()};
    }
    if(data.action==="pick"||data.action==="sample"){
      only();
      selected=undefined;
      const sample=data.action==="sample";
      if((sample&&live)||(!sample&&preview))reject("INVALID");
      let n=1;
      const sampleName=()=>"Seeblick"+(n>1?" "+n:"");
      while(sample&&(records.some(r=>r.name===sampleName()||r.identity==="sample-"+n)||
        account.teams.some(t=>t.projects.some(p=>p.name===sampleName()))))n++;
      const root=sample?"/Beispiel/"+sampleName():await pick();
      const identity=sample?"sample-"+n:await directoryIdentity(root);
      if(store&&!current)records=await store.list();
      const existing=records.find(p=>!superseded(p)&&(p.root===root||p.identity===identity));
      if(existing&&live?.session){
        await refresh(existing.id);
        // The native choice can take us to an existing entry, but it never
        // replaces its identity, permissions, or target team.
        return {existing:existing.id,state:state()};
      }
      if(existing)reject(existing.teamId?"DUPLICATE":"PRIVATE_FOLDER");
      if(closed)reject("CLOSED");
      const key=randomUUID();
      selected={key,root,identity,sample};
      return {key,root,name:basename(root).slice(0,60)};
    }
    if(data.action==="save"){
      only("key","name","teamId","limits","privateRole","privateMinutes");
      const folder=selected;
      if(!folder||folder.key!==data.key||(!folder.replace&&!folder.privateSource&&records.length>=64))reject("INVALID");
      const personal=folder.privateSource&&records.find(r=>r.id===folder.privateSource);
      if(folder.privateSource&&(!personal||personal.teamId||superseded(personal)||current||data.teamId===undefined))reject("TEAM");
      if(data.teamId!==undefined||folder.replace){
        await refresh(folder.privateSource??folder.replace?.deviceId);
        if(live?.session&&source!=="ACCOUNT")reject(source);
      }
      const draft=checkDraft(data as any,account.teams);
      const team=account.teams.find(t=>t.id===draft.teamId);
      if(folder.replace){
        const old=records.find(r=>r.id===folder.replace.deviceId);
        if(current||!old||!team||old.teamId!==draft.teamId||old.name!==draft.name||superseded(old))reject("TEAM");
        await verifyCurrentFile(old);
        const project=linked(old);
        if(!project||project.enabled||project.id!==folder.replace.projectId)reject("TEAM");
        for(const m of draft.limits.people){
          const term=project.terms?.find(t=>t.id===m.id);
          if(project.restricted?.includes(m.id)||(term?.role==="reader"&&m.role==="developer"))reject("TEAM");
        }
      }else{
        if(team&&team.projects.length>=10)reject("LIMIT");
        const key=projectNameKey(draft.name);
        if(!key)reject("NAME");
        if(records.some(p=>p!==personal&&projectNameKey(p.name)===key)||
           team?.projects.some(p=>projectNameKey(p.name)===key))reject("DUPLICATE");
      }
      if(!folder.sample&&!personal)await verifyFolder(folder);
      if(closed||folder!==selected)reject("CLOSED");
      const item:RecordEntry={...draft,id:randomUUID(),created:Date.now(),root:folder.root,identity:folder.identity,
        ...(folder.replace?{replace:folder.replace}:{}),...(personal?{privateSource:personal.id}:{})};
      if(personal){
        ensureUsable(personal);
        await withPrivate(personal,()=>store.add(item));
      }else if(store){
        // The picker may have been open in two terminals. Serialize new entries
        // and recheck the on-disk list after any restart or local removal.
        const release=await store.claim(folder.replace?.deviceId??"new-folder");
        try{
          const entries=await store.list();
          if(folder.replace)await verifyCurrentFile(records.find(p=>p.id===folder.replace.deviceId),undefined,entries);
          else if(entries.some(p=>p.root===item.root||p.identity===item.identity||
            projectNameKey(p.name)===projectNameKey(item.name)))reject("DUPLICATE");
          await store.add(item);
        }finally{release()}
      }
      selected=undefined;
      records.unshift(item);
      if(personal){
        step(item.name,"Teamzuordnung vorbereitet",team.name,"Bestätigung nötig");
        return state();
      }
      if(item.replace){
        if(standalone){
          team.projects.find(p=>p.id===item.replace.projectId).receipt=setupReceipt(item);
          await finishReplacements();
        }else step(item.name,"Teamrechte vorbereitet",team.name,"Bestätigung nötig");
        return state();
      }
      if(standalone&&team)team.projects.push({id:randomUUID(),name:item.name,enabled:false,receipt:setupReceipt(item)});
      step(item.name,"Ordner zugeordnet",basename(item.root),standalone?"Simuliert":"Lokal gespeichert");
      step(item.name,team?"Anfragerechte festgelegt":"Für dein Konto eingerichtet",
        team?team.name+" · "+item.limits.people.length+" Personen":
          accessLabel(item.privateRole)+" · "+timeLabel(item.privateMinutes),
        team?"Kein Zugriff erteilt":"Meine Geräte");
      if(standalone)step(item.name,"Zuordnung im Testkonto gespeichert",team?.name||"Nur ich","Simuliert","0ps");
      return state();
    }
    if(data.action==="stop"){
      only("id");
      if(!disconnect||data.id!==current)reject("INVALID");
      const team=!!records.find(r=>r.id===current)?.teamId;
      disconnect();
      if(team||store)await refresh(data.id);
      return state();
    }
    only("id");
    const p=records.find(e=>e.id===data.id);
    if(!p||superseded(p))reject("INVALID");
    if(data.action==="remove"||data.action==="restart"){
      const restart=data.action==="restart";
      if(current===p.id||(!live&&p.identity==="example")||(restart&&(!store||current||previous(p))))reject("INVALID");
      const rollback=!!previous(p);
      if(rollback&&!store)checkReplacement(p);
      if(store){
        const release=await store.claim(p.id);
        let releaseSource:(()=>void)|undefined;
        try{
          if(live.session){
            await refresh(p.id);
            if(source!=="ACCOUNT")reject(source);
            if(rollback&&!previous(p))reject("TEAM");
            if(rollback)checkReplacement(p);
          }
          // Discard and finalisation must not remove opposite sides of a move.
          if(rollback&&p.privateSource)releaseSource=await store.claim(p.privateSource);
          await verifyCurrentFile(p);
          // A second panel may already have finished the move during refresh.
          if(rollback&&p.privateSource)await verifyCurrentFile(previous(p),p);
          const status=folderStatus(p);
          if(status!=="draft"&&status!=="revoked")reject("IN_ACCOUNT");
          if(restart)await verifyFolder(p);
          if(closed)reject("CLOSED");
          await store.remove(p.id);
        }finally{releaseSource?.();release?.()}
      }
      records=records.filter(e=>e.id!==p.id);
      step(p.name,rollback?"Änderung verworfen":"Lokale Zuordnung entfernt",device,"Erledigt");
      if(restart){
        selected={key:randomUUID(),root:p.root,identity:p.identity,sample:false};
        return {key:selected.key,root:p.root,name:p.name,state:state()};
      }
      return state();
    }
    if(data.action!=="connect"||standalone||current||(preview&&!p.teamId))reject("INVALID");
    await refresh(p.id);
    if(source!=="ACCOUNT")reject(source);
    ensureUsable(p);
    checkReplacement(p);
    const before=handoffIssue(p);
    if(before)reject(before);
    checkDraft(p,account.teams);
    await verifyCurrentFile(p);
    const team=account.teams.find(t=>t.id===p.teamId);
    if(preview){
      if(!team||!p.root.startsWith("/Beispiel/"))reject("TEAM");
      const detach=await preview.attach(structuredClone(p));
      if(closed){detach();reject("CLOSED")}
      disconnect=()=>{
        detach();disconnect=undefined;review="";current="";synced=false;
        step(p.name,"Verbindung beendet",device,"Getrennt");
      };
      current=p.id;
      step(p.name,"Teamgerät verbunden",device,"Testverbindung");
      await refresh();
      if(review)step(p.name,"Teamzuordnung im Konto prüfen",team.name,"Bestätigung im Konto nötig");
      return state();
    }
    if(!live)reject("INVALID");
    await verifyFolder(p);
    const scope=team?"Teamgeräte · "+team.name:"Meine Geräte";
    const write=team?p.limits.people.some(m=>m.role==="developer"):p.privateRole==="developer";
    const scopeInfo=team?p.limits.people.map(person=>{
      const name=team.members.find(m=>m.id===person.id)?.name;
      return "  "+name+" · "+accessLabel(person.role)+" · "+timeLabel(person.minutes??p.limits.minutes);
    }):["Dauer ab Verbindung · "+timeLabel(p.privateMinutes)];
    const message=["","0ps · Bestätigung erforderlich",account.email,scope+" · "+p.name,p.root,
      write?"Lesen und einzeln bestätigte Änderungen":"Nur lesen",...scopeInfo,
      ...(team?["Die engeren Grenzen von Gerät und Konto gelten. Im Konto erlaubte automatische Zugriffe starten ohne erneute Anfrage."]:[]),
      ...(previous(p)?[p.privateSource?"Bestätige danach im Konto den Wechsel von «Meine Geräte» zu «Teamgeräte».":
        "Bestätige die neuen Teamrechte danach im Konto."]:[]),
      "Name und Ordnerpfad werden am Gateway hinterlegt.",
      "Prüfe die Angaben. Bestätige in diesem Fenster mit j und Enter innerhalb von 60 Sekunden.",
      "Mit n und Enter brichst du ab.",
      "Nur diesen Ordner verbinden? [j/N] "].join("\n");
    if(closed)reject("CLOSED");
    const until=Date.now()+60_000;
    confirmation={id:p.id,until};
    let accepted=false;
    try{accepted=await live.confirm(message,until).catch(()=>false)}
    finally{confirmation=undefined}
    if(closed)reject("CLOSED");
    const expired=Date.now()>=until;
    if(expired||!accepted){
      step(p.name,expired?"Bestätigung abgelaufen":"Verbindung abgebrochen",device,"Nicht verbunden");
      reject(expired?"CONFIRM_TIMEOUT":"CANCELLED");
    }
    await refresh(p.id);
    if(source!=="ACCOUNT")reject(source);
    ensureUsable(p);
    checkReplacement(p);
    const after=handoffIssue(p);
    if(after)reject(after);
    checkDraft(p,account.teams);
    const release=await store.claim(p.id);
    const log:LogStep=(action,target,status,by)=>step(p.name,action,target,status,by||"0ps");
    const ended=()=>{
      release?.();
      const expired=expiresAt!==undefined&&Date.now()>=expiresAt;
      clearTimeout(timer);
      disconnect=undefined;expiresAt=undefined;review="";current="";synced=false;
      log(expired?"Freigabe abgelaufen":"Verbindung beendet",device,"Getrennt");
    };
    const deadline=typeof p.privateMinutes==="number"?Date.now()+p.privateMinutes*60_000:undefined;
    try{
      await verifyCurrentFile(p);
      if(closed)reject("CLOSED");
      disconnect=await projectChannel(dir,p,live.gateway,live.session,live.confirm,log,ended,controller.signal,deadline,live.parentDeviceId);
    }catch(error){
      release();
      if(error.code==="conflict")reject("PAIR_CONFLICT");
      throw error;
    }
    if(closed||(deadline&&Date.now()>=deadline)){disconnect();reject("CLOSED")}
    current=p.id;
    credentials.add(p.id);
    expiresAt=deadline;
    scheduleExpiry();
    log(team?"Teamverbindung aufgebaut":"Mit deinem Konto verbunden",device,team?"Gerät online":"Nur für dich");
    // Reconnecting can change the previously confirmed project's availability.
    // The account snapshot from before the welcome cannot reflect that change.
    if(team&&linked(p)){
      try{await refresh()}catch(error){disconnect?.();throw error}
      if(current!==p.id||closed)reject("OFFLINE");
    }else checkReceipt();
    if(review)log("Teamzuordnung im Konto prüfen",team.name,"Bestätigung im Konto nötig");
    return state();
  }
  return {close(){closed=true;clearTimeout(timer);selected=undefined;controller.abort();disconnect?.()},
    async request(data:Record<string,any>){
      if(closed||!data||Array.isArray(data)||typeof data!=="object")reject("INVALID");
      if(data.action==="state"&&Object.keys(data).length===1)return state();
      // This local, read-only status contains no folder data and never grants access.
      if(data.action==="confirmation"&&Object.keys(data).length===1)return {confirmation:confirmation??null};
      if(working)reject("BUSY");
      working=true;
      try{return await processAction(data)}
      catch(error){
        if(data.action==="connect"&&!current&&!["CANCELLED","CONFIRM_TIMEOUT"].includes(error.message)){
          const record=records.find(r=>r.id===data.id);
          if(record)step(record.name,"Verbindung fehlgeschlagen",device,"Nicht verbunden","0ps");
        }
        throw error;
      }finally{working=false}
    }};
}
export type ProjectOptions=Options;
