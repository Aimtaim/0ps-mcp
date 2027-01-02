import { test, type TestContext } from "node:test";
import assert from "node:assert";
import { mkdtemp, writeFile, symlink, mkdir, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool, guardPath } from "../src/tools.js";
import { intersectAllowedDirs } from "../src/guard.js";

test("allowed dir, pagination, traversal and symlink escape blocked", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-agent-"));
  await writeFile(join(root, "a.txt"), "eins\nzwei\ndrei\n");
  await mkdir(join(root, "sub")); await writeFile(join(root, "sub", "b.pdf"), "x");
  await symlink("/etc", join(root, "escape"));
  const list = await runTool("list_directory", { path: root, limit: 2 }, [root]) as { total: number; entries: unknown[] };
  assert.equal(list.entries.length, 2); assert.ok(list.total >= 3);
  const read = await runTool("read_file", { path: join(root, "a.txt"), offset: 1, limit: 1 }, [root]) as { lines: string[] };
  assert.deepEqual(read.lines, ["zwei"]);
  const search = await runTool("search_files", { path: root, pattern: ".pdf" }, [root]) as { hits: string[] };
  assert.equal(search.hits.length, 1);
  await assert.rejects(runTool("read_file", { path: "/etc/passwd" }, [root]), /outside/);
  await assert.rejects(runTool("list_directory", { path: join(root, "escape") }, [root]), /outside/);
});

async function folderFixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "0ps-grants-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "Project"), child = join(project, "Docs"), other = join(root, "Project-old");
  await mkdir(child, { recursive: true });
  await mkdir(other);
  return { root, project, child, other };
}

test("local roots and gateway grants each narrow folder access, including metadata", async t => {
  const { root, project, child, other } = await folderFixture(t);
  const list = async (local: string[], grant?: unknown) => {
    const result = await runTool("list_allowed_directories", { allowedDirs: grant }, local) as
      { directories: { path: string }[] };
    return result.directories.map(d => d.path);
  };
  assert.deepStrictEqual(await list([project]), [project]);
  assert.deepStrictEqual(await list([project], [root, other]), [project]);
  assert.deepStrictEqual(await list([project], [child, child]), [child]);
  assert.deepStrictEqual(await list([], [root]), []);
  const missing = join(root, "missing");
  const health = await runTool("health_check", {allowedDirs:[missing]}, [missing,other]) as any;
  assert.equal(health.ok, false);
  assert.deepStrictEqual(health.allowedDirs, [{path:missing,accessible:false}]);
  for (const grant of [[], [other], null, [root, null], [join(root, "missing")], ["relative"]]) {
    assert.deepStrictEqual(await list([project], grant), []);
  }
  await runTool("list_directory", { path: child, allowedDirs: [root] }, [project]);
  await assert.rejects(runTool("list_directory", { path: project, allowedDirs: [child] }, [project]), { code: "FORBIDDEN" });
  await assert.rejects(runTool("list_directory", { path: other, allowedDirs: [root] }, [project]), { code: "FORBIDDEN" });
  await assert.rejects(runTool("write_file", { path: join(other, "x"), content: "x", allowedDirs: [other] }, [project]),
    { code: "FORBIDDEN" });
  await runTool("list_directory", { path: other, allowedDirs: [] }, [project],
    { permissionMode: "system-bypass", scopes: ["system-read"] });
  // A connected device runs in a mode of its own. Beyond the allowed folders only if both agree.
  await runTool("list_directory", { path: other, allowedDirs: [] }, [project],
    { permissionMode: "system-bypass", localPermissionMode: "system-bypass", scopes: ["system-read"] });
  for (const modes of [
    { permissionMode: "system-bypass", localPermissionMode: "ask" },
    { permissionMode: "system-bypass", localPermissionMode: "folder-bypass" },
    { permissionMode: "ask", localPermissionMode: "system-bypass" },
  ] as const) {
    await assert.rejects(runTool("list_directory", { path: other, allowedDirs: [] }, [project],
      { ...modes, scopes: ["system-read"] }), { code: "FORBIDDEN" });
  }
});

test("a folder grant cannot follow links outside local roots or redirect a pending approval", async t => {
  const { root, project, child, other } = await folderFixture(t);
  const alias = join(project, "link");
  await symlink(other, alias, "junction");
  assert.deepStrictEqual(await intersectAllowedDirs([root], [alias]), []);
  assert.deepStrictEqual(await intersectAllowedDirs([alias], [root]), []);
  await mkdir(join(other, "child"));
  assert.deepStrictEqual(await intersectAllowedDirs([join(alias, "child")], undefined), []);
  assert.deepStrictEqual(await intersectAllowedDirs([root], [join(alias, "child")]), []);
  assert.deepStrictEqual(await intersectAllowedDirs([project], [alias]), []);
  const pinned = await intersectAllowedDirs([project], [child]);
  assert.deepStrictEqual(pinned, [child]);
  await rename(child, join(project, "original"));
  await symlink(other, child, "junction");
  await assert.rejects(guardPath(pinned, child), { code: "FORBIDDEN" });
});

test("names-only listings keep pagination, grant boundaries and hidden counts", async t => {
  const { root, project, child, other } = await folderFixture(t);
  const stage = ".0ps-stage-00000000-0000-0000-0000-000000000000";
  for (const name of [stage, ".env", ".env.example", "ä.txt", "B.txt", "a.txt"])
    await writeFile(join(project, name), "fixture");
  await mkdir(join(project, ".ssh"));
  const list = (args: Record<string, unknown> = {}) => runTool("list_directory",
    { path: project, allowedDirs: [project], ...args }, [root]) as Promise<{
      entries: { name: string; type: string; size?: number; mtime?: string }[];
    }>;
  const full = await list();
  assert.ok(full.entries.every(e => typeof e.size === "number" && typeof e.mtime === "string"));
  for (const namesOnly of [false, "true", 1]) assert.deepStrictEqual(await list({ namesOnly }), full);
  for (const offset of [0, 2, 4, 9]) {
    const page = await list({ offset, limit: 2, namesOnly: true });
    assert.deepStrictEqual(page, {
      path: project, total: 5, totalIncludingHidden: 8, hiddenSecrets: 3, offset: Math.min(offset, 5),
      entries: full.entries.slice(offset, offset + 2).map(({ name, type }) => ({ name, type })),
    });
  }
  for (const path of [other, join(project, ".ssh")])
    await assert.rejects(list({ namesOnly: true, path }), { code: "FORBIDDEN" });
  await assert.rejects(list({ namesOnly: true, allowedDirs: [child] }), { code: "FORBIDDEN" });
  const elevated = await runTool("list_directory", { path: project, namesOnly: true }, [project],
    { permissionMode: "system-bypass", scopes: ["system-secrets"] }) as typeof full;
  assert.deepStrictEqual(elevated.entries.map(e => e.name),
    [".env", ".env.example", ".ssh", "B.txt", "Docs", "a.txt", "ä.txt"]);
  // Secret names stay hidden on a device that does not run in system-bypass itself.
  const held = await runTool("list_directory", { path: project, namesOnly: true }, [project],
    { permissionMode: "system-bypass", localPermissionMode: "ask", scopes: ["read", "system-secrets"] }) as typeof full;
  assert.deepStrictEqual(held.entries.map(e => e.name), full.entries.map(e => e.name));
});

test("names-only listings preserve link types without allowing traversal", async t => {
  const { project, child, other } = await folderFixture(t);
  await symlink(child, join(project, "folder"), "junction");
  await symlink(other, join(project, "outside"), "junction");
  await symlink(join(project, "missing"), join(project, "dangling"), "junction");
  const list = (namesOnly: boolean, path = project) =>
    runTool("list_directory", { path, namesOnly }, [project]) as Promise<{
      entries: { name: string; type: string }[];
    }>;
  const full = await list(false);
  const short = await list(true);
  assert.deepStrictEqual(short, { ...full, entries: full.entries.map(({ name, type }) => ({ name, type })) });
  assert.deepStrictEqual(short.entries.map(e => e.type), ["dir", "file", "dir", "dir"]);
  await assert.rejects(list(true, join(project, "outside")), { code: "FORBIDDEN" });
});

test("searches skip dependency, version-control and cache folders and say so", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "0ps-search-scope-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ["notes", "node_modules/pkg/node_modules/deep", ".git/info", "app/__pycache__", "app/Node_Modules/x"])
    await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, "notes", "plan.txt"), "the needle is here");
  await writeFile(join(root, "node_modules", "pkg", "readme.txt"), "needle in a dependency");
  await writeFile(join(root, "node_modules", "pkg", "node_modules", "deep", "inner.txt"), "needle further down");
  await writeFile(join(root, ".git", "info", "exclude.txt"), "needle in version control");
  await writeFile(join(root, "app", "__pycache__", "cache.txt"), "needle in a cache");
  await writeFile(join(root, "app", "Node_Modules", "x", "upper.txt"), "needle behind another spelling");
  type Found = { hits: { path: string }[]; total: number; scanLimitReached?: true; skippedFolders?: number; scanNote?: string };

  const content = await runTool("search_file_contents", { path: root, query: "needle" }, [root]) as Found;
  assert.deepEqual(content.hits.map(h => h.path), [join(root, "notes", "plan.txt")]);
  assert.equal(content.skippedFolders, 4);
  assert.equal(content.scanLimitReached, undefined);
  for (const name of ["node_modules", ".git", "__pycache__", "Node_Modules"]) assert.ok(content.scanNote?.includes(name), name);
  assert.match(content.scanNote!, /pass it as path/);

  const names = await runTool("search_files", { path: root, pattern: "*.txt" }, [root]) as Found;
  assert.deepEqual(names.hits.map(h => h.path), [join(root, "notes", "plan.txt")]);
  assert.equal(names.skippedFolders, 4);

  // A search that starts inside such a folder looks at everything below it.
  const inside = await runTool("search_file_contents", { path: join(root, "node_modules"), query: "needle" }, [root]) as Found;
  assert.deepEqual(inside.hits.map(h => h.path).sort(),
    [join(root, "node_modules", "pkg", "node_modules", "deep", "inner.txt"), join(root, "node_modules", "pkg", "readme.txt")]);
  for (const key of ["skippedFolders", "scanLimitReached", "scanNote"]) assert.equal(key in inside, false, key);

  // A walk that saw everything keeps the previous result shape.
  const plain = await runTool("search_files", { path: join(root, "notes"), pattern: "plan" }, [root]) as Found;
  assert.deepEqual(Object.keys(plain).sort(), ["glob", "hiddenSecrets", "hits", "offset", "pattern", "root", "total", "truncated"]);
});

test("searches report when the file or depth limit ended the walk early", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "0ps-search-limit-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  type Found = { hits: unknown[]; total: number; truncated: boolean; scanLimitReached?: true; scanNote?: string };

  // Depth: a file below the tenth level is not reached.
  const deep = join(root, "deep", ...Array.from({ length: 11 }, (_, i) => "level" + i));
  await mkdir(deep, { recursive: true });
  await writeFile(join(deep, "bottom.txt"), "needle");
  await writeFile(join(root, "deep", "top.txt"), "needle");
  const depth = await runTool("search_file_contents", { path: join(root, "deep"), query: "needle" }, [root]) as Found;
  assert.equal(depth.total, 1);
  assert.equal(depth.scanLimitReached, true);
  assert.match(depth.scanNote!, /more than 10 levels/);
  // From a deeper start the same file is found, and nothing is left out.
  const closer = await runTool("search_file_contents", { path: join(root, "deep", "level0", "level1"), query: "needle" }, [root]) as Found;
  assert.equal(closer.total, 1);
  assert.equal(closer.scanLimitReached, undefined);

  // File limit: three of five documents, then exactly at the limit.
  const docs = join(root, "docs");
  await mkdir(docs);
  for (let i = 0; i < 5; i++) await writeFile(join(docs, `note${i}.txt`), "text " + i);
  const part = await runTool("document_overview", { path: docs, maxFiles: 3 }, [root]) as { scanned: number; scanLimitReached?: true; scanNote?: string };
  assert.equal(part.scanned, 3);
  assert.equal(part.scanLimitReached, true);
  assert.match(part.scanNote!, /Stopped after 3 files/);
  const exact = await runTool("document_overview", { path: docs, maxFiles: 5 }, [root]) as { scanned: number; scanLimitReached?: true };
  assert.equal(exact.scanned, 5);
  assert.equal(exact.scanLimitReached, undefined);

  // The default limit of 2000 files. "truncated" still only describes the page of hits.
  const many = join(root, "many");
  await mkdir(many);
  await Promise.all(Array.from({ length: 2001 }, (_, i) => writeFile(join(many, `f${i}.txt`), "")));
  const names = await runTool("search_files", { path: many, pattern: "*.txt", limit: 5 }, [root]) as Found;
  assert.equal(names.total, 2000);
  assert.equal(names.truncated, true);
  assert.equal(names.scanLimitReached, true);
  assert.match(names.scanNote!, /Stopped after 2000 files/);
});
