import { createHash } from "node:crypto";
import { dirname, relative, sep } from "node:path";
import { compareVersions, parseLatestVersion } from "./check.js";
import { checkGatewayForAccount, resolveGateway, type CliLang } from "./cli.js";
import { hasTeam, inside } from "./folder-view.js";
import type { FolderRuntime, RuntimeProfile } from "./folder-runtime.js";
import { nextStep, paintHeading, paintLogo, statusBadge, statusLine, styledTerminal, terminalText, wrapText, type ColorOpts } from "./format.js";
import { canonicalFolder, isPrivateStorage, isSecretPath } from "./guard.js";
import type { SessionInfo } from "./login.js";
import { AGENT_VERSION, effectivePermissions, normalizePermissionRules, PERMISSION_MODES, SCOPES,
  type PermissionMode, type ToolCategory } from "./permissions.js";
import { teamPathAllowed } from "./team-io.js";
import { teamHello } from "./team-setup.js";
import { isCredential } from "./terminal-response.js";

type Member = { member: string; project: string; team: string; role: "reader" | "developer"; expiresAt: number };
type Snapshot = {
  kind: "folder-access-v1";
  deviceId: string;
  online: boolean;
  agentVersion?: string;
  folderSession?: string;
  mode?: PermissionMode;
  grant?: { scopes: string[]; roots: string[] | null; expiresAt?: number };
  team?: { receipt: string; members: Member[] };
};
type Profile = RuntimeProfile & { session?: SessionInfo };
type Problem = "pair" | "login" | "owner" | "gateway" | "unsupported" | "offline" | "agent" | "profile" | "legacy" | "folder";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const date = (v: number) => Number.isSafeInteger(v) && v > 0 && v <= 8_640_000_000_000_000;
const label = (s: unknown) => typeof s === "string" && !!s.trim() && s.length <= 64 &&
  !/[@/\\\p{C}\p{Zl}\p{Zp}]/u.test(s.normalize("NFKC"));

function valid(s: Snapshot, id: string): boolean {
  if (s?.kind !== "folder-access-v1" || s.deviceId !== id || typeof s.online !== "boolean") return false;
  if (s.agentVersion !== undefined && !parseLatestVersion({ version: s.agentVersion })) return false;
  if (s.folderSession !== undefined && (typeof s.folderSession !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s.folderSession))) return false;
  const { grant, team } = s;
  if (grant !== undefined && (!Array.isArray(grant?.scopes) || grant.scopes.length > SCOPES.length ||
      !grant.scopes.every(scope => (SCOPES as readonly string[]).includes(scope)) ||
      (grant.expiresAt !== undefined && !date(grant.expiresAt)) ||
      !(grant.roots === null || (Array.isArray(grant.roots) && grant.roots.length <= 32 && grant.roots.every(hash))))) return false;
  return team === undefined || (!!grant && hash(team?.receipt) && Array.isArray(team.members) && team.members.length <= 2400 &&
    team.members.every(m => label(m?.member) && label(m.team) && label(m.project) && date(m.expiresAt) &&
      (m.role === "reader" || m.role === "developer")));
}

// Explicit, read-only lookup. Neither the device token nor a local path (even
// hashed) is sent. Older gateways may return the ordinary projects directory.
async function lookup(cfg: Profile, lang: CliLang, request: typeof fetch): Promise<Snapshot | Problem> {
  if (!cfg.token?.trim() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(cfg.deviceId)) return "pair";
  const login = cfg.session;
  if (!isCredential(login?.token) || !date(login.expiresAt) || login.expiresAt <= Date.now()) return "login";
  let gateway: string;
  try {
    gateway = resolveGateway(undefined, process.env, cfg.gateway, lang);
    checkGatewayForAccount(gateway, cfg.gateway, lang);
  } catch { return "gateway"; }
  try {
    const response = await request(gateway + "/auth/projects", {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "cache-control": "no-store", authorization: "Bearer " + login.token, accept: "application/json", "x-0ps-folder-device": cfg.deviceId },
    });
    if (response.status === 401) return "login";
    if (response.status === 403) return "owner";
    if (response.status === 404) return "unsupported";
    if (!response.ok) return "offline";
    if (!response.headers.get("content-type")?.startsWith("application/json")) return "unsupported";
    const snapshot = await response.json() as Snapshot;
    return valid(snapshot, cfg.deviceId) ? snapshot : "unsupported";
  } catch { return "offline"; }
}

export function versionLabel(version: string, lang: CliLang): string {
  const difference = compareVersions(version, AGENT_VERSION);
  const note = difference < 0 ? (lang === "de" ? "Agent älter" : "older agent")
    : difference > 0 ? (lang === "de" ? "CLI älter" : "older CLI") : "";
  return "Agent " + version + " · CLI " + AGENT_VERSION + (note ? " · " + note : "");
}

// Only hash locally known ancestors. Never pass gateway data to the filesystem.
// An unmatched spelling cannot establish a denial (case, aliases, nested grants).
function covered(target: string, roots: string[] | null) {
  if (roots === null) return true;
  for (let path = target;; path = dirname(path)) {
    if (roots.includes(digest(path))) return true;
    if (dirname(path) === path) return false;
  }
}

export async function inspectFolders(cfg: Profile, path: string | undefined, lang: CliLang, style: ColorOpts,
  current: () => Promise<FolderRuntime | undefined>, request: typeof fetch = fetch) {
  const de = lang === "de";
  const t = (a: string, b: string) => de ? a : b;
  const width = Math.min(96, Math.max(24, style.columns || 78));
  const line = (message: string, indent = "") => wrapText(message, width, indent);
  const lines = [paintHeading(t("Zugriff prüfen", "Check access"), style)];
  function folder(kind: "ok" | "info" | "warn", label: string, raw: string) {
    const badge = statusBadge(kind, label, style);
    const path = terminalText(raw);
    const gap = Math.max(2, 17 - badge.width);
    lines.push("", badge.text + (path.length + badge.width + gap > width ? "\n  " : " ".repeat(gap)) + paintLogo(path, style));
  }
  const finish = (verified: boolean) => ({ verified, text: lines.join("\n") });
  function problem(reason: Problem) {
    const [message, command] = {
      pair: [t("Kopple dieses Gerät zuerst.", "Pair this device first."), ""],
      login: [date(cfg.session?.expiresAt) && cfg.session.expiresAt <= Date.now()
        ? t("Sitzung abgelaufen. Deine Kopplung bleibt erhalten.", "Session expired. Your pairing stays intact.")
        : t("Anmeldung erforderlich. Deine Kopplung bleibt erhalten.", "Sign-in required. Your pairing stays intact."), " login"],
      owner: [t("Prüfe, ob das Gerät zu deinem Konto gehört.", "Check whether this device belongs to your account."), " open devices"],
      gateway: [t("Prüfe die gespeicherte Gateway-Adresse und LB_GATEWAY.", "Check the saved gateway address and LB_GATEWAY."), " status"],
      unsupported: [t("Keine passende Antwort vom Gateway. Prüfe die Rechte im Browser.", "No matching gateway response. Review access in your browser."), " open devices"],
      offline: [t("Gateway nicht erreichbar. Prüfe die Verbindung.", "Gateway unavailable. Check the connection."), " check"],
      agent: [t("Gerät offline. Prüfe den Agenten und starte ihn bei Bedarf.", "Device offline. Check the agent and start it if needed."), " status"],
      profile: [t("Profil, Modus oder Verbindung stimmt nicht mit dem laufenden Agenten überein. Prüfe den Dienst und das Profil.", "Profile, mode or connection does not match the running agent. Check the service and profile."), " status"],
      legacy: [t("Die aktive Verbindung bestätigt keine Ordner. Prüfe die Agent-Version.", "This connection does not confirm folders. Check the agent version."), " open devices"],
      folder: [t("Der Ordner fehlt oder enthält einen Link oder geschützten Pfad.", "Folder missing, linked or protected."), " folders list"],
    }[reason];
    const run = "npx @0ps/mcp" + command;
    lines.push(statusLine("warn", t("Ungeprüft", "Unverified"), message, style));
    if (styledTerminal(style)) {
      // Never interpolate a user-supplied path into a shell command.
      const again = !path ? "npx @0ps/mcp folders check" : path === process.cwd() ? "npx @0ps/mcp folders check ." : "";
      const retry = reason === "login" ? "\n" + (again
        ? t("Danach erneut prüfen", "Then check again") + "\n" + again
        : t("Prüfe danach die Rechte erneut.", "Then check access again.")) : "";
      lines.push("", nextStep(run + retry, lang, style));
    } else lines.push("  " + run);
    return finish(false);
  }
  const targets = path ? [path] : cfg.allowedDirs;
  const safe = (p: string | undefined) => !!p && !isPrivateStorage(p) && !isSecretPath(p);
  if (path && !safe(await canonicalFolder(path))) return problem("folder");
  const s = await lookup(cfg, lang, request);
  // Re-evaluate the filesystem after the network round trip. This is only
  // a snapshot; actual operations always recheck the grant and path.
  const team = await teamHello(cfg);
  const roots = await Promise.all(cfg.allowedDirs.map(canonicalFolder));
  const actual = path ? [await canonicalFolder(path)] : roots;
  if (path && !safe(actual[0])) return problem("folder");
  if (path) {
    const scope = roots.some(root => root && inside(root, actual[0]));
    const detail = team && inside(cfg.teamFolder, actual[0]) ? t("im Team-Ordner", "in the team folder")
      : team && inside(actual[0], cfg.teamFolder) ? t("enthält Team-Ordner", "contains the team folder")
      : scope ? t("in der Ordnerliste abgedeckt", "covered by folder list")
      : t("ausserhalb der Ordnerliste", "outside folder list");
    lines.push(line(t("Lokal · ", "Local · ") + detail));
  }
  if (typeof s === "string") return problem(s);
  if (!s.online) return problem("agent");
  if (s.agentVersion) {
    lines.push(line(versionLabel(s.agentVersion, lang)));
    if (compareVersions(s.agentVersion, "0.4.49") < 0) {
      lines.push(line(t("Achtung · Der alte Agent kann entfernte Ordner weiterhin freigeben.",
        "Caution · This old agent may still share removed folders.")));
      return problem("legacy");
    }
  }
  if (!s.folderSession || !s.agentVersion) return problem("legacy");
  const local = await current();
  if (!local?.matches || local.folderSession !== s.folderSession || local.version !== s.agentVersion ||
      !PERMISSION_MODES.includes(s.mode) || s.mode !== (cfg.permissionMode ?? "ask")) return problem("profile");
  const now = Date.now();
  const grant = s.grant;
  if (grant?.expiresAt && grant.expiresAt <= now) return problem("unsupported");
  if (s.team && (!team || s.team.receipt !== digest(JSON.stringify([cfg.deviceId, cfg.teamFolder, cfg.teamEpoch])) ||
      !grant?.scopes.includes("read") || !grant.roots?.includes(team.teamRootHash))) return problem("profile");

  const rules = normalizePermissionRules(cfg.permissionRules);
  const rights = effectivePermissions(s.mode, rules, grant?.scopes ?? []);
  const stamp = (ms: number) => ms === 8_640_000_000_000_000 ? t("unbefristet", "no expiry") :
    t("bis ", "until ") + new Date(ms).toLocaleString(de ? "de-CH" : "en-GB");
  if (grant) {
    lines.push(statusLine("ok", t("Verbunden", "Connected"), t("Profil bestätigt", "Profile confirmed") + " · " + s.mode +
      (grant.expiresAt ? " · " + stamp(grant.expiresAt) : ""), style));
  } else {
    lines.push(statusLine("warn", t("Gesperrt", "Blocked"), t("Keine gültige Gerätefreigabe. Prüfe «Meine Geräte».",
      "No current device grant. Review My devices."), style));
  }
  if (!local.interactive) lines.push(line(t("Agent ohne interaktives Terminal. Rückfragen sind gesperrt.",
    "Agent without an interactive terminal. Actions requiring confirmation are blocked.")));
  const read = t("Lesen", "Read"), write = t("Schreiben", "Write"), blocked = t("gesperrt", "blocked");
  const approval = t("mit Bestätigung", "with approval");
  const capabilities = (inScope: boolean) => (["read", "write", "shell"] as ToolCategory[]).map((key, i) => {
    const p = rights.categories[key];
    const action = rights.system[key].active ? t("systemweit", "system-wide") :
      inScope && p.active ? t("erlaubt", "allowed") : inScope && p.asksFirst && local.interactive ? approval : blocked;
    return [read, write, "Shell"][i] + " " + action;
  }).join(" · ");
  let verified = true, showMembers = false;
  if (!targets.length) lines.push(line(t("Keine lokalen Ordner gespeichert.", "No local folders saved.")));
  targets.forEach((raw, i) => {
    const target = actual[i];
    if (!safe(target)) {
      folder("warn", t("Ungeprüft", "Unverified"), raw);
      lines.push(line(t("Ordner fehlt, verlinkt oder geschützt.", "Missing, linked or protected folder."), "    "));
      verified = false;
      return;
    }
    const inLocal = roots.some(p => p && inside(p, target));
    const inScope = grant && inLocal && covered(target, grant.roots);
    if (team && inside(cfg.teamFolder, target)) {
      const part = relative(cfg.teamFolder, target).split(sep).join("/") || ".";
      if (!teamPathAllowed(part)) folder("warn", t("Team gesperrt", "Team blocked"), raw);
      else {
        showMembers = true;
        const exact = target === cfg.teamFolder;
        folder(s.team ? "ok" : "warn", exact ? "Team" : t("Team geerbt", "Inherited"), raw);
      }
    } else if (team && inside(target, cfg.teamFolder)) {
      folder("info", t("Enthält Team", "Has team"), raw);
      lines.push(line(t("Team nur in", "Team only in"), "    ") + "  " + terminalText(cfg.teamFolder));
    } else if (hasTeam(cfg) && !team) {
      verified = false;
      folder("warn", t("Team prüfen", "Check team"), raw);
    } else folder("info", t("Ohne Team", "No team"), raw);
    if (grant && inLocal && !inScope && grant.roots?.length) {
      verified = false;
      lines.push(line(t("Keine passende Gateway-Freigabe bestätigt. Unterordner oder Systemrechte können separat greifen.",
        "Gateway folder grant unconfirmed. Subfolders or system permissions may still apply."), "    "));
    } else {
      lines.push(line(t("Eigene · ", "Owner · ") + capabilities(!!inScope), "    "));
    }
  });
  if (Object.values(rights.system).some(p => p.active))
    lines.push(line(t("Systemrechte gelten auch ausserhalb der Ordner.", "System permissions also apply outside listed folders.")));
  if (rights.system.shell.active || rights.categories.shell.active || rights.categories.shell.asksFirst)
    lines.push(line(t("Shell · Die Ordnerliste begrenzt nur das Startverzeichnis eines Befehls.",
      "Shell · The folder list only limits the command’s starting directory.")));
  if (showMembers) {
    lines.push("", paintHeading(t("Teamzugriff · Shell gesperrt", "Team access · Shell blocked"), style));
    if (!s.team) {
      verified = false;
      lines.push(line(t("Der Ordner ist lokal ausgewählt. Das Gateway bestätigt noch keine aktive Teamfreigabe.",
        "The folder is selected locally. The gateway has not confirmed an active team share.")));
      if (grant) lines.push(line(t("Prüfe im Assistenten, ob dein Team ein Projekt für dieses Gerät und genau diesen Ordner hat.",
        "Use the guide to check whether your team has a project for this device and this exact folder.")));
    } else {
      const members = s.team.members.filter(m => m.expiresAt > now);
      if (!members.length) lines.push(line(t(
        "Keine aktiven Mitgliedsfreigaben. Prüfe dein Projekt und «Anfragen und Freigaben» im Browser.",
        "No active member grants. Review the project and “Requests and access” in the browser.")));
      const p = effectivePermissions(s.mode, rules, cfg.scopes ?? []).categories;
      for (const m of members) {
        const r = p.read.active ? t("erlaubt", "allowed") : p.read.asksFirst && local.interactive ? approval : blocked;
        const w = m.role === "developer" && grant.scopes.includes("write") && local.interactive &&
          (p.write.active || p.write.asksFirst) && (p.read.active || p.read.asksFirst) ? approval : blocked;
        const role = m.role === "developer" ? t("Entwicklung", "Developer") : t("Leser", "Reader");
        lines.push(line([m.team, m.project, m.member, role].join(" · "), "  "),
          line([read + " " + r, write + " " + w, stamp(m.expiresAt)].join(" · "), "    "));
      }
    }
    if (grant) lines.push("", "  " + paintLogo(s.team?.members.some(m => m.expiresAt > now)
      ? "npx @0ps/mcp open team" : "npx @0ps/mcp@latest team", style));
  }
  if (!grant || (!verified && !showMembers)) lines.push("  npx @0ps/mcp open devices");
  return finish(verified);
}
