import { FAVICON } from "./support-brand.js";
import { panelScript } from "./project-actions.js";

// Same glyphs and HTML table rhythm as the account portal, also available offline.
const symbols:Record<string,string>={
  terminal:"M2 4h20v16H2ZM6 8l4 4-4 4m7 0h5",
  history:"M3 4v5h5M3 9a9 9 0 1 1 .4 7M12 7v6l4 2",
  folder:"M2 5h7l3 3h10v12H2ZM2 11h20",
  connect:"M9 14l6-6m-1 7-5 5a4 4 0 0 1-6-6l4-4m3-1 5-5a4 4 0 0 1 6 6l-4 4",
  device:"M2 4h20v13H2ZM12 17v4m-5 0h10",
  key:"M7 10a4 4 0 1 1 0-8 4 4 0 0 1 0 8ZM10 9l11 11m-4-4 3-3m-6 0 3-3",
  check:"M3 12l6 6L21 6",
  open:"M14 3h7v7m0-7L11 13M10 5H4v15h15v-6",
  alert:"M12 3 1 21h22L12 3Zm0 6v5m0 3v1",
  refresh:"M21 3v6h-6m6 0A9 9 0 0 0 4 8M3 21v-6h6m-6 0a9 9 0 0 0 17 1",
  mode:"M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11Z",
  back:"M20 12H4m7-7-7 7 7 7",
  team:"M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 21a7 7 0 0 1 14 0M16 5a4 4 0 0 1 0 7M18 15q4 1 4 6",
  lock:"M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2"
};
export function projectPage(nonce:string,demo:boolean,previewOrigin?:string){
  const title=demo?"Projekte":"Ordner und Teamprojekte";
  const target=demo?(previewOrigin?previewOrigin+"/teams":process.env.OPS_INVITATION_DEMO_URL):"";
  const invitations=/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/teams$/.exec(target||"");
  const icon=(name:string)=>'<svg width="1.1em" height="1.1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="'+symbols[name]+'"/></svg>';
  return `<!doctype html><html lang="de-CH"><head>
<meta charset="utf-8"><title>${title} · 0ps</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<link rel="icon" href="${FAVICON}">
<style nonce="${nonce}">
:root{color-scheme:dark;--bg:#111;--fg:#eee;--muted:#b5b5b5;--line:#555;--link:#75b5ff;--ok:#81d99a;--active:#d19dff;--warn:#ffca85;--bad:#ff98a6;--hover:#232323}
:root[data-light]{color-scheme:light;--bg:white;--fg:#151515;--muted:#555;--line:#b9b9b9;--link:#075cae;--ok:#19693b;--active:#783ba5;--warn:#864500;--bad:#a20629;--hover:#f4f4f4}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 Arial,Helvetica,sans-serif;overflow-wrap:anywhere}
main{max-width:78rem;width:94%;margin:auto;padding:10px 0 36px}
header,.row,.group,nav,footer{display:flex;gap:4px 20px;align-items:center;flex-wrap:wrap}
header,nav,footer,.rule{border-bottom:1px solid var(--line)}
header{min-height:57px;padding-bottom:6px}
.brand{display:flex;align-items:center;gap:10px;font:bold 24px monospace}
.tag{padding-left:14px;border-left:1px solid var(--line);color:var(--active);font-weight:600}
header .right,nav .right,.row .right{margin-left:auto}
.row{justify-content:space-between;margin:12px 0}
.row h2,.row p,.row h1{margin:0}
h1{font-size:clamp(1.4rem,3vw,1.9rem);line-height:1.25;margin:20px 0 10px}
h2,legend{font-size:1.19rem;font-weight:bold;margin:18px 0 6px}
h2[tabindex="-1"]:focus{outline:none}
h3{font-size:1rem;margin:16px 0 4px}
p{margin:7px 0}p.help{max-width:82ch}svg{vertical-align:-.18em;flex:none;margin-right:5px}
small,.muted,footer{color:var(--muted);font-size:.94rem}
small{display:block}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}
button,input,select{font:inherit;max-width:100%;accent-color:var(--active);border-radius:0}
a,button{color:var(--link);text-underline-offset:3px}
button{min-height:44px;border:0;background:none;padding:4px 0;cursor:pointer;text-decoration:underline;text-align:left}
button:disabled{opacity:.65;cursor:default}
button:focus-visible,a:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid var(--active);outline-offset:2px}
header button,nav button,nav a{white-space:nowrap;text-decoration:none}
nav a{display:flex;align-items:center;min-height:44px}
nav button{border-bottom:3px solid transparent;margin-bottom:-1px}
nav button[aria-current]{border-color:var(--active);color:var(--active);font-weight:bold}
a:hover,button:hover{text-decoration:underline}
a.primary{font-weight:bold}
button.primary{color:var(--active);font-weight:bold;text-decoration:none}
button.primary:hover{color:var(--fg)}
nav .right{font-weight:bold;text-decoration:underline}
select,input[type=text],input[type=number]{min-height:44px;padding:8px 9px;border:1px solid var(--line);color:var(--fg);background:var(--bg);min-width:0}
select{max-width:min(100%,24rem)}
input[type=text]{display:block;margin-top:8px;width:28rem}
input[type=radio]{width:1.15rem;height:1.15rem;vertical-align:-.2rem;margin:0 8px 0 0}
fieldset{padding:0;margin:0;min-width:0;border:none}
legend{padding:0;margin-bottom:10px}
.choice{display:block;padding:10px 12px;border:1px solid var(--line);cursor:pointer}
.choice+.choice{border-top:0}
.choice small{margin-left:27px}
.choice:has(:checked){color:var(--active);font-weight:bold;box-shadow:inset 3px 0 var(--active)}
.choice small{font-weight:normal}
.choice:has(:disabled){cursor:default;color:var(--muted)}
table{width:100%;border-collapse:collapse;margin:10px 0 16px;table-layout:fixed}
td,th{text-align:left;vertical-align:middle;padding:10px 12px;border:1px solid var(--line)}
th{font-weight:600}

td:has(button){padding-top:1px;padding-bottom:1px}
td a{display:inline-flex;align-items:center;min-height:44px;max-width:100%}
.log tr>*:nth-child(1){width:15%;font-variant-numeric:tabular-nums}
.log tr>*:nth-child(2){width:31%}
.log tr>*:nth-child(3){width:33%}
.log tr>*:nth-child(4){width:21%}
.projects tr>*:first-child{width:32%}
.projects tr>*:last-child{width:21%}
.summary tr th{width:31%}
section{margin-top:20px}
section.narrow{max-width:54rem}
.saved-folder{display:flex;align-items:center;flex-wrap:wrap;gap:2px 1rem;padding:12px 0;border-top:1px solid var(--line)}
.saved-folder>div{flex:1 1 17rem;min-width:0}
.saved-folder button{max-width:100%;overflow-wrap:anywhere}
.line{display:block;border-bottom:1px solid var(--line);padding:10px 0}
.toolbar{display:flex;align-items:center;gap:6px 18px;flex-wrap:wrap;margin-top:18px;padding-top:12px;border-top:1px solid var(--line)}
#progress{max-width:54rem;display:flex;gap:6px;list-style:none;padding:0;margin:20px 0;font-size:.94rem}
#progress li{flex:1;border-top:3px solid var(--line);padding:8px 0;color:var(--muted)}
#progress .done{border-color:var(--active)}
#progress [aria-current]{color:var(--active);font-weight:bold;border-color:currentColor}
#prompt{max-width:54rem;border-block:1px solid var(--line);padding:4px 0 12px;margin:16px 0}
#prompt h2{color:var(--warn);font-size:1.32rem}
#prompt kbd{font:600 1em monospace;color:var(--active)}
#clock{font-variant-numeric:tabular-nums;font-size:1.28rem;color:var(--warn);font-weight:bold}
#prompt p{max-width:68ch}
#prompt-help span{display:inline-block;margin:.25rem 1.1rem .25rem 0}
#view[inert] :is(.toolbar,.row,.help,.muted,.warn){display:none}
#view .summary :is(th,td){padding-block:.75rem;border:0;border-bottom:1px solid var(--line)}
#view .summary th{padding-inline-start:0}
#view .summary td{padding-inline-end:0}
#view .summary tr:first-child>*{border-top:1px solid var(--line)}
#view[inert] .summary tr:first-child>*{border-top:0}
#view[inert] section{margin-top:0}
#view[inert] .summary{margin-top:0}
#view .choice{border-inline:0;line-height:1.5}
#view button.primary:is(:hover,:focus-visible){color:var(--active);text-decoration:underline}
#view .choice:has(input:not(:disabled)):hover{color:var(--active)}
@media(max-width:34rem){
 #view .summary tr{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:.65rem 0;border-bottom:1px solid var(--line)}
 #view .summary tr :is(th,td){width:auto;border:none;padding:0;line-height:1.5}
 #view .summary th{font-size:.94rem;color:var(--muted)}
}
#connection{max-width:54rem}
#connection a{font-weight:600}
@media(max-width:38rem){
 #progress li{flex:0 1 1.75rem;text-align:center}
 #progress [aria-current]{flex:1 0 7.75rem;text-align:left}
 #progress li:not([aria-current]) span{position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden}
}
#notice:not(:empty){margin:14px 0;font-weight:600}
#notice:empty{margin:0}
.connection{border-bottom:1px solid var(--line);padding:0 0 12px;margin:16px 0 0;display:flex;align-items:center;gap:6px 20px;flex-wrap:wrap}
.connection div{flex:1 1 24rem;min-width:0}
.connection p{margin:3px 0 0;max-width:78ch}
.connection a{display:inline-flex;align-items:center;min-height:44px;max-width:100%}
.connection button{margin:0}
.connection+section{margin-top:14px}
footer{border:0;border-top:1px solid var(--line);margin-top:24px;min-height:45px;justify-content:space-between}
code{font-size:.94em;white-space:normal}
.private-options,.team-options{display:grid;grid-template-columns:minmax(0,16rem) minmax(0,19rem);gap:18px;margin:10px 0 14px}
.team-options{margin-top:17px}
.private-options label,.team-options label{display:block;font-weight:bold}
.private-options select,.team-options select{display:block;width:100%;margin-top:8px;font-weight:normal}
.period{display:block;min-width:0}
.period-input{display:grid;grid-template-columns:minmax(4rem,1fr) minmax(6rem,1.45fr);gap:8px;max-width:18rem;margin-top:8px}
.period-input input,.period-input select{margin:0;width:100%}
.people tr>*:first-child{width:29%}
.people tr>*:nth-child(2){width:34%}
.people select{width:100%}
.people small{font-weight:normal}
.summary hr{border:none;border-top:1px solid var(--line);margin:9px 0}
@media(max-width:780px){
 .log tr>*:nth-child(1){width:19%}
 main{width:auto;margin:0 15px}
 td,th{padding:8px}
 header,.row,.group,nav{column-gap:14px}
}
@media(max-width:650px){
 header{column-gap:9px;min-height:49px}
 .tag{padding-left:9px;font-size:.89rem}
 .brand{font-size:20px;gap:6px}.brand img{width:29px;height:29px}
 .log thead,.projects thead{position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden}
 table.log,table.projects,.log tbody,.projects tbody{display:block}
 .log tr,.projects tr{display:grid;grid-template-columns:minmax(0,1fr) auto;border-block-start:1px solid var(--line);padding:10px 0;gap:8px}
 .log tr>*:nth-child(n),.projects tr>*:nth-child(n){padding:0;width:auto;border:0;min-width:0}
 .log tr>*:first-child{grid-area:1/2;font-size:.87rem;color:var(--muted);text-align:right}
 .log tr>*:nth-child(2){grid-area:1/1}
 .log tr>*:nth-child(3){grid-row:2;grid-column:1/-1}
 .log tr>*:last-child{grid-row:3;grid-column:1/-1;font-size:.94rem}
 .projects tr>*:nth-child(2){grid-row:2;grid-column:1/-1;color:var(--muted)}
 .projects tr>*:last-child{grid-column:2;grid-row:1}
 .log small,.log td:nth-child(3){font-size:.9rem}
 .log td:nth-child(3) small{display:inline}
 .log td:nth-child(3) small:before{content:" · "}
 .summary tr th{width:36%}
 .row{row-gap:6px}
 table.people,.people tbody{display:block}
 .people thead{position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden}
 .people tr{display:grid;grid-template-columns:1fr 1fr;gap:8px 10px;padding:12px 0;border-top:1px solid var(--line)}
 .people tbody tr>*:nth-child(n){border:0;width:auto;padding:0;min-width:0}
 .people th{grid-column:1/-1}
 .people small{display:inline;margin-left:10px;font-weight:normal}
 .people td:before{display:block;color:var(--muted);font-size:.92rem;margin-bottom:8px}
 .people td:nth-child(2):before{content:"Maximale Rechte" / ""}
 .people td:nth-child(3):before{content:"Maximale Dauer" / ""}
 .people tbody tr:has(.period-input) td{grid-column:1/-1}
 .people td .period,.people select{width:100%;max-width:100%}
 .team-options,.private-options{gap:12px}
 .team-options select,.private-options select{width:100%}
 .people td:has(>span.muted){align-self:center}
 .people td:nth-child(3):has(>span.muted):before{content:"Dauer" / ""}
}
@media(max-width:455px){
 .people tr,.team-options,.private-options{grid-template-columns:minmax(0,1fr)}
 .people td:nth-child(3):has(>span.muted){display:none}
 section{margin-top:14px}
 footer{padding-top:10px}
}
@media(max-width:480px){
 main{margin:0 12px}nav{column-gap:13px}nav button,nav a{font-size:.93rem}
 nav svg{display:none}
 nav:has(a){display:grid;grid-template-columns:1fr 1.1fr;gap:0 10px}
 nav:has(a) .right{margin-left:0}
 header button span{display:none}
 header button{min-width:44px;text-align:center}
 .log td small{font-size:.86rem}
}
@media(max-width:368px){nav{column-gap:10px}nav button{font-size:.88rem}nav .right{margin-left:0}.summary{font-size:.92rem}}
</style></head><body><main>
<header><div class="brand"><img alt="" src="${FAVICON}" width="37" height="37">0ps</div>
<span class="tag">${demo?"Lokale Vorschau":"Lokale Einrichtung"}</span>
<button id="theme" class="right" aria-label="Helles Design">${icon("mode")}<span>Hell</span></button></header>
<div class="row"><h1>${title}</h1><span id="identity" class="muted"></span></div>
<nav aria-label="${title}">
<button data-go="steps">${icon("history")}Schritte</button>
<button data-go="projects">${icon("folder")}${demo?"Projektliste":"Ordnerliste"}</button>
${invitations&&Number(invitations[1])<=65535?'<a href="'+target+'" rel="noopener noreferrer" target="_blank">'+icon("team")+'Einladungen</a>':""}
<button data-go="add" class="right">${icon("connect")}Ordner verbinden</button>
</nav>
<ol id="progress" aria-label="Ordner verbinden" hidden></ol>
<section id="prompt" hidden aria-labelledby="prompt-title">
<div class="row"><h2 id="prompt-title" tabindex="-1" aria-live="polite" aria-atomic="true"></h2><span id="clock" role="timer"></span></div>
<p id="prompt-info"></p>
<p id="prompt-help" hidden>Wechsle ins Terminal, in dem du <code>projects</code> gestartet hast. Prüfe Ordner und Rechte.<br><span>Bestätigen mit <kbd>j</kbd> + <kbd>Enter</kbd></span><span>Abbrechen mit <kbd>n</kbd> + <kbd>Enter</kbd></span></p>
</section>
<p role="status" aria-atomic="true" id="notice" tabindex="-1"></p><div id="connection" aria-live="polite" aria-atomic="true"></div><div id="view" aria-busy="true">Projekte laden …</div>
<footer><span>${previewOrigin?"Gemeinsames Testkonto · Nur Beispielordner · Keine echte Freigabe":demo?"Testkonto · Nur in diesem Tab · Keine echte Freigabe":"Nur auf diesem Gerät · Strg+C beendet den Prozess"}</span>
<span id="machine"></span></footer>
</main>
<script nonce="${nonce}">${panelScript(demo,Object.fromEntries(Object.keys(symbols).map(name=>[name,icon(name)])))}</script></body></html>`;
}
