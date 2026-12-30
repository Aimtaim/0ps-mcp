import { lstatSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { shimPathHint, type CliLang, type CliOptions } from "./cli.js";
import { offeredFonts, paintHeading, statusLine, terminalText, wrapText, type ColorOpts } from "./format.js";
import { wslSession } from "./terminal-logo.js";
import { manageLogoFont } from "./logo-font.js";
import { commandPlan, installCommand, personalDirectory, removeCommand, type Location } from "./local-command.js";

export function canOfferSetup(opts: CliOptions, interactive: boolean, env = process.env) {
  return interactive && !env.CI && env.TERM !== "dumb" && env.OPS_PLAIN !== "1" &&
    !env.SSH_CLIENT && !env.SSH_TTY && !env.SSH_CONNECTION && !env.MOSH_CONNECTION &&
    !env.SUDO_USER && (opts.command === "connect" || opts.command === "login") &&
    !opts.config && !opts.gateway && !opts.email && !opts.name && !opts.mode && !opts.allow.length &&
    !opts.scopes.length && !opts.yes && !opts.purge;
}

type Option = "command" | "fonts";
const marker = (config: string, option: Option) => join(dirname(config), ".0ps-setup-" + option + "-v1");

function seen(config: string, option: Option) {
  try { return !!lstatSync(marker(config, option), {throwIfNoEntry:false}); }
  catch { return true; }
}

// No configuration or token writes. Keep the two choices independent so a
// first visit from another terminal doesn't suppress a later GNOME offer.
export function rememberChoice(config: string, option: Option) {
  try {
    personalDirectory(dirname(config));
    writeFileSync(marker(config, option), "1\n", {flag:"wx", mode:0o600});
    return true;
  } catch (e) { return (e as NodeJS.ErrnoException).code === "EEXIST"; }
}

type Setup = {
  location: Location; source: string; version: string; lang: CliLang; style: ColorOpts;
  action: "offer" | "setup" | "remove"; running: () => boolean;
  ask: (question: string) => Promise<string>; show: (text: string) => void;
};

export async function terminalSetup({location:loc, source, version, lang, style, action, running, ask, show}: Setup) {
  const tr = (de:string,en:string) => lang === "de" ? de : en;
  const auto = action === "offer";
  const windows = (style.platform ?? process.platform) === "win32";
  const npx = windows ? "npx.cmd @0ps/mcp" : "npx @0ps/mcp";
  const width = Math.min(78, style.columns || 78);
  const say = (text:string) => show(wrapText(text,width));
  const ok = (text:string) => show(statusLine("ok","OK",text,style));
  const warn = (text:string) => show(statusLine("warn",tr("Hinweis","Note"),text,style));
  const title = (text:string) => show("\n" + paintHeading(text,style));
  const confirm = async (de:string,en:string) => {
    const answer = await ask(wrapText(tr(de,en) + tr(" [j/N]", " [y/N]"),width)+" ");
    return /^(j|ja|y|yes)$/i.test(answer.trim());
  };
  const remember = (option:Option) => {
    if (!rememberChoice(loc.config, option)) warn(tr("Die Auswahl konnte nicht gespeichert werden.",
      "Could not remember your choice."));
  };
  let failed = false, skipped = false;
  const later = () => show(tr("Später einrichten", "Set up later") + "\n  " + npx + " setup");
  let plan: ReturnType<typeof commandPlan> | undefined;
  if (!auto || !seen(loc.config,"command")) {
    try { plan = commandPlan(loc); }
    catch {
      if (!auto) {
        failed = true;
        warn(tr("Prüfe deinen Benutzerordner und die Rechte in .local/bin.",
          "Check your home folder and permissions in .local/bin."));
      }
    }
  }
  if (action === "remove") {
    if (!plan) return false;
    if (plan.action === "foreign") {
      warn(tr("Die Datei gehört nicht zu 0ps. Sie bleibt erhalten.", "This file does not belong to 0ps. It was kept."));
      return false;
    }
    if (plan.action === "create" && !lstatSync(dirname(plan.entry), {throwIfNoEntry:false})) {
      ok(tr("Kein lokaler Befehl eingerichtet.", "No local command is installed."));
      return true;
    }
    if (source === plan.entry) {
      say(tr("Zum vollständigen Entfernen braucht 0ps eine unabhängige Kopie. Führe diesen Befehl aus.",
        "A separate copy is needed to verify all files before removal. Run this command."));
      show("  " + npx + "@" + version + " setup remove");
      return false;
    }
    say(tr("Kopplung, Autostart und Schriften bleiben erhalten.", "Pairing, startup and fonts will be kept."));
    if (!await confirm("Lokalen Befehl und CLI-Kopie entfernen?", "Remove the local command and CLI copy?")) {
      say(tr("Unverändert.", "No changes."));
      return true;
    }
    try {
      if (!removeCommand(loc,plan,source,version)) {
        warn(tr("Befehl entfernt. Die Programmdateien konnten nicht unabhängig geprüft werden und bleiben erhalten.",
          "Command removed. The program files could not be independently verified and were kept."));
        show("  " + npx + "@" + version + " setup remove");
        return false;
      }
      remember("command");
      ok(tr("Lokaler Befehl entfernt.", "Local command removed."));
      return true;
    } catch {
      warn(tr("Entfernung unvollständig. Prüfe die Dateirechte.", "Removal incomplete. Check file permissions."));
      return false;
    }
  }

  const checkCommand = (current: ReturnType<typeof commandPlan>) => {
    if (current.pathHint) show(shimPathHint(current,lang));
    show("  0ps check");
    if (current.win && current.pathHint) {
      say(tr("Für eine sofortige Prüfung im bisherigen Fenster", "To check now in this window"));
      show("  npx.cmd @0ps/mcp check");
    }
  };
  if (plan && (plan.collision || plan.action === "foreign")) {
    if (!auto) {
      warn(tr("Ein anderer 0ps-Befehl oder eine fremde Datei ist vorhanden. Verwende vorerst diesen Befehl.",
        "A different 0ps command or file already exists. For now use this command."));
      show("  " + npx + " check");
      if (windows && plan.collision) show("  where.exe 0ps");
      if (plan.action === "foreign") show("  " + terminalText(plan.path));
      failed = true;
    }
  } else if (plan) {
    const installed = plan.action === "ours" && !!lstatSync(plan.entry,{throwIfNoEntry:false})?.isFile();
    const local = plan.entry === source;
    if (!installed || (!auto && !local)) {
      title(tr("Lokaler Befehl · optional", "Local command · optional"));
      say(tr("Nutze 0ps check ohne npx. Die CLI bleibt lokal in deinem Konto. Autostart bleibt unverändert.",
        "Use 0ps check without npx. The CLI stays in your account. Startup settings stay unchanged."));
      show("  " + terminalText(plan.path));
      if (plan.pathHint) say(tr("Danach musst du den Ordner noch zum PATH hinzufügen.",
        "You will also need to add the folder to PATH."));
      const yes = plan.action === "legacy"
        ? await confirm("Bisherige npx-Kurzform durch die lokale CLI ersetzen?", "Replace the npx shortcut with the local CLI?")
        : installed ? await confirm("Lokale CLI prüfen und bei Bedarf aktualisieren?", "Check the local CLI and update if needed?")
        : await confirm("0ps lokal einrichten?", "Set up 0ps locally?");
      if (!yes) { skipped = true; remember("command"); }
      else {
        try {
          await installCommand(loc,plan,source,version,!auto,running);
          remember("command");
          ok(tr("Lokale CLI bereit.", "Local CLI ready."));
          checkCommand(plan);
        } catch (error) {
          failed = true;
          if (windows && error instanceof Error && error.message === "active") {
            warn(tr("Die lokale CLI ist noch in Benutzung. Lass den Agenten laufen und starte das Update in einem zweiten Fenster.",
              "The local CLI is in use. Keep the agent running and start the update in a second window."));
            show("  npx.cmd @0ps/mcp@latest update");
          } else {
            warn(tr("Lokale CLI nicht eingerichtet. Prüfe Schreibrechte, vorhandene Dateien und laufende Agenten.",
              "Could not set up the local CLI. Check permissions, existing files and running agents."));
            show("  " + npx + "@latest setup");
          }
        }
      }
    } else if (!auto) {
      ok(tr("Lokaler Befehl eingerichtet.", "Local command installed."));
      checkCommand(plan);
    }
  }

  const fonts = (!auto || !seen(loc.config,"fonts")) && offeredFonts(style);
  if (windows || wslSession(style.env ?? process.env,style.platform)) {
    if (!auto) {
      say(tr("0ps wählt die Anzeige automatisch. Hier kannst du sie prüfen oder ändern.",
        "0ps selects the display automatically. Check or change it here."));
      show("  " + npx + " --logo-status\n  " + npx + " --logo-setup");
    }
  } else if (fonts) {
    title(tr("GNOME Terminal · optional", "GNOME Terminal · optional"));
    say(tr("Glattes Logo, klare Codes und Meldungen. Deine normale Schrift bleibt gleich.",
      "Smooth logo, codes and messages. Your regular font stays the same."));
    const yes = fonts === "codes" ? await confirm("Schrift für Codes und Meldungen ergänzen?", "Add the font for codes and messages?")
      : fonts === "logo" ? await confirm("Logo-Schrift ergänzen?", "Add the logo font?")
      : await confirm("Beide 0ps-Schriften für dein Konto installieren?", "Install both 0ps fonts for your account?");
    if (!yes) { skipped = true; remember("fonts"); }
    else {
      const result = manageLogoFont("install",lang);
      if (result.ok) remember("fonts");
      else failed = true;
      show(result.message);
    }
  } else if (!auto) {
    say(tr("Für diese Sitzung wird keine weitere Schrift angeboten.", "No additional font offered for this session."));
    show("  npx @0ps/mcp --logo-status");
  }
  if (skipped) later();
  return !failed;
}
