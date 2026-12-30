export function panelScript(demo:boolean,icons:Record<string,string>){
  return "const demo="+JSON.stringify(demo)+", icons="+JSON.stringify(icons)+";\n"+client;
}
// This script is static. Folder paths and account labels arrive only after the local handshake.
const client=String.raw`
const $=id=>document.getElementById(id), view=$('view');
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=k=>icons[k]||'';
const button=(action,text,key='',style='',id='')=>'<button type="button" data-do="'+action+'" data-id="'+esc(id)+'" class="'+style+'">'+icon(key)+esc(text)+'</button>';
const option=(v,label,active)=>'<option value="'+esc(v)+'"'+(active?' selected':'')+'>'+esc(label)+'</option>';
const table=(headers,rows,cls)=>'<table class="'+cls+'">'+(headers.length?'<thead><tr>'+headers.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead>':'')+'<tbody>'+
 rows.map(row=>'<tr>'+row.map((cell,i)=>!i&&cls!=='log'?'<th scope="row">'+cell+'</th>':'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
const group=content=>'<div class="toolbar">'+content+'</div>';
const head=(title,other='')=>'<div class="row"><h2 tabindex="-1">'+title+'</h2>'+other+'</div>';
const statuses={LOGIN:'Ohne Anmeldung bleiben Ordner in einer separaten lokalen Liste. Für dein Konto starte npx @0ps/mcp projects erneut und melde dich an.',
 OFFLINE:'Das Konto ist derzeit nicht erreichbar oder das Gateway unterstützt die Ordnerverbindung noch nicht.',
 PAIR_CONFLICT:'Prüfe im Konto das gewählte Gerät und das Team. Kopiere den aktuellen Befehl unter «Teamgeräte» und starte ihn auf diesem Gerät.',
 REVOKED_LINKED:'Verbindung entfernt. Entferne zuerst die alte Zuordnung unter Team → Projekte. Danach kannst du den Ordner neu einrichten.',
 REVOKED:'Im Konto entfernt. Du kannst diesen Ordner neu einrichten. Lege die Rechte dafür neu fest.',
 IN_ACCOUNT:'Prüfe die Zuordnung unter «Meine Geräte» → «Ordner». Entferne dort zuerst die Verbindung, wenn du von vorn beginnen möchtest.',
 STORE:'Die lokale Ordnerliste konnte nicht gespeichert oder gelesen werden. Prüfe die Dateirechte auf diesem Gerät.',
 FAILED:'Das hat nicht geklappt. Prüfe den Ordner, die Anmeldung und die Verbindung.',
 PRIVATE_FOLDER:'Dieser Ordner gehört bereits zu «Meine Geräte». Wähle bei diesem Ordner «Für ein Team einrichten».',
 DUPLICATE:'Dieser Name oder Ordner wird bereits verwendet. Wähle einen anderen Namen oder öffne die Ordnerliste.',
 PROJECT_CONFLICT:'Im Team gibt es bereits ein Projekt mit diesem Namen. Prüfe die Zuordnung im Konto. Für einen anderen Namen kannst du nach dem Trennen die lokale Zuordnung entfernen und den Ordner neu einrichten. Die Dateien bleiben erhalten.',
 NAME:'Gib einen Namen mit 1–60 Zeichen ohne Pfad oder E-Mail-Adresse ein.',
 TEAM:'Die Teamrechte haben sich geändert. Prüfe das Team und die Rechte erneut.',
 CHANGED:'Der Ordner oder die Zuordnung hat sich geändert. Prüfe die Ordnerliste. Entferne die alte Zuordnung vor der erneuten Auswahl.',
 LIMIT:'Das Team hat bereits zehn Projekte.',BUSY:'Ein anderer Schritt läuft noch.',
 CONFIRM_TIMEOUT:'Die 60 Sekunden sind abgelaufen. Dein Ordner bleibt lokal gespeichert. Wähle «Mit Konto verbinden», um es erneut zu versuchen.',
 CANCELLED:'Abgebrochen. Es wurde nichts freigegeben.',NO_PICKER:'Der Ordnerdialog ist nicht verfügbar. Starte die Einrichtung auf dem Gerät mit Desktop.',
 FORBIDDEN:'Wähle einen normalen Ordner. Versteckte Ordner, Verknüpfungen und das gesamte Benutzerverzeichnis sind gesperrt.',
 CLOSED:'Die Sitzung ist beendet. Starte die Einrichtung im Terminal erneut.' ,
 INVALID:'Die Auswahl ist nicht mehr gültig. Wähle den Ordner erneut.'};
function notice(text='',kind='warn'){
 const box=$('notice');
 box.className=kind;
 box.setAttribute('role',kind==='bad'?'alert':'status');
 box.replaceChildren();
 if(text){
  box.innerHTML=icon(kind==='bad'?'alert':kind==='ok'?'check':'');
  box.append(document.createTextNode(text));
 }
}
let access='',state,tab='steps',page='steps',filter='',draft={},selected='',busy=false,uncertain=false;
let returningFromTeams=false,ignorePreferred=false;
const team=id=>state.account.teams.find(t=>t.id===id);
const preferred=()=>ignorePreferred?undefined:state.preferredTeamId;
const targetTeam=()=>team(preferred());
const teamName=p=>p.teamId?(team(p.teamId)?.name||'Team nicht verfügbar'):'Meine Geräte';
const role=r=>r==='developer'?'Lesen & Schreiben':r==='reader'?'Nur lesen':'Keine Anfrage';
const projectOf=p=>team(p.teamId)?.projects.find(row=>row.id===p.projectId);
const accountLabel=(p,id)=>{
 if(p?.restricted?.includes(id))return '<small>Im Konto gesperrt</small>';
 const term=p?.terms?.find(t=>t.id===id);
 return term?'<small>Im Konto · '+(term.mode==='auto'?'Automatisch':'Auf Anfrage')+' · '+esc(role(term.role))+' · '+timeLabel(term.minutes)+'</small>':'';
};
// Compare accepted account limits to this device. A difference here is
// informational and never changes a person's access by itself.
function missingTerms(p){
 return projectOf(p)?.terms?.filter(t=>!p.limits.people.some(m=>m.id===t.id))||[];
}
const scoped=(p)=>icon(p.teamId?'team':'lock')+esc(teamName(p));
function theme(light){
 document.documentElement.toggleAttribute('data-light',light);
 $('theme').setAttribute('aria-label',light?'Dunkles Design':'Helles Design');
 $('theme').querySelector('span').textContent=light?'Dunkel':'Hell';
}
theme(matchMedia('(prefers-color-scheme: light)').matches);
$('theme').onclick=()=>theme(!document.documentElement.hasAttribute('data-light'));
async function send(url,token,data){
 const response=await fetch(url,{method:'POST',credentials:'omit',redirect:'error',headers:{'content-type':'application/json','x-0ps-project':token},
  body:data?JSON.stringify(data):undefined});
 if(response.status===403)throw Error('CLOSED');
 const result=await response.json();
 if(!response.ok)throw Error(result.error);
 return result;
}
const api=(action,data={})=>send('/action',access,{...data,action});
function teamActions(){
 if(!state.teamSetup&&state.source!=='OFFLINE')return '';
 const label=state.account.teams.length?'Teams im Konto verwalten':'Team im Konto erstellen';
 const link=state.teamSetup?'<a data-team-setup target="_blank" rel="noopener noreferrer" href="'+esc(state.teamSetup)+'">'+icon('open')+label+'</a>':'';
 return group(link+button('reload-teams','Teams neu laden','refresh'));
}
// A copied command can suggest a team only after the account has returned it.
// An unknown ID never selects the first team or a private folder by default.
function targetProblem(){
 return head('Team nicht verfügbar')+'<p class="warn">'+esc(statuses[state.source]||
  'Prüfe, ob du mit dem richtigen Konto angemeldet bist und dieses Team verwalten darfst.')+'</p>'+
  group(button('reload-teams','Teams neu laden','refresh')+button('without-team','Ohne Vorauswahl fortfahren'));
}
function newDraft(folder,fromPrivate=false){
 const suggested=targetTeam();
 const t=suggested||(!preferred()&&fromPrivate&&state.account.teams.length===1?state.account.teams[0]:undefined);
 const teamOnly=fromPrivate||!!preferred();
 return {key:folder.key,root:folder.root,name:folder.name,fromPrivate,teamOnly,
   teamId:t?.id,chooseTeam:teamOnly&&!t,reselect:!t,roles:{},privateRole:'reader',times:{base:{choice:'15'}}};
}
async function prepareTeam(id){
 const result=await api('prepare-team',{id});
 state=result.state;
 if(!state.account.teams.length||(preferred()&&!targetTeam())){
  await api('discard');navigate('team-start');return;
 }
 draft=newDraft(result,true);
 navigate('configure');
}
// Never replace the directory key or silently move a draft to another team.
// A revoked role must be chosen again, even if the same name reappears.
async function reloadTeams(){
 if(!['add','configure','team-start'].includes(page)||draft.projectId)return;
 returningFromTeams=false;
 const prior=state;
 const result=await api('refresh');
 if(state!==prior)return;
 if(result.source!=='ACCOUNT'){notice(statuses[result.source]||statuses.OFFLINE,'warn');return}
 state=result;
 let message=state.account.teams.length?'Teams aktualisiert. Prüfe die Auswahl.':'Noch kein eigenes Team im Konto.';
 let changed=false;
 if(page==='configure'&&!draft.teamOnly&&!prior.account.teams.length&&state.account.teams.length&&!draft.teamId){
  draft.reselect=true;
  message='Team gefunden. Wähle jetzt «Meine Geräte» oder «Teamgeräte».';
 }
 if(!draft.teamOnly&&draft.chooseTeam&&!state.account.teams.length){draft.chooseTeam=false;draft.reselect=true}
 if(draft.teamId){
  const t=team(draft.teamId);
  if(!t){
   draft.teamId='';draft.reselect=true;draft.chooseTeam=draft.teamOnly;draft.roles={};draft.times={base:{choice:'15'}};
   message='Das bisherige Team ist nicht mehr verfügbar. Prüfe die Auswahl erneut.';
   changed=true;
  }else{
   for(const [id,role] of Object.entries(draft.roles)){
    const member=t.members.find(m=>m.id===id);
    if(!member||role==='developer'&&member.role!=='developer'){
     delete draft.roles[id];delete draft.times[id];changed=true;
    }
   }
   if(changed)message='Die Teamrechte haben sich geändert. Prüfe die Auswahl erneut.';
  }
 }
 paint();
 notice(message,changed||!state.account.teams.length?'warn':'ok');
}
// The channel confirms the transport. A team link needs its own matching
// receipt from the account. Neither of these proves a member has access.
function connection(){
 const p=state.records.find(r=>r.id===state.current);
 if(uncertain||!p||!['steps','projects','inspect'].includes(page))return '';
 const prefix=demo?'Test · ':'';
 const project='«'+esc(p.name)+'»';
 const link=(href,title)=>href?'<a target="_blank" rel="noopener noreferrer" href="'+esc(href)+'">'+icon('open')+title+'</a>':'';
 const row=(kind,title,info,action)=>'<div class="connection"><div><strong class="'+kind+'">'+
   icon(kind==='ok'?'check':'alert')+prefix+title+'</strong><p>'+info+'</p></div>'+action+'</div>';
 if(!p.teamId)return row('ok',project+' mit deinem Konto verbunden',
  state.portal?'Du findest den Ordner unter «Meine Geräte». Er erscheint in keinem Team.':
   'Der Ordner ist verbunden. Der Kontostatus konnte nicht geprüft werden.',
  link(state.portal,'Unter «Meine Geräte» ansehen'));
 const teamLabel='«'+esc(teamName(p))+'»';
 if(state.synced){
  const available=projectOf(p)?.enabled;
  const missing=missingTerms(p).length;
  const none=!p.limits.people.some(person=>team(p.teamId)?.members.some(m=>m.id===person.id)&&!projectOf(p)?.restricted?.includes(person.id));
  const next=missing?'Für weitere Personen fehlen die lokalen Rechte. Prüfe «Teamrechte aktualisieren» nach dem Trennen.':
   none?'Noch niemand kann Zugriff anfragen. Prüfe die Mitglieder im Konto und aktualisiere nach dem Trennen die Teamrechte am Gerät.':
    'Prüfe die Zugriffsrechte der Mitglieder im Konto.';
  return row(available?'ok':'warn',project+' · Teamzuordnung bestätigt',
   available?'Das Projekt ist im Team '+teamLabel+' verfügbar. '+next:
     'Das Team '+teamLabel+' hat die Zuordnung gespeichert. Das Projekt ist derzeit nicht verfügbar.',
   link(state.portal,'Teamgeräte ansehen')+(page!=='inspect'&&none?link(p.members,'Mitglieder prüfen'):''));
 }
 const refresh=button('refresh','Mit Konto abgleichen','refresh');
 if(p.setupIssue)return row('warn',project+' · Zuordnung offen',statuses[p.setupIssue],link(state.teamSetup,'Teams im Konto prüfen')+refresh);
 if(state.review)return row('warn',project+' · Bestätigung ausstehend',
    'Der Ordner ist online. Bestätige die Zuordnung zum Team '+teamLabel+' im Konto. Kehre danach hierher zurück.',
    link(state.review,'Teamzuordnung im Konto prüfen')+refresh);
 return row('warn',project+' · Teamzuordnung ungeklärt',
   statuses[state.source]||'Das Konto konnte diese Zuordnung nicht bestätigen. Prüfe die Teamauswahl und die Rechte.',refresh);
}
function steps(){
 const options=[...new Set(state.steps.map(s=>s.project))];
 if(!options.includes(filter))filter='';
 const all=state.steps.filter(s=>!filter||s.project===filter);
 const choose=options.length>1?'<select id="filter" aria-label="Nach Ordner filtern">'+option('','Alle Ordner',!filter)+options.map(n=>option(n,n,n===filter)).join('')+'</select>':'';
 const title=filter||options.length===1?(filter||options[0]):'Alle Schritte';
 const tools='<div class="group">'+choose+button('refresh','Aktualisieren','refresh')+'</div>';
 if(!all.length)return head('Schritte',tools)+'<p>Noch keine Schritte auf diesem Gerät.</p>'+button('add','Ordner verbinden','folder','primary');
 const rows=all.slice().reverse().map(e=>{
   const when=new Date(e.at);
   const day=when.toDateString()===new Date().toDateString()?'Heute':when.toLocaleDateString('de-CH');
   const color=['Erledigt','Online','Lokal gespeichert','Nur für dich','Im Konto gespeichert'].includes(e.status)?'ok':['Abgelehnt','Nicht verbunden'].includes(e.status)?'bad':/nötig/.test(e.status)?'warn':'muted';
   return ['<time datetime="'+when.toISOString()+'">'+when.toLocaleTimeString('de-CH')+'</time><small>'+day+'</small>',
    '<strong>'+esc(e.action)+'</strong><small>'+esc(e.by)+'</small>',esc(e.target)+'<small>'+esc(filter||options.length===1?state.device:e.project)+'</small>',
    '<span class="'+color+'">'+esc(e.status)+'</span>'];
 });
 return head(esc(title),tools)+'<p class="muted">'+all.length+' '+(all.length===1?'Schritt':'Schritte')+' · Neueste zuerst'+
  (demo&&state.records.some(r=>r.example&&r.name===title)?' · Beispielauftrag #43':'')+(demo?'':' · Letzte 500 Schritte dieser Sitzung')+'</p>'+
  table(['Zeit','Schritt · Ausgeführt von','Ziel · '+(filter||options.length===1?'Gerät':'Ordner'),'Status'],rows,'log');
}
const removedFolder=p=>p?.folderStatus==='revoked'||p?.folderStatus==='revoked-linked';
const saved=(records,title,action,label,symbol)=>!records.length?'':'<h3>'+title+'</h3>'+records.map(p=>
    '<div class="saved-folder"><div><strong>'+esc(p.name)+'</strong><small>'+esc(p.root)+'</small></div>'+
    button(action,label,symbol,'',p.id)+'</div>').join('');
function projects(){
 const rows=state.records.filter(p=>!removedFolder(p)).map(p=>{
  const active=p.id===state.current;
  const label=active?(uncertain?'Status ungeklärt':p.teamId?(state.synced?'Teamzuordnung bestätigt':'Teamzuordnung offen'):'Mit deinem Konto verbunden'):
   p.fromPrivate?'Teamwechsel vorbereitet':p.projectId?'Im Team gespeichert':p.teamId?'Teamzuordnung offen':
   p.folderStatus==='paired'?'Im Konto gespeichert':'Lokal gespeichert';
  const tone=active&&!uncertain&&(!p.teamId||state.synced)?'ok':uncertain||p.teamId&&!p.projectId?'warn':'';
  return [esc(p.name)+'<small class="'+tone+'">'+label+'</small>'+(missingTerms(p).length?'<small class="warn">Teamrechte prüfen</small>':''),
   scoped(p)+'<small>'+esc(p.root)+'</small>',button('inspect',!active&&p.teamId&&!p.projectId?'Fortsetzen':'Ansehen','','',p.id)];
 });
 const remote=state.account.teams.flatMap(t=>t.projects.map(p=>[esc(p.name),icon('team')+esc(t.name),demo&&!state.linkedDemo&&p.receipt?'Zugeordnet · Test':p.enabled?'<span class="ok">Verfügbar</span>':'<span class="warn">Offline</span>']));
 const body=head('Auf diesem Gerät',button('refresh','Aktualisieren','refresh'))+
  (rows.length?table(['Name','Bereich · Ordner','Aktion'],rows,'projects'):'<p class="muted">Noch kein Ordner verbunden.</p>'+button('add','Ordner verbinden','connect','primary'))+
  saved(state.records.filter(removedFolder),'Im Konto entfernt','inspect','Einrichtung prüfen','folder');
 return body+'<section><h2>'+(demo?'Im Testkonto':'Teamprojekte im Konto')+'</h2>'+
  (statuses[state.source]?'<p class="warn">'+statuses[state.source]+'</p>':
   remote.length?table(['Teamprojekt','Team','Status'],remote,'projects'):'<p>Noch keine Teamprojekte. Ordner ohne Teamfreigabe findest du unter «Meine Geräte».</p>')+'</section>';
}
const back=button('projects',demo?'Zur Projektliste':'Zur Ordnerliste','back');
function summary(p){
 const t=team(p.teamId);
 const rows=[[p.teamId?'Projekt':'Name',esc(p.name)],['Ordner','<code>'+esc(p.root)+'</code>'],[p.teamId?'Gewähltes Team':'Bereich',scoped(p)]];
 if(p.teamId){
  const rights=p.limits.people.map(person=>{
   const m=t?.members.find(m=>m.id===person.id);
   const minutes=person.minutes??p.limits.minutes;
   return '<strong>'+esc(m?.name||'Nicht verfügbar')+'</strong> · '+esc(role(person.role))+'<small>'+
     (minutes==='unlimited'?'':'Maximal ')+timeLabel(minutes)+'</small>'+accountLabel(projectOf(p),person.id);
  });
  rows.push(['Am Gerät erlaubt',rights.join('<hr>')||'Niemand']);
 }else{
  rows.push(['Zugriff',esc(role(p.privateRole||'reader'))],['Dauer',timeLabel(p.privateMinutes??'unlimited')]);
  if(state.current===p.id&&state.expiresAt)rows.push(['Verbunden bis',new Date(state.expiresAt).toLocaleString('de-CH')]);
 }
 if(p.privateRole==='developer'||p.limits?.people.some(m=>m.role==='developer'))rows.push(['Schreiben','Jede Änderung am Gerät bestätigen']);
 return table([],rows,'summary');
}
function folderHelp(p,online,missing){
 if(state.current&&!online)return 'Ein anderer Ordner ist verbunden. Öffne ihn in der Liste und wähle zuerst «Verbindung trennen».';
 if(!online&&p.setupIssue)return statuses[p.setupIssue];
 if(missing&&!state.current)return 'Für '+missing+(missing===1?' Person liegt eine Vereinbarung':' Personen liegen Vereinbarungen')+' im Konto vor. Prüfe vor dem Verbinden die Teamrechte am Gerät.';
 if(online&&uncertain)return 'Der Verbindungsstatus ist unbekannt. Prüfe das Terminal.';
 if(online)return demo?'':'Lass diesen Tab und das Terminal offen. Beim Schliessen endet die Verbindung.';
 if(state.linkedDemo){
  if(!p.teamId)return 'Dieser Testordner ist nur für dein Konto eingerichtet.';
  if(p.projectId&&!p.limits.people.length)return 'Nach dem Beitritt eines Mitglieds kannst du hier die Teamrechte aktualisieren.';
  if(p.pending)return '';
  return 'Verbinde den Beispielordner mit deinem Testkonto. Es werden keine Dateien übertragen.';
 }
 if(!p.projectId&&p.teamId&&p.folderStatus==='paired')return 'Der Ordner ist bereits gekoppelt. Wähle «Mit Konto verbinden» und bestätige im Terminal. Schliesse die Teamzuordnung anschliessend im Konto ab.';
 if(demo)return p.teamId?'Der Projektname ist im Testteam sichtbar. Niemand erhält echten Dateizugriff.':'Nur im Testkonto. Deine Dateien bleiben unverändert.';
 return statuses[state.source]||'Wähle «Mit Konto verbinden» und bestätige im Terminal. Erst dann erhält dein Konto den Namen und den Ordnerpfad. '+
   (p.teamId?(p.projectId?'':'Bestätige die Teamzuordnung anschliessend im Konto.'):'Du findest den Ordner dann unter «Meine Geräte».');
}
function details(){
 const p=state.records.find(r=>r.id===selected);
 if(!p)return projects();
 const online=state.current===p.id;
 if(p.folderStatus==='revoked-linked')return head(esc(p.name),back)+'<p><code>'+esc(p.root)+'</code></p>'+
   '<p class="warn">'+statuses.REVOKED_LINKED+'</p>'+group(
    (p.teamProjects?'<a target="_blank" rel="noopener noreferrer" href="'+esc(p.teamProjects)+'">'+icon('folder')+'Teamprojekte öffnen</a>':'')+
    button('refresh','Aktualisieren','refresh'));
 const stepsButton=button('filter','Schritte ansehen','history','',p.name);
 if(page==='team-start'&&!p.teamId&&!demo){
  const cancel=button('inspect','Abbrechen','','',p.id);
  const title=head('«'+esc(p.name)+'» für ein Team einrichten')+'<p><code>'+esc(p.root)+'</code></p>';
  if(preferred()&&!targetTeam())return targetProblem()+cancel;
  if(!state.account.teams.length)return title+'<p>Für diesen Schritt brauchst du ein eigenes Team. Die Zuordnung zu «Meine Geräte» bleibt erhalten.</p>'+teamActions()+group(cancel);
  if(online)return title+'<p>Trenne die Verbindung zu deinem Ordner, um die Teamrechte festzulegen. Der Ordner bleibt gespeichert und wird erst nach deiner Bestätigung im Konto dem Team zugeordnet.</p>'+
    group(button('team-stop','Ordnerverbindung trennen','lock','primary')+cancel);
  return title+group(button('prepare-team','Teamrechte wählen','team','primary')+cancel);
 }
 if(page==='restart')return head('Ordner neu einrichten')+'<p>Lokale Zuordnung und bisherige Rechte für «'+esc(p.name)+'» verwerfen? Deine Dateien in <code>'+esc(p.root)+'</code> bleiben erhalten. Die Einrichtung beginnt mit neuer Kennung und ohne übernommene Freigaben.</p>'+
   group(button('restart-confirm','Zuordnung verwerfen und neu beginnen','folder','primary')+button('inspect','Abbrechen','','',p.id));
 if(page==='remove'&&p.pending)return head('Änderung verwerfen')+'<p>Die bisherige Zuordnung von «'+esc(p.name)+'» bleibt erhalten.</p>'+
   group(button('remove-confirm','Änderung verwerfen','remove','bad')+button('inspect','Abbrechen','','',p.id));
 if(page==='remove')return head('Zuordnung entfernen')+'<p>«'+esc(p.name)+'» aus der lokalen Liste entfernen? Die Dateien und bestehende Einträge im Konto bleiben erhalten.</p>'+
   group(button('remove-confirm','Lokal entfernen','remove','bad')+button('inspect','Abbrechen','','',p.id));
 const removable=!p.folderStatus||p.folderStatus==='draft'||p.folderStatus==='revoked';
 const remove=online||p.example||!removable?'':button('remove',p.pending?'Änderung verwerfen':'Lokal entfernen','','bad');
 const restart=!state.current&&!demo&&!p.pending&&removable?button('restart','Neu einrichten','folder',p.folderStatus==='revoked'?'primary':''):'';
 if(p.folderStatus==='revoked')return head(esc(p.name),back)+'<p><code>'+esc(p.root)+'</code></p>'+
   '<p class="warn">'+(p.pending?'Im Konto entfernt. Verwirf die vorbereitete Änderung, um die bisherige Zuordnung zu prüfen.':statuses.REVOKED)+'</p>'+group(restart+remove);
 const missing=missingTerms(p).length;
 const connect=online?button('stop','Verbindung trennen','','bad'):!state.current&&(p.setupIssue||state.source==='OFFLINE')?button('refresh','Mit Konto abgleichen','refresh'):
   (!demo||(state.linkedDemo&&p.teamId))&&!state.current&&state.source==='ACCOUNT'?button('connect','Mit Konto verbinden','connect',missing?'':'primary'):'';
 const members=p.members?'<a target="_blank" rel="noopener noreferrer" href="'+esc(p.members)+'">'+icon('team')+'Einladungen im Konto</a>':'';
 const update=!state.current&&p.projectId?(projectOf(p).enabled?button('refresh','Status aktualisieren','refresh'):button('reassign','Teamrechte aktualisieren','key',missing?'primary':'')):'';
 const help=folderHelp(p,online,missing);
 return head(esc(p.name),back)+summary(p)+(help?'<p class="help">'+help+'</p>':'')+
   (!online&&p.fromPrivate?'<p class="warn">Teamwechsel vorbereitet. Die Zuordnung zu «Meine Geräte» bleibt bis zur Bestätigung im Konto erhalten. Du kannst den Wechsel noch verwerfen.</p>':
    !online&&p.pending?'<p class="warn">Neue Teamrechte vorbereitet. Verbinde den Ordner und bestätige den Austausch im Konto. Bis dahin bleiben die bisherigen Rechte dort bestehen.</p>':'')+
   (online&&p.teamId&&state.synced?'<p class="muted">Trenne die Verbindung, um die Teamrechte am Gerät zu aktualisieren.</p>':'')+
   (!state.current&&p.projectId&&projectOf(p).enabled?'<p class="muted">Das Konto zeigt noch eine aktive Verbindung. Aktualisiere nach dem Trennen den Status, um die Teamrechte zu ändern.</p>':'')+
   (!online&&p.folders&&!removable?'<p class="muted">Zum Entfernen oder Neueinrichten die Verbindung unter <a href="'+esc(p.folders)+'" target="_blank" rel="noopener noreferrer">Meine Geräte → Ordner</a> prüfen.</p>':'')+
   group((missing?update+connect:connect+update)+members+
     (!demo&&!p.teamId&&(!state.current||online)&&state.source==='ACCOUNT'?button('team-start','Für ein Team einrichten','team'):'')+stepsButton+restart+remove);
}
function add(){
 if(state.linkedDemo)return head(demo?'1 von 3 · Ordner wählen':'Ordner wählen')+
  '<p>Für diesen Test wird ein Beispielordner auf dem Testgerät angelegt. Deine eigenen Dateien bleiben privat.</p>'+
  group(button('sample','Beispielordner verwenden','folder','primary')+button('projects','Abbrechen'));
 if(preferred()){
  const destination=targetTeam();
  if(!destination)return targetProblem();
  const available=state.records.filter(p=>!removedFolder(p));
  const pending=available.filter(p=>p.teamId===destination.id&&!p.projectId);
  const linked=available.filter(p=>p.teamId===destination.id&&p.projectId);
  const folders=available.filter(p=>!p.teamId&&(!state.current||state.current===p.id));
  const removed=state.records.filter(p=>removedFolder(p)&&p.teamId===destination.id);
  return head('Ordner für «'+esc(destination.name)+'»')+
   '<p class="help">Das Team ist vorausgewählt. Prüfe die Rechte, bevor du im Terminal und im Konto bestätigst.</p>'+
   group(button('pick','Ordner wählen','folder','primary')+button('projects','Zur Ordnerliste','back'))+
   saved(pending,'Einrichtung fortsetzen','inspect','Fortsetzen','connect')+
   saved(linked,'Bereits im Team','inspect','Ansehen','folder')+
   saved(removed,'Im Konto entfernt','inspect','Einrichtung prüfen','folder')+
   saved(folders,'Ordner aus «Meine Geräte» verwenden','team-start','Für ein Team einrichten','team');
 }
 return head(demo?'1 von 3 · Ordner wählen':'Ordner wählen')+
  '<p class="help">Wähle den Ordner auf diesem Gerät. Die Auswahl allein gibt keine Dateien frei.</p>'+
  group(button('pick','Ordner wählen','folder','primary')+(demo?button('sample','Beispielordner verwenden'):'')+button('projects','Abbrechen'))+
  '<h3>So geht es weiter</h3><p class="muted">'+(statuses[state.source]||
    (state.account.teams.length?'Wähle «Meine Geräte» oder «Teamgeräte». Prüfe die Rechte und speichere die Auswahl lokal.':
     'Du kannst den Ordner unter «Meine Geräte» einrichten. Für eine Teamzuordnung erstelle ein eigenes Team im Konto und kehre hierher zurück.'))+'</p>'+
  (!state.account.teams.length?teamActions():'')+
  (demo?'<p class="muted">Der Ordnerdialog öffnet sich auf deinem Computer. Mit dem Beispielordner kannst du alles ohne eigene Dateien testen.</p>':'');
}
const maxTime=52560000;
const units=[[1,'Minuten'],[60,'Stunden'],[1440,'Tage']];
const timeLabel=m=>m==='unlimited'?'Unbegrenzt · bis zum Widerruf':
 m%1440===0?(m/1440)+(m===1440?' Tag':' Tage'):m%60===0?(m/60)+(m===60?' Stunde':' Stunden'):m+(m===1?' Minute':' Minuten');
const duration=k=>{
 const pick=draft.times[k];
 if(!pick)return undefined;
 if(pick.choice==='unlimited')return 'unlimited';
 return pick.choice==='custom'?Number(pick.amount)*pick.unit:Number(pick.choice);
};
function timeInput(k,label,inherit=false){
 const v=draft.times[k]||{choice:'default'};
 const selected=v.choice;
 const id=k==='base'?'minutes':'duration-'+k;
 const options=(inherit?[['default','Standard']]:[]).concat([['15','15 Min.'],['60','1 Stunde'],['240','4 Stunden'],['1440','1 Tag'],['custom','Eigene Dauer'],['unlimited','Unbegrenzt']]);
 const custom=selected==='custom'?'<span class="period-input"><input type="number" inputmode="numeric" data-amount="'+k+
   '" id="amount-'+k+'" min="1" max="'+Math.floor(maxTime/v.unit)+'" step="1" required value="'+esc(v.amount)+'" aria-label="Dauer · '+esc(label)+'">'+
   '<select id="unit-'+k+'" data-unit="'+k+'" aria-label="Einheit · '+esc(label)+'">'+
   units.map(([n,txt])=>option(n,txt,n===v.unit)).join('')+'</select></span>':'';
 return '<span class="period"><select id="'+id+'" data-time="'+k+'" aria-label="'+esc(label)+'">'+
   options.map(([value,txt])=>option(value,txt,value===selected)).join('')+'</select>'+custom+'</span>';
}
function privateRights(){
 return '<h3>Dein Zugriff</h3><div class="private-options"><label>Rechte<select id="private-role">'+
  option('reader','Nur lesen',draft.privateRole==='reader')+option('developer','Lesen & Schreiben',draft.privateRole==='developer')+
  '</select></label><div><label for="minutes">Dauer ab Verbindung</label>'+timeInput('base','Dauer ab Verbindung')+'</div></div>'+
  '<p class="muted">'+(draft.privateRole==='developer'?'Du bestätigst jede Änderung am Gerät. ':'')+
  (duration('base')==='unlimited'?'Ohne Zeitlimit. Du kannst die Verbindung jederzeit trennen.':'Nach Ablauf trennt 0ps die Verbindung automatisch.')+'</p>';
}
function period(m){
 if(['15','60','240','1440','unlimited'].includes(String(m)))return {choice:String(m)};
 const unit=m%1440===0?1440:m%60===0?60:1;
 return {choice:'custom',amount:String(m/unit),unit};
}
function editRights(p,key){
 const project=projectOf(p),roles={},times={base:period(p.limits.minutes)};
 for(const m of team(p.teamId).members){
   const old=p.limits.people.find(row=>row.id===m.id);
   if(!old||project.restricted?.includes(m.id))continue;
   const term=project.terms?.find(row=>row.id===m.id);
   roles[m.id]=m.role==='reader'||term?.role==='reader'?'reader':old.role;
   if(old.minutes!==undefined)times[m.id]=period(old.minutes);
 }
 return {key,name:p.name,root:p.root,teamId:p.teamId,projectId:p.projectId,roles,times};
}
function rights(){
 const t=team(draft.teamId),project=projectOf(draft);
 const rows=t?.members.map(m=>{
  const level=draft.roles[m.id]||'none';
  const restricted=project?.restricted?.includes(m.id);
  const writable=m.role==='developer'&&project?.terms?.find(row=>row.id===m.id)?.role!=='reader';
  const term=project?.terms?.find(row=>row.id===m.id);
  const match=term&&level===term.role&&(duration(m.id)??duration('base'))===term.minutes;
  const copy=term&&!restricted&&!match?button('use-term','Aus Konto übernehmen','','',m.id):'';
  return [esc(m.name)+'<small>'+(m.role==='developer'?'Entwicklung':'Nur lesen')+'</small>'+accountLabel(project,m.id)+copy,
  restricted?'<span class="muted">Gesperrt</span>':'<select id="role-'+m.id+'" data-member="'+m.id+'" aria-label="Anfragerecht für '+esc(m.name)+'">'+
   (writable?['none','reader','developer']:['none','reader']).map(value=>option(value,role(value),level===value)).join('')+'</select>',
  level==='none'?'<span class="muted" aria-label="Kein Zugriff">–</span>':timeInput(m.id,'Maximale Dauer für '+m.name,true)];
 });
 return '<div class="team-options"><div>'+(project?'<strong>Team</strong><p>'+esc(t.name)+'</p>':
  '<label for="team">Team</label><select id="team" aria-label="Team">'+
  state.account.teams.map(g=>option(g.id,g.name,g.id===draft.teamId)).join('')+'</select>')+'</div>'+
  (rows?.length?'<div><label for="minutes">Standarddauer je Freigabe</label>'+timeInput('base','Standarddauer je Freigabe')+'</div>':'')+'</div>'+
  '<p class="help">Die strengere Grenze aus Gerät und Konto gilt. Bei «Automatisch» startet das Mitglied den Zugriff selbst.</p>'+
  (!rows?.length?'<p class="muted">Noch keine Mitglieder mit Anfragerecht.</p>':
  (demo?'':'<p class="muted">Vor der Bestätigung siehst du im Konto die vollständigen E-Mail-Adressen.</p>')+
  '<div class="row"><h2>Wer darf auf diesen Ordner zugreifen?</h2>'+(rows.length>1?button('readers','Alle auf Lesen setzen'):'')+'</div>'+
  table(['Mitglied · Teamrolle','Maximale Rechte','Maximale Dauer'],rows,'people')+
  '<p class="help">Die persönliche Dauer ersetzt den Standard. «Unbegrenzt» gilt bis zum Widerruf oder Trennen.</p>'+
  '<p class="muted">Schreiben erfordert die Teamrolle «Entwicklung» und deine Bestätigung am Gerät. Neue Mitglieder haben zunächst keinen Zugriff.</p>');
}
function configure(){
 if(draft.projectId)return head('1 von 2 · Teamrechte aktualisieren')+'<p><strong>'+esc(draft.name)+'</strong> · <code>'+esc(draft.root)+'</code></p>'+
  rights()+group(button('review','Auswahl prüfen','check','primary')+button('projects','Abbrechen'));
 const has=state.account.teams.length, priv=!draft.teamId&&!draft.reselect&&!draft.chooseTeam;
 const picker='<div class="team-options"><div><label for="team">Team wählen</label><select id="team" required><option disabled selected value="">Bitte wählen</option>'+
   state.account.teams.map(g=>option(g.id,g.name,false)).join('')+'</select></div></div>';
 const form='<p><code>'+esc(draft.root)+'</code></p><label><strong>'+(draft.teamId||draft.teamOnly?'Projektname':'Name')+'</strong><input required id="name" type="text" maxlength="60" autocomplete="off" value="'+esc(draft.name)+'"></label>';
 if(draft.teamOnly)return head(draft.fromPrivate?'Eigenen Ordner für ein Team einrichten':'Teamprojekt einrichten')+
  form+(draft.fromPrivate?'<p class="muted">Die Zuordnung zu «Meine Geräte» bleibt bis zur Bestätigung im Konto erhalten. Lege die Rechte für das Team neu fest.</p>':'')+
  (draft.teamId?rights():has?picker:'<p class="warn">Kein eigenes Team verfügbar. Prüfe die Anmeldung und die Teamleitung.</p>')+teamActions()+
  group((draft.teamId?button('review','Auswahl prüfen','check','primary'):'')+
    (draft.fromPrivate?'':button('add','Anderen Ordner wählen','back'))+button('projects','Abbrechen'));
 return head(demo?'2 von 3 · Zuordnung und Rechte':'Zuordnung und Rechte')+form+
  '<fieldset><legend>Wo möchtest du den Ordner einrichten?</legend>'+
  '<label class="choice"><input type="radio" name="area" value="private" '+(priv?'checked':'')+'>Meine Geräte<small>Nur für dein Konto. Der Ordner erscheint in keinem Team.</small></label>'+
  '<label class="choice"><input type="radio" name="area" value="team" '+(draft.teamId||draft.chooseTeam?'checked':'')+(has?'':' disabled')+'>Teamgeräte<small>'+
   (has?'Als Projekt im gewählten Team. Du bestimmst Rechte und Dauer für jede Person.':statuses[state.source]||'Erstelle ein eigenes Team im Konto. Der gewählte Ordner bleibt hier erhalten.')+'</small></label></fieldset>'+
  (draft.chooseTeam?picker:'')+
  (draft.reselect||draft.chooseTeam?'':priv?privateRights():rights())+teamActions()+
  group((draft.reselect||draft.chooseTeam?'':button('review','Auswahl prüfen','check','primary'))+button('add','Anderen Ordner wählen','back')+button('projects','Abbrechen'));
}
function proposal(){
 const base={name:draft.name.trim(),key:draft.key};
 const minutes=duration('base');
 if(!draft.teamId)return {...base,privateRole:draft.privateRole,privateMinutes:minutes};
 const people=team(draft.teamId).members.filter(m=>['reader','developer'].includes(draft.roles[m.id])).map(({id})=>
  ({id,role:draft.roles[id],...(draft.times[id]?{minutes:duration(id)}:{})}));
 return {...base,teamId:draft.teamId,limits:{minutes,people}};
}
function review(){
 return head(draft.projectId?'2 von 2 · Teamrechte prüfen':demo?'3 von 3 · Zuordnung prüfen':'Zuordnung prüfen')+
  summary({...proposal(),root:draft.root,projectId:draft.projectId})+
  (draft.fromPrivate?'<p>Das Team erhält erst nach der Bestätigung im Konto die neue Zuordnung. Bis dahin kannst du den Wechsel verwerfen.</p>':'')+
  (draft.projectId?'<p>Das Projekt bleibt erhalten. Die neue Zuordnung ersetzt die bisherige erst nach Bestätigung im Konto.</p>':'')+
  '<p class="help">'+(state.linkedDemo?'Du speicherst die Auswahl zunächst auf dem Testgerät.':demo?'Im Testkonto wird nur die Zuordnung simuliert. Es werden keine Dateien übertragen.':statuses[state.source]||
    'Die Zuordnung bleibt auf diesem Gerät. Nach dem Speichern kannst du den Ordner mit deinem Konto verbinden.')+'</p>'+
  (draft.teamId?'<p class="muted">Das Speichern erteilt noch keinen Dateizugriff.</p>':'')+
  group(button('save',demo&&!state.linkedDemo?'Im Testkonto speichern':'Lokal speichern','check','primary')+button('configure','Zurück','back')+button('projects','Abbrechen'));
}
function progress(){
 const bar=$('progress');
 const p=page==='inspect'&&state.records.find(r=>r.id===selected);
 const step=p?(state.current===p.id?5:4):({add:1,configure:2,review:3})[page];
 bar.hidden=!!(demo||removedFolder(p)||draft.projectId||!step||(p&&state.current&&state.current!==p.id));
 if(bar.hidden)return;
 const last=(p||draft).teamId||draft.teamOnly||page==='add'&&preferred()?'Team':'Konto';
 bar.innerHTML=['Ordner','Zugriff','Prüfen','Terminal',last].map((name,i)=>
  '<li'+(i+1===step?' aria-current="step"':i+1<step?' class="done"':'')+'>'+(i+1)+' <span>'+name+'</span></li>').join('');
}
// Only a pending, local terminal question starts the countdown. The status
// endpoint cannot answer it. Late status responses never restore a closed prompt.
async function connectAtDevice(id){
 const p=state.records.find(r=>r.id===id);
 const panel=$('prompt'),title=$('prompt-title'),help=$('prompt-help'),clock=$('clock');
 const previous=document.title;
 let active=true,poll,ticker,deadline=0;
 const label=text=>{title.innerHTML=icon('terminal')+esc(text);document.title=text+' · 0ps'};
 const tick=()=>{
  const seconds=Math.max(0,Math.ceil((deadline-Date.now())/1000));
  clock.textContent=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  if(!seconds){help.hidden=true;label('Zeit abgelaufen · Status wird geprüft');clearInterval(ticker)}
 };
 const check=async()=>{
  try{
   const {confirmation}=await api('confirmation');
   if(!active||!access)return;
   if(confirmation?.id===id&&!deadline){
    deadline=confirmation.until;
    label('Jetzt im Terminal bestätigen');
    help.hidden=false;
    ticker=setInterval(tick,500);tick();
   }else if(!confirmation&&deadline){
    clearInterval(ticker);clock.textContent='';help.hidden=true;
    label('Verbindungsstatus wird geprüft');
    return;
   }
  }catch{/* The original request reports the authoritative result. */}
  if(active&&access)poll=setTimeout(check,deadline?1000:400);
 };
 panel.hidden=false;help.hidden=true;
 $('prompt-info').textContent=p.name+' · '+(p.teamId?'Team «'+teamName(p)+'»':'Meine Geräte');
 label('Ordner und Konto werden geprüft');
 title.focus({preventScroll:true});window.scrollTo(0,0);
 view.inert=true;document.querySelector('nav').inert=true;
 // Avoid a second request for immediate validation errors.
 poll=setTimeout(check,180);
 try{return await api('connect',{id})}
 finally{
  active=false;clearTimeout(poll);clearInterval(ticker);
  document.title=previous;clock.textContent='';panel.hidden=true;
  view.inert=false;document.querySelector('nav').inert=false;
 }
}
let lastConnection='';
function paint(focus=''){
 document.querySelectorAll('[data-go]').forEach(el=>{if(el.dataset.go===tab)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current')});
 $('identity').textContent=demo?'Alex · Testkonto':state.account.email||'Lokales Profil';
 $('machine').innerHTML=icon('device')+esc(state.device);
 progress();
 const result=connection();
 if(lastConnection!==result){
  $('connection').innerHTML=result;
  lastConnection=result;
 }
 const content=({steps,projects,add,configure,review,inspect:details,remove:details,restart:details,'team-start':details})[page]();
 view.innerHTML='<section class="'+(page==='steps'||page==='projects'?'':'narrow')+'">'+content+'</section>';
 if(focus)$(focus)?.focus({preventScroll:true});
}
function navigate(to){
 page=to;tab=['steps','projects','add'].includes(to)?to:to==='inspect'||to==='remove'||to==='restart'||to==='team-start'||draft.projectId?'projects':'add';
 paint();view.querySelector('h2')?.focus({preventScroll:true});window.scrollTo(0,0);
}
async function move(action,id){
 notice();
 returningFromTeams=false;
 if(['add','steps','projects'].includes(action)&&draft.key){await api('discard');draft={}}
 if(['steps','projects','add'].includes(action)){
  filter='';state=await api(state.linkedDemo?'refresh':'state');navigate(action);
 }else if(action==='without-team'){
  ignorePreferred=true;navigate(page);
 }else if(action==='reload-teams'){
  await reloadTeams();
 }else if(action==='refresh'){
  state=await api('refresh');uncertain=false;paint();notice(statuses[state.source]||'Aktualisiert.',statuses[state.source]?'warn':'ok');
 }else if(action==='pick'||action==='sample'){
  if(action==='pick')notice('Wähle den Ordner im Dialog auf deinem Computer.','muted');
  const choice=await api(action);
  notice();
  if(choice.existing){
   state=choice.state;selected=choice.existing;
   const p=state.records.find(row=>row.id===selected);
   if(!p)throw Error('CHANGED');
   if(removedFolder(p)){navigate('inspect');return}
   if(preferred()&&!targetTeam()){navigate('add');return}
   if(preferred()&&!p.teamId){navigate('team-start');return}
   if(preferred()&&preferred()!==p.teamId){
    navigate('add');notice('Dieser Ordner gehört bereits zu einem anderen Team. Prüfe die Zuordnung in der Ordnerliste.');
    return;
   }
   navigate('inspect');
   notice('Ordner gefunden. Du kannst die Einrichtung hier fortsetzen.','ok');
   return;
  }
  draft=newDraft(choice);navigate('configure');
 }else if(action==='reassign'){
  const result=await api('reassign',{id:selected});
  state=result.state;
  draft=editRights(state.records.find(p=>p.id===selected),result.key);navigate('configure');
 }else if(action==='use-term'){
  const project=projectOf(draft),term=project?.terms?.find(row=>row.id===id);
  if(page!=='configure'||!term||project.restricted?.includes(id))throw Error('TEAM');
  draft.roles[id]=term.role;draft.times[id]=period(term.minutes);
  paint('role-'+id);notice('Rechte und Dauer übernommen. Bitte prüfe die Auswahl.','ok');
 }else if(action==='readers'){
  for(const m of team(draft.teamId).members)if(!projectOf(draft)?.restricted?.includes(m.id))draft.roles[m.id]='reader';
  paint();
 }else if(action==='review'){
  if(draft.reselect||draft.chooseTeam||(draft.teamOnly&&!team(draft.teamId)))throw Error('TEAM');
  if(!draft.name.trim()){notice('Bitte gib einen Namen ein.');$('name')?.focus();return}
  for(const field of view.querySelectorAll('input[type="number"]')){
    if(!field.reportValidity())return;
  }
  navigate('review');
 }else if(action==='save'){
  state=await api('save',proposal());selected=state.records[0].id;draft={};navigate('inspect');
  const p=state.records[0];
  notice('«'+p.name+'» '+(demo&&!state.linkedDemo?'im Testkonto gespeichert.':'lokal gespeichert. Noch nicht verbunden.'),'ok');
 }else if(action==='inspect'){selected=id;navigate('inspect')}
 else if(action==='filter'){filter=id;navigate('steps')}
 else if(action==='team-start'||action==='team-stop'||action==='prepare-team'){
  if(action==='team-start'&&id)selected=id;
  const p=state.records.find(r=>r.id===selected);
  if(demo||!p||p.teamId||(action!=='team-start'&&page!=='team-start'))throw Error('INVALID');
  if(action==='team-stop'){
   state=await api('stop',{id:p.id});navigate('team-start');
   notice('Ordnerverbindung getrennt.','ok');
  }
  if(state.current||!state.account.teams.length||(preferred()&&!targetTeam()))navigate('team-start');
  else await prepareTeam(p.id);
 }else if(action==='restart-confirm'){
  if(page!=='restart')throw Error('INVALID');
  const result=await api('restart',{id:selected});
  state=result.state;draft=newDraft(result);selected='';navigate('configure');
  notice('Lege die Rechte neu fest. Deine Dateien bleiben erhalten.','ok');
 }else if(action==='remove-confirm'){
  const pending=state.records.find(p=>p.id===selected)?.pending;
  state=await api('remove',{id:selected});navigate('projects');notice(pending?'Änderung verworfen.':'Lokale Zuordnung entfernt.','ok');
 }else if(action==='connect'||action==='stop'){
  const updated=!demo&&action==='connect'?await connectAtDevice(selected):await api(action,{id:selected});
  if(!state)return;
  state=updated;uncertain=false;notice();navigate('inspect');
  if(action==='stop')notice('Verbindung getrennt. Die lokale Zuordnung bleibt gespeichert.','ok');
 }else if(action==='configure'||action==='remove'||action==='restart')navigate(action);
}
function failure(e,action){
 const message=Object.hasOwn(statuses,e.message)?statuses[e.message]:statuses.FAILED;
 const prefix=action==='connect'?'Verbindung nicht bestätigt. ':action==='save'?'Speichern nicht bestätigt. ':'';
 notice(prefix+message,e.message==='CANCELLED'?'warn':'bad');
 if(['PRIVATE_FOLDER','DUPLICATE'].includes(e.message))$('notice').insertAdjacentHTML('beforeend',' '+button('projects','Zur Ordnerliste','folder'));
 $('notice').focus();
}
// On touch screens blurring the numeric editor may scroll the button out
// from underneath the pointer. Keep input focus until click or validation.
view.addEventListener('mousedown',e=>{
 if(e.button===0&&e.target.closest('button[data-do="review"]')&&document.activeElement?.matches('input[type=number]'))e.preventDefault();
});
document.addEventListener('click',async e=>{
 if(e.target.closest('a[data-team-setup]')){returningFromTeams=true;return}
 const el=e.target.closest('button[data-go],button[data-do]');
 if(!state||!el||busy)return;
 busy=true;view.setAttribute('aria-busy','true');el.disabled=true;
 try{await move(el.dataset.go||el.dataset.do,el.dataset.id)}catch(err){
  if(state&&el.dataset.do==='save'&&err.message==='TEAM'&&draft.teamId&&!draft.projectId){
   // Keep the selected folder but require a new, explicit review of the rights.
   draft.roles={};draft.times={base:{choice:'15'}};
   navigate('configure');
   try{await reloadTeams()}catch{}
  }
  if(state&&['connect','restart-confirm','remove-confirm','reassign','team-start'].includes(el.dataset.do)&&['PROJECT_CONFLICT','TEAM','LIMIT','OFFLINE','LOGIN','IN_ACCOUNT','REVOKED','REVOKED_LINKED','CHANGED'].includes(err.message)){
   try{const updated=await api('state');if(state){state=updated;navigate('inspect')}}catch{}
  }
  if(state)failure(err,el.dataset.do);
 }
 finally{el.disabled=false;busy=false;view.removeAttribute('aria-busy')}
});
view.oninput=e=>{
 const el=e.target;
 if(page==='configure')notice();
 if(el.id==='name')draft.name=el.value;
 if(el.dataset.amount)draft.times[el.dataset.amount].amount=el.value;
};
view.onchange=e=>{
 const el=e.target;
 if(el.id==='filter'){filter=el.value;paint('filter')}
 if(el.name==='area'||el.id==='team'){
  draft.reselect=false;
  draft.chooseTeam=el.name==='area'&&el.value==='team'&&state.account.teams.length>1;
  draft.teamId=el.id==='team'?el.value:el.value==='team'&&!draft.chooseTeam?state.account.teams[0].id:'';
  draft.roles={};draft.privateRole='reader';draft.times={base:{choice:'15'}};paint();
  (el.name==='area'?view.querySelector('[name="area"]:checked'):$('team'))?.focus({preventScroll:true});
 }
 if(el.id==='private-role'){draft.privateRole=el.value;paint(el.id)}
 if(el.dataset.member){
  const id=el.dataset.member;
  draft.roles[id]=el.value;
  if(el.value==='none')delete draft.times[id];
  paint(el.id);
 }
 if(el.dataset.time){
  const k=el.dataset.time,choice=el.value;
  if(choice==='default')delete draft.times[k];
  else draft.times[k]={choice,amount:'',unit:1};
  paint(choice==='custom'?'amount-'+k:el.id);
  if(choice==='custom')$('amount-'+k).scrollIntoView({block:'nearest'});
 }
 if(el.dataset.unit){
  const k=el.dataset.unit;
  draft.times[k].unit=Number(el.value);
  $('amount-'+k).max=String(Math.floor(maxTime/draft.times[k].unit));
 }
};
(async()=>{
 const ticket=location.hash.slice(1);
 history.replaceState(null,'','/');
 try{
  const saved=demo?sessionStorage.getItem('0ps-demo'):null;
  if(saved){access=saved;try{state=await api('state')}catch{access=''}}
  if(!access){
    access=(await send('/open',demo?'demo':ticket)).access;
    if(demo)sessionStorage.setItem('0ps-demo',access);
    else window.addEventListener('pagehide',()=>{
      fetch('/close',{method:'POST',keepalive:true,credentials:'omit',redirect:'error',
       headers:{'content-type':'application/json','x-0ps-project':access}}).catch(()=>{});
      access='';state=null;$('prompt').hidden=true;$('progress').hidden=true;view.textContent='Sitzung beendet.';$('identity').textContent='';$('connection').replaceChildren();notice();
    },{once:true});
    state=await api('state');
  }
  if(state.linkedDemo)state=await api('refresh');
  view.removeAttribute('aria-busy');
  // A saved folder is found in the list, even when it has earlier log entries.
  navigate(demo?(state.linkedDemo?'projects':'steps'):preferred()||!state.records.length?'add':'projects');
  async function accountReturned(){
    if(document.hidden||busy||!state)return;
    if(returningFromTeams&&['add','configure','team-start'].includes(page)){
      busy=true;
      try{await reloadTeams()}catch(e){if(state)failure(e)}
      finally{busy=false}
      return;
    }
    if(!['inspect','projects','steps'].includes(page))return;
    if(!state.linkedDemo&&!state.records.some(p=>p.id===state.current&&p.teamId))return;
    // A team invitation or handoff may have been confirmed in another tab.
    // Read its receipt, never submit or overwrite an unfinished form.
    const prior=state;
    busy=true;
    try{
      const refreshed=await api('refresh');
      if(state===prior){state=refreshed;uncertain=false;notice();paint()}
    }catch(e){if(state===prior)failure(e)}
    finally{busy=false}
  }
  if(state.linkedDemo||!demo){
    window.addEventListener('focus',accountReturned);
    document.addEventListener('visibilitychange',accountReturned);
  }
  if(!demo)setInterval(async()=>{
    if(!state?.current||busy)return;
    try{
      const prior=state,result=await api('state');
      if(busy||state!==prior)return;
      const changed=uncertain||state.steps.at(-1)?.at!==result.steps.at(-1)?.at||state.current!==result.current;
      if(uncertain){notice();uncertain=false}
      state=result;
      if(changed&&['steps','inspect','projects'].includes(page))paint();
      if(!state.current)notice(state.steps.at(-1)?.action==='Freigabe abgelaufen'?
        'Freigabe abgelaufen. Die Verbindung wurde getrennt.':'Verbindung beendet. Prüfe das Terminal und verbinde den Ordner bei Bedarf erneut.','warn');
    }catch(e){
      if(busy||!state?.current||uncertain)return;
      uncertain=true;
      if(['steps','inspect','projects'].includes(page))paint();
      notice('Der Verbindungsstatus konnte nicht geprüft werden. Prüfe das Terminal.','bad');
    }
  },3000);
 }catch(e){view.textContent='';failure(e)}
})();
`;
