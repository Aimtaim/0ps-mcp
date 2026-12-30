// Lokale Plan-Erzeugung für die autonome Agenten-Schleife (Ollama).
//
// Architektur: Schleife, Approval-Gates, harte Limits und Schritt-
// Validierung bleiben im Gateway (eine Durchsetzungsstelle). Nur die
// Plan-Erzeugung läuft hier auf dem Gerät, weil der Cloudflare-Worker
// localhost nicht erreichen kann. Das Gateway ruft dafuer intern das
// Tool `agent_generate_plan` über den bestehenden, authentifizierten
// Geräte-Kanal auf (nicht im MCP-Katalog, nicht als Planschritt nutzbar).
// Ollama wird nie oeffentlich exponiert: nur Loopback-URLs sind erlaubt,
// kein Tunnel, keine Auth-Umgehung. Default AUS, Kosten immer 0.
export interface OllamaAgentEnv {
  LOCALBRIDGE_AGENT_OLLAMA_ENABLED?: string;
  /** Pinnt das Modell; gesetzt = massgeblich, Request-Modell wird ignoriert. */
  LOCALBRIDGE_AGENT_OLLAMA_MODEL?: string;
  /** Nur Loopback (Default http://127.0.0.1:11434). */
  LOCALBRIDGE_AGENT_OLLAMA_URL?: string;
  LOCALBRIDGE_AGENT_OLLAMA_TIMEOUT_MS?: string;
  /** Ollama keep_alive, Default "30s" (GPU danach wieder frei). */
  LOCALBRIDGE_AGENT_OLLAMA_KEEP_ALIVE?: string;
}

// qwen3.5:4b statt llama3.2:3b: im echten Test (2026-12-19) lieferte
// llama3.2:3b trotz Schema inhaltlich falsche Pläne (Beispiel kopiert),
// qwen3.5:4b korrigierte korrekt. Braucht ~3,7 GB VRAM statt ~2,6 GB;
// per LOCALBRIDGE_AGENT_OLLAMA_MODEL pinnen, wenn die GPU belegt ist.
export const DEFAULT_OLLAMA_MODEL = "qwen3.5:4b";
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const err = (code: string, msg: string) => Object.assign(new Error(msg), { code });
const flagOn = (v: unknown) =>
  ["true", "1", "yes"].includes(String(v ?? "").trim().toLowerCase());

export function ollamaAgentConfig(env: OllamaAgentEnv = process.env) {
  const enabled = flagOn(env.LOCALBRIDGE_AGENT_OLLAMA_ENABLED);
  const pinnedModel = String(env.LOCALBRIDGE_AGENT_OLLAMA_MODEL ?? "").trim();
  let baseUrl = "";
  let urlError = "";
  try {
    const u = new URL(String(env.LOCALBRIDGE_AGENT_OLLAMA_URL ?? "http://127.0.0.1:11434"));
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password ||
        !LOOPBACK.has(u.hostname.toLowerCase())) {
      urlError = "Ollama-URL muss Loopback ohne Zugangsdaten sein (keine oeffentliche Exposition).";
    } else {
      baseUrl = u.origin;
    }
  } catch {
    urlError = "Ollama-URL ungültig (nur Loopback erlaubt).";
  }
  const timeoutRaw = Number(env.LOCALBRIDGE_AGENT_OLLAMA_TIMEOUT_MS ?? 60_000);
  const timeoutMs = Number.isFinite(timeoutRaw)
    ? Math.min(120_000, Math.max(5_000, Math.floor(timeoutRaw))) : 60_000;
  const keepAliveRaw = String(env.LOCALBRIDGE_AGENT_OLLAMA_KEEP_ALIVE ?? "30s").trim();
  const keepAlive = /^(0|\d+(?:ms|s|m|h))$/.test(keepAliveRaw) ? keepAliveRaw : "30s";
  return { enabled, pinnedModel, baseUrl, urlError, timeoutMs, keepAlive };
}

interface PlanRequest {
  title: string;
  goal: string;
  allowedTools: string[];
  previousSteps: { title: string; tool: string; status: string; error?: string }[];
  failure?: { stepTitle: string; tool: string; error: string; output?: string };
  maxOutputTokens: number;
  model?: string;
}

/** Request strikt begrenzen: nur Titel/Ziel/Tool-Status/redigierter Fehler. */
function normalizeRequest(args: Record<string, unknown>): PlanRequest {
  const str = (v: unknown, max: number) => String(v ?? "").slice(0, max);
  const goal = str(args.goal, 4000).trim();
  if (!goal) throw err("BAD_ARGS", "goal required");
  const allowedTools = (Array.isArray(args.allowedTools) ? args.allowedTools : [])
    .map(String).filter(t => /^[a-z][a-z0-9_]{0,63}$/.test(t)).slice(0, 64);
  if (!allowedTools.length) throw err("BAD_ARGS", "allowedTools required");
  const previousSteps = (Array.isArray(args.previousSteps) ? args.previousSteps : [])
    .slice(-20).map(raw => {
      const s = (raw ?? {}) as Record<string, unknown>;
      return {
        title: str(s.title, 200), tool: str(s.tool, 64), status: str(s.status, 32),
        ...(s.error ? { error: str(s.error, 200) } : {}),
      };
    });
  let failure: PlanRequest["failure"];
  if (args.failure && typeof args.failure === "object") {
    const f = args.failure as Record<string, unknown>;
    failure = {
      stepTitle: str(f.stepTitle, 200), tool: str(f.tool, 64),
      error: str(f.error, 1000),
      ...(f.output ? { output: str(f.output, 2000) } : {}),
    };
  }
  const maxRaw = Number(args.maxOutputTokens ?? 1000);
  return {
    title: str(args.title, 200) || "Agenten-Aufgabe",
    goal, allowedTools, previousSteps, failure,
    // Cap 768: Ein Plan-JSON braucht selten mehr; verhindert, dass ein
    // kleines Modell tausende Tokens generiert (gemessen: 2538 Tokens/36 s).
    maxOutputTokens: Number.isFinite(maxRaw)
      ? Math.min(768, Math.max(128, Math.floor(maxRaw))) : 512,
    model: typeof args.model === "string" ? args.model.trim() : undefined,
  };
}

function planPrompt(req: PlanRequest, allowedDirs: string[] = []): { system: string; user: string } {
  const system = [
    "Du bist der Planungs-Teil von 0ps. Antworte NUR mit JSON:",
    '{"summary":"kurz","steps":[{"title":"...","tool":"...","args":{}}]}',
    "Maximal 20 Schritte. Erlaubte Tools: " + req.allowedTools.join(", ") + ".",
    "Jeder Schritt braucht tool und args als JSON-Objekt (nie als Liste). Beispiele:",
    '{"title":"Datei schreiben","tool":"write_file","args":{"path":"/tmp/x.txt","content":"hallo"}}',
    '{"title":"Befehl","tool":"execute_command","args":{"command":"ls","cwd":"/tmp"}}',
    '{"title":"Ordner listen","tool":"list_directory","args":{"path":"/tmp"}}', 
    "Verboten: sudo/doas/pkexec, Secret-Dateien (.env, .ssh, Keys), Loeschen ohne confirm.",
    "Nutze nur Pfade, die im Ziel oder in frueheren Schritten vorkommen; erfinde keine Ordner.",
    ...(allowedDirs.length
      ? ["Alle Pfade muessen innerhalb dieser erlaubten Ordner liegen: " +
         allowedDirs.slice(0, 8).join(", ") + ". Keine Elternordner davon anlegen/listen."]
      : []),
    req.failure
      ? "Ein Schritt ist fehlgeschlagen. Erstelle einen Korrekturplan, der die Ursache behebt und das Ziel zu Ende bringt. Wiederhole den fehlgeschlagenen Schritt nicht unveraendert."
      : "Erstelle den Anfangsplan, der das Ziel erreicht.",
  ].join("\n");
  const user = JSON.stringify({
    title: req.title, goal: req.goal,
    previousSteps: req.previousSteps, failure: req.failure ?? null,
  });
  return { system, user };
}

/** JSON-Plan aus Modelltext parsen (Code-Fences/Randtext toleriert). */
export function parseLocalPlanText(text: string): { summary: string; steps: unknown[] } {
  const clean = String(text ?? "").replace(/```(?:json)?/gi, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw err("PROVIDER_BAD_PLAN", "local model returned no JSON plan");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(clean.slice(start, end + 1)); }
  catch { throw err("PROVIDER_BAD_PLAN", "local model returned invalid JSON"); }
  const obj = parsed as { summary?: unknown; steps?: unknown };
  if (!Array.isArray(obj.steps) || obj.steps.length === 0 || obj.steps.length > 20) {
    throw err("PROVIDER_BAD_PLAN", "local model plan must contain 1..20 steps");
  }
  return { summary: String(obj.summary ?? "").slice(0, 500), steps: obj.steps };
}

type FetchFn = (url: string, init: Record<string, unknown>) => Promise<{
  ok: boolean; status: number; json(): Promise<unknown>;
}>;

/**
 * Plan lokal per Ollama erzeugen. Wirft codierte Fehler:
 * PROVIDER_DISABLED (Flag aus), PROVIDER_ERROR, PROVIDER_BAD_PLAN.
 * Schritte werden hier NICHT ausgeführt und NICHT als sicher markiert —
 * das Gateway validiert sie (sudo/Secrets/Tools) und führt sie über
 * die normalen Grant-/Modus-Pfade aus.
 */
export async function generateLocalPlan(
  args: Record<string, unknown>,
  env: OllamaAgentEnv = process.env,
  fetchFn: FetchFn = fetch as unknown as FetchFn,
  allowedDirs: string[] = [],
) {
  const cfg = ollamaAgentConfig(env);
  if (!cfg.enabled) {
    throw err("PROVIDER_DISABLED",
      "Lokale Ollama-Schleife ist auf dem Gerät deaktiviert " +
      "(LOCALBRIDGE_AGENT_OLLAMA_ENABLED ist nicht true). Keine Kosten entstanden.");
  }
  if (!cfg.baseUrl) throw err("PROVIDER_ERROR", cfg.urlError);
  const req = normalizeRequest(args);
  const model = cfg.pinnedModel || req.model || DEFAULT_OLLAMA_MODEL;
  if (!MODEL_RE.test(model)) throw err("BAD_ARGS", "invalid model name");
  const dirs = (Array.isArray(args.allowedDirs) && args.allowedDirs.length
    ? args.allowedDirs.map(String) : allowedDirs)
    .filter(d => d.startsWith("/") && d.length <= 500).slice(0, 8);
  const { system, user } = planPrompt(req, dirs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  let res: Awaited<ReturnType<FetchFn>>;
  try {
    res = await fetchFn(`${cfg.baseUrl}/api/chat`, {
      method: "POST", signal: controller.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model, stream: false, keep_alive: cfg.keepAlive,
        // JSON-Schema erzwingt args als Objekt (kleine Modelle liefern
        // sonst gern CLI-Listen); Gateway validiert trotzdem jeden Schritt.
        format: {
          type: "object",
          properties: {
            summary: { type: "string" },
            steps: {
              type: "array", minItems: 1, maxItems: 20,
              items: {
                type: "object",
                properties: {
                  title: { type: "string" },
                  tool: { type: "string" },
                  args: { type: "object" },
                },
                required: ["title", "tool", "args"],
              },
            },
          },
          required: ["summary", "steps"],
        },
        options: { num_predict: req.maxOutputTokens, temperature: 0.2 },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
  } catch {
    throw err("PROVIDER_ERROR", "local ollama request failed or timed out");
  } finally { clearTimeout(timer); }
  if (!res.ok) throw err("PROVIDER_ERROR", `local ollama returned HTTP ${res.status}`);
  const data = await res.json().catch(() => null) as Record<string, unknown> | null;
  const message = data?.message as { content?: string } | undefined;
  const plan = parseLocalPlanText(String(message?.content ?? ""));
  const tokensUsed = Number(data?.prompt_eval_count ?? 0) + Number(data?.eval_count ?? 0);
  return {
    summary: plan.summary, steps: plan.steps,
    tokensUsed: Number.isFinite(tokensUsed) && tokensUsed > 0 ? tokensUsed : 0,
    costUsd: 0, provider: "ollama", model,
  };
}
