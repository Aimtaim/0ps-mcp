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
