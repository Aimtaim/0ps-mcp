import type { CliLang } from "./cli.js";

import { motionLogo, motionScript, TORNADO_CSS, FAVICON } from "./support-brand.js";

const darkPalette = "color-scheme:dark;--bg:#111;--fg:#eee;--muted:#b5b5b5;--line:#5b5b5b;--link:#69aaff;--alert:#ff909e;--warning:#ffc475;--success:#79db92;--active:#ce97ff;--code-teal:#64e1ce";

// Only a reviewed draft can create a code. Keep polling after login so
// an interrupted connection cannot silently swallow an approval request.
// Same 24-unit paths as gateway ui-icons.ts, currentColor only.
const ICONS: Record<string,string> = {
 support:"M3 14v-3a9 9 0 0 1 18 0v6q0 4-5 4h-3M3 11h4v6H5q-2 0-2-2m18-4h-4v6h4M11 21h2",
 folder:"M2 5h7l3 3h10v12H2ZM2 11h20",
 diagnosis:"M2 12h5l3-9 4 18 3-9h5",
 settings:"M3 6h3m5 0h10M3 18h10m5 0h3M3 12h9m5 0h4M11 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM17 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM18 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
 connect:"M9 14l6-6m-1 7-5 5a4 4 0 0 1-6-6l4-4m3-1 5-5a4 4 0 0 1 6 6l-4 4",
 key:"M10 15a6 6 0 1 1 4-5l-1 1 8 8-2 2-2-2-2 2-2-2 2-2-3-3ZM7 7h.3",
 check:"M3 12l6 6L21 6",
 remove:"M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
 copy:"M8 8h13v13H8zM4 16H3V3h13v1",
 history:"M3 4v5h5M3 9a9 9 0 1 1 .4 7M12 7v6l4 2",
 startup:"M12 2v10M6.5 5.5a9 9 0 1 0 11 0",
 account:"M16.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0ZM4 21a8 7 0 0 1 16 0Z",
};
const icon = (name:string) => '<svg width="1.125em" height="1em" viewBox="0 0 27 24" aria-hidden="true" focusable="false" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="'+ICONS[name]+'"/></svg>';
export function guestPage(lang: CliLang, nonce: string): string {
  const tr=(en:string,de:string)=>lang==="de"?de:en;
  const columns={pPurpose:tr("Purpose","Zweck"),pAllowed:tr("Allowed","Erlaubt"),
    pConfirm:tr("Confirm","Bestätigen"),pForbidden:tr("Forbidden","Verboten")};
  const mobileLabel=(column:keyof typeof columns)=>`<span class="column-label" aria-hidden="true">${columns[column]}</span>`;
  return String.raw`<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>0ps · Support</title><link rel="icon" href="${FAVICON}" type="image/svg+xml"><style nonce="${nonce}">
${TORNADO_CSS}
:root{color-scheme:light;--bg:#fff;--fg:#111;--muted:#555;--line:#aaa;--link:#165fc4;--alert:#b00020;--warning:#855000;--success:#186e28;--active:#7325ac;--code-teal:#006e63;--paper:var(--bg);--ink:var(--fg)}
@media(prefers-color-scheme:dark){:root:not([data-mode=light]){${darkPalette}}}
:root[data-mode=dark]{${darkPalette}}
*{box-sizing:border-box}
body{font:16px/1.4 Arial,Helvetica,sans-serif;background:var(--bg);color:var(--fg);margin:clamp(10px,2vh,24px) clamp(12px,3vw,32px);overflow-wrap:anywhere}
main{max-width:clamp(42rem,56vw,65rem);margin:auto}
header,.brand,.actions,#status-table,.theme,footer{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap}
header,#status-table,footer{justify-content:space-between}
header{padding-bottom:6px;border-bottom:1px solid var(--line)}
.brand{font-size:1.15em;font-weight:bold;gap:6px}
#logo-motion:focus-visible,#theme:focus-visible{outline:2px solid var(--active);outline-offset:2px}
.theme{padding:0;font-size:.94em;color:var(--muted);gap:6px}
#theme{color:var(--fg);background:var(--bg);border:1px solid var(--line)}
#status-table{padding:6px 0;border-bottom:1px solid var(--line)}
#status-table:has(#clock[hidden]) #stop{margin-inline-start:auto}
#status{font-weight:bold}
#clock{margin-inline-start:auto;font-variant-numeric:tabular-nums}
#settings-tools code{display:block;color:var(--muted);font-size:.93em}
#settings-duration{display:flex;flex-wrap:wrap;gap:0 1rem}
#settings-duration label:has(input:disabled){color:var(--muted);text-decoration:line-through}
#choices label{display:inline-block;margin-inline-end:1rem}
#settings-duration label{margin-inline-end:0}
#choices label:has(input:checked){color:var(--active);font-weight:bold}
#choices th{width:26%}
#settings-next,#settings-start{margin-inline-start:auto}
#intro,#policy{max-width:78ch}
svg[focusable=false]:not(.portal-logo svg){vertical-align:-.14em;margin-right:.3em}
h1{font-size:clamp(1.35rem,3vw,1.75rem);line-height:1.2;margin:14px 0 6px}
h2,h3{font-size:1.1em;margin:14px 0 6px}
p{margin:8px 0}
details{margin:8px 0;border-block-start:1px solid var(--line)}
details[open]>summary{margin-block-end:8px;background:color-mix(in srgb,var(--active) 7%,transparent)}
small,#intro,#policy,footer{color:var(--muted)}
footer{font-size:.92em;border-top:1px solid var(--line);margin-top:10px;padding-top:4px}
footer p{flex:1 1 16rem}
@media(prefers-reduced-motion:reduce){.motion{display:none}}
a,button.link,summary{color:var(--link)}
table{width:100%;border-collapse:collapse;margin:10px 0;border:0}
th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:middle;overflow-wrap:anywhere}
#purpose .column-label{display:none}
#purpose a,#explorer-entries a,#suggestions a{display:block;min-height:44px;padding:10px 0}
:is(#purpose,#explorer-entries,#suggestions) td:has(a),#settings-areas td:has(label),#settings-own-areas td:has(button){padding-block:0}
.summary th,#fields th,#settings-purpose th{width:29%}
#settings-purpose td{padding:0}
#settings-purpose button{width:100%;text-align:left;padding:12px}
#steps{font-size:.94em;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));color:var(--muted)}
#steps span{padding:.5em 0;border-bottom:1px solid var(--line)}
#steps span[aria-current]{color:var(--active);font-weight:bold;border-bottom:3px solid currentColor}
#history{font-size:.95em}
#history td:first-child{width:6em;white-space:nowrap}
#codeRow{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0 1em;margin:10px 0;border-block:1px solid var(--line)}
#codeRow p{margin:4px 0;max-width:100%}
#code{display:block;font:700 clamp(1.05rem,8.4vw,2.25rem)/1.35 ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;
 font-variant-numeric:tabular-nums slashed-zero;letter-spacing:.09em;color:var(--muted);user-select:all}
#code span{color:var(--active);white-space:nowrap}
#code span:nth-child(2){color:var(--code-teal)}
#code::selection,#code span::selection{background:Highlight;color:HighlightText}
#codeRow a.copy{font:inherit;padding:.45em 0}
#codeRow a.copy code{font:inherit}
#helper{font-weight:bold}
#actions{display:flex;gap:12px;flex-wrap:wrap}
#stop,#end-session{font-weight:bold;border-color:currentColor;color:var(--alert)}
#steps span+span{text-align:center}#steps span:last-child{text-align:right}
#settings-purpose tr:is(:hover,:focus-within){background:color-mix(in srgb,var(--link) 7%,var(--bg))}
input:not([type=radio],[type=checkbox]):focus{border-bottom:2px solid var(--active)}
label:has(input:focus-visible){text-decoration:underline;text-underline-offset:.25em;text-decoration-color:var(--active)}
@media(forced-colors:active){:focus-visible{outline:2px solid CanvasText!important}}
#history tr:first-child td:last-child{font-weight:bold}
#intro:empty,#foot:empty{display:none}
#title{scroll-margin-top:6rem}
code{font:1em monospace;overflow-wrap:anywhere}
a.copy{display:inline-block;max-width:100%;overflow-wrap:anywhere;font-family:monospace;font-size:inherit;min-width:20ch}
.warn{color:var(--warning)}.danger,#stop{color:var(--alert)}
.warn,.danger{font-weight:bold;font-variant-numeric:tabular-nums}
input,button,select{font:inherit;color:inherit;max-width:100%}
button,select,input:not([type=checkbox],[type=radio]),label:has(input[type=radio],input[type=checkbox]),summary,#codeRow a.copy{min-height:44px}
input,select{padding:7px}
input[type=radio],input[type=checkbox]{accent-color:var(--active);margin:0 6px 0 0;width:1em;height:1em;vertical-align:-.12em}
label{display:block;padding:8px 0;cursor:pointer}
details>summary{position:relative;display:block;list-style:none;min-height:48px;padding:12px 10px;
 padding-inline-end:40px;cursor:pointer;color:var(--active);line-height:1.4;overflow-wrap:anywhere}
details>summary::-webkit-details-marker{display:none}
details>summary::after{content:"";position:absolute;inset-inline-end:14px;top:50%;
 width:8px;height:8px;border:solid currentColor;border-width:0 2px 2px 0;transform:translateY(-70%) rotate(45deg)}
details[open]>summary::after{transform:translateY(-30%) rotate(225deg)}
@media(prefers-reduced-motion:no-preference){details>summary::after{transition:transform .15s ease-out}}
button{background:var(--bg);border:1px solid var(--line);padding:8px 14px;cursor:pointer}
button.link{padding:0;border:0}
button.link:hover,summary:hover{text-decoration:underline}
button.main-action{color:var(--link);font-weight:bold;border-color:currentColor}
button:disabled{opacity:.55;cursor:default}
button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:0;text-decoration:underline;text-underline-offset:.28em;text-decoration-color:var(--active);text-decoration-thickness:2px}
h1:focus{outline:none}
[hidden]{display:none!important}
.action-error:empty,tbody:empty{display:none}
#settings-areas td:first-child,#settings-own-areas td:first-child{width:42%}
#settings-areas td,#settings-own-areas td{font-size:.95em}
#settings-tools code,#summary-areas,#folder,#folders{white-space:pre-line}
.actions{margin:12px 0}
#settings-files summary{font-weight:bold}
#settings-files details summary{font-weight:normal}
#policy:empty{display:none}
@media(max-width:540px){
 body{margin-block:8px}
 .theme span{display:none}
 footer{margin-top:6px}
 #status-table{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 4px}
 #stop{grid-column:2;grid-row:1/3;padding:6px 8px}
 #clock{margin:0}
 #fields th svg,#stop svg{display:none}
 #settings-purpose th{font-size:.94em}
 #steps{font-size:.875em}
 #code{font-size:clamp(1.05rem,8.4vw,2rem)}
 .brand{gap:3px;font-size:1em}
 .brand .portal-logo{width:40px}
 #choices label{margin:0}
 #choices #settings-access label{display:block}
 #choices #settings-permission{display:flex;gap:0 12px;flex-wrap:wrap}
 footer{gap:0 8px}
 #actions{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:8px}
 #actions button{min-height:48px;padding:8px 6px}
 #actions svg{display:none}
 :is(#fields,#settings-summary,#purpose table),:is(#fields,#settings-summary,#purpose) tbody{display:block}
 #purpose thead{position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden}
 :is(#fields,#settings-summary,#purpose) tbody tr{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:10px 0;border-top:1px solid var(--line)}
 :is(#fields,#settings-summary,#purpose) tbody :is(td,th){width:auto;border:0;padding:0}
 :is(#fields,#settings-summary) th,#purpose .column-label{display:block;color:var(--muted);font-size:.94rem;font-weight:bold}
 #purpose .column-label{margin-bottom:4px}
 #purpose a{font-weight:bold}
 #explorer p:has(button),#custom-path p{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
 #explorer label,#custom-path label{min-width:0;flex:1 1 100%;padding:0}
 #explorer-search,#custom-area{display:block;width:100%;margin-top:8px}
 .actions button{padding-inline:10px}
 footer p{flex-basis:9rem}
 .motion{white-space:nowrap}
 #settings-purpose th{width:32%}
 #steps{gap:0}#choices th{width:100%}#settings-next,#settings-start{margin-inline-start:0}
 #history td:first-child{width:auto;font-size:.88em}
 th,td,#settings-purpose button{padding:8px}
 a.copy{min-width:min(20ch,100%)!important;display:inline-flex;gap:.3em;padding:10px 0}a.copy svg{flex:none;margin-top:.2em}a.copy code{min-width:0}
 #choices,#choices tbody,#choices tr,#choices th,#choices td{display:block;border:0;width:100%}
 #choices tr{border-top:1px solid var(--line)}
 #choices th{padding:6px 0 2px}
 #choices td{padding:2px 0 6px}
}
</style></head>
<body><main>
<header>
<span class="brand">${motionLogo(lang)}0ps · Support</span>
<label class="theme"><span>${tr("Appearance","Darstellung")}</span>
<select id="theme" aria-label="${tr("Appearance","Darstellung")}">
<option value="system">${tr("System","System")}</option>
<option value="light">${tr("Light","Hell")}</option>
<option value="dark">${tr("Dark","Dunkel")}</option>
</select></label>
</header>
<div id="status-table" hidden>
<span><span id="statusIcon"></span><span id="status" role="status"></span></span>
<span id="clock"><span id="clockLabel"></span><span id="clockValue"></span></span>
<button id="stop" type="button" hidden>${icon('startup')}<span id="stopText"></span></button>
</div>
<div id="steps" role="list" aria-label="${tr("Progress","Fortschritt")}" hidden></div>
<h1 id="title" tabindex="-1">${tr("Connecting…","Verbindung wird aufgebaut …")}</h1>
<p id="intro"></p>
<div id="choose" hidden>
<p id="chooseHint"></p>
<p><label id="folderLabel" for="folderInput"></label>
<input id="folderInput" size="60" autocomplete="off" spellcheck="false"></p>
<p id="suggestLabel"></p>
<table border="1" cellpadding="6" cellspacing="0" id="suggestions"></table>
<p id="chooseError" class="danger action-error" tabindex="-1"></p>
<p><button id="useFolder" class="main-action" type="button">${icon('folder')}<span id="useFolderText"></span></button></p>
</div>
<div id="settings" hidden>
<table id="settings-purpose">
<tr><th scope="row">${icon("settings")}0ps</th><td><button type="button" class="link" data-topic="setup">${tr("Set up 0ps","0ps einrichten")}</button></td></tr>
<tr><th scope="row">${icon("diagnosis")}${tr("Device","Gerät")}</th><td><button type="button" class="link" data-topic="slow">${tr("My device is slow","Mein Gerät ist langsam")}</button></td></tr>
<tr><th scope="row">${icon("connect")}${tr("Network","Netz")}</th><td><button type="button" class="link" data-topic="internet">${tr("Internet issues","Internetprobleme")}</button></td></tr>
<tr><th scope="row">${icon("folder")}${tr("Folders","Ordner")}</th><td><button type="button" class="link" data-topic="files">${tr("Help with files","Hilfe mit Dateien")}</button></td></tr>
</table>
<section id="settings-options" hidden>
<details id="settings-tools"><summary>${tr("Technical names of checks","Technische Namen der Prüfungen")}</summary><code id="diagnostic-tools"></code></details>
<details id="settings-files">
<summary id="file-toggle"></summary>
<p>${tr("Only select folders you want to share. This includes their subfolders.","Wähle nur Ordner, die du teilen möchtest. Dazu gehören auch ihre Unterordner.")}</p>
<table><tbody id="settings-areas"></tbody><tbody id="settings-own-areas"></tbody></table>
<p><button id="open-explorer" type="button">${icon("folder")}${tr("Choose folder","Ordner auswählen")}</button></p>
<div id="explorer" hidden>
<h3>${icon("folder")}${tr("Choose folder","Ordner auswählen")}</h3>
<p><label>${tr("Search","Suche")} <input id="explorer-search" type="search" size="32"></label>
<button id="explorer-search-button" type="button">${tr("Search","Suchen")}</button></p>
<table border="1" cellspacing="0" cellpadding="4"><tbody>
<tr><td>${tr("Current folder","Aktueller Ordner")}</td><td><code id="explorer-path"></code></td></tr>
</tbody></table>
<p id="explorer-error" class="danger action-error" tabindex="-1"></p>
<table border="1" cellspacing="0" cellpadding="4"><tbody id="explorer-entries"></tbody></table>
<p><button id="explorer-parent" type="button">${tr("Up one folder","Übergeordneter Ordner")}</button>
<button id="explorer-prev" type="button">${tr("Back","Zurück")}</button>
<button id="explorer-next" type="button">${tr("Next","Weiter")}</button>
<span id="explorer-count"></span></p>
<p><button id="explorer-use" class="main-action" type="button">${tr("Use this folder","Diesen Ordner übernehmen")}</button>
<button id="explorer-cancel" type="button">${tr("Cancel","Abbrechen")}</button></p>
</div>
<details id="custom-path"><summary>${tr("Type a path instead","Pfad stattdessen eintragen")}</summary>
<p><label>${tr("Own folder","Eigener Ordner")} <input id="custom-area" type="text" size="48"></label>
<button id="add-area" type="button">${tr("Add","Hinzufügen")}</button></p>
</details></details>
<table id="choices"><tbody>
<tr id="permission-row"><th scope="row" id="permission-label">${tr("File access","Dateizugriff")}</th>
<td id="settings-permission" role="radiogroup" aria-labelledby="permission-label">
<label><input type="radio" name="permission" value="read">${tr("Read only","Nur lesen")}</label>
<label><input type="radio" name="permission" value="write">${tr("Read and edit","Lesen und bearbeiten")}</label>
<p id="write-warning" class="warn" hidden>${tr("The helper may create and edit files in the folders you choose.","Die helfende Person darf in deinen ausgewählten Ordnern Dateien erstellen und ändern.")}</p>
</td></tr>
<tr><th scope="row" id="access-label">${tr("When do you confirm?","Wann bestätigst du?")}</th>
<td id="settings-access" role="radiogroup" aria-labelledby="access-label">
<label><input type="radio" name="access" value="verify">${tr("Before each action (recommended)","Vor jeder Aktion (empfohlen)")}</label>
<label><input type="radio" name="access" value="bypass">${tr("Only at the start of the session","Nur beim Start der Sitzung")}</label>
<p id="bypass-warning" class="warn" role="status" hidden>${tr("System bypass allows the selected actions for up to 60 minutes without asking again.","Mit System-Bypass sind die gewählten Aktionen bis zu 60 Minuten lang ohne weitere Rückfragen erlaubt.")}</p>
</td></tr>
<tr><th scope="row" id="duration-label">${tr("Duration","Dauer")}</th>
<td><div id="settings-duration" role="radiogroup" aria-labelledby="duration-label">
${[15,30,60,120,0].map(n=>'<label><input type="radio" name="duration" value="'+n+'">'+(n?n+' '+tr("minutes","Minuten"):tr("Until I end the session","Bis ich die Sitzung beende"))+'</label>').join("")}
</div>
<p id="duration-hint" hidden>${tr("Disconnecting also ends the session. Each action needs your approval.","Ein Verbindungsabbruch beendet die Sitzung ebenfalls. Du bestätigst weiterhin jede Aktion.")}</p>
</td></tr>
</tbody></table>
<div class="actions">
<button id="back-topic" type="button">${tr("Back","Zurück")}</button>
<button id="settings-next" type="button" class="main-action">${tr("Review choices","Auswahl prüfen")}</button>
</div></section>
<section id="settings-review" hidden>
<table class="summary" id="settings-summary"><tbody>
<tr><th scope="row">${tr("Topic","Anliegen")}</th><td id="summary-purpose"></td></tr>
<tr><th scope="row">${tr("Checks","Prüfungen")}</th><td id="summary-tools"></td></tr>
<tr><th scope="row">${tr("Folders","Ordner")}</th><td id="summary-areas"></td></tr>
<tr><th scope="row">${tr("Access","Zugriff")}</th><td id="summary-permission"></td></tr>
<tr><th scope="row">${tr("Confirmation","Bestätigung")}</th><td id="summary-access"></td></tr>
<tr><th scope="row">${tr("Duration","Dauer")}</th><td id="summary-duration"></td></tr>
</tbody></table>
<p>${tr("The helper and their AI can receive the approved data. It may remain in the chat. Deletion, terminal access and access to secrets are excluded.","Geteilte Daten gehen an die helfende Person und ihre KI und können im Chat bleiben. Löschen, Terminal und Zugangsdaten sind ausgeschlossen.")}</p>
<div class="actions">
<button id="back-options" type="button">${tr("Change","Ändern")}</button>
<button id="settings-start" class="main-action" type="button">${icon("key")}${tr("Create code","Code erzeugen")}</button>
</div></section>
<p id="settings-error" class="danger action-error" role="alert" tabindex="-1"></p>
<button id="settings-cancel" type="button" class="link">${tr("Cancel support","Support abbrechen")}</button>
</div>
<div id="purpose" hidden>
<table border="1" cellpadding="6" cellspacing="0">
<thead><tr>${Object.entries(columns).map(([id,label])=>`<th scope="col" id="${id}">${label}</th>`).join("")}</tr></thead>
<tbody>
<tr><td><a href="#" data-purpose="setup" id="pSetup">${icon('settings')}<span id="pSetupText"></span></a></td><td>${mobileLabel("pAllowed")}health_check, get_capabilities, get_environment, get_permissions</td><td>${mobileLabel("pConfirm")}<span id="pEach1"></span></td><td>${mobileLabel("pForbidden")}<span id="pNo1"></span></td></tr>
<tr><td><a href="#" data-purpose="slow" id="pSlow">${icon('diagnosis')}<span id="pSlowText"></span></a></td><td>${mobileLabel("pAllowed")}health_check, get_environment, get_system_resources, list_processes</td><td>${mobileLabel("pConfirm")}<span id="pEach2"></span></td><td>${mobileLabel("pForbidden")}<span id="pNo2"></span></td></tr>
<tr><td><a href="#" data-purpose="internet" id="pInternet">${icon('connect')}<span id="pInternetText"></span></a></td><td>${mobileLabel("pAllowed")}health_check, get_environment, get_capabilities</td><td>${mobileLabel("pConfirm")}<span id="pEach3"></span></td><td>${mobileLabel("pForbidden")}<span id="pNo3"></span></td></tr>
</tbody>
</table></div>
<div id="codeRow" hidden>
<p><code id="code" dir="ltr" translate="no"></code></p>
<p><a href="#" id="copy" class="copy" title="${tr("Click to copy","Klicken zum Kopieren")}" aria-live="polite">${icon('copy')} <code id="copyText"></code></a></p>
</div>
<table id="fields" hidden>
<tr id="helperRow"><th scope="row">${icon('account')}<span id="who"></span></th><td id="helper"></td></tr>
<tr id="rightsRow"><th scope="row">${tr("Confirmation","Bestätigung")}</th><td id="rights"></td></tr>
<tr id="whichRow"><th scope="row"><span id="whichIcon"></span><span id="which"></span></th><td id="folder"></td></tr>
<tr id="foldersRow"><th scope="row">${tr("File access","Dateizugriff")}</th><td id="folders"></td></tr>
<tr id="pathRow"><th scope="row" id="target"></th><td id="path"></td></tr>
<tr id="whatRow"><th scope="row" id="data"></th><td id="what"></td></tr>
</table>
<p id="policy"></p>
<p id="notice" hidden></p>
<p id="short" hidden><span id="shortLabel"></span><span id="shortValue"></span></p>
<p id="actions" hidden><button id="deny" type="button">${icon('remove')}<span id="denyText"></span></button>
<button id="allow" class="main-action" type="button">${icon('check')}<span id="allowText"></span></button></p>
<details id="history-box" hidden>
<summary>${icon('history')}<span id="historyTitle"></span> (<span id="historyCount">0</span>)</summary>
<p class="history-hint"><small>${tr("Recent events in this tab, newest first.","Letzte Ereignisse in diesem Tab, neueste zuerst.")}</small></p>
<table border="1" cellpadding="6" cellspacing="0" id="history" aria-labelledby="historyTitle"></table>
<button type="button" id="end-session" hidden>${icon("startup")}${tr("End support","Support beenden")}</button>
</details>
<footer><p id="foot"></p>
<label class="motion"><input type="checkbox" id="motion-off">${tr("Animation off","Animation aus")}</label></footer>
<noscript>JavaScript erforderlich. Bitte nutze das Terminal. / Please use the terminal.</noscript>
<script nonce="${nonce}">
'use strict';
${motionScript}
var $=function(id){return document.getElementById(id);};
function applyTheme(mode){
 if(mode==='light'||mode==='dark')document.documentElement.dataset.mode=mode;
 else delete document.documentElement.dataset.mode;
 $('theme').value=document.documentElement.dataset.mode||'system';
}
try{applyTheme(sessionStorage.getItem('0ps.theme'));}catch(e){applyTheme('system');}
$('theme').onchange=function(){
 var mode=this.value;
 applyTheme(mode);
 try{
  if(mode==='system')sessionStorage.removeItem('0ps.theme');
  else sessionStorage.setItem('0ps.theme',mode);
 }catch(e){}
};
var tr=function(de,en){return document.documentElement.lang==='de'?de:en;};
var ICONS={"support": "M3 14v-3a9 9 0 0 1 18 0v6q0 4-5 4h-3M3 11h4v6H5q-2 0-2-2m18-4h-4v6h4M11 21h2", "folder": "M2 5h7l3 3h10v12H2ZM2 11h20", "diagnosis": "M2 12h5l3-9 4 18 3-9h5", "key": "M10 15a6 6 0 1 1 4-5l-1 1 8 8-2 2-2-2-2 2-2-2 2-2-3-3ZM7 7h.3", "check": "M3 12l6 6L21 6", "history": "M3 4v5h5M3 9a9 9 0 1 1 .4 7M12 7v6l4 2"} ;
function icon(name){var svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS('http://www.w3.org/2000/svg','path');svg.setAttribute('width','1.125em');svg.setAttribute('height','1em');svg.setAttribute('viewBox','0 0 27 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.85');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('fill','none');path.setAttribute('d',ICONS[name]||ICONS.support);svg.appendChild(path);return svg;}
var token=location.hash.slice(1), view=null, shown='', done=false, sending=false, logged={}, failures=0;
history.replaceState(null,'','/');

$('who').textContent=tr('Hilfe von','Helper');
$('which').textContent=tr('Dein Ordner','Your folder');
$('data').textContent=tr('Anfrage','Request');
$('denyText').textContent=tr('Nein, ablehnen','No, decline');
$('copyText').textContent=tr('Code kopieren','Copy code');
$('folderLabel').textContent=tr('Ordner (voller Pfad)','Folder (full path)');
$('suggestLabel').textContent=tr('Vorschläge:','Suggestions:');
$('useFolderText').textContent=tr('Diesen Ordner verwenden, Code erzeugen','Use this folder, create code');
$('historyTitle').textContent=tr('Verlauf','History');
$('pSetupText').textContent=tr('0ps einrichten','Set up 0ps');$('pSlowText').textContent=tr('PC langsam','Slow computer');
$('pInternetText').textContent=tr('Internet geht nicht','Internet not working');
['pEach1','pEach2','pEach3'].forEach(function(id){$(id).textContent=tr('jeder Abruf einzeln','each request separately');});
$('pNo1').textContent=tr('Shell, Secrets, Löschen; Dateien nur in gewählten Bereichen','shell, secrets, delete; files only in chosen areas');
['pNo2','pNo3'].forEach(function(id){$(id).textContent=tr('Dateien, Schreiben, Shell, Secrets','files, writing, shell, secrets');});
document.querySelectorAll('[data-purpose]').forEach(function(link){link.onclick=function(e){e.preventDefault();post('purpose','',JSON.stringify({purpose:link.dataset.purpose})).then(function(){shown='';poll();});};});
$('foot').textContent=tr('Terminal offen lassen.','Keep terminal open.');
function post(path,id,body){
 var headers={'x-0ps-guest':token};
 if(id)headers['x-0ps-request']=id;
 var init={method:'POST',headers:headers,cache:'no-store',credentials:'omit',redirect:'error'};
 if(body!==undefined){headers['content-type']='application/json';init.body=body;}
 return fetch('/'+path,init);
}
function log(text){
 var table=$('history');
 if(table.rows.length>=50)table.deleteRow(-1);
 var row=table.insertRow(0);
 $('historyCount').textContent=table.rows.length;
 row.insertCell(-1).textContent=new Date().toLocaleTimeString();
 var cell=row.insertCell(-1);cell.appendChild(icon('history'));cell.appendChild(document.createTextNode(text));
}
function steps(active){
 var labels=[tr('1. Anliegen','1. Topic'),tr('2. Freigabe','2. Access'),tr('3. Prüfen','3. Review')];
 if(active>=3)labels=[tr('Code','Code'),tr('Person prüfen','Check helper'),tr('Sitzung','Session')];
 var row=$('steps');row.textContent='';
 labels.forEach(function(label,i){
  var el=document.createElement('span');el.textContent=label;
  el.setAttribute('role','listitem');
  if(i===active%3)el.setAttribute('aria-current','step');
  row.appendChild(el);
 });
}
function seconds(end){return Math.max(0,Math.ceil((end-Date.now())/1000));}
function fmt(end){var n=seconds(end);return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');}
function countdown(label,value,end,text){
 if(!end){label.textContent='';value.textContent='';value.className='';return;}
 label.textContent=text;value.textContent=fmt(end);
 value.className=seconds(end)<=60?'danger':'warn';
}
function tick(){
 if(done||!view)return;
 var unlimited=(view.phase==='active'||view.phase==='read')&&view.settings&&view.settings.durationMinutes===0;
 var until=unlimited?0:view.expires||view.deadline;
 $('clock').hidden=!until&&!unlimited;
 countdown($('clockLabel'),$('clockValue'),until,
  view.phase==='code'?tr('Code gültig für ','Code valid for ')
   :view.phase==='claim'?tr('Entscheiden in ','Decide within '):tr('Restzeit ','Time left '));
 if(unlimited)$('clockLabel').textContent=tr('Bis zum Beenden','Until you end support');
 if(view.phase==='read')countdown($('shortLabel'),$('shortValue'),view.deadline,tr('Entscheiden in ','Decide within '));
 if(view.id&&Date.now()>=view.deadline){$('allow').disabled=$('deny').disabled=true;}
 if(view.phase==='code'&&until&&Date.now()>=until){
  $('code').textContent='';$('copy').dataset.copy='';$('codeRow').hidden=true;
  $('title').textContent=tr('Code abgelaufen','Code expired');
  $('intro').textContent=tr('Mit diesem Code kann sich niemand mehr verbinden.','Nobody can connect with this code any more.');
 }
}
function finish(closed){
 if(done)return;
 $('steps').hidden=true;$('status-table').hidden=false;
 $('policy').hidden=$('notice').hidden=true;
 done=true;token='';try{sessionStorage.removeItem('0ps-guest-access');}catch(e){}
 $('choose').hidden=true;$('settings').hidden=true;$('purpose').hidden=true;$('codeRow').hidden=true;$('fields').hidden=true;
 $('actions').hidden=true;$('stop').hidden=true;$('short').hidden=true;
 $('statusIcon').textContent='';if(closed)$('statusIcon').appendChild(icon('check'));
 $('status').textContent=closed?tr('Sitzung beendet','Session ended'):tr('Verbindung unterbrochen','Connection interrupted');
 $('code').textContent='';$('copy').dataset.copy='';$('helper').textContent='';
 $('end-session').hidden=true;$('foot').textContent='';$('clock').hidden=true;document.title='0ps · Support';
 $('history-box').hidden=false;
 countdown($('clockLabel'),$('clockValue'),0,'');
 $('title').textContent=closed?tr('Support beendet','Support ended'):tr('Keine Verbindung zum Gerät','Device connection unavailable');
 $('intro').textContent=closed
  ?tr('Du kannst dieses Fenster schliessen. Bereits geteilte Inhalte können im Chat bleiben.','You can close this window. Shared content may remain in the chat.')
  :tr('Prüfe im Terminal, ob der Support noch läuft. Mit Strg+C kannst du ihn dort beenden.','Check the terminal to see whether support is still running. Press Ctrl+C there to stop it.');
 log($('title').textContent);
 $('title').focus({preventScroll:true});window.scrollTo(0,0);
}
var settingsState=null,step=0;
function topicOf(s){return s.kind==='guest'?'files':s.purpose;}
function purposeName(value){
 return {setup:tr('0ps einrichten','Set up 0ps'),slow:tr('Mein Gerät ist langsam','My device is slow'),
  internet:tr('Internetprobleme','Internet issues'),files:tr('Hilfe mit Dateien','Help with files')}[value]||value;
}
function checks(topic){
 return {
  setup:tr('Geräteinformationen, Netzwerkanschlüsse, 0ps-Funktionen und Berechtigungen','Device information, network interfaces, 0ps features and permissions'),
  slow:tr('Geräteinformationen, Netzwerkanschlüsse, Auslastung, Speicher und laufende Programme','Device information, network interfaces, load, storage and running apps'),
  internet:tr('Geräteinformationen, Netzwerkanschlüsse und 0ps-Funktionen','Device information, network interfaces and 0ps features'),
  files:tr('Keine Gerätediagnose','No device diagnostics')
 }[topic];
}
function checkName(op){
 return {
  health_check:tr('0ps-Status, Laufzeit und Anzahl der Netzwerkanschlüsse','0ps health, uptime and number of network interfaces'),
  get_environment:tr('Betriebssystem, Node.js-Version und Netzwerkanschlüsse','Operating system, Node.js version and network interfaces'),
  get_capabilities:tr('Verfügbare 0ps-Funktionen','Available 0ps features'),
  get_permissions:tr('Aktuelle Berechtigungen','Current permissions'),
  get_system_resources:tr('Auslastung, Arbeits- und Festplattenspeicher','System load, memory and disk space'),
  list_processes:tr('Namen, Kennungen und Auslastung laufender Programme','Names, IDs and usage of running applications')
 }[op];
}
function durationName(minutes){
 return minutes===0?tr('Bis ich die Sitzung beende','Until I end the session'):minutes+' '+tr('Minuten','minutes');
}
function accessName(s){
 return s.accessMode==='bypass'?tr('Nur beim Start der Sitzung (System-Bypass)','Only at the start of the session (system bypass)'):tr('Vor jeder Aktion','Before each action');
}
function permissionName(s){
 return s.permission==='write'?tr('Lesen und bearbeiten','Read and edit'):tr('Nur lesen','Read only');
}
function areaNames(s){
 return s.areas.map(function(a){return a.path;}).join('\n')||tr('Keine Ordner','No folders');
}
function updateOptions(){
 var s=settingsState,hasFiles=s.areas.length>0,bypass=s.accessMode==='bypass';
 if(!hasFiles)s.permission='read';
 $('file-toggle').textContent=hasFiles?tr('Ausgewählte Ordner','Selected folders')+' ('+s.areas.length+')'
  :s.kind==='guest'?tr('Ordner auswählen','Choose folders'):tr('Ordner hinzufügen (optional)','Add folders (optional)');
 $('permission-row').hidden=!hasFiles;
 $('write-warning').hidden=s.permission!=='write';
 $('bypass-warning').hidden=!bypass;
 document.querySelectorAll('input[name="permission"]').forEach(function(input){input.checked=input.value===s.permission;});
 document.querySelectorAll('input[name="access"]').forEach(function(input){input.checked=input.value===s.accessMode;});
 document.querySelectorAll('input[name="duration"]').forEach(function(o){
  o.disabled=bypass&&(o.value==='0'||Number(o.value)>60);
  o.checked=Number(o.value)===s.durationMinutes;
 });
 $('duration-hint').hidden=s.durationMinutes!==0;
}
$('settings-duration').onchange=function(event){
 var choice=event.target;
 if(choice.name==='duration'&&choice.checked&&!choice.disabled&&settingsState)settingsState.durationMinutes=Number(choice.value);
 updateOptions();
};
document.querySelectorAll('input[name="permission"],input[name="access"]').forEach(function(input){
 input.onchange=function(){
  if(!input.checked)return;
  var s=settingsState;
  if(input.name==='permission')s.permission=input.value;
  else{
   s.accessMode=input.value;
   if(s.accessMode==='bypass'&&(s.durationMinutes===0||s.durationMinutes>60))s.durationMinutes=60;
  }
  updateOptions();
 };
});
function drawAreas(){
 var s=settingsState,body=$('settings-areas'),ownBody=$('settings-own-areas');
 body.textContent=ownBody.textContent='';
 var selected=new Set(s.areas.map(function(a){return a.id;}));
 s.candidates.forEach(function(area){
  var custom=area.id.startsWith('custom-');
  if(custom&&!selected.has(area.id))return;
  var row=(custom?ownBody:body).insertRow(-1),cell=row.insertCell(-1);
  if(custom){
   cell.textContent=area.label;
   var remove=document.createElement('button');remove.type='button';remove.className='link';
   remove.textContent=tr('Entfernen','Remove');
   remove.setAttribute('aria-label',remove.textContent+' '+area.label);
   remove.onclick=function(){
    s.candidates=s.candidates.filter(function(a){return a.id!==area.id;});
    s.areas=s.areas.filter(function(a){return a.id!==area.id;});
    drawAreas();$('open-explorer').focus();
   };
   cell.append(' ',remove);
  }else{
   var label=document.createElement('label'),check=document.createElement('input');
   check.type='checkbox';check.name='area';check.value=area.id;check.checked=selected.has(area.id);
   check.onchange=function(){
    if(check.checked)s.areas.push(area);
    else s.areas=s.areas.filter(function(a){return a.id!==area.id;});
    updateOptions();setSettingsError('');
   };
   label.append(check,area.label);cell.appendChild(label);
  }
  var code=document.createElement('code');code.textContent=area.path;row.insertCell(-1).appendChild(code);
 });
 updateOptions();
}
function setStep(target){
 var s=settingsState,topic=topicOf(s);
 step=target;steps(step);document.title='0ps · Support · '+(step+1)+'/3';setSettingsError('');
 $('settings-purpose').hidden=step!==0;
 $('settings-options').hidden=step!==1;
 $('settings-review').hidden=step!==2;
 $('explorer').hidden=true;
 if(step===0){
  $('title').textContent=tr('Wobei brauchst du Hilfe?','What do you need help with?');
  $('intro').textContent=tr('Wähle dein Anliegen. Noch hat niemand Zugriff auf dein Gerät.','Choose a topic. Nobody has access to your device yet.');
 }else if(step===1){
  $('title').textContent=tr('Was möchtest du erlauben?','What would you like to allow?');
  $('intro').textContent=topic==='files'?tr('Wähle die Ordner für diese Sitzung.','Choose the folders for this session.'):purposeName(topic)+' · '+checks(topic);
  $('settings-tools').hidden=topic==='files';
  $('diagnostic-tools').textContent={setup:'health_check, get_capabilities, get_environment, get_permissions',slow:'health_check, get_environment, get_system_resources, list_processes',internet:'health_check, get_environment, get_capabilities'}[topic]||'';
  $('settings-files').hidden=topic!=='setup'&&topic!=='files';
  $('settings-files').open=topic==='files'||s.areas.length>0;
  drawAreas();
 }else{
  $('title').textContent=tr('Stimmt deine Auswahl?','Are your choices correct?');
  $('intro').textContent=tr('Der Code allein gibt keinen Zugriff. Prüfe danach die E-Mail-Adresse.','The code alone grants no access. You first check the email address and then approve the session yourself.');
  $('summary-purpose').textContent=purposeName(topic);
  $('summary-tools').textContent=checks(topic);
  $('summary-areas').parentElement.hidden=!s.areas.length;
  $('summary-areas').textContent=areaNames(s);
  $('summary-permission').textContent=s.areas.length?permissionName(s):tr('Kein Dateizugriff','No file access');
  $('summary-access').textContent=accessName(s);
  $('summary-access').className=s.accessMode==='bypass'?'warn':'';
  $('summary-duration').textContent=durationName(s.durationMinutes);
 }
 $('title').focus({preventScroll:true});window.scrollTo(0,0);
}
document.querySelectorAll('[data-topic]').forEach(function(button){
 button.onclick=function(){
  var s=settingsState,topic=button.dataset.topic;
  if(topic!==topicOf(s)){
   s.areas=[];s.permission='read';s.accessMode='verify';
   s.candidates=s.candidates.filter(function(a){return !a.id.startsWith('custom-');});
  }
  s.kind=topic==='files'?'guest':'diagnose';
  s.purpose=topic==='files'?undefined:topic;
  setStep(1);
 };
});
$('back-topic').onclick=function(){setStep(0);};
$('back-options').onclick=function(){setStep(1);};
$('settings-next').onclick=function(){
 if(settingsState.kind==='guest'&&!settingsState.areas.length){
  setSettingsError(tr('Wähle mindestens einen Ordner.','Select at least one folder.'));
  $('settings-error').focus();return;
 }
 setStep(2);
};
function renderSettings(next){
 if(!settingsState){
  settingsState=JSON.parse(JSON.stringify(next.settings));
  setStep(0);
 }
 if(next.error)setSettingsError(next.error);
}
function addFolder(path){
 var s=settingsState,area=s.candidates.find(function(a){return a.path===path;});
 if(!area){
  var n=1;
  while(s.candidates.some(function(a){return a.id==='custom-'+n;}))n++;
  if(n>8){setSettingsError(tr('Du kannst bis zu acht Ordner wählen.','You can select up to eight folders.'));$('settings-error').focus();return;}
  area={id:'custom-'+n,label:path.replace(/[\\/]+$/,'').split(/[\\/]/).pop()||tr('Eigener Ordner','Own folder')+' '+n,path:path};
  s.candidates.push(area);
 }
 if(!s.areas.some(function(a){return a.id===area.id;}))s.areas.push(area);
 drawAreas();setSettingsError('');$('open-explorer').focus();
}
$('add-area').onclick=function(){
 var input=$('custom-area'),path=input.value.trim();if(!path||!settingsState)return;
 addFolder(path);input.value='';
};

var explorerState=null,explorerRequest=0;
function explorerLoad(path,offset){
 var request=++explorerRequest;
 explorerState=null;$('explorer-use').disabled=true;
 var body={path:path||'',query:$('explorer-search').value.trim(),offset:offset||0};
 return post('explorer','',JSON.stringify(body)).then(function(r){
  if(!r.ok)throw new Error('explorer');
  return r.json();
 }).then(function(listing){
  if(request!==explorerRequest||step!==1)return;
  explorerState=listing;$('explorer').hidden=false;$('explorer-error').textContent='';
  $('explorer-path').textContent=listing.path;
  $('explorer-use').disabled=!listing.selectable;
  $('explorer-parent').disabled=!listing.parent;
  $('explorer-prev').disabled=listing.offset<=0;
  $('explorer-next').disabled=listing.offset+listing.entries.length>=listing.total;
  $('explorer-count').textContent=listing.total?((listing.offset+1)+'–'+
   (listing.offset+listing.entries.length)+' / '+listing.total):tr('Keine Ordner','No folders');
  var body=$('explorer-entries');body.textContent='';
  listing.entries.forEach(function(entry){
   var row=body.insertRow(-1),link=document.createElement('a');
   link.href='#';link.appendChild(icon('folder'));
   link.appendChild(document.createTextNode(entry.name));
   link.onclick=function(e){e.preventDefault();$('explorer-search').value='';explorerLoad(entry.path,0);};
   row.insertCell(-1).appendChild(link);
   row.insertCell(-1).textContent=entry.selectable?tr('auswählbar','selectable'):tr('nur öffnen','open only');
  });
  if(!listing.entries.length){
   var row=body.insertRow(-1);
   row.insertCell(-1).textContent=tr('Keine Ordner gefunden.','No folders found.');
   row.insertCell(-1).textContent='';
  }
 }).catch(function(){
  if(request!==explorerRequest||step!==1)return;
  $('explorer').hidden=false;$('explorer-entries').textContent='';
  $('explorer-path').textContent='';$('explorer-count').textContent='';
  $('explorer-error').textContent=tr('Dieser Ordner ist nicht verfügbar.','This folder is not available.');
  $('explorer-error').focus();
 });
}
$('open-explorer').onclick=function(){
 if(!settingsState)return;
 $('explorer-search').value='';
 var start=(settingsState.areas&&settingsState.areas[0]&&settingsState.areas[0].path)||'';
 explorerLoad(start,0).then(function(){$('explorer-search').focus();});
};
$('explorer-cancel').onclick=function(){explorerRequest++;$('explorer').hidden=true;$('open-explorer').focus();};
$('explorer-parent').onclick=function(){if(explorerState&&explorerState.parent)explorerLoad(explorerState.parent,0);};
$('explorer-prev').onclick=function(){if(explorerState)explorerLoad(explorerState.path,Math.max(0,explorerState.offset-explorerState.limit));};
$('explorer-next').onclick=function(){if(explorerState)explorerLoad(explorerState.path,explorerState.offset+explorerState.limit);};
$('explorer-search-button').onclick=function(){if(explorerState)explorerLoad(explorerState.path,0);};
$('explorer-search').onkeydown=function(e){if(e.key==='Enter'){e.preventDefault();if(explorerState)explorerLoad(explorerState.path,0);}};
$('explorer-use').onclick=function(){
 if(!explorerState||!explorerState.selectable||!settingsState)return;
 $('explorer').hidden=true;
 addFolder(explorerState.path);
};

function setSettingsError(text){$('settings-error').textContent=text;}
function startSettings(){
 var s=settingsState;
 if(!s||sending||step!==2||!view||view.phase!=='settings')return;
 sending=true;$('back-options').disabled=$('settings-start').disabled=true;setSettingsError('');
 post('settings','',JSON.stringify(s)).then(function(r){
  if(!r.ok)return r.text().then(function(text){
   setSettingsError(text||tr('Prüfe deine Auswahl und versuche es erneut.','Check your choices and try again.'));
   $('settings-error').focus();
   sending=false;$('back-options').disabled=$('settings-start').disabled=false;
  });
  shown='';poll();
 }).catch(function(){
  sending=false;$('back-options').disabled=$('settings-start').disabled=false;
  setSettingsError(tr('Lokale Verbindung kurz unterbrochen. Bitte erneut versuchen.','Local connection briefly interrupted. Please try again.'));
  poll();
 });
}
$('settings-start').onclick=startSettings;
$('settings-cancel').onclick=function(){$('stop').click();};
function render(next){
 if(done)return;
 if(next.phase==='closed')return finish(true);
 var phaseChanged=!view||view.phase!==next.phase;
 view=next;
 var phase=next.phase, claim=phase==='claim', read=phase==='read',
     code=phase==='code', choose=phase==='choose', purpose=phase==='purpose', settings=phase==='settings',
     active=phase==='active'||read;
 $('steps').hidden=!(settings||code||claim||phase==='connecting');
 if(code||claim||phase==='connecting')steps(code?3:4);
 $('status-table').hidden=settings;
 $('history-box').hidden=settings||phase==='starting';
 if(settings){
  $('choose').hidden=$('purpose').hidden=$('codeRow').hidden=$('fields').hidden=true;
  $('stop').hidden=$('actions').hidden=$('policy').hidden=$('notice').hidden=$('short').hidden=true;
  $('settings').hidden=false;
  renderSettings(next);
  return;
 }
 $('statusIcon').textContent='';$('statusIcon').appendChild(icon(active||claim?'support':code?'key':purpose?'diagnosis':'folder'));
 $('status').textContent=active?tr('Support aktiv','Support active')
  :claim?tr('Freigabe ausstehend','Awaiting approval')
  :code?tr('Einmalcode bereit','One-time code ready')
  :choose?tr('Ordner wählen','Choose folder'):purpose?tr('Zweck wählen','Choose purpose')
  :tr('Verbindung wird aufgebaut','Connecting');
 $('title').textContent={
  choose:tr('Welchen Ordner teilen?','Which folder to share?'),purpose:tr('Wobei brauchst du Hilfe?','What do you need help with?'),
  starting:tr('Dein Code wird erstellt','Preparing your code'),
  code:tr('Dein Support-Code','Your support code'),
  claim:tr('Stimmt die E-Mail-Adresse?','Is this the right email address?'),
  connecting:tr('Freigabe wird bestätigt','Confirming your decision'),
  active:next.settings&&next.settings.accessMode==='bypass'?tr('Sitzung läuft','Session in progress'):tr('Warte auf die nächste Anfrage','Waiting for the next request'),
  read:checkName(next.op)?tr('Diagnosedaten teilen?','Share diagnostic information?')
   :next.op==='read_file'?tr('Text einmalig teilen?','Share text once?')
   :next.op==='get_file_info'?tr('Dateidetails teilen?','Share file details?')
   :next.op==='write_file'?tr('Datei schreiben?','Write file?')
   :next.op==='edit_file'?tr('Datei ändern?','Edit file?')
   :next.op==='create_directory'?tr('Ordner erstellen?','Create folder?')
   :tr('Ordnerliste teilen?','Share folder listing?')
 }[phase];
 document.title=next.id?tr('Anfrage · 0ps','Request · 0ps'):'0ps · Support';
 $('intro').textContent=purpose?tr('Diagnose ohne Dateien, Änderungen oder Terminalzugriff. Erst nach Zweckwahl wird ein Code erzeugt.','Diagnosis without files, changes or terminal access. A code is created only after choosing a purpose.'):choose
  ?tr('Nur dieser Ordner kann gelesen werden, und nur nach deiner Freigabe. Wähle einen eigenen Ordner ohne vertrauliche Daten. Erst nach deiner Bestätigung wird ein Code erzeugt.','Only this folder can be read, and only after your approval. Choose a dedicated folder without confidential data. A code is created only after you confirm.')
  :code?tr('Gib den Code nur der Person, die du um Hilfe gebeten hast. Sie trägt ihn auf der 0ps-Supportseite ein.','Only share this code with the person you contacted. They enter it on the 0ps support page.')
  :claim?tr('Prüfe die Adresse und die Freigabe. Noch hat niemand Zugriff.','Verify the email address and settings. Nothing shared or changed yet.')
  :read?tr('Ja erlaubt nur diese eine Anfrage. Nein oder Timeout teilt und ändert nichts.','Yes allows only this one request. No or timeout shares and changes nothing.')
  :active&&next.settings&&next.settings.accessMode==='bypass'
   ?tr('Die freigegebenen Aktionen laufen ohne weitere Rückfragen.','Approved actions run without asking again. You can end support at any time.')
  :active?tr('Lass diese Seite offen. Du entscheidest hier über jede Anfrage.','Leave this page open. Each request appears here for you to approve or decline.')
  :tr('Lass das Terminal geöffnet.','Keep the terminal open.');
 $('choose').hidden=!choose;$('purpose').hidden=!purpose;$('settings').hidden=true;
 if(choose){
  if(document.activeElement!==$('folderInput')&&!$('folderInput').value)
   $('folderInput').value=next.suggested||'';
  $('chooseHint').textContent=tr('Aktueller Ordner ist vorausgewählt. Enter oder Knopf bestätigt.','The current folder is preselected. Enter or the button confirms.');
  $('chooseError').textContent=next.error||'';
  var table=$('suggestions');table.textContent='';
  (next.suggestions||[]).forEach(function(path){
   var row=table.insertRow(-1),cell=row.insertCell(-1),link=document.createElement('a');
   link.href='#';link.textContent=path;
   link.onclick=function(event){event.preventDefault();$('folderInput').value=path;$('chooseError').textContent='';};
   cell.appendChild(link);
  });
  $('suggestLabel').hidden=!(next.suggestions||[]).length;
  table.hidden=!(next.suggestions||[]).length;
 }
 $('codeRow').hidden=!code;
 // Keep the actual hyphens in the selection, without adding any spaces.
 var output=$('code');
 output.textContent='';
 if(next.code)next.code.split('-').forEach(function(part,index){
  if(index)output.append('-');
  var group=document.createElement('span');
  group.textContent=part;
  output.append(group);
 });
 $('copy').dataset.copy=next.code||'';
 $('copy').style.minWidth=Math.max((next.code||'').length+3,20)+'ch';
 var s=next.settings, topic=s?topicOf(s):next.purpose;
 $('fields').hidden=!(next.helper||next.folder||topic||s||read);
 $('helperRow').hidden=!next.helper;
 $('helper').textContent=next.helper||'';
 $('rightsRow').hidden=$('foldersRow').hidden=!s;
 if(s){
  $('rights').textContent=accessName(s)+' · '+durationName(s.durationMinutes);
  $('rights').className=s.accessMode==='bypass'?'warn':'';
  $('folders').textContent=(s.areas.length?permissionName(s)+'\n':'')+areaNames(s);
 }
 $('whichRow').hidden=s?topic==='files':!(topic||next.folder);
 $('whichIcon').textContent='';$('whichIcon').appendChild(icon(topic?'diagnosis':'folder'));
 $('which').textContent=topic?purposeName(topic):tr('Dein Ordner','Your folder');
 $('folder').textContent=topic?checks(topic):next.folder||'';
 $('whatRow').hidden=!read;
 var diagnostic=read&&checkName(next.op);
 $('pathRow').hidden=!read||!!diagnostic;
 $('target').textContent=tr('Angefragter Pfad','Requested path');
 $('path').textContent=next.path||'';
 $('what').textContent=diagnostic?diagnostic+' ('+next.op+')':next.what||'';
 $('short').hidden=!read;
 $('notice').hidden=!next.note;
 $('notice').textContent=next.note||'';
 $('policy').hidden=phase==='starting'||phase==='connecting';
 $('stop').hidden=false;
 $('end-session').hidden=!active;
 $('foot').textContent=active
  ?tr('Nutze „Support beenden“. Das Schliessen des Tabs beendet die Sitzung nicht.','Use “End support”. Closing this tab does not end the session.')
  :tr('Terminal offen lassen.','Keep terminal open.');
 $('policy').textContent=(!s?tr('Jede Aktion erfordert deine Zustimmung. ','Each action needs your approval. '):'')+
  tr('Geteilte Daten gehen an die helfende Person und ihre KI und können im Chat bleiben.','Shared data goes to the helper and their AI and may stay in the chat.');
 $('actions').hidden=!next.id;
 if(code)$('policy').textContent=tr('Erst wenn du die E-Mail-Adresse bestätigst, erhält die Person Zugriff.','The code alone gives no access. You approve the helper in the next step.');
 $('stopText').textContent=active?tr('Support beenden','End support'):tr('Abbrechen','Cancel');
 $('allowText').textContent=claim&&next.settings&&next.settings.accessMode==='bypass'?tr('Ja, ohne weitere Rückfragen freigeben','Yes, approve without further prompts')
  :claim?tr('Ja, Anfragen zulassen','Yes, allow requests')
  :['write_file','edit_file','create_directory'].indexOf(next.op)>=0?tr('Ja, einmal ausführen','Yes, do it once')
  :tr('Ja, einmal teilen','Yes, share once');
 $('allow').disabled=$('deny').disabled=false;
 sending=false;
 tick();
 var key=phase+(next.id||'');
 if(!logged[key]){
  logged[key]=1;
  log(read?$('title').textContent:$('status').textContent);
  if(Object.keys(logged).length>80)delete logged[Object.keys(logged)[0]];
 }
 if(next.id||code||phase==='active'&&phaseChanged){$('title').focus({preventScroll:true});window.scrollTo(0,0);}
}
// Gateway COPY_JS feedback with translated messages and theme colors,
// 1600 ms, whole-link replacement, guard and clipboard fallback.
$('copy').onclick=async function(event){
 event.preventDefault();
 if(done||!view||view.phase!=='code'||!view.code||Date.now()>=view.expires)return;
 var a=$('copy');
 var text=a.dataset.copy||a.textContent;
 if(a._copying)return;
 a._copying=true;
 var original=Array.from(a.childNodes);
 var message=document.createElement('code');
 try{
  if(navigator.clipboard&&navigator.clipboard.writeText){
   await navigator.clipboard.writeText(text);
  }else{
   var ta=document.createElement('textarea');
   ta.value=text;document.body.append(ta);ta.select();
   try{if(!document.execCommand('copy'))throw new Error('copy');}finally{ta.remove();}
  }
  message.textContent=tr('erfolgreich kopiert','Copied');
  if(!done&&view&&view.phase==='code')$('notice').hidden=true;
  a.style.color='var(--success)';
 }catch{
  message.textContent=tr('Kopieren ging nicht','Copy failed');
  if(!done&&view&&view.phase==='code'&&Date.now()<view.expires){
   var selection=window.getSelection();
   if(selection)selection.selectAllChildren($('code'));
   $('notice').hidden=false;
   $('notice').textContent=tr('Wähle beim Code im Kontextmenü „Kopieren“.','Use the Copy option in the code’s context menu.');
  }
  a.style.color='var(--alert)';
 }
 a.replaceChildren(message);
 setTimeout(function(){
  a.replaceChildren(...original);delete a._copying;a.style.color='';
 },1600);
};
function useFolder(){
 if(done||sending||!view||view.phase!=='choose')return;
 sending=true;$('useFolder').disabled=true;
 post('folder','',JSON.stringify({path:$('folderInput').value})).then(function(r){
  sending=false;$('useFolder').disabled=false;
  if(!r.ok)return r.text().then(function(text){$('chooseError').textContent=text;$('chooseError').focus();});
  shown='';poll();
 }).catch(function(){sending=false;$('useFolder').disabled=false;$('chooseError').textContent=tr('Lokale Verbindung kurz unterbrochen. Bitte erneut versuchen.','Local connection briefly interrupted. Please try again.');poll();});
}
$('useFolder').onclick=useFolder;
$('folderInput').onkeydown=function(event){if(event.key==='Enter')useFolder();};
function decide(choice){
 if(!view||!view.id||sending||done)return;
 tick();if($('allow').disabled)return;
 var id=view.id,wasClaim=view.phase==='claim';
 sending=true;$('allow').disabled=$('deny').disabled=true;
 post(choice,id).then(function(r){
  if(r.ok&&!done){
   log(choice==='allow'?(wasClaim?tr('Person bestätigt','Helper approved'):tr('Anfrage bestätigt','Request approved'))
    :(wasClaim?tr('Person abgelehnt','Helper declined'):tr('Anfrage abgelehnt','Request declined')));
  }
  if(!r.ok&&view&&view.id===id){
   $('notice').hidden=false;
   $('notice').textContent=tr('Diese Anfrage ist nicht mehr offen.','This request is no longer pending.');
  }
  shown='';poll();
 }).catch(function(){sending=false;$('notice').hidden=false;$('notice').textContent=tr('Lokale Verbindung kurz unterbrochen. Die Anfrage ist noch offen.','Local connection briefly interrupted. The request is still open.');shown='';poll();});
}
$('allow').onclick=function(){decide('allow');};
$('deny').onclick=function(){decide('deny');};
$('end-session').onclick=function(){$('stop').click();};
$('stop').onclick=function(){
 if(done)return;
 $('allow').disabled=$('deny').disabled=$('stop').disabled=$('end-session').disabled=true;
 post('stop').then(function(r){finish(r.ok);}).catch(function(){finish(false);});
};
var polling=false;
function poll(){
 if(done||!token||polling)return;
 polling=true;
 post('state').then(function(r){
  if(!r.ok)throw new Error('state');
  return r.text();
 }).then(function(text){
  failures=0;
  if(text!==shown){shown=text;render(JSON.parse(text));}
  else tick();
 }).catch(function(){
  // One dropped poll must never kill the view: the local server may be
  // busy creating the code. Only a sustained outage ends the page.
  if(++failures>=8)finish(false);
 }).finally(function(){polling=false;});
}
function startPolling(){
 poll();
 setInterval(poll,600);
 setInterval(tick,500);
}
function connect(){
 if(!token){
  // Reload of this tab: the one-time ticket is spent, but the access key
  // from this tab session resumes the same local view.
  try{token=sessionStorage.getItem('0ps-guest-access')||'';}catch(e){}
  if(!token)return finish(false);
  startPolling();
  return;
 }
 post('open').then(function(r){
  if(!r.ok)throw new Error('open');
  return r.text();
 }).then(function(access){
  token=access;
  try{sessionStorage.setItem('0ps-guest-access',access);}catch(e){}
  startPolling();
 }).catch(function(){finish(false);});
}
connect();
</script></main></body></html>
`;
}
