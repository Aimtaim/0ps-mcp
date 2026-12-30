import { isAbsolute, relative, sep } from "node:path";
import type { CliLang } from "./cli.js";
import { flowHeading, paintHeading, paintLogo, statusBadge, terminalText, wrapText, type ColorOpts } from "./format.js";
import { effectivePermissions, normalizePermissionRules, type PermissionMode, type PermissionRules } from "./permissions.js";
import { teamHello } from "./team-setup.js";
import { canonicalFolder } from "./guard.js";

export interface FolderProfile {
  name: string;
  token?: string;
  allowedDirs: string[];
  teamFolder?: string;
  teamEpoch?: string;
  scopes?: string[];
  permissionMode?: PermissionMode;
  permissionRules?: PermissionRules;
}

// Path components, not string prefixes: /work/app and /work/apple are siblings.
export function inside(root: string, target: string): boolean {
  const part = relative(root, target);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}

export function hasTeam(profile: FolderProfile): boolean {
  return profile.teamFolder !== undefined || profile.teamEpoch !== undefined;
}

export function teamChanged(a: FolderProfile, b: FolderProfile): boolean {
  return a.teamEpoch !== b.teamEpoch || a.teamFolder !== b.teamFolder;
}

export async function folderView(profile: FolderProfile, lang: CliLang, opts: ColorOpts, before?: FolderProfile, draft = false): Promise<string> {
  const de = lang === "de";
  const t = (deText: string, enText: string) => de ? deText : enText;
  const width = Math.max(24, Math.min(96, opts.columns || 78));
  const line = (s: string) => wrapText(s, width);
  const title = (s: string) => paintHeading(s, opts);
  const folders = profile.allowedDirs;
  const paths = await Promise.all(folders.map(canonicalFolder));
  const team = await teamHello(profile) ? profile.teamFolder : undefined;
  const lines = [
    flowHeading(t("Ordner", "Folders"), 0, 0, draft ? t("Entwurf", "Draft") :
      before ? t("Berechtigungsvorschau", "Permission preview") : profile.name, opts),
    "", title(before ? t("Nach dem Speichern", "After saving") : t("Lokal gespeichert", "Saved locally")),
  ];
  // Preserve spaces in names. Never pass an untrusted path to an ANSI formatter.
  function row(index: string, kind: "ok" | "info" | "warn" | "error", label: string, path: string) {
    const badge = statusBadge(kind, label, opts);
    const text = terminalText(path);
    const prefix = index.padStart(3) + "  " + badge.text;
    const gap = Math.max(2, 18 - badge.width);
    lines.push(prefix + (5 + badge.width + gap + text.length > width ? "\n     " : " ".repeat(gap)) + text);
  }
  if (!folders.length) lines.push(line(t("Keine lokalen Ordner.", "No local folders.")));
  folders.forEach((path, i) => {
    const target = paths[i];
    const index = String(i + 1) + ")";
    if (!target) row(index, "warn", t("Prüfen", "Check"), path);
    else if (team && target === team) row(index, "ok", t("Teamgeräte", "Team devices"), path);
    else if (team && inside(team, target)) row(index, "ok", t("Im Team", "Inside team"), path);
    else if (team && inside(target, team)) row(index, "info", t("Enthält Team", "Has team"), path);
    else if (!team && path === profile.teamFolder) row(index, "warn", t("Inaktiv", "Inactive"), path);
    else row(index, "info", t("Meine Geräte", "My devices"), path);
    if (target && target !== path) lines.push("     " + t("Ziel", "Target") + "  " + terminalText(target));
  });
  if (paths.some(path => !path)) lines.push(line(t("Prüfen · Ordner fehlt, ist gesperrt oder enthält einen Link.", "Check · Missing, blocked or linked folder.")));
  if (team && paths.some(p => p && p !== team && inside(p, team)))
    lines.push(line(t("Nur der markierte Team-Ordner samt Unterordnern ist fürs Team vorgesehen.",
      "Only the marked team folder and its subfolders are designated for teams.")));
  if (!team && hasTeam(profile)) {
    lines.push(line(t("Team inaktiv · Lokale Freigabe prüfen oder beenden.", "Team inactive · Check or disable local sharing.")));
    if (profile.teamFolder && !folders.includes(profile.teamFolder)) lines.push("  " + terminalText(profile.teamFolder));
  }
  if (before) {
    lines.push("", title(t("Änderungen", "Changes")));
    for (const path of folders) {
      if (!before.allowedDirs.includes(path)) row("+", "ok", t("Neu", "Added"), path);
    }
    for (const path of before.allowedDirs) {
      if (folders.includes(path)) continue;
      row("-", "error", t("Entfernt", "Removed"), path);
      const original = await canonicalFolder(path) ?? path;
      const parent = paths.find(p => p && inside(p, original));
      if (parent) lines.push(line(t("Bleibt erreichbar über", "Still covered by")) + "  " + terminalText(parent));
    }
    if (teamChanged(before, profile)) {
      if (hasTeam(before)) row("-", "warn", t("Team aus", "Team off"), before.teamFolder || "–");
      if (team) row("+", "ok", t("Team neu", "Team on"), team);
    }
  }

  if (draft) return lines.join("\n");
  const mode = profile.permissionMode;
  lines.push("", title(t("Lokale Rechte", "Local permissions")) + (mode ? "  ·  " + mode : ""));
  if (mode && profile.scopes && profile.token) {
    const permissions = effectivePermissions(mode, normalizePermissionRules(profile.permissionRules), profile.scopes);
    const { read, write, shell } = permissions.categories;
    const action = (p: typeof read) => p.active ? t("erlaubt", "allowed") :
      p.asksFirst ? t("auf Nachfrage", "ask first") : t("gesperrt", "blocked");
    function rights(label: string, r: string, w: string, s: string) {
      const parts = [t("Lesen ", "Read ") + r, t("Schreiben ", "Write ") + w, "Shell " + s];
      lines.push(wrapText(parts.join("  ·  "), width, label.padEnd(9), "  "));
    }
    const owner = (key: "read" | "write" | "shell") =>
      permissions.system[key].active ? t("systemweit", "system-wide") : action(permissions.categories[key]);
    rights(t("Eigene", "Owner"), owner("read"), owner("write"), owner("shell"));
    if (team) {
      const writable = (read.active || read.asksFirst) && (write.active || write.asksFirst);
      rights("Team", action(read), writable ? t("nur mit Bestätigung", "approval required") : t("gesperrt", "blocked"),
        t("gesperrt", "blocked"));
    }
    if (Object.values(permissions.system).some(p => p.active))
      lines.push(line(t("Achtung · Systemrechte erlauben auch Zugriffe ausserhalb dieser Ordner.",
        "Caution · System permissions also allow access outside these folders.")));
    if (shell.active || shell.asksFirst || permissions.system.shell.active) lines.push(line(t("Die Ordnerliste begrenzt nur das Startverzeichnis eines Befehls.",
      "For commands, the folder list limits only the starting directory.")));
    if (permissions.secrets.active) lines.push(line(t("Zugriff auf geschützte Dateien ist lokal erlaubt.", "Access to sensitive files is allowed locally.")));
  } else lines.push(line(t("Keine vollständigen lokalen Rechte gespeichert.", "No complete local permissions on file.")));

  lines.push("", line(t("«Meine Geräte» bedeutet hier ohne Teamfreigabe in diesem Profil. Gateway-Rechte ungeprüft.",
    "My devices means no team share in this profile. Gateway permissions unverified.")));
  if (!before && profile.token) lines.push(line(t("Aktive Rechte prüfen", "Check active permissions")) + "  " + paintLogo("npx @0ps/mcp folders check", opts));
  if (before && folders.some(p => !before.allowedDirs.includes(p))) lines.push(line(t(
    "Neue Ordner brauchen auch die passende Gateway-Freigabe. Falls sie fehlt, bestätige den Ordner beim erneuten Koppeln.",
    "New folders also need matching gateway access. If missing, approve the folder when pairing again.")));
  if (team || (before && hasTeam(before))) {
    lines.push(line(t("Mitgliedsrechte im Browser prüfen", "Check member access in the browser")) + "  " + paintLogo("npx @0ps/mcp open team", opts));
    if (before && team && teamChanged(before, profile)) lines.push(line(t(
      "Das Gateway muss genau diesen Team-Ordner freigeben. Not-Aus bleibt im Teammodus aus. Als Eigentümer kannst du Updates unter «Meine Geräte» starten und im Konto bestätigen.",
      "The gateway must approve this exact team folder. Emergency stop remains off in team mode. As the owner, start updates in My devices and confirm in your account.")));
  }
  return lines.join("\n");
}
