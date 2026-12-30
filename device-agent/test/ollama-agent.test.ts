import { test } from "node:test";
import assert from "node:assert";
import { generateLocalPlan, ollamaAgentConfig, parseLocalPlanText } from "../src/ollama-agent.js";
import { permissionDecision, DEFAULT_PERMISSION_RULES } from "../src/permissions.js";

const req = {
  title: "Test", goal: "Datei /tmp/x.txt anlegen",
  allowedTools: ["write_file", "list_directory"],
  previousSteps: [], maxOutputTokens: 500,
};

test("ollama-agent: default aus -> PROVIDER_DISABLED, kein Fetch", async () => {
  let calls = 0;
  await assert.rejects(
    generateLocalPlan(req, {}, async () => { calls += 1; throw new Error("x"); }),
    (e: Error & { code?: string }) => e.code === "PROVIDER_DISABLED");
  assert.equal(calls, 0);
});

test("ollama-agent: nur Loopback, keine oeffentliche URL", async () => {
  for (const url of ["http://192.168.1.5:11434", "https://ollama.example.ch",
                     "http://user:pw@127.0.0.1:11434", "ftp://127.0.0.1"]) {
    const cfg = ollamaAgentConfig({
      LOCALBRIDGE_AGENT_OLLAMA_ENABLED: "true", LOCALBRIDGE_AGENT_OLLAMA_URL: url,
    });
    assert.equal(cfg.baseUrl, "", url);
    await assert.rejects(
      generateLocalPlan(req, {
        LOCALBRIDGE_AGENT_OLLAMA_ENABLED: "true", LOCALBRIDGE_AGENT_OLLAMA_URL: url,
      }, async () => { throw new Error("darf nicht fetchen"); }),
      (e: Error & { code?: string }) => e.code === "PROVIDER_ERROR");
  }
  assert.equal(ollamaAgentConfig({}).baseUrl, "http://127.0.0.1:11434");
});

test("ollama-agent: Erfolg -> Plan, Tokens, Kosten 0, Modell-Pin gewinnt", async () => {
  let sentUrl = "", sentBody: Record<string, unknown> = {};
  const out = await generateLocalPlan({ ...req, model: "qwen3.5:9b-q4_K_M" }, {
    LOCALBRIDGE_AGENT_OLLAMA_ENABLED: "true",
    LOCALBRIDGE_AGENT_OLLAMA_MODEL: "llama3.2:3b",
  }, async (url, init) => {
    sentUrl = url; sentBody = JSON.parse(String(init.body));
    return {
      ok: true, status: 200,
      async json() {
        return {
          message: { content: JSON.stringify({
            summary: "ok",
            steps: [{ title: "Schreiben", tool: "write_file",
                      args: { path: "/tmp/x.txt", content: "hi" } }],
          }) },
          prompt_eval_count: 120, eval_count: 30,
        };
      },
    };
  });
  assert.equal(sentUrl, "http://127.0.0.1:11434/api/chat");
  assert.equal(sentBody.model, "llama3.2:3b", "gepinntes Modell statt Request-Modell");
  const fmt = sentBody.format as { properties: { steps: { items: {
    properties: { args: { type: string } } } } } };
  assert.equal(fmt.properties.steps.items.properties.args.type, "object",
    "Schema erzwingt args-Objekt");
  assert.equal(out.tokensUsed, 150);
  assert.equal(out.costUsd, 0);
  assert.equal(out.steps.length, 1);
});

test("ollama-agent: Fehlerpfade codiert, kein Detail-Leak", async () => {
  const env = { LOCALBRIDGE_AGENT_OLLAMA_ENABLED: "true" };
  await assert.rejects(generateLocalPlan(req, env, async () => ({
    ok: false, status: 404, async json() { return { error: "model not found" }; },
  })), (e: Error & { code?: string }) =>
    e.code === "PROVIDER_ERROR" && !e.message.includes("not found"));
  await assert.rejects(generateLocalPlan(req, env, async () => ({
    ok: true, status: 200,
    async json() { return { message: { content: "kein json" } }; },
  })), (e: Error & { code?: string }) => e.code === "PROVIDER_BAD_PLAN");
  assert.throws(() => parseLocalPlanText('{"steps":[]}'),
    (e: Error & { code?: string }) => e.code === "PROVIDER_BAD_PLAN");
});

test("ollama-agent: Generierung ist read-Kategorie (keine Mutation)", () => {
  // Nur Plan-Erzeugung; Ausfuehrung laeuft ueber normale Tool-Pfade.
  assert.equal(
    permissionDecision("read-only", DEFAULT_PERMISSION_RULES, "agent_generate_plan").action,
    "allow");
  assert.equal(
    permissionDecision("ask", DEFAULT_PERMISSION_RULES, "agent_generate_plan").action,
    "allow");
});
