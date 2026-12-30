import { constants } from "node:fs";
import { access, lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, parse, sep } from "node:path";
import { replaceBytes } from "./change-lock.js";
import { CliError, type CliLang } from "./cli.js";
import { folderView, hasTeam, inside, teamChanged, type FolderProfile } from "./folder-view.js";
import { okBlock, paintHeading, paintLogo, statusLine, styledTerminal, wrapText, type ColorOpts } from "./format.js";
import { pickFolder } from "./folder-picker.js";
import { canonicalFolder, isPrivateStorage, isSecretPath } from "./guard.js";
import { approvedTeamFolder, disableTeam, enableTeam, teamHello } from "./team-setup.js";

const command = "npx @0ps/mcp folders";
const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
interface FolderIO {
  lang: CliLang;
  interactive: boolean;
  configPath: string;
  source?: string;
  style: ColorOpts;
  running: () => number | null;
  ask: (question: string) => Promise<string>;
  show: (text: string) => void;
  expand: (path: string) => string;
  pick?: () => Promise<string | undefined>;
  inspect?: (path?: string) => Promise<string>;
  runtime?: string;
}

async function projectPath(input: string, io: FolderIO): Promise<string | undefined> {
  // A pasted path may be quoted. Do not interpret shell syntax or split on commas.
  const path = input.replace(/^(["'])(.*)\1$/, "$2");
  if (!path || unsafe.test(path) || path.trim() !== path) return;
  try {
    const absolute = io.expand(path);
    const root = await canonicalFolder(absolute);
    if (!root || !isAbsolute(root) || root === parse(root).root || root.length > 1024 || unsafe.test(root) ||
        root.split(sep).some(part => part.startsWith(".")) || isSecretPath(root) || isPrivateStorage(root) ||
        inside(root, await realpath(homedir())) || inside(root, await realpath(io.configPath))) return;
    await access(root, constants.R_OK | constants.X_OK);
    return root;
  } catch { return; }
}

function changed(a: FolderProfile, b: FolderProfile) {
  return teamChanged(a, b) || a.allowedDirs.length !== b.allowedDirs.length ||
    a.allowedDirs.some((dir, i) => dir !== b.allowedDirs[i]);
}

// New access must refer to the same directory at preview and at commit, even
// if a replacement at the same path is itself an ordinary directory.
async function selectionIdentity(before: FolderProfile, after: FolderProfile, io: FolderIO) {
  const selected = new Set(after.allowedDirs.filter(p => !before.allowedDirs.includes(p)));
  if (after.teamFolder) selected.add(after.teamFolder);
  const ids: string[] = [];
  for (const dir of selected) {
    if (await projectPath(dir, io) !== dir) return;
    const info = await lstat(dir, { bigint:true }).catch(() => null);
    if (!info?.isDirectory()) return;
    ids.push(String(info.dev) + "/" + info.ino);
  }
  return ids.join(",");
}

// Keep session data, language and unknown settings exactly as read. No normalized
// defaults or invocation flags are persisted by the folder editor.
async function commit(before: FolderProfile, after: FolderProfile, io: FolderIO, identity: string) {
  const { lang, configPath, source } = io;
  const de = lang === "de";
  const retry = new CliError(de
    ? "Profil, Ordner oder Agent hat sich geändert. Nichts gespeichert. Prüfe die Auswahl erneut."
    : "The profile, folders or running agent changed. Nothing saved. Review your choices again.", command);
  try {
    const raw = JSON.parse(source!);
    raw.allowedDirs = after.allowedDirs;
    if (teamChanged(before, after)) {
      disableTeam(raw);
      if (after.teamFolder) {
        raw.teamFolder = after.teamFolder;
        raw.teamEpoch = after.teamEpoch;
      }
    }
    await replaceBytes(configPath, Buffer.from(JSON.stringify(raw, null, 2)), 0o600, false, async () => {
      if (hasTeam(after) && !await teamHello(after)) throw retry;
      if (identity !== await selectionIdentity(before, after, io)) throw retry;
      const file = await lstat(configPath);
      if (!file.isFile() || file.nlink !== 1 || await readFile(configPath, "utf8") !== source || io.running()) throw retry;
    });
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(de ? "Speichern fehlgeschlagen. Prüfe die Schreibrechte für dein lokales Profil."
      : "Save failed. Check write permissions for your local profile.", "npx @0ps/mcp status");
  }
}

export async function manageFolders(before: FolderProfile, io: FolderIO): Promise<void> {
  const { lang, style, show, ask } = io;
  const t = (de: string, en: string) => lang === "de" ? de : en;
  const width = Math.max(24, Math.min(style.columns || 78, 96));
  const line = (s: string) => wrapText(s, width);
  const warn = (s: string) => show(statusLine("warn", "!", s, style));
  const draft: FolderProfile = { ...before, allowedDirs: [...before.allowedDirs] };
  const dirs = draft.allowedDirs;
  const undo: FolderProfile[] = [];
  const remember = () => {
    if (undo.length === 64) undo.shift();
    undo.push({ ...draft, allowedDirs: [...dirs] });
  };
  const selection = async (label: string) => {
    const choice = await ask(label + "  ");
    return /^[1-9]\d*$/.test(choice) ? Number(choice) - 1 : -1;
  };
  const runningNotice = () => {
    warn(t("Agent läuft. Eine Vorschau ist möglich. Beende vor dem Speichern laufende Aufgaben und dann den Agenten mit Strg+C im ursprünglichen Terminal oder stoppe den Dienst.",
      "Agent running. You can preview changes. Before saving, finish active tasks, then press Ctrl+C in the original terminal or stop the service."));
    show("  npx @0ps/mcp status");
  };
  show(await folderView(before, lang, style));
  if (!before.token?.trim()) {
    show("\n" + line(t("Kopple zuerst dieses Gerät.", "Pair this device first.")) + "\n  npx @0ps/mcp");
    return;
  }
  if (io.runtime) show(line(io.runtime));
  if (!io.interactive) return;
  if (!io.source) {
    show(line(t("Altes Profil. Starte 0ps einmal mit dem aktuellen Profil.", "Legacy profile. Start 0ps once to migrate it.")) + "\n  npx @0ps/mcp");
    return;
  }
  if (io.running()) runningNotice();

  const styled = styledTerminal(style);
  const cancel = () => show((styled ? "\n" : "") + t("Nichts gespeichert.", "Nothing saved."));
  const menu = [
    t("Pfad eingeben und hinzufügen", "Add folder by path"), t("Ordner entfernen", "Remove folder"),
    t("Team-Ordner wählen", "Choose team folder"), t("Teamfreigabe beenden", "Disable team sharing"),
    t("Vorschau und speichern", "Preview and save"), t("Mit Pfeiltasten hinzufügen", "Add with arrow keys"),
    ...(io.inspect ? [t("Aktive Rechte am Gateway prüfen", "Check active access at the gateway")] : []),
  ].map((label, i) => ({ key: String(i + 1), label }));
  for (;;) {
    const heading = changed(before, draft) ? t("Weiter bearbeiten", "Continue editing") : t("Verwalten", "Manage");
    const actions = [...menu];
    if (undo.length) actions.push({ key: "U", label: t("Letzte Änderung zurücknehmen", "Undo last edit") });
    actions.push({ key: "0", label: t("Abbrechen", "Cancel") });

    // All labels fit one cell per character. Measure before adding ANSI colours.
    const longest = Math.max(...actions.map(({ label }) => label.length));
    const prefix = "  1) ".length;
    const paired = styled && width >= 2 * (longest + prefix) + 2;
    const rows = [paintHeading(heading, style)];
    actions.forEach(({ key, label }, i) => {
      const text = wrapText(label, width, " ".repeat(prefix)).slice(prefix);
      const entry = "  " + paintHeading(key + ")", style) + " " + text;
      if (paired && i % 2) rows[rows.length - 1] += " ".repeat(longest + 2 - actions[i - 1].label.length) + entry;
      else rows.push(entry);
    });
    show("\n" + rows.join("\n"));
    const prompt = t("Auswahl [0]", "Choice [0]");
    const choice = await ask((styled ? "\n" + paintLogo(prompt, style) : prompt) + "  ");
    if (choice === "" || choice === "0") return cancel();
    if (choice === "7" && io.inspect) {
      show(line(t("Prüft das gespeicherte Profil am Gateway. Entwürfe und Pfade bleiben lokal.",
        "Checks the saved profile with the gateway. Drafts and paths stay local.")));
      const path = await ask(t("Ordnerpfad [alle]  ", "Folder path [all]  "));
      show(await io.inspect(path || undefined));
      continue;
    }
    if (choice.toLowerCase() === "u" && undo.length) {
      const last = undo.pop()!;
      dirs.splice(0, dirs.length, ...last.allowedDirs);
      disableTeam(draft);
      if (last.teamFolder !== undefined) draft.teamFolder = last.teamFolder;
      if (last.teamEpoch !== undefined) draft.teamEpoch = last.teamEpoch;
    } else if (choice === "1" || choice === "6") {
      if (dirs.length >= 32) {
        warn(t("Bis zu 32 Ordner. Entferne zuerst einen Eintrag.", "Up to 32 folders. Remove an entry first."));
        continue;
      }
      const input = choice === "6" ? await (io.pick ? io.pick() : pickFolder(lang, style))
        : await ask(t("Ordnerpfad  ", "Folder path  "));
      if (!input) continue;
      const dir = await projectPath(input, io);
      if (!dir) {
        warn(t("Wähle einen lesbaren Projektordner ohne versteckte Pfade oder Links. Home, Stamm- und Profilordner sind gesperrt.",
          "Choose a readable project folder without hidden paths or links. Home, root and profile directories are blocked."));
        continue;
      }
      const roots = await Promise.all(dirs.map(p => realpath(p).catch(() => p)));
      if (roots.includes(dir)) {
        warn(t("Dieser Ordner ist bereits eingetragen.", "That folder is already listed."));
        continue;
      }
      if (draft.teamFolder && inside(draft.teamFolder, dir)) {
        warn(t("Dieser Unterordner liegt im Teambereich. Wähle für «Meine Geräte» einen Pfad ausserhalb des Teamordners.",
          "This subfolder is within the team folder. For My devices, choose a path outside the team folder."));
        continue;
      }
      remember();
      dirs.push(dir);
    } else if (choice === "2" || choice === "3") {
      const share = choice === "3";
      if (!dirs.length) {
        warn(t("Füge zuerst einen Ordner hinzu.", "Add a folder first."));
        continue;
      }
      const i = await selection(share ? t("Nummer für das Team", "Number to share with team")
                                      : t("Nummer zum Entfernen", "Number to remove"));
      const dir = dirs[i];
      if (!dir) {
        warn(t("Wähle eine Nummer aus der Ordnerliste.", "Choose a number from the folder list."));
        continue;
      }
      if (share) {
        if (!before.allowedDirs.includes(dir) || !await approvedTeamFolder(dir, dirs, draft.scopes) || await projectPath(dir, io) !== dir) {
          warn(t("Wähle einen gespeicherten Ordner mit Leserecht ohne Profile, versteckte Pfade oder Links.",
            "Choose a saved folder with read permission and no profiles, hidden paths or links."));
          continue;
        }
        if (draft.teamFolder === dir && await teamHello(draft)) {
          warn(t("Das ist bereits der Team-Ordner.", "This is already the team folder."));
          continue;
        }
        if (hasTeam(draft)) {
          warn(t("Beende zuerst die bisherige Freigabe mit 4.", "Disable the previous share with 4 first."));
          continue;
        }
        remember();
        enableTeam(draft, dir);
      } else {
        if (dir === draft.teamFolder) {
          warn(t("Beende zuerst die Teamfreigabe mit 4. Der Ordner bleibt unter «Meine Geräte» erhalten.",
            "Disable team sharing with 4 first. The folder will stay in your personal list."));
          continue;
        }
        remember();
        dirs.splice(i, 1);
      }
    } else if (choice === "4") {
      if (!hasTeam(draft)) {
        warn(t("Kein lokaler Team-Ordner eingerichtet.", "No local team folder configured."));
        continue;
      }
      remember();
      disableTeam(draft);
    } else if (choice === "5") {
      if (!changed(before, draft)) {
        warn(t("Keine Änderungen zum Speichern.", "No changes to save."));
        continue;
      }
      if (hasTeam(draft) && !await teamHello(draft)) {
        warn(t("Ungültige Teamfreigabe. Beende sie zuerst mit 4.", "Invalid team share. Disable it with 4 first."));
        continue;
      }
      const identity = await selectionIdentity(before, draft, io);
      if (identity === undefined) {
        warn(t("Prüfe die gewählten Ordner. Ein Pfad ist gesperrt oder nicht mehr verfügbar.",
          "Check your selection. A folder is blocked or no longer available."));
        continue;
      }
      show("\n" + await folderView(draft, lang, style, before));
      if (io.running()) { runningNotice(); continue; }
      show(line(t("Gilt ab Agent 0.4.49. Ältere Dienste können entfernte Ordner wieder freigeben. Dateien und Gateway-Rechte bleiben unverändert.",
        "Requires agent 0.4.49 or newer. Older services may restore removed folders. Files and gateway permissions stay unchanged.")));
      const sharing = teamChanged(before, draft) && !!draft.teamFolder;
      const answer = await ask("\n" + (sharing ? line(t("Zum Freigeben und Speichern TEAM eingeben", "Type TEAM to share and save"))
        : t("Lokal speichern? [j/N]", "Save locally? [y/N]")) + "  ");
      if (sharing ? answer !== "TEAM" : !/^(j|ja|yes|y)$/i.test(answer)) {
        return cancel();
      }
      await commit(before, draft, io, identity);
      show(okBlock(t("Ordner lokal gespeichert. Noch nicht aktiv.", "Folders saved locally. Not active yet."),
        t("Starte die aktuelle Version im Terminal. Aktualisiere einen älteren Autostart-Dienst vor dem nächsten Dienststart.",
          "Start the latest version in this terminal. Update any older startup service before restarting it.") +
        "\nnpx @0ps/mcp@latest", lang, style));
      return;
    } else {
      warn(t("Wähle eine der angezeigten Nummern.", "Choose a number from the menu."));
      continue;
    }
    const dirty = changed(before, draft);
    show("\n" + await folderView(draft, lang, style, dirty ? before : undefined, dirty));
  }
}
