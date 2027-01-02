
import { homedir as skillHome } from "node:os";
import { open as openSkillFile } from "node:fs/promises";
// Lokale Datei-/Dokumenten-Tools des Device-Agents. Nur innerhalb erlaubter
// Verzeichnisse, Symlink-Flucht wird per realpath-Prüfung blockiert.
// Dateiänderungen werden vor der Bestätigung vorbereitet und vor dem
// Schreiben erneut geprüft. Gelöschte Dateien gehen in den Papierkorb.
import { isChangeTool, previewProposal, runChange } from "./file-changes.js";
import { isPrivateStorage } from "./guard.js";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { constants, existsSync, type BigIntStats } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { BUNDLE_TOOLS } from "./read-bundle-input.js";
import { runReadBundle } from "./read-bundle.js";
import { candidateDocument, type AdaptiveDocuments } from "./adaptive-documents.js";
import type { AdaptiveSearch } from "./adaptive-search.js";
import { batchText, isSearchText, searchTexts } from "./search-texts.js";
import { contextPage, selectContext } from "./scope.js";
import { fingerprint, parseFocus, type SearchMissCache } from "./context.js";
import { DOC_EXT, extractText, parserStatus } from "./documents.js";
import { buildOverview, classifyDocument, type CategoryRule, type OverviewFile } from "./classify.js";
import { AGENT_VERSION, DEFAULT_PERMISSION_RULES, effectivePermissions, normalizePermissionRules, systemModeActive, type PermissionMode, type PermissionRules } from "./permissions.js";
import { generateLocalPlan } from "./ollama-agent.js";
import { verlaufConfigDir } from "./verlauf-crypto.js";
import {
  advanceAgentBlob, cancelAgentBlob, cancelPlanBlob, encryptAgent,
  encryptPlan, runPlanBlob, type PlanRunContext,
} from "./plan-runner.js";
export { AGENT_VERSION };
import {
  canonicalFolder, err, escalatesPrivileges, globToRegExp, guardNewPath, guardPath, intersectAllowedDirs, isGlobPattern, rootsForHealth,
  isSecretPath, matchNamePattern, namesOutsidePath, namesSecretFile, redactSecrets, type GuardOptions,
} from "./guard.js";
import { clamp, extList, parseDate, sha256File, walkFiles, walkNotes } from "./fs-helpers.js";

export {
  globToRegExp, guardNewPath, guardPath, isGlobPattern, isSecretPath,
  matchNamePattern, redactSecrets, type GuardOptions,
};

// Skill playbooks are optional. OPS_SKILLS_DIR names their folder, with
// manifest.json inside. VOID_SKILL_PLAYBOOK_DIR is the earlier name of the
// same setting. Without either, "skills" in the agent's own folder is used
// (~/.config/localbridge on every platform, or LOCALBRIDGE_CONFIG_DIR), then
// the folder of the first installation, each only if it holds a manifest.
// The usual folder permissions still apply.
function skillRoot(): string | undefined {
  const configured = process.env.OPS_SKILLS_DIR || process.env.VOID_SKILL_PLAYBOOK_DIR;
  if (configured) return resolve(configured);
  return [
    join(verlaufConfigDir(), "skills"),
    join(skillHome(), "teamwork_projects", "ai-node", "docs", "skill-playbooks"),
  ].find(dir => existsSync(join(dir, "manifest.json")));
}

// Build a trusted namespace from the authenticated device and grant, never
// from arbitrary client fields. Session-less MCP keeps the account boundary.
function documentScope(ctx: ToolContext, dirs: string[]) {
  if (!ctx.documentReuse || !ctx.deviceId || !ctx.documentOwner ||
      !/^[a-f0-9]{64}$/.test(ctx.documentOwner) || !ctx.scopes ||
      !(ctx.scopes.includes("read") || (ctx.permissionMode === "system-bypass" &&
        ctx.scopes.includes("system-read")))) return;
  return {cache:ctx.documentReuse, key:fingerprint(["documents-v1",ctx.deviceId,ctx.documentOwner,
    ctx.focusSession,ctx.searchPlatform,ctx.localPermissionMode,ctx.permissionMode,
    ctx.permissionRules,ctx.scopes,dirs])};
}

async function documentText(path: string, ctx: ToolContext, dirs: string[], hint?: BigIntStats) {
  const extract = () => extractText(path, ctx.bundleDeadline);
  const load = (info?: BigIntStats) => {
    if (!candidateDocument(path)) return extract();
    const scope = ctx.bundleDocumentScope ?? documentScope(ctx,dirs);
    return scope ? scope.cache.extract(scope.key,path,extract,info) : extract();
  };
  if (!ctx.bundleDeadline) return load(hint);
  const info = hint ?? await lstat(path,{bigint:true});
  if (!info.isFile()) throw err("BAD_ARGS", "not a file");
  if (info.size > 20_000_000n) throw err("TOO_LARGE", "file too large");
  if (!info.ino || !info.ctimeNs || !info.mtimeNs) return load();
  const key = [path,info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join("\0");
  const shared = ctx.bundleDocument;
  if (shared && shared.key === key && shared.value) return shared.value;
  const result = await load(info);
  if (shared && (result.status === "ok" || result.status === "empty")) {
    shared.key = key;
    shared.value = result;
  }
  return result;
}

export async function runTool(tool: string, args: Record<string, unknown>, allowedDirs: string[], ctx: ToolContext = {}): Promise<unknown> {
  const t0 = Date.now();
  try {
    const result = await runToolInner(tool, args, allowedDirs, ctx);
    auditLocal(tool, true, t0);
    return result;
  } catch (e) {
    auditLocal(tool, false, t0, (e as { code?: string }).code ?? "ERROR");
    throw e;
  }
}

async function runToolInner(tool: string, args: Record<string, unknown>, allowedDirs: string[], ctx: ToolContext): Promise<unknown> {
  const startGeneration = stopGeneration;
  // Status and cancellation must not wait for an offline mount.
  const dirs = tool === "cancel_task" || tool === "get_task_status" ? [] :
    await intersectAllowedDirs(allowedDirs, args.allowedDirs);
  if (tool === "execute_command" || tool === "plan_run" || tool === "agent_advance")
    assertCommandActive(ctx, startGeneration);
  const scopes = ctx.scopes ?? [];
  const category = ["execute_command","cancel_task"].includes(tool) ? "shell"
    : ["create_directory","copy_file","copy_documents","write_file","edit_file","move_file","delete_file"].includes(tool) ? "write" : "read";
  // Beyond the allowed folders only if the device runs in system-bypass and the call names it too.
  const system = systemModeActive(ctx.localPermissionMode, ctx.permissionMode);
  const guardOpts: GuardOptions = {
    system: system && scopes.includes(`system-${category}`),
    secrets: system && scopes.includes("system-secrets"),
  };
  // Internes Gateway-Tool (nicht im MCP-Katalog, kein Planschritt):
  // erzeugt nur einen Plan per lokalem Ollama, fuehrt nichts aus.
  // Default aus (LOCALBRIDGE_AGENT_OLLAMA_ENABLED), nur Loopback.
  if (tool === "agent_generate_plan") return generateLocalPlan({ ...args, allowedDirs: dirs }, process.env, undefined, dirs);
  // Interne RAW-Plan-Tools (nicht im MCP-Katalog, keine Planschritte):
  // Inhalt wird hier auf dem Geraet ver-/entschluesselt und ausgefuehrt,
  // ans Gateway gehen nur Ciphertext-Blob + Koordinations-Meta.
  // Approval pro Schritt/Plan bleibt: plan-runner prueft Modus/Scopes
  // und fragt im Ask-Modus lokal nach (ctx.confirmTool).
  if (tool === "plan_encrypt") return encryptPlan(args, PLAN_TOOLS);
  if (tool === "agent_encrypt") return encryptAgent(args, PLAN_TOOLS);
  if (tool === "plan_cancel") return cancelPlanBlob(args);
  if (tool === "agent_cancel") return cancelAgentBlob(args);
  if (tool === "plan_run" || tool === "agent_advance") {
    const generation = stopGeneration;
    const runCtx: PlanRunContext = {
      allowedDirs: dirs,
      scopes: Array.isArray(args.grantScopes)
        ? args.grantScopes.map(String) : ctx.scopes,
      permissionMode: ctx.permissionMode,
      localPermissionMode: ctx.localPermissionMode,
      permissionRules: ctx.permissionRules,
      confirmTool: ctx.confirmTool,
      allowedTools: PLAN_TOOLS,
      budgetMs: Math.min(100_000,
        Math.max(1_000, Number(args.budgetMs ?? 90_000) || 90_000)),
      deferConfirmation: isChangeTool,
      executor: async (stepTool, stepArgs, confirmation) => {
        assertCommandActive(ctx, generation);
        const result = await runTool(stepTool, stepArgs, dirs, { ...ctx, confirmation,
          recoveryGroup: typeof args.recoveryGroup === "string" ? args.recoveryGroup : undefined });
        // A genuine stop interrupts the step. Ordinary disconnects do not undo completed work.
        if (generation !== stopGeneration) throw err("PERMISSION_DENIED", "Plan stopped");
        if (stepTool === "execute_command" && (result as {status?: string})?.status === "cancelled") {
          throw err("STEP_FAILED", "Command cancelled");
        }
        return result;
      },
    };
    return tool === "plan_run"
      ? runPlanBlob(args, runCtx)
      : advanceAgentBlob(args, runCtx);
  }
  if (isChangeTool(tool)) return runChange(tool, args, dirs, guardOpts, ctx);
  const gp = (path: string) => guardPath(dirs, path, guardOpts);
  const gn = (path: string) => guardNewPath(dirs, path, guardOpts);

  if (tool === "list_skills" || tool === "get_skill" || tool === "search_skills") {
    const root = skillRoot();
    if (!root) throw err("NOT_CONFIGURED", "No skill playbooks are set up on this device. Set OPS_SKILLS_DIR to their folder.");
    const safeRead = async (name: string) => {
      const requested = join(root, name);
      const p = await guardPath(dirs, requested, { system: guardOpts.system, secrets: false });
      if (p !== requested) throw err("FORBIDDEN", "skill path must not be a symlink");
      const fd = await openSkillFile(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = await fd.stat();
        if (!st.isFile() || st.size > 16384) throw err("BAD_ARGS", "invalid skill file");
        const buf = Buffer.alloc(16385);
        const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
        if (bytesRead > 16384) throw err("BAD_ARGS", "skill too large");
        return buf.subarray(0, bytesRead);
      } finally { await fd.close(); }
    };
    const manifest = JSON.parse((await safeRead("manifest.json")).toString("utf8"));
    if (manifest.version !== 1 || !Array.isArray(manifest.skills) || manifest.skills.length > 32 ||
        manifest.skills.some((s: any) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.name) || !/^[a-f0-9]{64}$/.test(s.sha256)))
      throw err("BAD_ARGS", "invalid skill manifest");
    const metadata = (s: any) => ({ name: s.name, sha256: s.sha256, description: typeof s.description === "string" ? s.description.slice(0, 300) : "" });
    if (tool === "list_skills") return { skills: manifest.skills.map(metadata) };
    if (tool === "search_skills") {
      if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 1000) throw err("BAD_ARGS", "query required, max 1000 characters");
      const words = new Set(args.query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
      const ranked = manifest.skills.map((s: any) => {
        const aliases = Array.isArray(s.aliases) ? s.aliases.slice(0, 32).filter((a: unknown) => typeof a === "string") : [];
        const matched = [...new Set<string>(aliases)].filter(a => words.has(a.toLowerCase()));
        return { ...metadata(s), score: matched.length, matched };
      }).filter((s: any) => s.score > 0).sort((a: any,b: any) => b.score-a.score || a.name.localeCompare(b.name));
      return { skills: ranked.slice(0, 3), method: "keyword" };
    }
    const entry = manifest.skills.find((s: any) => s.name === args.name);
    if (!entry) throw err("NOT_FOUND", "unknown skill");
    const data = await safeRead(entry.name + ".md");
    if (createHash("sha256").update(data).digest("hex") !== entry.sha256) throw err("FORBIDDEN", "skill digest mismatch");
    return { name: entry.name, sha256: entry.sha256, content: data.toString("utf8"), source: "local-playbook" };
  }
  if (tool === "read_bundle") {
    return runReadBundle(args.tasks, ctx, (name, input, child) => {
      // Called only after every child was approved. Keep the child's narrowed
      // grants and never pass parent scopes, credentials or approval callbacks.
      if (name === "read_file" || name === "classify_document")
        child.bundleDocumentScope = documentScope(ctx,dirs);
      return runTool(name, input, dirs, child);
    });
  }
  if (tool === "list_directory") {
    const dir = await gp(String(args.path));
    // Match the default string sort exactly, including case and non-ASCII names.
    const allNames = args.namesOnly === true
      ? (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      : (await readdir(dir)).sort();
    // Sensible Dateinamen ohne Secret-Scope ausblenden, Anzahl vermerken.
    const names = allNames.filter(entry => {
      const path = join(dir, typeof entry === "string" ? entry : entry.name);
      return !isPrivateStorage(path) && (guardOpts.secrets || !isSecretPath(path));
    });
    const hiddenSecrets = allNames.length - names.length;
    const offset = clamp(args.offset, 0, names.length), limit = clamp(args.limit, 100, 500);
    const entries = await Promise.all(names.slice(offset, offset + limit).map(async entry => {
      // Only links need their target type resolved for the names-only view.
      if (typeof entry !== "string" && !entry.isSymbolicLink())
        return { name: entry.name, type: entry.isDirectory() ? "dir" : "file" };
      const name = typeof entry === "string" ? entry : entry.name;
      const s = await stat(join(dir, name)).catch(() => null);
      const type = s?.isDirectory() ? "dir" : "file";
      return typeof entry === "string"
        ? { name, type, size: s?.size ?? null, mtime: s?.mtime.toISOString() ?? null }
        : { name, type };
    }));
    return { path: dir, total: names.length, totalIncludingHidden: allNames.length, hiddenSecrets, offset, entries };
  }
  if (tool === "get_file_info") {
    if (args.proposal !== undefined) return previewProposal(args, dirs, guardOpts);
    const p = await gp( String(args.path));
    const s = await stat(p);
    const hash = args.hash === true && s.isFile() && s.size <= 8 * 1024 * 1024 ? {sha256: await sha256File(p)} : {};
    return { ...hash, path: p, type: s.isDirectory() ? "dir" : "file", size: s.size, mtime: s.mtime.toISOString() };
  }
  if (tool === "read_file") {
    const p = await gp( String(args.path));
    const encoding = String(args.encoding ?? "utf8").toLowerCase();
    // The size check can also supply a generation hint on a cold read.
    // Hits still re-open the file with O_NOFOLLOW after normal path checks.
    const hint = encoding !== "base64" && (ctx.documentReuse || ctx.bundleDocumentScope) && candidateDocument(p)
      ? await lstat(p,{bigint:true}) : undefined;
    if (hint && !hint.isFile()) throw err("BAD_ARGS", "not a file");
    const s = hint ?? await stat(p);
    if (encoding === "base64") {
      if (!s.isFile()) throw err("BAD_ARGS", "not a file");
      if (s.size > 1_000_000) throw err("TOO_LARGE", "base64 read max 1 MB");
      const buf = await readFile(p);
      return { path: p, encoding: "base64", bytes: buf.length,
        sha256: createHash("sha256").update(buf).digest("hex"), content: buf.toString("base64") };
    }
    if (encoding !== "utf8" && encoding !== "text") throw err("BAD_ARGS", "encoding must be utf8 or base64");
    if (s.size > 20_000_000) throw err("TOO_LARGE", "file too large");
    const ext = extname(p).toLowerCase();
    if (DOC_EXT.has(ext) && ext !== ".txt" && ext !== ".md") {
      const ex = await documentText(p,ctx,dirs,hint);
      const offset = clamp(args.offset, 0, ex.text.length), limit = clamp(args.limit, 4000, 20_000);
      return { path: p, method: ex.method, status: ex.status, detail: ex.detail ?? null, totalChars: ex.text.length, offset, excerpt: ex.text.slice(offset, offset + limit) };
    }
    const shared = ctx.bundleDocument && (ext === ".txt" || ext === ".md")
      ? await documentText(p,ctx,dirs) : undefined;
    const raw = shared?.method === "text" ? undefined : await readFile(p);
    const lines = (raw ? raw.toString("utf8") : shared.text).split("\n");
    const hash = raw ? {sha256: createHash("sha256").update(raw).digest("hex")} : {};
    const offset = clamp(args.offset, 0, lines.length), limit = clamp(args.limit, 200, 1000);
    return { ...hash, path: p, totalLines: lines.length, offset, lines: lines.slice(offset, offset + limit) };
  }
  if (tool === "read_multiple_files") {
    const focus = parseFocus(args.focus);
    const paths = Array.isArray(args.paths) ? args.paths.slice(0, 20).map(String) : [];
    if (!paths.length) throw err("BAD_ARGS", "paths required (max 20)");
    const limit = clamp(args.limit, 4000, 20_000);
    const files = [];
    for (const raw of paths) {
      try {
        const p = await gp( raw);
        const ex = ctx.documentReuse && candidateDocument(p)
          ? await documentText(p,ctx,dirs) : await batchText(p);
        if (focus) {
          const { snippet, ...coverage } = await selectContext(p, ex.text, focus, "", limit);
          files.push({ path: p, status: ex.status, excerpt: snippet, ...coverage,
            ...(ex.detail ? { detail: ex.detail } : {}) });
          continue;
        }
        files.push({ path: p, method: ex.method, status: ex.status, detail: ex.detail ?? null, totalChars: ex.text.length, excerpt: ex.text.slice(0, limit), truncated: ex.text.length > limit });
      } catch (e) {
        files.push({ path: raw, error: (e as { code?: string }).code ?? "ERROR", message: (e as Error).message });
      }
    }
    return { files };
  }
  if (tool === "search_files") {
    const root = await gp( String(args.path));
    const pattern = String(args.pattern ?? "");
    const focus = parseFocus(args.focus);
    if (focus && !pattern.trim()) throw err("BAD_ARGS", "focused filename search requires a pattern");
    const limit = clamp(args.limit, 50, 200), offset = clamp(args.offset, 0, 100_000);
    const walked = await walkFiles(root, { extensions: extList(args.extensions), modifiedAfter: parseDate(args.modifiedAfter), modifiedBefore: parseDate(args.modifiedBefore), includeSecrets: guardOpts.secrets });
    const { files: all, hiddenSecrets } = walked;
    // Tell the caller when folders were skipped or the walk stopped early.
    const notes = walkNotes(walked);
    const hits = all.filter(f => matchNamePattern(pattern, relative(root, f.path)));
    if (focus) {
      // One public read call, no shell or plan. The internal batch guards each
      // selected path again. Never fetch more than the visible page.
      const page = hits.slice(offset, offset + Math.min(limit, 20));
      const files = page.length ? (await runToolInner("read_multiple_files",
        { paths: page.map(f => f.path), focus }, dirs, ctx) as { files: unknown[] }).files : [];
      return { root, pattern, total: hits.length, hiddenSecrets, offset, hits: files,
        truncated: offset + page.length < hits.length, ...notes };
    }
    return { root, pattern, glob: isGlobPattern(pattern), total: hits.length, hiddenSecrets, offset, hits: hits.slice(offset, offset + limit), truncated: offset + limit < hits.length, ...notes };
  }
  if (tool === "search_file_contents" || tool === "search_contents") {
    const root = await gp( String(args.path));
    const query = String(args.query ?? "").toLowerCase();
    if (!query) throw err("BAD_ARGS", "query required");
    const focus = parseFocus(args.focus);
    if (focus && (!query.trim() || query.length > 96 || /[\r\n\0]/.test(query))) {
      throw err("BAD_ARGS", "focused search requires a single-line query of at most 96 characters");
    }
    // No cache on unknown principals, non-Linux filesystems or elevated secret paths.
    const requested = extList(args.extensions);
    const extensions = requested?.length ? requested : [...DOC_EXT];
    const learner = tool === "search_file_contents" && process.platform === "linux" &&
      ctx.deviceId && ctx.focusOwner && !isSecretPath(root) && query.length <= 256 &&
      (scopes.includes("read") || guardOpts.system) ? ctx.adaptiveSearch : undefined;
    const attempt = learner?.begin(fingerprint([
      ctx.deviceId, ctx.focusOwner, ctx.focusSession, ctx.searchPlatform,
      ctx.localPermissionMode, ctx.permissionMode, ctx.permissionRules, scopes, dirs, root,
      extensions, parseDate(args.modifiedAfter), parseDate(args.modifiedBefore)
    ]), query, !!focus);
    const cache = focus && ctx.focusOwner && process.platform === "linux" ? ctx.searchMisses : undefined;
    const partition = cache ? fingerprint([ctx.focusOwner, ctx.focusSession, ctx.deviceId,
      ctx.permissionMode, ctx.permissionRules, scopes, dirs, root, query,
      ctx.localPermissionMode, ctx.searchPlatform]) : "";
    const versions = cache || attempt?.track ? new Map<string, string>() : undefined;
    const limit = clamp(args.limit, 20, 100), offset = clamp(args.offset, 0, 100_000);
    const walked = await walkFiles(root, {
      parallelStats: true, versions, extensions,
      modifiedAfter: parseDate(args.modifiedAfter), modifiedBefore: parseDate(args.modifiedBefore), includeSecrets: guardOpts.secrets,
    });
    const { files, hiddenSecrets } = walked;
    // "truncated" below only covers the pages of hits. These fields say
    // whether files were left out before any of them was read.
    const notes = walkNotes(walked);
    const hits: unknown[] = [];
    const errors: unknown[] = [];
    const eligible = files.filter(f => f.size <= 20_000_000);
    const scanned = eligible.length;
    const misses = new Map<string,string>();
    const layout = attempt?.track ? fingerprint(eligible.map(f => f.path)) : "";
    const last = attempt?.old?.layout === layout ? attempt.old.misses : undefined;
    const negative: (string | undefined)[] = new Array(attempt?.track ? eligible.length : 0);
    const slots = new Map<string, number>();
    let skipped = 0;
    // The compact plan can skip a whole run of files. Fall back to the
    // existing per-file focus cache if a layout changed or a plan was evicted.
    // Never promote a fallback hit: its expiry must not be extended.
    const pending = !attempt?.track && !cache ? eligible : eligible.filter((f, i) => {
      const version = versions!.get(f.path);
      if (!version || !isSearchText(f.path) || isSecretPath(f.path)) return true;
      if (last?.[i] === version) { negative[i] = version; skipped++; return false; }
      if (cache) {
        const key = fingerprint([partition, f.path, version]);
        if (cache.has(key)) return false;
        misses.set(f.path, key);
      }
      if (attempt?.track) slots.set(f.path, i);
      return true;
    });
    const page = focus && contextPage(extensions, String(args.query), focus, offset, limit, attempt?.definitions);
    const rememberMiss = (path: string) => {
      if (attempt?.track) {
        const i = slots.get(path);
        if (i !== undefined) negative[i] = versions!.get(path);
      }
      const key = misses.get(path);
      if (key) cache?.remember(key);
    };
    for await (const [f, ex] of searchTexts(pending, query, cache || attempt?.track ? rememberMiss : undefined)) {
      if (ex.status !== "ok" && ex.status !== "empty") {
        if (errors.length < 20) errors.push({ path: f.path, status: ex.status, detail: ex.detail ?? null });
        continue;
      }
      const idx = ex.text.toLowerCase().indexOf(query);
      if (idx < 0) {
        if ((cache || attempt?.track) && ex.method === "text") rememberMiss(f.path);
        continue;
      }
      if (page) {
        await page.add(f.path, ex.text);
      } else {
        const start = Math.max(0, idx - 80);
        hits.push({ path: f.path, size: f.size, mtime: f.mtime, method: ex.method, snippet: ex.text.slice(start, idx + query.length + 120).replace(/\s+/g, " ") });
      }
    }
    if (!errors.length) attempt?.commit(layout, negative, skipped);
    if (page) return { root, query, scanned, hiddenSecrets, offset, ...page.result(), errors, ...notes };
    return { root, query, scanned, total: hits.length, hiddenSecrets, offset, hits: hits.slice(offset, offset + limit), truncated: offset + limit < hits.length, errors, ...notes };
  }
  if (tool === "create_directory") {
    const target = await gn( String(args.path));
    const existed = await stat(target).then(s => s.isDirectory()).catch(() => false);
    await mkdir(target, { recursive: true });
    return { path: target, created: !existed, existed };
  }
  if (tool === "classify_document") {
    const p = await gp( String(args.path));
    const ex = await documentText(p,ctx,dirs);
    return { path: p, method: ex.method, status: ex.status, classification: classifyDocument(basename(p), ex.text.slice(0, 4000), ctx.localDocumentRules) };
  }
  if (tool === "document_overview") {
    const root = await gp( String(args.path));
    const walked = await walkFiles(root, {
      extensions: extList(args.extensions) ?? [...DOC_EXT],
      modifiedAfter: parseDate(args.modifiedAfter), modifiedBefore: parseDate(args.modifiedBefore),
      maxFiles: clamp(args.maxFiles, 500, 2000), includeSecrets: guardOpts.secrets,
    });
    const { files, hiddenSecrets } = walked;
    const overviewFiles: OverviewFile[] = [];
    for (const f of files) {
      const ex = f.size <= 20_000_000 ? await extractText(f.path) : null;
      overviewFiles.push({
        path: f.path, size: f.size, mtime: f.mtime,
        classification: classifyDocument(basename(f.path), ex?.text.slice(0, 4000) ?? "", ctx.localDocumentRules),
        extractStatus: ex?.status ?? "too_large",
      });
    }
    // Keine Inhalte in der Übersicht: nur Pfade, Kategorien, Gründe.
    return { root, scanned: files.length, hiddenSecrets, parsers: await parserStatus(), ...buildOverview(overviewFiles, ctx.localDocumentRules), ...walkNotes(walked) };
  }
  if (tool === "copy_documents") {
    // Zielordner-Kopie mit Manifest; Originale unverändert, kein Überschreiben ohne Flag.
    const root = await gp( String(args.path));
    // The offline profile only allows an existing, explicitly selected directory.
    const destDir = ctx.localDocumentRules
      ? await gp(String(args.destinationDir))
      : await gn(String(args.destinationDir));
    if (!ctx.localDocumentRules) await mkdir(destDir, { recursive: true });
    const destReal = await gp( destDir);
    const onlyCategories = Array.isArray(args.categories) ? args.categories.map(String) : null;
    const overwrite = args.overwrite === true;
    const { files } = await walkFiles(root, { extensions: extList(args.extensions) ?? [...DOC_EXT], maxFiles: clamp(args.maxFiles, 500, 2000), includeSecrets: guardOpts.secrets });
    const group = ctx.recoveryGroup ?? randomUUID();
    const manifest: unknown[] = [];
    const skipped: unknown[] = [];
    for (const f of files) {
      if (f.path.startsWith(destReal + sep)) continue;
      const ex = f.size <= 20_000_000 ? await extractText(f.path) : null;
      const cls = classifyDocument(basename(f.path), ex?.text.slice(0, 4000) ?? "", ctx.localDocumentRules);
      if (onlyCategories && (!cls || !onlyCategories.includes(cls.category))) {
        skipped.push({ path: f.path, reason: cls ? `category ${cls.category} not selected` : "unclassified" });
        continue;
      }
      const dest = join(destReal, basename(f.path));
      try {
        await runChange("copy_file", {source: f.path, destination: dest, overwrite}, dirs,
          guardOpts, {...ctx, recoveryGroup: group});
        manifest.push({ source: f.path, destination: dest, bytes: f.size, sha256: await sha256File(dest), category: cls?.category ?? null, owner: cls?.owner ?? null });
      } catch (e) {
        skipped.push({ path: f.path, reason: ["EEXIST","ALREADY_EXISTS"].includes((e as { code?: string }).code) ? "destination exists" : (e as Error).message });
      }
    }
    return { destinationDir: destReal, copied: manifest.length, manifest, skipped };
  }
  const phase3 = await phase3Tool(tool, args, dirs, ctx);
  if (phase3 !== undefined) return phase3;
  if (tool === "parser_status") return parserStatus(ctx.bundleDeadline);
  throw err("UNKNOWN_TOOL", `unknown tool ${tool}`);
}// ---- Phase 3: Umgebung, Ressourcen, Prozesse, Schreiben, Terminal ----
import { fork, spawn, type ChildProcess } from "node:child_process";
import { runCommandTree } from "./command-tree.js";
import { CommandJournal, type CommandMarker } from "./command-journal.js";
import { arch, cpus, freemem, homedir, hostname, loadavg, platform, release, totalmem, uptime } from "node:os";
import { randomUUID } from "node:crypto";
import { lstat, statfs } from "node:fs/promises";

export interface ConnectionInfo {
  connected: boolean;
  gateway?: string;
  lastConnectedAt?: string | null;
  lastDisconnectedAt?: string | null;
  reconnects?: number;
  connectAttempts?: number;
  backoffMs?: number;
}
export interface ToolContext {
  /** From the authenticated personal connection, never from public tool args. */
  recoveryDevice?: string;
  recoveryDirs?: string[];
  recoveryGroup?: string;
  confirmation?: string;
  changeActive?: () => boolean;
  /** Safe names and counts from the current authenticated connection only. */
  frequentReads?: {tools:string[];count:number}[];
  /** Trusted connection metadata. Never populate from client arguments. */
  documentOwner?: string;
  documentReuse?: AdaptiveDocuments;
  bundleDocumentScope?: ReturnType<typeof documentScope>;
  /** Internal shared deadline for Git and document subprocesses. Not a caller argument. */
  bundleDeadline?: number;
  /** One extraction, shared only by an approved preview and classification in this call. */
  bundleDocument?: {key?: string; value?: Awaited<ReturnType<typeof extractText>>};
  /** Local authorization mode before applying the gateway's directory policy. */
  localPermissionMode?: PermissionMode;
  /** Set by the connected agent, never selected by the tool arguments. */
  searchMisses?: SearchMissCache;
  adaptiveSearch?: AdaptiveSearch;
  searchPlatform?: string;
  focusOwner?: string;
  focusSession?: string;
  deviceId?: string; name?: string;
  /** Explicitly supplied by the offline CLI. Never read from args or MCP. */
  localDocumentRules?: readonly CategoryRule[];
  permissionMode?: PermissionMode; permissionRules?: PermissionRules;
  scopes?: string[];
  /** Lokale Bestaetigung pro Planschritt (Ask-Modus/eigene Regeln). */
  confirmTool?: (
    tool: string, args: Record<string, unknown>, reason: string,
  ) => Promise<boolean>;
  connection?: ConnectionInfo;
  /** Nur fuer Tests: Papierkorb-Verzeichnis ueberschreiben. */
  trashDir?: string;
}
export const PHASE3_TOOLS = ["get_environment","get_permissions","list_allowed_directories","get_capabilities","health_check","get_system_resources","list_processes","get_audit_log","write_file","edit_file","move_file","delete_file","execute_command","get_task_status","cancel_task","git_status","git_diff","git_log"];
/** Alle Geraete-Tools des Agents (ohne Gateway-eigene list_devices/get_device_status). */
const PLAN_TOOLS = ["list_directory","search_files","search_file_contents","get_file_info","read_file","list_skills","get_skill","search_skills","read_multiple_files","classify_document","document_overview","parser_status","create_directory","copy_file","copy_documents",...PHASE3_TOOLS];
export const DEVICE_TOOLS = [...PLAN_TOOLS, "read_bundle"];

// Only fixed read capabilities belong in hello. Keep runtime settings, paths
// and per-session usage data behind the permission-checked get_capabilities.
const READ_FEATURES = { sourceSearch: true, scopedFocus: true, bundleFocus: true, bundleTools: BUNDLE_TOOLS } as const;
export const HELLO_READ_FEATURES = { readBundle: DEVICE_TOOLS.includes("read_bundle"), ...READ_FEATURES } as const;

// What a hello announces. Personal control paths stay off a team connection.
// expectedState goes out in every mode: runChange checks expectedSha256 and
// expectedDestinationSha256 whether or not a team folder is shared.
export function helloCapabilities(personal: boolean, update: boolean) {
  return {
    expectedState: true,
    ...(personal ? {startup:true, emergencyStop:true, durableStop:true, commandControl:true, changeProtection:true,
      readFeatures:HELLO_READ_FEATURES, ...(update ? {update:true} : {})} : {}),
  };
}

interface AuditLocal { ts: number; tool: string; ok: boolean; errorCode?: string; durationMs: number }
const localAudit: AuditLocal[] = [];
function auditLocal(tool: string, ok: boolean, t0: number, errorCode?: string) {
  localAudit.push({ ts: Date.now(), tool, ok, errorCode, durationMs: Date.now() - t0 });
  if (localAudit.length > 500) localAudit.splice(0, localAudit.length - 500);
}

type CommandObserver = (outcome: "ok" | "failed" | "stopped" | "timeout", endedAt: number) => void;

interface Task {
  id: string; program: string; commandPreview: string; cwd: string; status: "running" | "done" | "failed" | "timeout" | "cancelled";
  exitCode: number | null; stdout: string; stderr: string; truncated: boolean;
  startedAt: number; endedAt?: number; timer?: ReturnType<typeof setTimeout>;
  stop?: () => void;
  uncertain?: boolean;
  observer?: CommandObserver;
  lastRunningSample?: { stdoutChars: number; stderrChars: number; truncated: boolean };
  statusWaiters?: Set<() => void>;
  done: Promise<void>; resolveDone: () => void;
}
const tasks = new Map<string, Task>();
// Cancellation or a timeout can precede the actual child close event.
const activeChildren = new Set<Task>();
export function hasRunningChildren(){ return activeChildren.size !== 0; }
export function runningCommandCount(): number { return activeChildren.size; }

function reportCommand(task: Task, callback: CommandObserver) {
  const outcome = task.uncertain ? "failed" : task.status === "done" ? "ok"
    : task.status === "cancelled" ? "stopped" : task.status === "timeout" ? "timeout" : "failed";
  // A display failure must never alter the command or its result.
  try { callback(outcome, task.endedAt ?? Date.now()); } catch {}
}

/** One local observer per task. A new view replaces the old one. The
 * process may have closed since execute_command returned its snapshot. */
export function observeCommand(taskId: string, callback: CommandObserver): boolean {
  const task = tasks.get(taskId);
  if (!task) return false;
  if (activeChildren.has(task)) task.observer = callback;
  else reportCommand(task, callback);
  return true;
}

let journal: CommandJournal | undefined;
export function configureCommandJournal(configPath: string, deviceId: string): void {
  journal = new CommandJournal(configPath, deviceId);
}
export function getUnconfirmedCommands(): number {
  return journal?.unconfirmed() ?? 0;
}

let stopGeneration = 0;
function assertCommandActive(ctx: ToolContext, generation: number) {
  if (generation !== stopGeneration || (ctx.changeActive && !ctx.changeActive())) {
    throw err("PERMISSION_DENIED", "Command stopped or permissions changed");
  }
}

async function waitForClose(pending: Pick<Task,"done">[], ms: number) {
  if (!pending.length) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(pending.map(task => task.done)),
      new Promise<void>(resolve => { timer = setTimeout(resolve, ms); }),
    ]);
  } finally { clearTimeout(timer); }
}

// A timed-out Promise.race cannot detach its handlers from task.done.
// Share one completion handler and detach each waiter when its own wait ends.
async function waitForStatus(task: Task, ms: number) {
  if (!task.statusWaiters) {
    const waiters = task.statusWaiters = new Set<() => void>();
    void task.done.then(() => {
      for (const notify of waiters) notify();
      task.statusWaiters = undefined;
    });
  }
  const waiters = task.statusWaiters;
  if (waiters.size >= 16) return; // Excess polls still get an immediate snapshot.
  let notify!: () => void;
  const done = new Promise<void>(resolve => { notify = resolve; });
  waiters.add(notify);
  try { await waitForClose([{done}], ms); }
  finally { waiters.delete(notify); }
}

const commandPrograms = new Set([
  "node", "npm", "npx", "python", "python3", "git", "cargo", "go", "dotnet",
  "java", "php", "ruby", "deno", "bun", "yarn", "pnpm", "make", "cmake",
  "docker", "sleep", "sh", "bash", "pwsh", "powershell",
]);

/** Only return fixed program labels and timing information for active commands. */
export function listRunningCommands() {
  const now = Date.now();
  // Set insertion order also distinguishes starts in the same millisecond.
  const recent = [...activeChildren].slice(-100).reverse();
  const unconfirmed = getUnconfirmedCommands();
  return {
    ok: true as const,
    total: activeChildren.size,
    ...(unconfirmed ? {unconfirmed} : {}),
    tasks: recent.map(task => {
      return {
        taskId: task.id, program: task.program,
        startedAt: task.startedAt, elapsedMs: Math.max(0, now - task.startedAt),
        stopping: task.status !== "running",
      };
    }),
  };
}

function requestCommandStop(task: Task) {
  if (task.status === "running") task.status = "cancelled";
  // Retry earlier requests only after their own escalation/OS command has finished.
  task.stop?.();
}

/** A task ID is local to this agent instance. Never interpret it as a PID. */
export async function stopRunningCommand(taskId: string) {
  const task = [...activeChildren].find(child => child.id === taskId);
  if (!task) return { ok: false, code: "NOT_RUNNING" } as const;
  requestCommandStop(task);
  await waitForClose([task], 3_000);
  return { ok: true, taskId, status: activeChildren.has(task) || task.uncertain ? "pending" : "stopped" } as const;
}

/** Internal owner control only. Never accepts a process ID, task ID or command. */
export async function stopRunningCommands(): Promise<{stopped: number; remaining: number}> {
  // Invalidate pre-stop work synchronously, even during an async path check.
  stopGeneration++;
  const pending = [...activeChildren];
  for (const task of pending) requestCommandStop(task);
  // A task can already say "cancelled" or "timeout" before its child has closed.
  await waitForClose(pending, 3_000);
  const remaining = pending.filter(task => activeChildren.has(task)).length;
  // A crashed supervisor may move a task from live control back to
  // the journal during this wait. Do not count that transition as a stop.
  const lost=pending.filter(task=>task.uncertain && !activeChildren.has(task)).length;
  return {stopped: pending.length - remaining - lost,
    remaining: remaining + Math.max(lost,getUnconfirmedCommands())};
}

function appendOutput(task: Task, key: "stdout" | "stderr", chunk: Buffer, limit: number) {
  const room = Math.max(0, limit - task.stdout.length - task.stderr.length);
  // Keep draining both pipes, but never decode or scan discarded bytes.
  if (!room) {
    if (chunk.length) task.truncated = true;
    return;
  }
  const text = redactSecrets(chunk.toString("utf8"));
  if (text.length > room) task.truncated = true;
  task[key] += text.slice(0, room);
}
function finishCommand(task:Task,code:number|null,confirmed:boolean) {
  if (!activeChildren.delete(task)) return;
  clearTimeout(task.timer);
  task.stop=undefined;
  task.lastRunningSample=undefined;
  task.uncertain=!confirmed;
  task.exitCode=confirmed ? code : null;
  if (confirmed) task.endedAt=Date.now();
  if (task.status==="running") task.status=confirmed && code===0 ? "done" : "failed";
  task.resolveDone();
  const observer = task.observer;
  task.observer = undefined;
  if (observer) reportCommand(task, observer);
}

function superviseCommand(task:Task,marker:CommandMarker,command:string,cwd:string,
    env:NodeJS.ProcessEnv,timeoutMs:number,canStart:()=>boolean):ChildProcess {
  // A fresh Node invocation must not inherit debugging, preload or test
  // runner arguments. The command itself is never in the supervisor argv.
  const clean={...env};
  for (const key of Object.keys(clean)) {
    if (/^NODE_(OPTIONS|PATH|CHANNEL_FD|CHANNEL_SERIALIZATION_MODE|UNIQUE_ID)$/i.test(key)) delete clean[key];
  }
  const options={
    // Windows must also let the supervisor outlive abrupt parent exit.
    cwd,env:clean,execArgv:[],windowsHide:true,detached:true,
    stdio:["ignore","pipe","pipe","ipc"] as ("ignore"|"pipe"|"ipc")[],
  };
  const watcher=fork(new URL("./command-watchdog.js",import.meta.url),[],options);
  const deadline=task.startedAt+timeoutMs;
  let ready=false, sent=false;
  let receipt:{code:number|null;confirmed:boolean}|undefined;
  const disconnect=()=>{
    if (watcher.connected) {
      try { watcher.disconnect(); } catch { /* The child also observes EOF. */ }
    }
  };
  function send(data:object) {
    if (!watcher.connected) return;
    try { watcher.send(data,error=>{ if (error) disconnect(); }); }
    catch { disconnect(); }
  }
  // If cancellation beats the handshake, the status check below sends
  // a single stop instead of racing two messages against IPC shutdown.
  task.stop=()=>{ if (ready && !receipt) send({type:"stop"}); };
  watcher.on("message",(msg:{type?:string; confirmed?:boolean; code?:number|null; timedOut?:boolean})=>{
    if (receipt) return;
    if (msg?.type==="ready" && !ready) {
      ready=true;
      // Recheck permissions after the asynchronous fork, including a
      // possible offline transition or owner stop while Node booted.
      if (Date.now()>=deadline && task.status==="running") task.status="timeout";
      if (task.status!=="running" || !canStart()) {
        if (task.status==="running") task.status="cancelled";
        task.stop?.();
        return;
      }
      sent=true;
      send({type:"run",command});
      command="";
    } else if (msg?.type==="finished" && typeof msg.confirmed==="boolean" &&
        (msg.code===null || Number.isSafeInteger(msg.code))) {
      receipt={code:msg.code!,confirmed:msg.confirmed};
      if (msg.timedOut===true && task.status==="running") task.status="timeout";
      clearTimeout(task.timer);
    }
  });
  watcher.once("error",disconnect);
  const closed=()=>{
    if (!activeChildren.has(task)) return;
    // No launch before the ready handshake. Once dispatched, only the
    // watcher can retire the marker after verifying the real process tree.
    if (!sent) marker.complete();
    else marker.release();
    if (!receipt && task.status==="running") task.stderr+="Command supervisor unavailable.";
    finishCommand(task,receipt?.code ?? null,!sent || receipt?.confirmed===true);
  };
  watcher.once("close",closed);
  // A surviving command can hold the output pipes open after its
  // supervisor crashed. Move the job back to the journal immediately.
  watcher.once("exit",(code,signal)=>{
    if (!sent || (!receipt && (signal!==null || code!==0))) closed();
  });
  send({type:"prepare",deadline,ticket:marker.ticket});
  return watcher;
}

// Only running polls opt in. Compare the retained buffers across clients,
// independently of pagination, and keep no output or timing history.
function sampleRunningTask(task: Task) {
  const previous = task.lastRunningSample;
  const stdoutChars = task.stdout.length, stderrChars = task.stderr.length;
  if (previous && previous.stdoutChars === stdoutChars && previous.stderrChars === stderrChars &&
      previous.truncated === task.truncated) return "unchanged";
  task.lastRunningSample = { stdoutChars, stderrChars, truncated: task.truncated };
  return previous ? "changed" : "first";
}

// Count the stored, redacted strings without joining or slicing either stream.
// These are snapshot lengths, not output cursors or progress percentages.
function taskStatus(task: Task) {
  const durationMs = Math.max(0, (task.endedAt ?? Date.now()) - task.startedAt);
  return {
    taskId: task.id, status: task.status, exitCode: task.exitCode,
    startedAt: new Date(task.startedAt).toISOString(),
    endedAt: task.endedAt ? new Date(task.endedAt).toISOString() : null,
    durationMs, stdoutChars: task.stdout.length, stderrChars: task.stderr.length,
    truncated: task.truncated,
    ...(task.status === "running"
      ? { retryAfterMs: durationMs < 5_000 ? 1_000 : durationMs < 20_000 ? 2_000 : 5_000 }
      : {}),
  };
}

function taskView(task: Task, offset = 0, limit = 20_000, compact = false) {
  const combined = task.stdout + (task.stderr ? `\n[stderr]\n${task.stderr}` : "");
  return {
    taskId: task.id, status: task.status, exitCode: task.exitCode,
    command: task.commandPreview, cwd: task.cwd,
    startedAt: new Date(task.startedAt).toISOString(),
    endedAt: task.endedAt ? new Date(task.endedAt).toISOString() : null,
    durationMs: (task.endedAt ?? Date.now()) - task.startedAt,
    stdout: task.stdout.slice(offset, offset + limit),
    stderr: task.stderr.slice(offset, offset + limit),
    // stdout is identical to output only when the complete stderr stream is empty.
    ...(compact && !task.stderr ? {} : { output: combined.slice(offset, offset + limit) }),
    totalChars: combined.length, offset, truncated: task.truncated || offset + limit < combined.length,
  };
}

async function listProcesses(args: Record<string, unknown>) {
  const limit = clamp(args.limit, 50, 200);
  const query = String(args.query ?? "").toLowerCase();
  const run = (cmd: string, argv: string[]) => new Promise<string>((resolve, reject) => {
    const child = spawn(cmd, argv, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", errOut = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(err("TIMEOUT", "process list timeout")); }, 5_000);
    child.stdout.on("data", d => { out += d; if (out.length > 2_000_000) child.kill("SIGKILL"); });
    child.stderr.on("data", d => { errOut += d; });
    child.on("error", e => { clearTimeout(timer); reject(e); });
    child.on("close", code => { clearTimeout(timer); code === 0 ? resolve(out) : reject(err("ERROR", errOut.slice(0, 300) || `${cmd} exit ${code}`)); });
  });
  let processes: Record<string, unknown>[] = [];
  if (platform() === "win32") {
    const out = await run("tasklist", ["/fo", "csv", "/nh"]);
    processes = out.split(/\r?\n/).filter(Boolean).map(line => {
      const cells = [...line.matchAll(/"([^"]*)"/g)].map(m => m[1]);
      return { name: cells[0] ?? "", pid: Number(cells[1]) || null, memory: cells[4] ?? null, command: cells[0] ?? "" };
    });
  } else {
    const out = await run("ps", ["-eo", "pid=,ppid=,user=,%cpu=,%mem=,etime=,comm=,args="]);
    processes = out.split("\n").filter(Boolean).map(line => {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s*(.*)$/);
      if (!m) return { raw: redactSecrets(line.trim()).slice(0, 300) };
      return { pid: Number(m[1]), ppid: Number(m[2]), user: m[3], cpuPercent: Number(m[4]), memPercent: Number(m[5]), elapsed: m[6], name: m[7], command: redactSecrets(m[8] || m[7]).slice(0, 300) };
    });
  }
  if (query) processes = processes.filter(p => JSON.stringify(p).toLowerCase().includes(query));
  return { total: processes.length, limit, processes: processes.slice(0, limit), truncated: processes.length > limit };
}

async function phase3Tool(tool: string, args: Record<string, unknown>, dirs: string[], ctx: ToolContext): Promise<unknown | undefined> {
  const scopes = ctx.scopes ?? [];
  const category = ["execute_command","cancel_task"].includes(tool) ? "shell"
    : ["write_file","edit_file","move_file","delete_file"].includes(tool) ? "write" : "read";
  const system = systemModeActive(ctx.localPermissionMode, ctx.permissionMode);
  const guardOpts: GuardOptions = {
    system: system && scopes.includes(`system-${category}`),
    secrets: system && scopes.includes("system-secrets"),
  };
  const gp = (path: string) => guardPath(dirs, path, guardOpts);
  const gn = (path: string) => guardNewPath(dirs, path, guardOpts);
  if (tool === "get_environment") return {
    deviceId: ctx.deviceId ?? null, name: ctx.name ?? hostname(), hostname: hostname(),
    os: platform(), arch: arch(), release: release(), node: process.version,
    agentVersion: AGENT_VERSION, uptimeSec: Math.floor(uptime()), processUptimeSec: Math.floor(process.uptime()),
  };
  if (tool === "list_allowed_directories") {
    const directories = [];
    for (const d of dirs) {
      const s = await stat(d).catch(() => null);
      directories.push({ path: d, exists: !!s, type: s?.isDirectory() ? "dir" : s ? "file" : null });
    }
    return { directories };
  }
  if (tool === "get_permissions") {
    const mode = ctx.permissionMode ?? "ask";
    const rules = ctx.permissionRules ? normalizePermissionRules(ctx.permissionRules) : DEFAULT_PERMISSION_RULES;
    const effective = effectivePermissions(mode, rules, scopes);
    return {
      permissionMode: mode, permissionRules: ctx.permissionRules ?? null,
      scopes, allowedDirs: dirs, agentVersion: AGENT_VERSION,
      // Effektiv aktiv = Grant + Modus + Regeln kombiniert (Bypass+Grant
      // ist allow/aktiv, nicht ask; System nur im System-Bypass).
      effective, effectiveSummary: effective.summary,
      systemAccess: {
        read: effective.system.read.active || effective.system.read.asksFirst,
        write: effective.system.write.active || effective.system.write.asksFirst,
        shell: effective.system.shell.active || effective.system.shell.asksFirst,
        secrets: effective.secrets.active,
      },
      shellRequiresSeparateGrant: true, privilegeEscalation: "blocked (sudo/doas/pkexec/runas)",
      secretFiles: effective.secrets.active ? "mit system-secrets lesbar" : "blockiert und in Listen ausgeblendet (hiddenSecrets zaehlt sie)",
    };
  }
  if (tool === "get_capabilities") return {
    ...(ctx.frequentReads?.length ? {frequentReads:ctx.frequentReads} : {}),
    features: { ...READ_FEATURES, changePreview: true, expectedSha256: true, adaptiveDocuments: !!ctx.documentReuse, adaptiveSearch: !!ctx.adaptiveSearch },
    agentVersion: AGENT_VERSION, tools: DEVICE_TOOLS, toolCount: DEVICE_TOOLS.length, parsers: await parserStatus(),
    limits: { readExcerptChars: 20_000, writeBytes: 1_000_000, base64Bytes: 1_000_000, commandTimeoutMs: 120_000, commandWaitMs: 20_000, outputChars: 100_000, gitOutputChars: 50_000 },
    modes: ["folder-bypass", "system-bypass", "ask", "read-only", "custom"], scopes: ["read", "write", "shell", "system-read", "system-write", "system-shell", "system-secrets"],
  };
  if (tool === "health_check") {
    const checks = [];
    for (const d of rootsForHealth(dirs)) checks.push({ path: d, accessible: !!(await canonicalFolder(d)) });
    const conn = ctx.connection;
    return { ok: checks.every(c => c.accessible), ts: new Date().toISOString(), agentVersion: AGENT_VERSION,
      permissionMode: ctx.permissionMode ?? "ask", runningTasks: [...tasks.values()].filter(t => t.status === "running").length,
      processUptimeSec: Math.floor(process.uptime()), allowedDirs: checks,
      connection: conn ? {
        connected: conn.connected, gateway: conn.gateway ?? null,
        lastConnectedAt: conn.lastConnectedAt ?? null,
        lastDisconnectedAt: conn.lastDisconnectedAt ?? null,
        reconnects: conn.reconnects ?? 0, connectAttempts: conn.connectAttempts ?? 0,
        backoffMs: conn.backoffMs ?? null,
        autoReconnect: "exponentielles Backoff 1s..30s mit Jitter",
      } : { connected: null, note: "keine Verbindungsinfo (lokaler Aufruf ohne Agent-Loop)" } };
  }
  if (tool === "get_system_resources") {
    const disks = [];
    for (const d of dirs) {
      try { const s = await statfs(d); disks.push({ path: d, totalBytes: Number(s.blocks) * Number(s.bsize), freeBytes: Number(s.bavail) * Number(s.bsize) }); }
      catch { disks.push({ path: d, totalBytes: null, freeBytes: null }); }
    }
    const cpuList = cpus();
    return { cpu: { cores: cpuList.length, model: cpuList[0]?.model ?? null, loadAvg: loadavg() },
      memory: { totalBytes: totalmem(), freeBytes: freemem(), processRssBytes: process.memoryUsage().rss },
      uptimeSec: Math.floor(uptime()), disks, gpu: null, gpuNote: "nicht abgefragt (kein Shell-Grant noetig)" };
  }
  if (tool === "list_processes") return listProcesses(args);
  if (tool === "get_audit_log") {
    const limit = clamp(args.limit, 50, 200);
    // Verlauf RAW: nur verschluesselte muse-Blobs aus der lokalen
    // Datei weitergeben. Alte Klartext-Zeilen werden ignoriert
    // (nicht still weiter anzeigen). Entschluesselt wird nur im
    // Browser mit dem lokalen Passwort.
    const blobs: Record<string, unknown>[] = [];
    try {
      const verlaufPath = process.env.LOCALBRIDGE_MUSE_VERLAUF ||
        join(skillHome(), ".local", "share", "localbridge-muse-runtime", "verlauf.jsonl");
      const raw = await readFile(verlaufPath, "utf8");
      for (const line of raw.trim().split("\n").slice(-500)) {
        try {
          const e = JSON.parse(line) as Record<string, unknown>;
          if (e && e.source === "muse" && typeof e.blob === "string") {
            blobs.push({ ts: Number(e.ts ?? 0),
              sessionId: typeof e.sessionId === "string" ? e.sessionId : undefined,
              blob: e.blob, source: "muse" });
          }
        } catch { /* kaputte Zeile ueberspringen */ }
      }
    } catch { /* keine muse-Datei: keine Blobs */ }
    return { source: "agent-local", entries: [],
      blobs: blobs.sort((a, b) => Number(b.ts) - Number(a.ts)).slice(0, limit) };
  }
  if (tool === "git_status" || tool === "git_diff" || tool === "git_log") {
    // Nur lesend: feste Argumente, kein Shell, keine Hooks/Config-Aenderung,
    // kein Pager/externer Diff, --no-optional-locks (kein Index-Write).
    const cwdArg = String(args.cwd ?? args.path ?? dirs[0] ?? "");
    if (!cwdArg) throw err("BAD_ARGS", "cwd/path required (inside allowed directories or system-read scope)");
    const cwd = await gp(cwdArg);
    const limit = clamp(args.limit, tool === "git_log" ? 20 : 50_000, tool === "git_log" ? 100 : 50_000);
    const runGit = (argv: string[]) => new Promise<{ code: number; out: string }>((resolveP, rejectP) => {
      const timeout = Math.min(15_000,(ctx.bundleDeadline ?? Infinity) - Date.now());
      if (timeout <= 0) return rejectP(err("TIMEOUT","Bundle time budget exhausted"));
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined && !/(token|password|passwd|secret|api[_-]?key|auth)/i.test(k)) env[k] = v;
      }
      env.GIT_CONFIG_NOSYSTEM = "1"; env.GIT_TERMINAL_PROMPT = "0"; env.GIT_PAGER = "cat";
      const child = spawn("git", ["--no-optional-locks", "-c", "core.fsmonitor=false",
        "-c", "core.hooksPath=/dev/null", "-c", "diff.external=", "-c", "core.pager=cat", ...argv],
        { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", errOut = "";
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeout);
      child.stdout.on("data", d => { out += d; if (out.length > 2_000_000) child.kill("SIGKILL"); });
      child.stderr.on("data", d => { errOut += d; });
      child.on("error", e => { clearTimeout(timer); rejectP(e); });
      child.on("close", code => {
        clearTimeout(timer);
        if (timedOut) rejectP(err("TIMEOUT", "git timeout"));
        else resolveP({ code: code ?? 1, out: code === 0 ? out : errOut || out });
      });
    });
    const top = await runGit(["rev-parse", "--show-toplevel"]);
    if (top.code !== 0) throw err("BAD_ARGS", `not a git repository: ${redactSecrets(top.out).trim().slice(0, 200)}`);
    const repoRoot = await gp(top.out.trim());
    let argv: string[];
    if (tool === "git_status") argv = ["status", "--porcelain=v1", "-b", "--untracked-files=normal"];
    else if (tool === "git_log") argv = ["log", `--max-count=${Math.max(1, Math.floor(limit))}`,
      "--date=iso-strict", "--format=%H%x09%ad%x09%an%x09%s"];
    else {
      argv = ["diff", "--no-ext-diff", "--no-textconv"];
      if (args.staged === true) argv.push("--cached");
      if (args.stat === true) argv.push("--stat");
      if (typeof args.path === "string" && args.cwd) {
        const rel = args.path.replace(/\\/g, "/");
        if (rel.startsWith("/") || rel.split("/").includes("..")) throw err("BAD_ARGS", "diff path must be relative inside the repository");
        argv.push("--", rel);
      }
    }
    const res = await runGit(argv);
    if (res.code !== 0) throw err("ERROR", redactSecrets(res.out).trim().slice(0, 300) || `git exit ${res.code}`);
    let output = redactSecrets(res.out);
    if (!guardOpts.secrets) {
      // Secret-Dateinamen in Status/Diff maskieren.
      output = output.split("\n").map(line =>
        line.split(/(\s+)/).map(tok => isSecretPath(tok.replace(/^["']|["']$/g, "")) ? "[secret-file hidden]" : tok).join("")
      ).join("\n");
    }
    const maxChars = tool === "git_log" ? 50_000 : Math.max(1_000, Math.floor(limit));
    return { repoRoot, cwd, tool, readOnly: true, output: output.slice(0, maxChars),
      totalChars: output.length, truncated: output.length > maxChars };
  }
  if (tool === "execute_command") {
    const generation = stopGeneration;
    const command = String(args.command ?? "").trim();
    if (!command) throw err("BAD_ARGS", "command required");
    if (command.length > 10_000) throw err("TOO_LARGE", "command too long");
    if (escalatesPrivileges(command)) throw err("FORBIDDEN", "privilege escalation (sudo/doas/pkexec/runas) is blocked");
    if (!guardOpts.secrets && namesSecretFile(command)) {
      throw err("FORBIDDEN", "secret file access blocked (needs system-bypass + system-secrets grant)");
    }
    if (!scopes.includes("system-shell") && namesOutsidePath(command, dirs.map(d => resolve(d)))) {
      throw err("FORBIDDEN", "system path in command requires system-shell grant");
    }
    const cwd = await gp( String(args.cwd ?? dirs[0] ?? ""));
    const timeoutMs = Math.min(120_000, Math.max(1_000, Number(args.timeoutMs ?? 30_000) || 30_000));
    const waitMs = Math.min(20_000, Math.max(0, Number(args.waitMs ?? 5_000) || 0));
    const outputLimit = Math.min(100_000, Math.max(1_000, Number(args.outputLimit ?? 20_000) || 20_000));
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !/(token|password|passwd|secret|api[_-]?key|auth)/i.test(k)) env[k] = v;
    }
    let resolveDone!: () => void;
    // Redact before cutting the preview. Status polls reuse it without retaining
    // a second copy of the full command on the task.
    const first = command.split(/\s+/, 1)[0];
    const task: Task = { id: randomUUID(), program: commandPrograms.has(first) ? first : "command",
      commandPreview: redactSecrets(command).slice(0, 500), cwd, status: "running", exitCode: null,
      stdout: "", stderr: "", truncated: false, startedAt: Date.now(),
      done: new Promise<void>(r => { resolveDone = r; }), resolveDone };
    assertCommandActive(ctx, generation);
    // No await between the final permission check, durable intent and spawn.
    const marker = journal?.begin(task.id);
    let child: ChildProcess;
    try {
      if (marker) {
        child=superviseCommand(task,marker,command,cwd,env,timeoutMs,()=>{
          try { assertCommandActive(ctx,generation); return true; }
          catch { return false; }
        });
      } else {
        // Standalone tool consumers without an agent profile.
        const tree=runCommandTree(command,cwd,env,false,(code,confirmed)=>{
          if (confirmed) finishCommand(task,code,true);
          else { clearTimeout(task.timer); task.resolveDone(); }
        });
        child=tree.child;
        task.stop=tree.stop;
      }
    } catch (error) {
      marker?.complete(); // Launch itself failed synchronously.
      throw error;
    }
    activeChildren.add(task);
    tasks.set(task.id, task);
    if (tasks.size > 100) for (const [id, t] of tasks) { if (t.status !== "running" && tasks.size > 100) tasks.delete(id); }
    child.stdout?.on("data", d => appendOutput(task, "stdout", d as Buffer, outputLimit));
    child.stderr?.on("data", d => appendOutput(task, "stderr", d as Buffer, outputLimit));
    task.timer = setTimeout(() => { if (task.status === "running") { task.status = "timeout"; task.stop?.(); } }, timeoutMs);
    child.on("error", e => { task.stderr += redactSecrets(e.message); });
    if (waitMs > 0) await waitForClose([task], waitMs);
    return taskView(task, 0, 20_000, args.compact === true);
  }
  if (tool === "get_task_status") {
    const task = tasks.get(String(args.taskId ?? ""));
    if (!task) throw err("NOT_FOUND", "task not found (agent restarted?)");
    const waitMs = clamp(args.waitMs, 0, 5_000);
    if (task.status === "running" && waitMs > 0) {
      await waitForStatus(task, waitMs);
      if (ctx.changeActive && !ctx.changeActive())
        throw err("PERMISSION_DENIED", "Task status request interrupted");
    }
    const view = args.statusOnly === true ? taskStatus(task)
      : taskView(task, clamp(args.offset, 0, 100_000), clamp(args.limit, 20_000, 100_000), args.compact === true);
    if (args._statusSample === true && task.status === "running")
      return Object.assign(view, { __statusSample: sampleRunningTask(task) });
    return view;
  }
  if (tool === "cancel_task") {
    const task = tasks.get(String(args.taskId ?? ""));
    if (!task) throw err("NOT_FOUND", "task not found (agent restarted?)");
    if (task.status === "running") { task.status = "cancelled"; task.stop?.(); }
    return taskView(task);
  }
  return undefined;
}
