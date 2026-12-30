import type { CliLang } from "./cli.js";

type MenuOptions = {
  lang: CliLang;
  ask: (question:string) => Promise<string>;
  show: (line:string) => void;
  dispatch?: (args:string[]) => Promise<void>;
};

// Choose an existing CLI flow. Never turn input into arguments, start a
// subprocess, or grant consent on behalf of a subsequent dialog.
export async function chooseTerminalCommand({lang,ask,show,dispatch}:MenuOptions):Promise<string[] | undefined> {
  const tr = (de:string,en:string) => lang === "de" ? de : en;
  const item = (de:string,en:string,...args:string[]) => ({label:tr(de,en),args});
  const sections = [
    {label:tr("Eigene Geräte","My devices"), items:[
      item("Dieses Gerät verbinden","Connect this device","run"),
      item("Lokalen Status anzeigen","Show local status","status"),
      item("Ordner und Rechte verwalten","Manage folders and access","folders"),
      item("Geräte im Browser öffnen","Open devices in browser","open","devices"),
    ]},
    {label:"Teams", items:[
      item("Teams im Browser öffnen","Open teams in browser","open","team"),
      item("Projektordner auswählen","Choose a project folder","projects"),
      item("Teamgerät einrichten","Set up a team device","team"),
      item("Hilfe zum Team-Modus","Team mode help","help","team"),
    ]},
    {label:"Support", items:[
      item("Hilfe auf Zeit einrichten","Set up temporary support","support"),
      item("Diagnose vorbereiten","Set up diagnostics","diagnose"),
      item("Hilfe zum Support","Support help","help","support"),
    ]},
    {label:tr("Verbindung","Connection"), items:[
      item("Live-Protokoll ansehen","View live activity","watch"),
      item("Verbindung testen","Test connection","check"),
      item("Einrichtung prüfen","Check setup","doctor"),
      item("Im Terminal anmelden","Sign in to the terminal","login"),
      item("KI-App verbinden","Connect an AI app","bind"),
    ]},
    {label:tr("Einstellungen","Settings"), items:[
      item("Anzeige anpassen","Adjust display","display"),
      item("Logo einrichten","Set up logo","--logo-setup"),
      item("Logo und Codes testen","Preview logo and codes","--logo=demo"),
      item("Logo-Status prüfen","Check logo status","--logo-status"),
      item("Hilfe zu allen Befehlen","Help for all commands","help","all"),
    ]},
  ];

  async function pick<T extends {label:string}>(title:string, items:T[], back:string):Promise<T | undefined> {
    show("\n0ps  ·  " + title);
    items.forEach(({label},index)=>show((index+1)+") "+label));
    show("0) "+back);
    for (;;) {
      const input = (await ask(tr("Auswahl [0]  ","Choice [0]  "))).trim();
      if (input === "" || input === "0") return;
      if (/^[1-9]$/.test(input) && Number(input) <= items.length) return items[Number(input)-1];
      show(tr("Wähle 0 bis ","Choose 0 to ") + items.length + ".");
    }
  }

  for (;;) {
    const section = await pick(tr("Menü","Menu"),sections,tr("Menü schliessen","Close menu"));
    if (!section) return;
    for (;;) {
      const selection = await pick(section.label,section.items,tr("Zurück","Back"));
      if (!selection) break;
      // An agent owns the process (including its lock) until exit. Hand
      // those commands off, but keep this section open after short actions.
      const {args} = selection;
      if (!dispatch || args[0] === "run" || args[0] === "team") return args;
      await dispatch(args);
    }
  }
}
