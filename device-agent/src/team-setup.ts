import { createHash, randomUUID } from "node:crypto";
import { CliError, gatewayAddress, type CliLang, type Command } from "./cli.js";
import { flowHeading, nextStep, paintHeading, statusLine, terminalText, TERM_WIDTH, wrapText } from "./format.js";
import { validTeamFolder } from "./team-io.js";

type Ask = (question: string) => Promise<string>;

export async function chooseConnection(
  command: Command, fresh: boolean, interactive: boolean, lang: CliLang, ask: Ask, offerSupport = true, offerProjects = true,
): Promise<"team" | "private" | "support" | "projects"> {
  if (command === "team" || command === "support") return command;
  if (command !== "connect" || !fresh || !interactive) return "private";
  const de = lang === "de";
  const choices = de
    ? ["Eigene Geräte – diesen Computer verbinden", "Teamgeräte – einen Ordner im Terminal freigeben", "Support – Hilfe ohne Konto erhalten"]
    : ["My devices – connect this computer", "Team devices – share one folder in the terminal", "Support – get help without an account"];
  const menu = [
    "", flowHeading(de ? "Einrichtung" : "Setup", 0, 0, de ? "Was möchtest du tun?" : "What would you like to do?"), "",
    ...choices.slice(0, offerSupport ? 3 : 2).map((item,i) => line(item, "  " + (i+1) + ")", "     ")),
    // 3 always means temporary support. Don't redirect a remembered 3 to a project.
    ...(offerProjects ? [line(de ? "Projekte – Ordner im Browser einrichten"
      : "Projects – set up a folder in the browser", offerSupport ? "  4)" : "  P)", "     ")] : []),
    "", de ? "Auswahl [Enter für Eigene Geräte]  " : "Choice [Enter for My devices]  ",
  ].join("\n");
  const answer = (await ask(menu)).trim().normalize("NFC").toLowerCase();
  if (["", "1", "eigene geräte", "eigene geraete", "meine geräte", "meine geraete", "my devices", "privat", "private"].includes(answer)) return "private";
  if (["2", "teamgeräte", "teamgeraete", "team devices", "team"].includes(answer)) return "team";
  if (offerSupport && ["3", "support"].includes(answer)) return "support";
  if (offerProjects && ["4", "p", "projekte", "projects"].includes(answer)) return "projects";
  throw new CliError(de ? "Wähle einen Eintrag aus der Liste." : "Choose one of the listed options.");
}

function line(text: string, indent = "", hanging = indent): string {
  return wrapText(text, Math.min(TERM_WIDTH, process.stderr.columns || TERM_WIDTH), indent, hanging);
}

/** Local approval alone neither creates a team nor grants a member access. */
export function teamNextSteps(lang: CliLang): string {
  const steps = lang === "de" ? [
    "Team wählen · Klicke bei deinem Team auf «Auswählen» oder auf «Team erstellen».",
    "Projekt zuordnen · Prüfe Gerät und Ordner. Fehlt das Projekt, wähle «Projekt hinzufügen» und bestätige die Zuordnung im Konto.",
    "Zugriff prüfen · Lade unter «Mitglieder» Personen ein und prüfe «Anfragen und Freigaben».",
  ] : [
    "Choose team · Click “Select” for a team you own or choose “Create team”.",
    "Link project · Check the device and folder. If the project is missing, choose “Add project” and confirm in your account.",
    "Review access · Invite people under “Members” and review “Requests and access”.",
  ];
  return steps.map((item,i) => line(item, "  " + (i+1) + ")", "     ")).join("\n");
}

/** Never wait for input in the terminal that handles incoming agent prompts. */
export function teamGuide(lang: CliLang, folder: string, url: string, running: boolean, needsLogin: boolean): string {
  const t = (de: string, en: string) => lang === "de" ? de : en;
  return [
    flowHeading(t("Teamgeräte", "Team devices"), 0, 0, t("Gerät mit Team verbinden", "Connect device to team")),
    statusLine("info", t("Lokal", "Local"), running
      ? t("Der Agent läuft bereits. Dieser Aufruf ändert keine Rechte.",
          "An agent is already running. This command leaves permissions unchanged.")
      : t("Lass dieses Terminal für den Agenten offen.", "Keep this terminal open for the agent.")),
    t("Gewählter Ordner", "Selected folder") + "  " + terminalText(folder),
    line(t("Die Ordnerwahl allein gibt Mitgliedern keinen Zugriff. Unter «Teamgeräte» siehst du nach der Zuordnung den Status und die aktiven Freigaben.",
      "Choosing a folder alone does not give members access. After linking, see the status and active grants under Team devices.")),
    "", paintHeading(t("Weiter im Browser", "Continue in the browser")), url, teamNextSteps(lang), "",
    nextStep([{
      title: running ? t("Danach im Terminal prüfen", "Then check in the terminal")
        : t("Danach in einem zweiten Terminal prüfen", "Then check in a second terminal"),
      body: (needsLogin ? t("Für die Prüfung zuerst im Terminal anmelden.", "Sign in at the terminal to check access.") +
        "\nnpx @0ps/mcp login\n" : "") + "npx @0ps/mcp folders check",
    }], lang),
  ].join("\n");
}

export function teamSetupUrl(gateway: string, deviceId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(deviceId)) throw new CliError("Invalid device ID.", "npx @0ps/mcp status");
  return gatewayAddress(gateway) + "/teams?device=" + encodeURIComponent(deviceId);
}

export async function confirmTeamFolder(
  requested: string[], approved: string[] | undefined, interactive: boolean,
  lang: CliLang, ask: Ask, expand: (path: string) => string,
): Promise<string> {
  const de = lang === "de";
  if (!interactive) throw new CliError(de
    ? "Team-Zugriff im Terminal bestätigen. --yes genügt nicht."
    : "Team access requires confirmation in a terminal. --yes cannot confirm it.");
  const invalid = () => new CliError(de
    ? "Wähle genau einen vorhandenen Projektordner ohne versteckte Pfade oder Links. Home und Stammverzeichnisse sind gesperrt."
    : "Choose one existing project folder without hidden paths or links. Home and root directories are blocked.");
  if (requested.length > 1) throw invalid();
  let project = requested[0];
  if (approved) {
    // Existing devices can share only one of their previously approved directories.
    const eligible: string[] = [];
    for (const dir of approved) {
      if (typeof dir === "string" && await validTeamFolder(dir)) eligible.push(dir);
    }
    if (!project && eligible.length === 1) project = eligible[0];
    if (!project && eligible.length > 1) {
      const list = eligible.map((dir, i) => "  " + (i + 1) + ") " + terminalText(dir)).join("\n");
      const index = await ask((de ? "Bereits freigegebene Ordner\n" : "Previously approved folders\n") +
        list + (de ? "\nNummer des Projektordners  " : "\nProject folder number  "));
      if (!/^[1-9][0-9]*$/.test(index.trim())) throw invalid();
      project = eligible[Number(index.trim()) - 1];
    }
    if (!eligible.length) throw new CliError(de
      ? "Keiner der freigegebenen Ordner eignet sich für ein Team."
      : "None of the approved folders is eligible for team sharing.",
      (de ? "Prüfe die freigegebenen Ordner und ihre Leserechte. Für einen separaten Projektordner kannst du die lokale Einrichtung öffnen." :
        "Review the approved folders and their read permissions. For a separate project folder, open local setup.") +
      "\nnpx @0ps/mcp status\nnpx @0ps/mcp projects");
    if (!eligible.includes(project)) throw new CliError(de
      ? "Wähle einen der bereits freigegebenen Projektordner."
      : "Choose a previously approved project folder.",
      (de ? "Zeige die Ordner an und starte die Auswahl erneut." : "List the folders and choose again.") +
      "\nnpx @0ps/mcp status\nnpx @0ps/mcp team");
  } else if (!project) {
    const answer = await ask(line(de ? "Wähle einen vorhandenen Ordner für dieses Projekt."
      : "Choose one existing folder for this project.") + (de ? "\nOrdnerpfad  " : "\nFolder path  "));
    if (!answer) throw invalid();
    project = expand(answer);
  }
  if (!await validTeamFolder(project)) throw invalid();
  const answer = await ask([
    "", de ? "Lokaler Team-Ordner" : "Local team folder", terminalText(project), "",
    line(de ? "Wähle nur den Projektordner. Seine Unterordner gehören dazu."
      : "Choose only the project folder. Its subfolders are included."),
    line(de ? "Du gibst den Zugriff pro Mitglied auf der Website frei."
      : "You approve access for each member on the website."),
    line(de ? "Jede Dateiänderung erfordert dein OK im Terminal."
      : "Each file change needs your approval in this terminal."),
    "", de ? "Nur diesen Ordner für Teams aktivieren? [j/N] " : "Enable only this folder for teams? [y/N] ",
  ].join("\n"));
  if (!/^(j|ja|y|yes)$/i.test(answer.trim())) throw new CliError(de
    ? "Team-Zugriff abgebrochen." : "Team setup cancelled.");
  return project;
}

export async function approvedTeamFolder(folder: unknown, dirs: string[], scopes?: string[]): Promise<string | undefined> {
  return typeof folder === "string" && dirs.includes(folder) && scopes?.includes("read") &&
    await validTeamFolder(folder) ? folder : undefined;
}

interface LocalTeam {
  teamFolder?: string;
  teamEpoch?: string;
  allowedDirs: string[];
  scopes?: string[];
  token?: string;
}

// A new approval never inherits a previous project's access, even for the same path.
export function enableTeam(config: LocalTeam, folder: string): void {
  config.teamFolder = folder;
  config.teamEpoch = randomUUID();
}

export function disableTeam(config: LocalTeam): void {
  delete config.teamFolder;
  delete config.teamEpoch;
}

const epochPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export async function teamHello(config: LocalTeam): Promise<{teamRootHash: string; teamEpoch: string} | undefined> {
  if (!config.teamFolder || typeof config.teamEpoch !== "string" || !epochPattern.test(config.teamEpoch)
      || typeof config.token !== "string" || !config.token.trim()
      || !Array.isArray(config.allowedDirs) || !Array.isArray(config.scopes)) return undefined;
  const folder = await approvedTeamFolder(config.teamFolder, config.allowedDirs, config.scopes);
  if (!folder) return undefined;
  return {
    teamRootHash: createHash("sha256").update(folder, "utf8").digest("hex"),
    teamEpoch: config.teamEpoch,
  };
}
