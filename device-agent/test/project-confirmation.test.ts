import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AskProject } from "../src/project-channel.js";
import { createPanel } from "../src/project-panel.js";

async function privateProject(t: TestContext, confirm: AskProject) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ops-confirm-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "Bilder März");
  await mkdir(root);
  const gateway = "http://127.0.0.1:1";
  const session = { email: "own@example.invalid", method: "otp" as const,
    token: randomUUID(), expiresAt: Date.now() + 600_000 };
  const unexpected: string[] = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url !== gateway + "/auth/projects" || init.method !== "GET") {
      unexpected.push(String(url));
      throw Error("Unexpected pairing attempt");
    }
    return Response.json({ email: session.email, teams: [] });
  });
  t.after(() => assert.deepEqual(unexpected, []));
  const open = async () => {
    const panel = await createPanel({ demo: false, configPath: join(dir, "config.json"),
      gateway, session, confirm }, async () => root);
    t.after(() => panel.close());
    return panel;
  };
  const panel = await open();
  const { key } = await panel.request({ action: "pick" }) as any;
  const { records } = await panel.request({ action: "save", key, name: "Bilder" }) as any;
  return { panel, id: records[0].id as string, open };
}

test("the browser sees the terminal deadline only while waiting and can retry after expiry", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let answer = true, delay = 0;
  const prompts: unknown[] = [];
  const { panel, id } = await privateProject(t, async (_, until) => {
    const pending = await panel.request({ action: "state" }) as any;
    const status = await panel.request({ action: "confirmation" });
    prompts.push({ until, confirmation: pending.confirmation, status });
    now += delay;
    return answer;
  });
  for (const attempt of [
    { delay: 60_001, answer: true, error: "CONFIRM_TIMEOUT" },
    { delay: 60_000, answer: false, error: "CONFIRM_TIMEOUT" },
    { delay: 100, answer: false, error: "CANCELLED" },
  ]) {
    ({ delay, answer } = attempt);
    const until = now + 60_000;
    await assert.rejects(panel.request({ action: "connect", id }), { message: attempt.error });
    assert.deepEqual(prompts.splice(0), [{ until, confirmation: { id, until }, status: { confirmation: { id, until } } }]);
    assert.deepEqual(await panel.request({ action: "confirmation" }), { confirmation: null });
    const state = await panel.request({ action: "state" }) as any;
    assert.equal(state.confirmation, undefined);
    assert.equal(state.current, "");
    assert.equal(state.records[0].id, id);
  }
});

for (const when of ["before", "during"]) {
  test("a second window removing a private folder " + when + " confirmation prevents pairing", async t => {
    let prompts = 0;
    const { panel, id, open } = await privateProject(t, async () => {
      prompts++;
      if (when === "during") await other.request({ action: "remove", id });
      return true;
    });
    const other = await open();
    if (when === "before") await other.request({ action: "remove", id });
    await assert.rejects(panel.request({ action: "connect", id }), { message: "CHANGED" });
    assert.equal(prompts, when === "before" ? 0 : 1);
    const state = await panel.request({ action: "state" }) as any;
    assert.equal(state.confirmation, undefined);
    assert.equal(state.current, "");
  });
}
