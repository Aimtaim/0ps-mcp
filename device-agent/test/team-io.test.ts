import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { runTeamFile, teamWriteKeys, validTeamFolder, type TeamContext } from "../src/team-io.js";
import { createToolScheduler } from "../src/scheduler.js";
import { DEVICE_TOOLS, helloCapabilities, runTool } from "../src/tools.js";
import { withChangeLock } from "../src/change-lock.js";

async function setup(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "ops-team-")));
  t.after(() => rm(base, { force: true, recursive: true }));
  const root = join(base, "project");
  await mkdir(root);
  await writeFile(join(root, "sample.txt"), "first\nmiddle\nend");
  const requests: string[] = [];
  const ctx: TeamContext = {
    allowedDirs: [root], teamFolder: root, scopes: ["read", "write", "system-secrets", "system-shell"],
    mode: () => "system-bypass", rules: { read: "allow", write: "allow", shell: "allow" },
    connected: () => true,
    confirm: async (op, detail, reason) => { requests.push(op + " " + detail.path + " " + reason); return true; },
  };
  const req = (op: string, path: string, data = {}) => ({
    root, op, actor: "developer@example.org", role: "developer",
    expiresAt: Date.now() + 30_000, input: { path, ...data },
  });
  const run = (op: string, path: string, data = {}) => runTeamFile(req(op, path, data), ctx);
  return { base, root, ctx, req, run, requests };
}

test("chat import: byte-exact, confirmed, write once and isolated from normal team operations", async t => {
  const {ctx,root,req,requests}=await setup(t);
  const bytes=Buffer.from([137,80,78,71,0,255,10,13,0]);
  const input={encoding:"base64",content:bytes.toString("base64")};
  const file={...req("write_file","Foto.png",input),chatImport:true};
  await assert.rejects(runTeamFile(req("write_file","bad.png",input),ctx),{code:"BAD_ARGS"});
  await assert.rejects(runTeamFile({...file,role:"reader"},ctx),{code:"FORBIDDEN"});
  await assert.rejects(runTeamFile({...file,input:{...file.input,overwrite:true}},ctx),{code:"BAD_ARGS"});
  await assert.rejects(runTeamFile({...file,input:{...file.input,content:"!!!"}},ctx),{code:"BAD_ARGS"});
  await assert.rejects(runTeamFile({...file,input:{...file.input,path:"../Foto.png"}},ctx),{code:"FORBIDDEN"});
  await assert.rejects(runTeamFile({...file,input:{...file.input,path:"Foto.js"}},ctx),{code:"BAD_ARGS"});
  await assert.rejects(runTeamFile(file,{...ctx,confirm:async()=>false}),{code:"PERMISSION_REQUIRED"});
  await assert.rejects(readFile(join(root,"Foto.png")),{code:"ENOENT"});
  await runTeamFile(file,ctx);
  assert.match(requests.at(-1)!,/Chat · 9 B/);
  await assert.rejects(runTeamFile(file,ctx),{code:"ALREADY_EXISTS"});
  assert.deepEqual(await readFile(join(root,"Foto.png")),bytes);
});

test("team: developer edits are relative, conditional and require fresh local consent even in bypass", async t => {
  const { root, run, requests } = await setup(t);
  const list = await run("list_directory", ".");
  assert.ok(!JSON.stringify(list).includes(root));
  assert.ok("entries" in list && list.entries[0].name === "sample.txt");
  const info = await run("get_file_info", "sample.txt");
  assert.ok("type" in info && info.type === "file");
  const result = await run("read_file", "sample.txt", { offset: 1, limit: 1 });
  assert.ok("lines" in result);
  assert.deepEqual(result.lines, ["middle"]);
  assert.equal(requests.length, 0);
  await run("create_directory", "lib");
  const created = await run("write_file", "lib/test.txt", { content: "hello" });
  assert.ok("sha256" in created);
  await run("write_file", "lib/test.txt", { content: "world", overwrite: true, expectedSha256: created.sha256 });
  assert.equal(await readFile(join(root, "lib/test.txt"), "utf8"), "world");
  const edited = await run("edit_file", "sample.txt", {
    oldText: "middle", newText: "$&literal", expectedSha256: result.sha256,
  });
  assert.ok("sha256" in edited && edited.sha256 !== result.sha256);
  assert.equal(await readFile(join(root, "sample.txt"), "utf8"), "first\n$&literal\nend");
  assert.equal(requests.length, 4);
  assert.ok(requests.every(r => r.includes("developer@example.org")));
  await assert.rejects(run("write_file", "sample.txt", { overwrite: true, content: "stale", expectedSha256: result.sha256 }), {code:"CONFLICT"});
  await assert.rejects(run("write_file", "sample.txt", { overwrite: true, content: "blind" }), {code:"CONFLICT"});
  await assert.rejects(run("edit_file", "sample.txt", { oldText:"first", newText:"blind" }), {code:"CONFLICT"});
  await assert.rejects(run("write_file", "lib/test.txt", { append:true, content: "blind" }));
  assert.equal(await readFile(join(root, "sample.txt"), "utf8"), "first\n$&literal\nend");
});

test("team: filesystem boundary blocks hidden names, traversal, links and local paths in errors", async t => {
  const { root, base, run, req, ctx } = await setup(t);
  assert.equal(await validTeamFolder(root), true);
  assert.equal(await validTeamFolder(homedir()), false);
  assert.equal(await validTeamFolder("/"), false);
  await mkdir(join(root, ".git"));
  await writeFile(join(root, ".env"), "hidden");
  await writeFile(join(root, "project.pem"), "hidden");
  await writeFile(join(base, "other.txt"), "private");
  await link(join(base, "other.txt"), join(root, "hardlink.txt"));
  for (const path of ["../other.txt", ".git/config", ".env", "project.pem", "C:/secret", "x:stream",
      "foo/../sample.txt", "/sample.txt", "sample.txt.", "hardlink.txt", "x\\other", "sample.txt\n", "missing"]) {
    await assert.rejects(run("read_file", path), (e: Error) => !e.message.includes(base));
  }
  if (process.platform !== "win32") {
    await symlink(base, join(root, "escape"));
    await symlink(join(base, "other.txt"), join(root, "link.txt"));
    assert.equal(await validTeamFolder(join(root, "escape")), false);
    await assert.rejects(run("list_directory", "escape"));
    await assert.rejects(run("read_file", "link.txt"));
    await assert.rejects(run("write_file", "escape/create.txt", {content:"x"}));
    await assert.rejects(run("create_directory", "escape/new"));
    await assert.rejects(run("write_file", "link.txt", {content:"x",overwrite:true}));
  }
  const listing = await run("list_directory", ".");
  assert.ok("entries" in listing);
  assert.deepEqual(listing.entries.map(e => e.name), ["sample.txt"]);
  assert.equal(await readFile(join(base, "other.txt"), "utf8"), "private");
  await assert.rejects(runTeamFile({...req("read_file","other.txt"),root:base},ctx));
});

test("team: no generic entry point, role escalation, stale grants or unsupervised writes", async t => {
  const { root, ctx, req, run } = await setup(t);
  const write = req("write_file", "new.txt", { content:"new" });
  assert.ok(!(DEVICE_TOOLS as readonly string[]).includes("team_file"));
  await assert.rejects(runTool("team_file",write,[root]));
  for (const op of ["execute_command", "plan_run", "delete_file", "git_diff", "get_task_status", "team_file", "list_processes"]) {
    await assert.rejects(run(op,"sample.txt"),{code:"FORBIDDEN"});
  }
  for (const override of [{role:"reader"}, {root:"/"}, {expiresAt:Date.now()}, {expiresAt:null},
      {actor:"fake\n@example.org"}, {actor:""}, {role:"owner"}]) {
    await assert.rejects(runTeamFile({...write, ...override},ctx));
  }
  for (const changes of [{scopes:["system-read","system-write"]}, {scopes:["read"]}, {teamFolder:undefined},
      {allowedDirs:[]}, {connected:()=>false}, {confirm:async()=>false}]) {
    await assert.rejects(runTeamFile(write, {...ctx,...changes}));
  }
  ctx.mode=()=>"read-only";
  await assert.rejects(runTeamFile(write,ctx));
  await runTeamFile({...req("read_file","sample.txt"),role:"reader"},ctx);
  ctx.mode=()=>"custom";
  ctx.rules.read="ask";
  ctx.confirm=async()=>false;
  await assert.rejects(run("read_file","sample.txt"),{code:"PERMISSION_REQUIRED"});
  const expiring = { ...write, expiresAt: Date.now() + 40 };
  ctx.confirm=async()=>{await new Promise(r=>setTimeout(r,70));return true;};
  await assert.rejects(runTeamFile(expiring,ctx), {code:"FORBIDDEN"});
  ctx.confirm=async()=>{ctx.connected=()=>false;return true;};
  await assert.rejects(runTeamFile(write,ctx));
  await assert.rejects(readFile(join(root,"new.txt")),{code:"ENOENT"});
});

test("team: scheduler serializes same-file edits, exactly one stale writer loses", async t => {
  const { root, ctx, req, run } = await setup(t);
  const result = await run("read_file","sample.txt");
  assert.ok("sha256" in result);
  const scheduler = createToolScheduler(4);
  const jobs = ["one","two"].map(content=>{
    const args=req("write_file","sample.txt",{content,overwrite:true,expectedSha256:result.sha256});
    const keys=teamWriteKeys(args);
    assert.ok(keys.includes(join(root,"sample.txt")));
    return scheduler.schedule(keys,()=>runTeamFile(args,ctx));
  });
  const results=await Promise.allSettled(jobs);
  assert.deepEqual(results.map(r=>r.status),["fulfilled","rejected"]);
  assert.equal(await readFile(join(root,"sample.txt"),"utf8"),"one");
});

test("hello: every connection announces the expected-state check, a team one no personal control", () => {
  assert.deepEqual(helloCapabilities(false, true), { expectedState: true });
  const personal = helloCapabilities(true, true);
  assert.deepEqual([personal.expectedState, personal.changeProtection, personal.update], [true, true, true]);
  assert.equal("update" in helloCapabilities(true, false), false);
});

test("team writes publish inside the change lock they share with the owner's changes", async t => {
  const { root, run } = await setup(t);
  const file = join(root, "sample.txt");
  const sha = createHash("sha256").update(await readFile(file)).digest("hex");
  let release = () => {};
  const held = withChangeLock(() => new Promise<void>(resolve => { release = resolve; }));
  let settled = false;
  const write = run("edit_file", "sample.txt", { oldText: "middle", newText: "centre", expectedSha256: sha })
    .finally(() => { settled = true; });
  try {
    await new Promise(resolve => setTimeout(resolve, 50));
    // The new bytes wait in a staging file. The shared name keeps the old content.
    assert.equal(settled, false);
    assert.equal(await readFile(file, "utf8"), "first\nmiddle\nend");
  } finally { release(); }
  await held;
  await write;
  assert.equal(await readFile(file, "utf8"), "first\ncentre\nend");
});

test("owner and team member change one file at once: one wins, the other gets a conflict", async t => {
  const { root, run } = await setup(t);
  const file = join(root, "sample.txt");
  const sha = createHash("sha256").update(await readFile(file)).digest("hex");
  // Called directly, without the scheduler: only the change lock serialises the two.
  const results = await Promise.allSettled([
    runTool("edit_file", { path: file, oldText: "middle", newText: "owner", expectedSha256: sha }, [root]),
    run("edit_file", "sample.txt", { oldText: "middle", newText: "team", expectedSha256: sha }),
  ]);
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  const lost = results.find(r => r.status === "rejected") as PromiseRejectedResult;
  assert.equal((lost.reason as { code?: string }).code, "CONFLICT");
  const winner = results[0].status === "fulfilled" ? "owner" : "team";
  assert.equal(await readFile(file, "utf8"), "first\n" + winner + "\nend");
});
