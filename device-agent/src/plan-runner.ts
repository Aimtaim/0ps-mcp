// Plan- und Agenten-Ausfuehrung auf dem Gerät (RAW wie Verlauf).
//
// Titel, Schritte, Commands, Ziele, Outputs und Fehlertexte stehen
// nur im verschlüsselten Blob (gleiches Passwort/Salt wie Verlauf,
// siehe verlauf-crypto.ts). Das Gateway speichert nur Ciphertext plus
// Koordinations-Minimum (Status, Schrittzahl/aktueller Schritt,
// Geräte-ID, Zeit, Approval-Flags, Limits) und bekommt von hier
// auch nur das zurueck: neuer Blob + Meta, nie Klartext-Inhalte.
//
// Ausnahmen, ehrlich: Beim Anlegen schickt der MCP-Client den Plan
// durchs Gateway ans Gerät (fluechtig, wird dort nicht gespeichert),
// und ein externer KI-Provider (OpenAI/Anthropic) bekommt Ziel/Fehler
// vom Gateway, weil der Key dort liegt — dafuer meldet advanceAgent
// action="need_provider" mit der Anfrage, statt selbst zu rufen.
// Ollama läuft komplett hier auf dem Gerät.
//
// Ohne gesetztes Passwort: ehrlicher Fehler (PASSWORD_MISSING),
// kein Klartext-Fallback, kein Plan mit Inhalt.
import { generateLocalPlan } from "./ollama-agent.js";
import { namesSecretFile } from "./guard.js";
import {
  DEFAULT_PERMISSION_RULES, grantCovers, strictestDecision, systemModeActive, toolCategory,
  type PermissionMode, type PermissionRules,
} from "./permissions.js";
import {
  commandDetail, decryptRawPayload, encryptRawPayload,
  encryptRawPayloadOrThrow, encryptVerlaufEntry, redactedDetail,
  redactedTarget,
} from "./verlauf-crypto.js";

const err = (code: string, msg: string) =>
  Object.assign(new Error(msg), { code });

export interface PlanStep {
  title: string; tool: string; args: Record<string, unknown>;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  startedAt?: number; endedAt?: number; durationMs?: number;
  output?: string; error?: string; errorCode?: string;
}

export interface PlanPayload {
  kind: "plan"; title: string;
  approvalMode: "once" | "per-step";
  steps: PlanStep[]; error?: string;
}

export interface AgentIteration {
  index: number; source: "initial" | "correction"; summary?: string;
  steps: PlanStep[]; currentStep: number;
  approved?: boolean; approvedSteps?: number[];
  providerTokens?: number; providerCostUsd?: number; createdAt: number;
}

export interface AgentPayload {
  kind: "agent"; title: string; goal: string;
  provider: string; model?: string;
  approvalMode: "once" | "per-iteration" | "per-step";
  iterations: AgentIteration[]; currentIteration: number;
  error?: string;
}

export interface PlanRunContext {
  allowedDirs: string[];
  /** Grant-Scopes vom Gateway; undefined = lokaler Direktaufruf. */
  scopes?: string[];
  /** The mode the call names: the one the gateway has stored for the device. */
  permissionMode?: PermissionMode;
  /** The mode the device runs in. Where both are given, the stricter one decides. */
  localPermissionMode?: PermissionMode;
  permissionRules?: PermissionRules;
  /** Lokale Bestätigung (Modus "ask"/eigene Regeln), pro Schritt. */
  confirmTool?: (
    tool: string, args: Record<string, unknown>, reason: string,
  ) => Promise<boolean>;
  /** Schritt-Tool lokal ausführen (runTool aus tools.ts). */
  deferConfirmation?: (tool: string) => boolean;
  executor: (
    tool: string, args: Record<string, unknown>, confirmation?: string,
  ) => Promise<unknown>;
  /** Als Planschritt erlaubte Tools (DEVICE_TOOLS aus tools.ts). */
  allowedTools: string[];
  /** Zeitbudget pro Aufruf; Gateway ruft bei "running" erneut auf. */
  budgetMs?: number;
}

const redactOutput = (value: unknown): string => {
  let text: string;
  try {
    text = typeof value === "string"
      ? value : JSON.stringify(value, null, 2) ?? "";
  } catch { text = String(value); }
  text = text
    .replace(/((?:token|password|passwd|secret|api[_-]?key|authorization)\s*[:=]\s*)\S+/gi,
      "$1[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [redacted]");
  return text.length > 4000
    ? text.slice(0, 4000) + "\n[gekuerzt]" : text;
};

/** Schritte validieren wie frueher im Gateway (Tools/sudo/Secrets). */
export function validatePlanSteps(
  input: unknown, allowedTools: string[],
): PlanStep[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 50) {
    throw err("BAD_ARGS", "steps must be an array with 1..50 entries");
  }
  const allowed = new Set(allowedTools);
  return input.map((raw, i) => {
    const step = (raw ?? {}) as Record<string, unknown>;
    const tool = String(step.tool ?? "");
    if (!allowed.has(tool)) {
      throw err("BAD_ARGS",
        `step ${i}: tool ${tool || "(leer)"} not allowed in plans`);
    }
    const args = (step.args && typeof step.args === "object" &&
      !Array.isArray(step.args))
      ? { ...(step.args as Record<string, unknown>) } : {};
    delete args.deviceId; delete args.allowedDirs;
    delete args.grantScopes; delete args.permissionMode;
    delete args._verlaufMeta; delete args.recoveryGroup;
    const serialized = JSON.stringify(args);
    if (serialized.length > 100_000) {
      throw err("BAD_ARGS", `step ${i}: args too large`);
    }
    if (tool === "execute_command") {
      const command = String(args.command ?? "");
      if (!command.trim()) {
        throw err("BAD_ARGS", `step ${i}: command required`);
      }
      if (/\b(sudo|doas|pkexec|runas)\b/i.test(command)) {
        throw err("FORBIDDEN",
          `step ${i}: privilege escalation (sudo) is blocked`);
      }
      args.waitMs = Math.min(20_000,
        Math.max(1_000, Number(args.waitMs ?? 20_000) || 20_000));
      args.timeoutMs = Math.min(120_000,
        Math.max(1_000, Number(args.timeoutMs ?? 60_000) || 60_000));
    }
    if (namesSecretFile(serialized)) {
      throw err("FORBIDDEN",
        `step ${i}: secret file access is blocked in plans`);
    }
    return {
      title: String(step.title ?? tool).slice(0, 200),
      tool, args, status: "pending" as const,
    };
  });
}

async function checkStepAllowed(
  step: PlanStep, ctx: PlanRunContext,
): Promise<string | undefined> {
  // The call names a mode, and the device runs in one. A step is held to both.
  const mode = ctx.permissionMode ?? "ask";
  const category = toolCategory(step.tool);
  if (ctx.scopes && !grantCovers(ctx.scopes, step.tool,
      systemModeActive(ctx.localPermissionMode, mode))) {
    throw err("FORBIDDEN", `no ${category} grant for device`);
  }
  const decision = strictestDecision([mode, ctx.localPermissionMode],
    ctx.permissionRules ?? DEFAULT_PERMISSION_RULES, step.tool);
  if (decision.action === "deny") {
    throw err("PERMISSION_DENIED",
      `${decision.reason}: ${step.tool} abgelehnt`);
  }
  if (decision.action === "ask") {
    if (ctx.deferConfirmation?.(step.tool)) return decision.reason;
    if (!ctx.confirmTool ||
        !(await ctx.confirmTool(step.tool, step.args, decision.reason))) {
      throw err("PERMISSION_REQUIRED",
        `Lokale Bestätigung nötig: ${step.tool}`);
    }
  }
}

/** Einen Schritt ausführen; Ergebnis/Fehler in den Schritt schreiben. */
async function executeStep(
  step: PlanStep, ctx: PlanRunContext, verlaufBlobs: string[],
): Promise<boolean> {
  const t0 = Date.now();
  step.status = "running";
  step.startedAt = t0;
  try {
    const confirmation = await checkStepAllowed(step, ctx);
    const result = await ctx.executor(step.tool, { ...step.args }, confirmation);
    const rec = result as Record<string, unknown> | null;
    if (step.tool === "execute_command" && rec &&
        typeof rec === "object" &&
        (rec.status === "failed" || rec.status === "timeout" ||
         (typeof rec.exitCode === "number" && rec.exitCode !== 0))) {
      throw Object.assign(
        new Error(`command ${String(rec.status ?? "failed")} ` +
          `(exit ${String(rec.exitCode ?? "?")})`),
        { code: "STEP_FAILED", result });
    }
    step.status = "done";
    step.output = redactOutput(result);
    step.endedAt = Date.now();
    step.durationMs = step.endedAt - t0;
    const blob = await encryptVerlaufEntry({
      ts: t0, platform: "Plan", tool: step.tool,
      target: redactedTarget(step.args), ok: true,
      durationMs: step.durationMs,
      command: commandDetail(step.args),
      output: redactedDetail(result),
    }).catch(() => null);
    if (blob) verlaufBlobs.push(blob);
    return true;
  } catch (e) {
    const ex = e as Error & { code?: string; result?: unknown };
    step.status = "failed";
    step.error = redactOutput(ex.message).slice(0, 1000);
    step.errorCode = ex.code ?? "ERROR";
    if (ex.result !== undefined) step.output = redactOutput(ex.result);
    step.endedAt = Date.now();
    step.durationMs = step.endedAt - t0;
    const blob = await encryptVerlaufEntry({
      ts: t0, platform: "Plan", tool: step.tool,
      target: redactedTarget(step.args), ok: false,
      errorCode: step.errorCode, durationMs: step.durationMs,
      command: commandDetail(step.args),
      output: redactedDetail(ex.message),
    }).catch(() => null);
    if (blob) verlaufBlobs.push(blob);
    return false;
  }
}

// ---- Plan ----------------------------------------------------------

export async function encryptPlan(
  args: Record<string, unknown>, allowedTools: string[],
) {
  const payload: PlanPayload = {
    kind: "plan",
    title: String(args.title ?? "Plan").slice(0, 200) || "Plan",
    approvalMode: args.approvalMode === "per-step" ? "per-step" : "once",
    steps: validatePlanSteps(args.steps, allowedTools),
  };
  const blob = await encryptRawPayloadOrThrow(payload);
  return {
    blob, status: "draft", currentStep: 0,
    totalSteps: payload.steps.length,
  };
}

export async function runPlanBlob(
  args: Record<string, unknown>, ctx: PlanRunContext,
) {
  const payload = await decryptRawPayload<PlanPayload>(String(args.blob ?? ""));
  if (payload.kind !== "plan" || !Array.isArray(payload.steps)) {
    throw err("BAD_ARGS", "blob is not a plan");
  }
  const approvalMode = args.approvalMode === "per-step"
    ? "per-step" : "once";
  payload.approvalMode = approvalMode;
  const approvedSteps = Array.isArray(args.approvedSteps)
    ? args.approvedSteps.map(Number) : [];
  let currentStep = Math.min(
    Math.max(0, Math.floor(Number(args.currentStep ?? 0)) || 0),
    payload.steps.length);
  const verlaufBlobs: string[] = [];
  const deadline = Date.now() + (ctx.budgetMs ?? 90_000);
  let status = "running";
  while (currentStep < payload.steps.length) {
    const approved = approvalMode === "once"
      ? args.planApproved === true
      : approvedSteps.includes(currentStep);
    if (!approved) { status = "awaiting_approval"; break; }
    if (verlaufBlobs.length && Date.now() > deadline) break;
    const step = payload.steps[currentStep];
    const ok = await executeStep(step, ctx, verlaufBlobs);
    if (!ok) {
      for (const rest of payload.steps) {
        if (rest.status === "pending") rest.status = "skipped";
      }
      payload.error =
        `Schritt ${currentStep + 1} (${step.title}) fehlgeschlagen: ` +
        `${step.error ?? ""}`;
      status = "failed";
      break;
    }
    currentStep += 1;
    if (Date.now() > deadline && currentStep < payload.steps.length) {
      break; // Checkpoint: Gateway ruft erneut auf (Status running).
    }
  }
  if (currentStep >= payload.steps.length && status === "running") {
    status = "completed";
    delete payload.error;
  }
  const blob = await encryptRawPayloadOrThrow(payload);
  return {
    blob, status, currentStep,
    totalSteps: payload.steps.length, verlaufBlobs,
  };
}

export async function cancelPlanBlob(args: Record<string, unknown>) {
  const payload = await decryptRawPayload<PlanPayload>(String(args.blob ?? ""));
  if (payload.kind !== "plan" || !Array.isArray(payload.steps)) {
    throw err("BAD_ARGS", "blob is not a plan");
  }
  for (const s of payload.steps) {
    if (s.status === "pending") s.status = "skipped";
  }
  const blob = await encryptRawPayloadOrThrow(payload);
  const done = payload.steps.filter(s => s.status === "done").length;
  return {
    blob, status: "cancelled", currentStep: done,
    totalSteps: payload.steps.length,
  };
}

// ---- Agenten-Aufgabe ----------------------------------------------

export async function encryptAgent(
  args: Record<string, unknown>, allowedTools: string[],
) {
  const goal = String(args.goal ?? "").trim().slice(0, 4000);
  if (!goal) throw err("BAD_ARGS", "goal required");
  const approvalMode = args.approvalMode === "once" ? "once"
    : args.approvalMode === "per-step" ? "per-step" : "per-iteration";
  const now = Date.now();
  const payload: AgentPayload = {
    kind: "agent",
    title: String(args.title ?? "Agenten-Aufgabe").slice(0, 200) ||
      "Agenten-Aufgabe",
    goal,
    provider: String(args.provider ?? "openai"),
    model: typeof args.model === "string" && args.model
      ? args.model : undefined,
    approvalMode,
    iterations: args.steps !== undefined
      ? [{
          index: 0, source: "initial",
          steps: validatePlanSteps(args.steps, allowedTools),
          currentStep: 0, approved: false, approvedSteps: [],
          createdAt: now,
        }]
      : [],
    currentIteration: 0,
  };
  const blob = await encryptRawPayloadOrThrow(payload);
  const iter = payload.iterations[0];
  return {
    blob, status: "draft", currentIteration: 0,
    totalIterations: payload.iterations.length,
    currentStep: 0, totalSteps: iter?.steps.length ?? 0,
  };
}

interface AgentMeta {
  taskApproved: boolean; iterationApproved: boolean;
  approvedSteps: number[]; tokensUsed: number; costUsedUsd: number;
}

export interface AgentAdvanceResult {
  blob: string; status: string;
  currentIteration: number; totalIterations: number;
  currentStep: number; totalSteps: number;
  taskApproved: boolean; iterationApproved: boolean;
  approvedSteps: number[]; tokensUsed: number; costUsedUsd: number;
  verlaufBlobs: string[];
  action?: string; providerRequest?: Record<string, unknown>;
}

function agentResult(
  payload: AgentPayload, blob: string, status: string,
  meta: AgentMeta, verlaufBlobs: string[],
  extra: Record<string, unknown> = {},
): AgentAdvanceResult {
  const iter = payload.iterations[payload.currentIteration];
  return {
    blob, status,
    currentIteration: payload.currentIteration,
    totalIterations: payload.iterations.length,
    currentStep: iter?.currentStep ?? 0,
    totalSteps: iter?.steps.length ?? 0,
    taskApproved: meta.taskApproved,
    iterationApproved: meta.iterationApproved,
    approvedSteps: meta.approvedSteps,
    tokensUsed: meta.tokensUsed, costUsedUsd: meta.costUsedUsd,
    verlaufBlobs, ...extra,
  };
}

const estimateTokens = (text: string): number =>
  Math.max(1, Math.ceil(text.length / 4));

/**
 * Agenten-Schleife auf dem Gerät weiterlaufen lassen, bis ein
 * Approval-Gate, ein Limit, ein Fehler oder das Zeitbudget stoppt.
 * Externer Provider: action="need_provider" + Anfrage ans Gateway
 * (Key liegt dort); das Gateway ruft danach mit providerPlan oder
 * providerError erneut auf. Ollama wird hier lokal gefragt.
 */
export async function advanceAgentBlob(
  args: Record<string, unknown>, ctx: PlanRunContext,
) {
  const payload = await decryptRawPayload<AgentPayload>(
    String(args.blob ?? ""));
  if (payload.kind !== "agent" || !Array.isArray(payload.iterations)) {
    throw err("BAD_ARGS", "blob is not an agent task");
  }
  const approvalMode = (args.approvalMode === "once" ||
    args.approvalMode === "per-step" ||
    args.approvalMode === "per-iteration")
    ? args.approvalMode : payload.approvalMode;
  payload.approvalMode = approvalMode;
  const meta: AgentMeta = {
    taskApproved: args.taskApproved === true,
    iterationApproved: args.iterationApproved === true,
    approvedSteps: Array.isArray(args.approvedSteps)
      ? args.approvedSteps.map(Number) : [],
    tokensUsed: Math.max(0, Math.floor(Number(args.tokensUsed ?? 0)) || 0),
    costUsedUsd: Math.max(0, Number(args.costUsedUsd ?? 0) || 0),
  };
  const maxIterations = Math.min(10,
    Math.max(1, Math.floor(Number(args.maxIterations ?? 3)) || 3));
  const maxTokens = Math.max(500,
    Math.floor(Number(args.maxTokens ?? 8000)) || 8000);
  const maxCostUsd = Math.max(0, Number(args.maxCostUsd ?? 0.5) || 0);
  const verlaufBlobs: string[] = [];
  const deadline = Date.now() + (ctx.budgetMs ?? 90_000);
  const finish = async (status: string,
    extra: Record<string, unknown> = {}) => {
    const iter = payload.iterations[payload.currentIteration];
    if (iter) {
      iter.approved = meta.iterationApproved;
      iter.approvedSteps = meta.approvedSteps;
    }
    const blob = await encryptRawPayloadOrThrow(payload);
    return agentResult(payload, blob, status, meta, verlaufBlobs, extra);
  };

  // Antwort des externen Providers vom Gateway uebernehmen.
  const providerError = args.providerError as
    { status?: string; error?: string } | undefined;
  if (providerError && typeof providerError === "object") {
    payload.error = redactOutput(
      String(providerError.error ?? "KI-Provider fehlgeschlagen"))
      .slice(0, 1000);
    const status = ["provider_disabled", "limit_exceeded", "failed"]
      .includes(String(providerError.status))
      ? String(providerError.status) : "failed";
    return finish(status);
  }
  const providerPlan = args.providerPlan as
    { summary?: string; steps?: unknown; tokensUsed?: number;
      costUsd?: number; source?: string } | undefined;
  if (providerPlan && typeof providerPlan === "object") {
    let steps: PlanStep[];
    try {
      steps = validatePlanSteps(providerPlan.steps, ctx.allowedTools);
    } catch (e) {
      payload.error =
        `Korrekturplan ungültig/blockiert: ${(e as Error).message}`;
      return finish("failed");
    }
    payload.iterations.push({
      index: payload.iterations.length,
      source: providerPlan.source === "correction"
        ? "correction" : "initial",
      summary: String(providerPlan.summary ?? "").slice(0, 500) ||
        undefined,
      steps, currentStep: 0, approved: false, approvedSteps: [],
      providerTokens: Math.max(0,
        Math.floor(Number(providerPlan.tokensUsed ?? 0)) || 0),
      providerCostUsd: Math.max(0, Number(providerPlan.costUsd ?? 0) || 0),
      createdAt: Date.now(),
    });
    payload.currentIteration = payload.iterations.length - 1;
    meta.iterationApproved = false;
    meta.approvedSteps = [];
    // Start-OK auf das erste Gate uebertragen (wie bisher).
    if (payload.iterations.length === 1 && meta.taskApproved &&
        approvalMode !== "once") {
      if (approvalMode === "per-iteration") meta.iterationApproved = true;
      else meta.approvedSteps = [0];
      meta.taskApproved = false;
    }
  }

  const generateIteration = async (
    failure?: { stepTitle: string; tool: string; error: string;
      output?: string },
  ): Promise<"ok" | "need_provider" | "limit_exceeded" | "provider_disabled" | "failed"> => {
    const request = {
      title: payload.title, goal: payload.goal,
      allowedTools: ctx.allowedTools,
      previousSteps: payload.iterations.flatMap(it =>
        it.steps.map(s => ({
          title: s.title, tool: s.tool, status: s.status,
          error: s.error ? s.error.slice(0, 200) : undefined,
        }))),
      failure,
      maxOutputTokens: 2000,
    };
    // Nur lokales Ollama (Gateway meldet viaDevice+enabled) läuft
    // hier; externer Provider oder Provider aus -> Gateway meldet
    // sich mit providerPlan/providerError zurueck.
    if (payload.provider !== "ollama" ||
        args.providerViaDevice !== true ||
        args.providerEnabled !== true) return "need_provider";
    // Ollama lokal: Limits vorher prüfen, Kosten hart 0.
    const promptTokens = estimateTokens(JSON.stringify(request));
    const remaining = maxTokens - meta.tokensUsed;
    if (remaining < promptTokens + 256) {
      payload.error =
        `Token-Limit erreicht (${meta.tokensUsed}/${maxTokens}), ` +
        "kein weiterer KI-Call.";
      return "limit_exceeded";
    }
    request.maxOutputTokens = Math.min(2000, remaining - promptTokens);
    let response;
    try {
      response = await generateLocalPlan(
        { ...request, model: payload.model },
        process.env, undefined, ctx.allowedDirs);
    } catch (e) {
      const ex = e as Error & { code?: string };
      if (ex.code === "PROVIDER_DISABLED") {
        payload.error = redactOutput(ex.message).slice(0, 500);
        return "provider_disabled";
      }
      payload.error = `KI-Provider fehlgeschlagen: ${ex.message}`;
      return "failed";
    }
    meta.tokensUsed += response.tokensUsed;
    if (meta.tokensUsed > maxTokens || meta.costUsedUsd > maxCostUsd) {
      payload.error =
        `Limit nach KI-Call überschritten ` +
        `(${meta.tokensUsed}/${maxTokens} Tokens, ` +
        `${meta.costUsedUsd}/${maxCostUsd} USD), ` +
        "Korrekturplan wird nicht ausgeführt.";
      return "limit_exceeded";
    }
    let steps: PlanStep[];
    try {
      steps = validatePlanSteps(response.steps, ctx.allowedTools);
    } catch (e) {
      payload.error =
        `Korrekturplan ungültig/blockiert: ${(e as Error).message}`;
      return "failed";
    }
    payload.iterations.push({
      index: payload.iterations.length,
      source: failure ? "correction" : "initial",
      summary: response.summary || undefined,
      steps, currentStep: 0, approved: false, approvedSteps: [],
      providerTokens: response.tokensUsed, providerCostUsd: 0,
      createdAt: Date.now(),
    });
    payload.currentIteration = payload.iterations.length - 1;
    meta.iterationApproved = false;
    meta.approvedSteps = [];
    if (payload.iterations.length === 1 && meta.taskApproved &&
        approvalMode !== "once") {
      if (approvalMode === "per-iteration") meta.iterationApproved = true;
      else meta.approvedSteps = [0];
      meta.taskApproved = false;
    }
    return "ok";
  };

  const needProvider = async (
    failure?: { stepTitle: string; tool: string; error: string;
      output?: string },
  ) => finish("running", {
    action: "need_provider",
    providerRequest: {
      title: payload.title, goal: payload.goal,
      allowedTools: ctx.allowedTools,
      previousSteps: payload.iterations.flatMap(it =>
        it.steps.map(s => ({
          title: s.title, tool: s.tool, status: s.status,
          error: s.error ? s.error.slice(0, 200) : undefined,
        }))),
      failure: failure ?? null,
      source: failure ? "correction" : "initial",
    },
  });

  for (let guard = 0; guard < 500; guard++) {
    if (payload.iterations.length === 0) {
      const gen = await generateIteration();
      if (gen === "need_provider") return needProvider();
      if (gen !== "ok") return finish(gen);
      continue;
    }
    const iter = payload.iterations[payload.currentIteration];
    if (!iter) break;
    if (iter.currentStep >= iter.steps.length) {
      delete payload.error;
      return finish("completed");
    }
    // Fehlgeschlagener Schritt (auch nach Checkpoint): Korrektur
    // holen statt den Schritt erneut auszufuehren.
    const failedStep = iter.steps[iter.currentStep];
    if (failedStep?.status === "failed") {
      if (payload.iterations.length >= maxIterations) {
        payload.error =
          `Iterationslimit erreicht (${maxIterations}); ` +
          `letzter Fehler: ${failedStep.error ?? ""}`;
        return finish("failed");
      }
      const failure = {
        stepTitle: failedStep.title, tool: failedStep.tool,
        error: failedStep.error ?? "",
        output: failedStep.output
          ? failedStep.output.slice(0, 2000) : undefined,
      };
      const gen = await generateIteration(failure);
      if (gen === "need_provider") return needProvider(failure);
      if (gen !== "ok") return finish(gen);
      continue;
    }
    const approved = approvalMode === "once"
      ? meta.taskApproved
      : approvalMode === "per-iteration"
        ? meta.iterationApproved
        : meta.approvedSteps.includes(iter.currentStep);
    if (!approved) return finish("awaiting_approval");
    if (verlaufBlobs.length && Date.now() > deadline) {
      return finish("running");
    }
    const step = iter.steps[iter.currentStep];
    const ok = await executeStep(step, ctx, verlaufBlobs);
    if (ok) {
      iter.currentStep += 1;
      continue;
    }
    for (const s of iter.steps) {
      if (s.status === "pending") s.status = "skipped";
    }
    if (Date.now() > deadline) {
      // Korrektur erst im nächsten Aufruf (Checkpoint): der
      // fehlgeschlagene Schritt steht im Blob, die Schleife oben
      // holt dann die Korrektur statt ihn zu wiederholen.
      return finish("running");
    }
    // Weiter oben in der Schleife: Korrektur holen, Gate greift danach.
  }
  payload.error = "Agenten-Schleife hat die interne Obergrenze erreicht.";
  return finish("failed");
}

export async function cancelAgentBlob(args: Record<string, unknown>) {
  const payload = await decryptRawPayload<AgentPayload>(
    String(args.blob ?? ""));
  if (payload.kind !== "agent" || !Array.isArray(payload.iterations)) {
    throw err("BAD_ARGS", "blob is not an agent task");
  }
  for (const it of payload.iterations) {
    for (const s of it.steps) {
      if (s.status === "pending") s.status = "skipped";
    }
  }
  const blob = await encryptRawPayloadOrThrow(payload);
  const iter = payload.iterations[payload.currentIteration];
  return {
    blob, status: "cancelled",
    currentIteration: payload.currentIteration,
    totalIterations: payload.iterations.length,
    currentStep: iter?.currentStep ?? 0,
    totalSteps: iter?.steps.length ?? 0,
  };
}

// Re-Export für Tests/Tools: Blob ohne Passwort ehrlich ablehnen.
export { encryptRawPayload };
