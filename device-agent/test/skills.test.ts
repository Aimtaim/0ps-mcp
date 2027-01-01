import { test } from "node:test";
import assert from "node:assert";
import { mkdir, mkdtemp, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { runTool } from "../src/tools.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const code = (expected: string) => (e: unknown) => (e as { code?: string }).code === expected;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "lb-skills-"));
  const alpha = "# Alpha\nWebsite bauen mit CSS.\n";
  const beta = "# Beta\nBrowser testen und Screenshots prüfen.\n";
  await writeFile(join(root, "alpha-skill.md"), alpha);
  await writeFile(join(root, "beta-skill.md"), beta);
  const manifest = { version: 1, skills: [
    { name: "alpha-skill", sha256: sha(alpha), description: "Webseiten bauen", aliases: ["website", "css", "frontend"] },
    { name: "beta-skill", sha256: sha(beta), description: "Browser-Tests", aliases: ["browser", "screenshot"] },
  ]};
  await writeFile(join(root, "manifest.json"), JSON.stringify(manifest));
  process.env.VOID_SKILL_PLAYBOOK_DIR = root;
  return { root, alpha, beta, manifest };
}
const cleanup = async (root: string) => { delete process.env.VOID_SKILL_PLAYBOOK_DIR; await rm(root, { recursive: true, force: true }); };

test("skills: list, search ranking and get happy path", async () => {
  const { root, alpha } = await fixture();
  try {
    const list = await runTool("list_skills", {}, [root]) as { skills: { name: string }[] };
    assert.deepEqual(list.skills.map(s => s.name), ["alpha-skill", "beta-skill"]);
    const search = await runTool("search_skills", { query: "Ich brauche eine Website mit CSS und Browser-Screenshot" }, [root]) as { skills: { name: string; score: number }[]; method: string };
    assert.equal(search.method, "keyword");
    assert.equal(search.skills[0].name, "alpha-skill");
    assert.equal(search.skills[0].score, 2);
    assert.equal(search.skills[1].name, "beta-skill");
    const none = await runTool("search_skills", { query: "Quantenphysik" }, [root]) as { skills: unknown[] };
    assert.deepEqual(none.skills, []);
    const got = await runTool("get_skill", { name: "alpha-skill" }, [root]) as { content: string; sha256: string; source: string };
    assert.equal(got.content, alpha);
    assert.equal(got.sha256, sha(alpha));
    assert.equal(got.source, "local-playbook");
  } finally { await cleanup(root); }
});

test("skills: unknown id, traversal name and bad query are clean errors", async () => {
  const { root } = await fixture();
  try {
    await assert.rejects(runTool("get_skill", { name: "gibts-nicht" }, [root]), code("NOT_FOUND"));
    await assert.rejects(runTool("get_skill", { name: "../manifest" }, [root]), code("NOT_FOUND"));
    await assert.rejects(runTool("search_skills", { query: "  " }, [root]), code("BAD_ARGS"));
    await assert.rejects(runTool("search_skills", {}, [root]), code("BAD_ARGS"));
  } finally { await cleanup(root); }
});

test("skills: digest mismatch and invalid manifest are rejected", async () => {
  const { root, manifest } = await fixture();
  try {
    await writeFile(join(root, "alpha-skill.md"), "# Manipuliert\n");
    await assert.rejects(runTool("get_skill", { name: "alpha-skill" }, [root]), code("FORBIDDEN"));
    const bad = { version: 1, skills: [{ name: "alpha-skill", sha256: "kein-hash" }] };
    await writeFile(join(root, "manifest.json"), JSON.stringify(bad));
    await assert.rejects(runTool("list_skills", {}, [root]), code("BAD_ARGS"));
    await writeFile(join(root, "manifest.json"), JSON.stringify({ ...manifest, version: 2 }));
    await assert.rejects(runTool("list_skills", {}, [root]), code("BAD_ARGS"));
  } finally { await cleanup(root); }
});

test("skills: symlink escape and oversize file are rejected", async () => {
  const { root } = await fixture();
  const outside = await mkdtemp(join(tmpdir(), "lb-skills-out-"));
  try {
    await writeFile(join(outside, "evil.md"), "# Evil\n");
    await rm(join(root, "beta-skill.md"));
    await symlink(join(outside, "evil.md"), join(root, "beta-skill.md"));
    await assert.rejects(runTool("get_skill", { name: "beta-skill" }, [root]), (e: unknown) => ["FORBIDDEN", "BAD_ARGS"].includes((e as { code?: string }).code ?? ""));
    const big = "x".repeat(16385);
    await writeFile(join(root, "alpha-skill.md"), big);
    const manifest = { version: 1, skills: [{ name: "alpha-skill", sha256: sha(big), description: "", aliases: [] }] };
    await writeFile(join(root, "manifest.json"), JSON.stringify(manifest));
    await assert.rejects(runTool("get_skill", { name: "alpha-skill" }, [root]), code("BAD_ARGS"));
  } finally { await cleanup(root); await rm(outside, { recursive: true, force: true }); }
});

test("skills: the folder is configurable, and a device without playbooks says so", async () => {
  const { root, alpha } = await fixture();
  const empty = await mkdtemp(join(tmpdir(), "lb-skills-none-"));
  const saved = { home: process.env.HOME, profile: process.env.USERPROFILE, config: process.env.LOCALBRIDGE_CONFIG_DIR };
  try {
    // OPS_SKILLS_DIR is the public name and wins over the earlier one.
    process.env.VOID_SKILL_PLAYBOOK_DIR = join(empty, "missing");
    process.env.OPS_SKILLS_DIR = root;
    const got = await runTool("get_skill", { name: "alpha-skill" }, [root]) as { content: string };
    assert.equal(got.content, alpha);

    // Nothing configured and no folder present: a clear answer, not a missing-file error.
    delete process.env.OPS_SKILLS_DIR;
    delete process.env.VOID_SKILL_PLAYBOOK_DIR;
    process.env.HOME = empty; process.env.USERPROFILE = empty;
    process.env.LOCALBRIDGE_CONFIG_DIR = join(empty, "config");
    for (const tool of ["list_skills", "search_skills", "get_skill"]) {
      await assert.rejects(runTool(tool, { query: "css", name: "alpha-skill" }, [empty]),
        (e: unknown) => (e as { code?: string }).code === "NOT_CONFIGURED" && /OPS_SKILLS_DIR/.test((e as Error).message) &&
          !(e as Error).message.includes(empty));
    }

    // "skills" in the agent's own folder is found without any setting.
    const beside = join(empty, "config", "skills");
    await mkdir(beside, { recursive: true });
    await writeFile(join(beside, "alpha-skill.md"), alpha);
    await writeFile(join(beside, "manifest.json"), JSON.stringify({ version: 1, skills: [
      { name: "alpha-skill", sha256: sha(alpha), description: "Webseiten bauen", aliases: ["website"] }] }));
    const listed = await runTool("list_skills", {}, [beside]) as { skills: { name: string }[] };
    assert.deepEqual(listed.skills.map(s => s.name), ["alpha-skill"]);
    assert.equal((await runTool("get_skill", { name: "alpha-skill" }, [beside]) as { content: string }).content, alpha);
    // The usual folder permissions still apply to it.
    await assert.rejects(runTool("list_skills", {}, [root]), code("FORBIDDEN"));
  } finally {
    delete process.env.OPS_SKILLS_DIR;
    for (const [key, value] of [["HOME", saved.home], ["USERPROFILE", saved.profile], ["LOCALBRIDGE_CONFIG_DIR", saved.config]] as const)
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await cleanup(root);
    await rm(empty, { recursive: true, force: true });
  }
});
