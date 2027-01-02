// Berechtigungsmodi des Agents. Ordner-Bypass bleibt auf erlaubte Ordner
// begrenzt. System-Bypass darf ausserhalb arbeiten, aber nur mit den
// getrennten System-Scopes aus dem Gateway-Grant und Owner-Bestätigung.
// Secret-Dateien brauchen zusaetzlich system-secrets. Shell-Sudo bleibt
// immer blockiert. Altname bypass migriert sicher zu folder-bypass.
export const AGENT_VERSION = "0.4.76";
export const PERMISSION_MODES = ["folder-bypass", "system-bypass", "ask", "read-only", "custom"] as const;
export const SCOPES = ["read", "write", "shell", "system-read", "system-write", "system-shell", "system-secrets"] as const;
export type Scope = (typeof SCOPES)[number];
export type PermissionMode = (typeof PERMISSION_MODES)[number];
export type PermissionAction = "allow" | "ask" | "deny";
export type ToolCategory = "read" | "write" | "shell";
export interface PermissionRules { read: PermissionAction; write: PermissionAction; shell: PermissionAction }
export const DEFAULT_PERMISSION_RULES: PermissionRules = { read: "allow", write: "ask", shell: "ask" };

export function normalizePermissionMode(v: unknown): PermissionMode | undefined {
  const s = String(v ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (s === "readonly" || s === "read") return "read-only";
  if (s === "bypass" || s === "folder") return "folder-bypass";
  if (s === "system") return "system-bypass";
  return (PERMISSION_MODES as readonly string[]).includes(s) ? s as PermissionMode : undefined;
}
export function normalizePermissionRules(v: unknown): PermissionRules {
  const o = v && typeof v === "object" ? v as Record<string, unknown> : {};
  const one = (x: unknown, d: PermissionAction): PermissionAction =>
    x === "allow" || x === "ask" || x === "deny" ? x : d;
  return { read: one(o.read, "allow"), write: one(o.write, "ask"), shell: one(o.shell, "ask") };
}
export function permissionModeLabel(mode: PermissionMode): string {
  return { "folder-bypass": "Ordner-Bypass", "system-bypass": "System-Bypass", ask: "Immer fragen", "read-only": "Nur lesen", custom: "Eigene Regeln" }[mode];
}
const READ_TOOLS = new Set(["read_bundle","list_directory","search_files","search_file_contents","search_contents","get_file_info","read_file","list_skills","get_skill","search_skills","read_multiple_files","classify_document","document_overview","parser_status","get_environment","get_permissions","list_allowed_directories","get_capabilities","health_check","get_system_resources","list_processes","get_audit_log","get_task_status","git_status","git_diff","git_log","agent_generate_plan","plan_encrypt","plan_run","plan_cancel","agent_encrypt","agent_advance","agent_cancel"]);
const WRITE_TOOLS = new Set(["create_directory","copy_file","copy_documents","write_file","edit_file","move_file","edit_block","delete_file"]);
const SHELL_TOOLS = new Set(["execute_command","run_command","shell","start_process","cancel_task","kill_process","force_terminate"]);
// Only catalogue names may appear verbatim in the local activity window.
export function knownToolName(tool: string): boolean {
  return READ_TOOLS.has(tool) || WRITE_TOOLS.has(tool) || SHELL_TOOLS.has(tool);
}
export function toolCategory(tool: string): ToolCategory {
  if (SHELL_TOOLS.has(tool)) return "shell";
  if (WRITE_TOOLS.has(tool)) return "write";
  if (READ_TOOLS.has(tool)) return "read";
  return "write"; // unbekannt = fail-safe wie Schreiben behandeln
}
export interface PermissionDecision { action: PermissionAction; category: ToolCategory; reason: string }
export function permissionDecision(mode: PermissionMode, rules: PermissionRules, tool: string): PermissionDecision {
  const category = toolCategory(tool);
  if (mode === "folder-bypass") return { action: "allow", category, reason: "Ordner-Bypass" };
  if (mode === "system-bypass") return { action: "allow", category, reason: "System-Bypass" };
  if (mode === "read-only") return category === "read"
    ? { action: "allow", category, reason: "Nur lesen" }
    : { action: "deny", category, reason: "Modus Nur lesen blockiert Schreiben/Shell" };
  if (mode === "custom") return { action: rules[category], category, reason: `Eigene Regel für ${category}` };
  return category === "read"
    ? { action: "allow", category, reason: "Lesen ohne Rueckfrage" }
    : { action: "ask", category, reason: "Immer fragen" };
}
const strictness: Record<PermissionAction, number> = { allow: 0, ask: 1, deny: 2 };
/**
 * The gateway sends the mode it has stored for the device with every call.
 * A call can overtake or trail a change of that mode, so the mode it names
 * and the mode this device runs in can differ. The stricter decision of the
 * two applies: a call can demand more care than the device, never less.
 */
export function strictestDecision(
  modes: readonly (PermissionMode | undefined)[], rules: PermissionRules, tool: string,
): PermissionDecision {
  let result: PermissionDecision | undefined;
  for (const mode of modes) {
    if (!mode) continue;
    const next = permissionDecision(mode, rules, tool);
    if (!result || strictness[next.action] > strictness[result.action]) result = next;
  }
  return result ?? permissionDecision("ask", rules, tool);
}
/** Work outside the allowed folders takes both: system-bypass on this device and in the call. */
export function systemModeActive(local: PermissionMode | undefined, named: PermissionMode | undefined): boolean {
  return (local ?? named) === "system-bypass" && (named ?? local) === "system-bypass";
}
/**
 * Whether a grant includes what a tool is for: reading, changing or a
 * command. A right for the whole system counts only where `system` holds.
 */
export function grantCovers(scopes: readonly string[], tool: string, system: boolean): boolean {
  const category = toolCategory(tool);
  return scopes.includes(category) || (system && scopes.includes(`system-${category}`));
}
export function scopesForMode(mode: PermissionMode, rules: PermissionRules, requested: string[]): string[] {
  let scopes = requested.length ? [...requested] : mode === "system-bypass"
    ? ["read", "write", "system-read", "system-write"] : ["read", "write"];
  if (mode === "read-only" || (mode === "custom" && rules.write === "deny")) scopes = scopes.filter(s => s !== "write" && s !== "system-write");
  if (mode === "read-only" || (mode === "custom" && rules.shell === "deny")) scopes = scopes.filter(s => s !== "shell" && s !== "system-shell");
  // System-Scopes nur als Vorschlag im System-Bypass; wirksam werden sie
  // erst durch ausdrueckliche Owner-Bestätigung im Gateway.
  if (mode !== "system-bypass") scopes = scopes.filter(s => !s.startsWith("system-"));
  if (!scopes.includes("read")) scopes.unshift("read");
  return scopes.filter(s => (SCOPES as readonly string[]).includes(s));
}

export interface EffectiveCategory {
  action: PermissionAction;
  granted: boolean;
  active: boolean;
  asksFirst: boolean;
  reason: string;
}
export interface EffectivePermissions {
  mode: PermissionMode;
  modeLabel: string;
  grantedScopes: string[];
  effectiveScopes: string[];
  inactiveScopes: string[];
  categories: Record<ToolCategory, EffectiveCategory>;
  system: Record<ToolCategory, EffectiveCategory>;
  secrets: { granted: boolean; active: boolean; reason: string };
  summary: string;
}

/**
 * Effektive Berechtigungen: Grants + Modus + eigene Regeln kombiniert.
 * Ein Bypass mit Grant ist "allow/aktiv", nie "ask". System-Scopes sind
 * nur im System-Bypass wirksam, Secrets nur mit system-secrets dazu.
 */
export function effectivePermissions(
  mode: PermissionMode, rules: PermissionRules, grantedScopes: string[],
): EffectivePermissions {
  const granted = [...new Set(grantedScopes.filter(s => (SCOPES as readonly string[]).includes(s)))];
  const effectiveScopes = scopesForMode(mode, rules, granted).filter(s => granted.includes(s));
  const inactiveScopes = granted.filter(s => !effectiveScopes.includes(s));
  const rep: Record<ToolCategory, string> = { read: "read_file", write: "write_file", shell: "execute_command" };
  const cat = (c: ToolCategory, system: boolean): EffectiveCategory => {
    const decision = permissionDecision(mode, rules, rep[c]);
    const scope = system ? `system-${c}` : c;
    const has = granted.includes(scope);
    const scopeEffective = system ? mode === "system-bypass" && has : has;
    let reason: string;
    if (!has) reason = `kein ${scope}-Grant`;
    else if (system && mode !== "system-bypass") reason = `${scope}-Grant unwirksam (Modus ist nicht System-Bypass)`;
    else if (decision.action === "deny") reason = decision.reason;
    else if (decision.action === "ask") reason = `${scope}-Grant, aber lokale Bestätigung (${decision.reason})`;
    else reason = `${scope}-Grant aktiv (${decision.reason}, ohne Rueckfrage)`;
    return {
      action: decision.action, granted: has,
      active: scopeEffective && decision.action === "allow",
      asksFirst: scopeEffective && decision.action === "ask",
      reason,
    };
  };
  const categories = { read: cat("read", false), write: cat("write", false), shell: cat("shell", false) };
  const system = { read: cat("read", true), write: cat("write", true), shell: cat("shell", true) };
  const secretsGranted = granted.includes("system-secrets");
  const secrets = {
    granted: secretsGranted,
    active: secretsGranted && mode === "system-bypass",
    reason: !secretsGranted ? "kein system-secrets-Grant (Secret-Dateien blockiert)"
      : mode === "system-bypass" ? "system-secrets aktiv (System-Bypass)"
      : "system-secrets unwirksam (Modus ist nicht System-Bypass)",
  };
  const label = (c: ToolCategory, e: EffectiveCategory) =>
    `${c}: ${e.active ? "aktiv" : e.asksFirst ? "fragt lokal" : "inaktiv"}`;
  const summary = `${permissionModeLabel(mode)} (${mode}) – ` +
    (["read", "write", "shell"] as ToolCategory[]).map(c => label(c, categories[c])).join(", ") +
    `; System: ${(["read", "write", "shell"] as ToolCategory[]).map(c => label(c, system[c])).join(", ")}` +
    `; Secrets: ${secrets.active ? "aktiv" : "blockiert"}` +
    (inactiveScopes.length ? `; unwirksame Grants: ${inactiveScopes.join(", ")}` : "");
  return {
    mode, modeLabel: permissionModeLabel(mode), grantedScopes: granted,
    effectiveScopes, inactiveScopes, categories, system, secrets, summary,
  };
}

export function describeAction(tool: string, args: Record<string, unknown>): string {
  const parts = [tool];
  if (tool === "search_files" && Array.isArray(args.focus)) {
    parts.push("read matching file contents / Dateiinhalte lesen (max. 20)");
  }
  for (const k of ["path","cwd","source","destination","destinationDir"]) if (typeof args[k] === "string") parts.push(`${k}=${String(args[k]).slice(0,300)}`);
  if (tool === "git_diff" && args.stat === true) parts.push("stat=true", "staged=" + (args.staged === true));
  if (args.overwrite === true) parts.push("overwrite=true");
  if (typeof args.command === "string") parts.push(`command=${args.command.replace(/(token|password|secret)=\S+/gi,"$1=***").slice(0,300)}`);
  return parts.join(" ");
}
