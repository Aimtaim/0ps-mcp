import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, rm, symlink, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool, isGlobPattern, matchNamePattern } from "../src/tools.js";
import { DEFAULT_PERMISSION_RULES, effectivePermissions } from "../src/permissions.js";
import { walkFiles } from "../src/fs-helpers.js";
import { nextBackoffMs, reconnectDelayMs } from "../src/ws.js";


test("content search respects order, exact snippets, literal syntax, filters and Unicode", async t => {
  const dir = await mkdtemp(join(tmpdir(), "0ps-content-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const normal = Array.from({length:20}, (_, i) => join(dir, "part-" + String(i).padStart(2,"0") + ".md"));
  const marker = "-a[b].*";
  const heads = ["x","x", "a\nB", "ßΣ", "\0" + marker, marker, marker, marker, "İ", "K"];
  for (const [i,p] of normal.entries()) {
    await writeFile(p, (heads[i] ?? "x") + " " + "x".repeat(220000));
  }
  await writeFile(join(dir,"hidden.secret.md"),marker);
  await writeFile(join(dir,"not-included.txt"),marker);
  await symlink(normal[4],join(dir,"link.md"));
  const options = {path:dir,extensions:["md"]};
  const search = (query:string, args: Record<string,unknown>={}) =>
    runTool("search_file_contents", {...options,query,...args}, [dir], {scopes:["read"]}) as
      Promise<{hits: {path:string;snippet:string}[];errors:unknown[];total:number;scanned:number;hiddenSecrets:number;truncated:boolean}>;
  const page = await search(marker,{offset:1,limit:2});
  assert.equal(page.scanned,20);
  assert.equal(page.hiddenSecrets,1);
  assert.deepEqual(page.errors,[]);
  assert.equal(page.total,4);
  assert.equal(page.truncated,true);
  assert.deepEqual(page.hits.map(h => h.path),normal.slice(5,7));
  assert.equal(page.hits[0].snippet,marker + " " + "x".repeat(119));
  for (const [q,index] of [["i",8],["k",9],["A\nB",2],["ßς",3],["\0-a",4]] as const) {
    assert.deepEqual((await search(q)).hits.map(h=>h.path),[normal[index]]);
  }
  assert.equal((await search("nobody")).total,0);
  assert.equal((await search("x")).total,20);
  assert.equal((await search(marker,{modifiedBefore:"2000-01-01T00:00:00Z"})).scanned,0);
  await writeFile(normal[6],"new text");
  assert.equal((await search(marker)).total,3);
  await assert.rejects(runTool("search_contents",{path:dir,query:marker},[]));
});

test("parallel metadata preserves traversal, hidden counts and quota across folders", async t => {
  const dir = await mkdtemp(join(tmpdir(), "0ps-walk-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  for (const name of ["a.txt","b.secret.txt","d.txt","z.txt"]) await writeFile(join(dir,name),"test");
  await mkdir(join(dir,"c"));
  for (const name of ["a.txt","b.secret.txt","c.txt"]) await writeFile(join(dir,"c",name),"test");
  for (const maxFiles of [1,2,3,4,99]) {
    const opts = {maxFiles,extensions:[".txt"]};
    assert.deepEqual(await walkFiles(dir,{...opts,parallelStats:true}),await walkFiles(dir,opts));
  }
});
test("glob: *.txt, **/*.ts, ?, substring fallback", async () => {
  assert.equal(isGlobPattern("*.txt"), true);
  assert.equal(isGlobPattern("bericht"), false);
  assert.equal(matchNamePattern("*.txt", "sub/a.txt"), true);
  assert.equal(matchNamePattern("**/*.ts", "a/b/c.ts"), true);
  assert.equal(matchNamePattern("**/*.ts", "c.ts"), true);
  assert.equal(matchNamePattern("src/*.ts", "src/sub/c.ts"), false);
  assert.equal(matchNamePattern("?.txt", "a.txt"), true);
  assert.equal(matchNamePattern("?.txt", "ab.txt"), false);
  assert.equal(matchNamePattern("bericht", "Mein-Bericht-2026.pdf"), true);
  const root = await mkdtemp(join(tmpdir(), "lb-glob-"));
  await mkdir(join(root, "src", "sub"), { recursive: true });
  await writeFile(join(root, "a.txt"), "x");
  await writeFile(join(root, "src", "b.ts"), "x");
  await writeFile(join(root, "src", "sub", "c.ts"), "x");
  const ts = await runTool("search_files", { path: root, pattern: "**/*.ts" }, [root]) as { total: number; glob: boolean };
  assert.equal(ts.total, 2); assert.equal(ts.glob, true);
  const txt = await runTool("search_files", { path: root, pattern: "*.txt" }, [root]) as { total: number };
  assert.equal(txt.total, 1);
  const sub = await runTool("search_files", { path: root, pattern: "b.t" }, [root]) as { total: number; glob: boolean };
  assert.equal(sub.total, 1); assert.equal(sub.glob, false);
});

test("secret names hidden in list/search/contents with count", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-secret-"));
  await writeFile(join(root, "ok.txt"), "geheimwort hier\n");
  await writeFile(join(root, ".env"), "geheimwort\n");
  await writeFile(join(root, "api-token.txt"), "geheimwort\n");
  await writeFile(join(root, "key.pem"), "geheimwort\n");
  const list = await runTool("list_directory", { path: root }, [root]) as
    { total: number; hiddenSecrets: number; entries: { name: string }[] };
  assert.equal(list.hiddenSecrets, 3);
  assert.deepEqual(list.entries.map(e => e.name), ["ok.txt"]);
  const search = await runTool("search_files", { path: root, pattern: "*.txt" }, [root]) as
    { total: number; hiddenSecrets: number };
  assert.equal(search.total, 1); assert.ok(search.hiddenSecrets >= 2);
  const contents = await runTool("search_contents", { path: root, query: "geheimwort" }, [root]) as
    { total: number; hiddenSecrets: number };
  assert.equal(contents.total, 1); assert.ok(contents.hiddenSecrets >= 2);
});

test("effective permissions: bypass+grant active, never ask; system only in system-bypass", () => {
  const eff = effectivePermissions("folder-bypass", DEFAULT_PERMISSION_RULES, ["read", "write", "shell", "system-read"]);
  assert.equal(eff.categories.write.action, "allow");
  assert.equal(eff.categories.write.active, true);
  assert.equal(eff.categories.write.asksFirst, false);
  assert.equal(eff.system.read.active, false);
  assert.deepEqual(eff.inactiveScopes, ["system-read"]);
  assert.match(eff.summary, /write: aktiv/);
  const ask = effectivePermissions("ask", DEFAULT_PERMISSION_RULES, ["read", "write"]);
  assert.equal(ask.categories.write.asksFirst, true);
  const sys = effectivePermissions("system-bypass", DEFAULT_PERMISSION_RULES, ["read", "system-write", "system-secrets"]);
  assert.equal(sys.system.write.active, true);
  assert.equal(sys.secrets.active, true);
  const ro = effectivePermissions("read-only", DEFAULT_PERMISSION_RULES, ["read", "write"]);
  assert.equal(ro.categories.write.active, false);
  assert.deepEqual(ro.inactiveScopes, ["write"]);
});

test("delete_file: trash only, confirm + write grant required", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-del-"));
  const trash = await mkdtemp(join(tmpdir(), "lb-trash-"));
  const file = join(root, "weg.txt");
  await writeFile(file, "inhalt\n");
  const ctx = { permissionMode: "folder-bypass" as const, scopes: ["read", "write"], trashDir: trash };
  await assert.rejects(runTool("delete_file", { path: file }, [root], ctx), /confirm/);
  await assert.rejects(
    runTool("delete_file", { path: file, confirm: true }, [root], { ...ctx, scopes: ["read"] }),
    /write grant/);
  const out = await runTool("delete_file", { path: file, confirm: true }, [root], ctx) as
    { trashed: boolean; hardDeleted: boolean; trashPath: string; sha256: string };
  assert.equal(out.trashed, true); assert.equal(out.hardDeleted, false);
  assert.equal(await readFile(out.trashPath, "utf8"), "inhalt\n");
  assert.equal(out.sha256, createHash("sha256").update("inhalt\n").digest("hex"));
  await assert.rejects(access(file));
  const audit = await runTool("get_audit_log", { limit: 10 }, [root], ctx) as { entries: unknown[]; blobs: unknown[] };
  // Verlauf RAW: kein Klartext-Audit mehr, nur verschluesselte Blobs.
  assert.equal(audit.entries.length, 0);
  assert.ok(Array.isArray(audit.blobs));
});

test("base64 read/write roundtrip, hash, limits", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-b64-"));
  const data = Buffer.from([0, 1, 2, 250, 251, 10, 13]);
  const file = join(root, "bin.dat");
  const ctx = { permissionMode: "folder-bypass" as const, scopes: ["read", "write"] };
  const written = await runTool("write_file",
    { path: file, content: data.toString("base64"), encoding: "base64" }, [root], ctx) as { sha256: string; writtenBytes: number };
  assert.equal(written.writtenBytes, data.length);
  assert.equal(written.sha256, createHash("sha256").update(data).digest("hex"));
  const read = await runTool("read_file", { path: file, encoding: "base64" }, [root], ctx) as
    { content: string; bytes: number; sha256: string };
  assert.deepEqual(Buffer.from(read.content, "base64"), data);
  assert.equal(read.sha256, written.sha256);
  await assert.rejects(runTool("write_file",
    { path: join(root, "x.dat"), content: "!!!", encoding: "base64" }, [root], ctx), /base64/);
  const big = Buffer.alloc(1_000_001, 65);
  await writeFile(join(root, "big.dat"), big);
  await assert.rejects(runTool("read_file", { path: join(root, "big.dat"), encoding: "base64" }, [root], ctx), /1 MB/);
  await assert.rejects(runTool("write_file",
    { path: join(root, "big2.dat"), content: big.toString("base64"), encoding: "base64" }, [root], ctx), /1 MB/);
});

test("git read-only tools", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-git-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  await writeFile(join(root, "a.txt"), "eins\n");
  git("add", "a.txt");
  git("-c", "user.email=t@example.ch", "-c", "user.name=Test", "commit", "-qm", "erster");
  await writeFile(join(root, "a.txt"), "eins\nzwei\n");
  await writeFile(join(root, "neu.txt"), "neu\n");
  const ctx = { permissionMode: "folder-bypass" as const, scopes: ["read"] };
  const status = await runTool("git_status", { cwd: root }, [root], ctx) as { output: string; readOnly: boolean };
  assert.equal(status.readOnly, true);
  assert.match(status.output, /neu\.txt/);
  const diff = await runTool("git_diff", { cwd: root }, [root], ctx) as { output: string };
  assert.match(diff.output, /\+zwei/);
  const log = await runTool("git_log", { cwd: root, limit: 5 }, [root], ctx) as { output: string };
  assert.match(log.output, /erster/);
  await assert.rejects(runTool("git_status", { cwd: "/etc" }, [root], ctx), /outside|not a git/);
});

test("health connection info + reconnect backoff", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-health-"));
  const health = await runTool("health_check", {}, [root], {
    permissionMode: "folder-bypass" as const, scopes: ["read"],
    connection: { connected: true, gateway: "https://gateway.0ps.ch",
      lastConnectedAt: "2026-12-18T10:00:00.000Z", reconnects: 2, connectAttempts: 3, backoffMs: 1000 },
  }) as { ok: boolean; connection: { connected: boolean; reconnects: number; lastConnectedAt: string } };
  assert.equal(health.ok, true);
  assert.equal(health.connection.connected, true);
  assert.equal(health.connection.reconnects, 2);
  assert.equal(nextBackoffMs(1000), 2000);
  assert.equal(nextBackoffMs(20_000), 30_000);
  assert.ok(reconnectDelayMs(1000, () => 0) >= 1000);
  assert.ok(reconnectDelayMs(1000, () => 1) <= 1250);
});

test("get_permissions shows effective active under bypass", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-perm-"));
  const perms = await runTool("get_permissions", {}, [root], {
    permissionMode: "folder-bypass" as const, scopes: ["read", "write"],
  }) as { effective: { categories: { write: { active: boolean; action: string } } }; effectiveSummary: string };
  assert.equal(perms.effective.categories.write.active, true);
  assert.equal(perms.effective.categories.write.action, "allow");
  assert.match(perms.effectiveSummary, /aktiv/);
});

test("batch sources: preserve order, limit, UTF-8 and guard decisions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "batch-src-"));
  const paths = ["one.ts", "two.tsx", "three.TS", "test.ts", "invalid.ts", "fixture.secret.ts", "unknown.xyz", "blank.ts"].map(s => join(dir,s));
  for (const p of paths.slice(0,3)) await writeFile(p, "Grüezi 42");
  await writeFile(paths[3], Buffer.from([65,0,66]));
  await writeFile(paths[4], Buffer.from([0xff]));
  await writeFile(paths[5], "private-fixture");
  await writeFile(paths[6], "unsupported-fixture");
  await writeFile(paths[7], "");
  const {files} = await runTool("read_multiple_files",{paths,limit:6},[dir]) as {files: Record<string,unknown>[]};
  assert.equal(files.length, paths.length);
  for (let i=0;i<3;i++) {
    assert.equal(files[i].path, paths[i]);
    assert.equal(files[i].excerpt, "Grüezi");
    assert.equal(files[i].totalChars,9);
    assert.equal(files[i].truncated,true);
  }
  assert.equal(files[3].error,"BAD_ARGS");
  assert.equal(files[4].error,"BAD_ARGS");
  assert.ok(files[5].error);
  assert.ok(!JSON.stringify(files).includes("private-fixture"));
  assert.equal(files[6].status,"unsupported");
  assert.equal(files[7].status,"empty");
});
test("compact: opt in, preserve paged stdout, omit only exact duplicates and retain mixed errors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "compact-"));
  const call = (name: string, a: Record<string,unknown>) => runTool(name,a,[dir],{scopes:["shell","read"]}) as Promise<Record<string, unknown>>;
  const exec = (command: string, compact: boolean) => call("execute_command",{command,cwd:dir,waitMs:1000,compact});
  const a = await exec("printf abcdef",true);
  assert.equal(a.stdout,"abcdef");
  assert.equal(a.status,"done");
  assert.equal(a.exitCode,0);
  assert.ok(!("output" in a));
  const page = {taskId:a.taskId,offset:2,limit:3};
  const plain = await call("get_task_status",page);
  assert.equal(plain.output,"cde");
  const slim = await call("get_task_status",{...page,compact:true});
  const {output,...keep} = plain;
  assert.deepEqual(slim,keep);
  const both = await exec("printf one; printf two >&2; exit 2",true);
  assert.equal(both.status,"failed");
  assert.equal(both.exitCode,2);
  assert.equal(both.stderr,"two");
  assert.equal(both.output,"one\n[stderr]\ntwo");
});

test("focused search finds a late field and leaves out unrelated lines", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ops-focus-search-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "atlas.txt");
  await writeFile(file, "Unrelated introduction\nProjekt Atlas\nTeam Blau\n" +
    "Unrelated history entry\n".repeat(500) + "Status offen\nUnrelated footer\n");
  await writeFile(join(dir, "other.txt"), "Projekt Luna\nTeam Rot\nStatus offen\n");
  const result = await runTool("search_file_contents", {
    path: dir, query: "Projekt Atlas", focus: ["Team", "Status"],
  }, [dir], { scopes: ["read"] }) as any;
  assert.equal(result.hits.length, 1);
  const hit = result.hits[0];
  assert.equal(hit.path, file);
  assert.match(hit.snippet, /Projekt Atlas/);
  assert.match(hit.snippet, /Team Blau/);
  assert.match(hit.snippet, /Status offen/);
  assert.doesNotMatch(hit.snippet, /Unrelated/);
  assert.deepEqual(hit.missing, []);
  assert.equal(hit.truncated, false);
});

test("focused search keeps the query even when a requested field is missing", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ops-focus-missing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "atlas.md"), "Projekt Atlas\nTeam Gold\n");
  const result = await runTool("search_file_contents", {
    path: dir, query: "Projekt Atlas", focus: ["Team", "Status"],
  }, [dir], { scopes: ["read"] }) as any;
  assert.equal(result.hits.length, 1);
  assert.match(result.hits[0].snippet, /Projekt Atlas/);
  assert.match(result.hits[0].snippet, /Team Gold/);
  assert.deepEqual(result.hits[0].missing, ["Status"]);
});

test("focused batch reads match Unicode case-insensitively and isolate file errors", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ops-focus-batch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = ["a.txt", "absent.txt", "b.txt"].map(name => join(dir, name));
  await writeFile(paths[0], "Ignore this\nZUSTÄNDIG: Zürich\nIgnore this\nStatus offen\n");
  await writeFile(paths[2], "Zuständig: Bern\n");
  const result = await runTool("read_multiple_files", {
    paths, focus: ["zuständig", "Status"],
  }, [dir], { scopes: ["read"] }) as any;
  const [a, absent, b] = result.files;
  assert.equal(result.files.length, 3);
  assert.equal(a.path, paths[0]);
  assert.match(a.excerpt, /ZUSTÄNDIG: Zürich/);
  assert.match(a.excerpt, /Status offen/);
  assert.doesNotMatch(a.excerpt, /Ignore this/);
  assert.deepEqual(a.missing, []);
  assert.ok(absent.error);
  assert.equal(absent.excerpt, undefined);
  assert.equal(b.path, paths[2]);
  assert.match(b.excerpt, /Zuständig: Bern/);
  assert.deepEqual(b.missing, ["Status"]);
});

test("focused batch reads flag an oversized matching line instead of returning it whole", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ops-focus-bound-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "long.txt");
  await writeFile(file, "Status offen " + "x".repeat(50_000));
  const result = await runTool("read_multiple_files", {
    paths: [file], focus: ["Status"],
  }, [dir], { scopes: ["read"] }) as any;
  const item = result.files[0];
  assert.match(item.excerpt, /Status/);
  assert.ok(item.excerpt.length <= 20_000);
  assert.equal(item.truncated, true);
});

test("omitting focus preserves ordinary search snippets and batch excerpts", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ops-focus-legacy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "legacy.txt");
  const text = "Intro\nProjekt Atlas\nTeam Rot\nStatus offen";
  await writeFile(file, text);
  const search = await runTool("search_file_contents", {
    path: dir, query: "Projekt Atlas",
  }, [dir], { scopes: ["read"] }) as any;
  const hit = search.hits[0];
  assert.equal(hit.snippet, "Intro Projekt Atlas Team Rot Status offen");
  assert.equal(Object.hasOwn(hit, "missing"), false);
  assert.equal(Object.hasOwn(hit, "truncated"), false);
  const batch = await runTool("read_multiple_files", {
    paths: [file], limit: 5,
  }, [dir], { scopes: ["read"] }) as any;
  const item = batch.files[0];
  assert.equal(item.excerpt, "Intro");
  assert.equal(item.totalChars, text.length);
  assert.equal(item.truncated, true);
  assert.equal(Object.hasOwn(item, "missing"), false);
});

import { SearchMissCache } from "../src/context.js";

test("focus: cache expires, evicts and closes without retaining documents", () => {
  const cache = new SearchMissCache(2, 20);
  cache.remember("a",0);
  cache.remember("b",1);
  assert.equal(cache.has("a",19),true);
  cache.remember("c",2);
  assert.equal(cache.has("a",19),false);
  assert.equal(cache.has("b",21),false);
  cache.close();
  cache.remember("d",22);
  assert.equal(cache.size,0);
});

test("focus: live hits, file identities, grants, independent sessions and stale negatives", {
  skip: process.platform !== "linux",
}, async t => {
  const { rename, utimes } = await import("node:fs/promises");
  const base = await mkdtemp(join(tmpdir(),"0ps-fresh-"));
  t.after(() => rm(base, {recursive:true,force:true}));
  const root = join(base,"allowed");
  await mkdir(root);
  const file = join(root,"item.txt"), next = join(root,"moved.txt");
  const cache = new SearchMissCache();
  const context = {scopes:["read"],deviceId:"d",focusOwner:"one",focusSession:"s",searchMisses:cache};
  const args = {path:root,query:"alpha",focus:["Team","Status"]};
  const query = (extra = {}, allowed = [root], more = {}) =>
    runTool("search_file_contents",{...args,...more},allowed,{...context,...extra}) as Promise<any>;
  await writeFile(file,"omega Team A Status 1");
  const stamp = new Date("2025-01-01T00:00:00Z");
  await utimes(file,stamp,stamp);
  assert.equal((await query()).total,0);
  assert.equal(cache.size,1);
  assert.equal((await query()).total,0);
  assert.equal(cache.size,1);
  await query({focusOwner:"two"});
  await query({focusSession:"other"});
  await query({scopes:["read","write"]});
  assert.equal(cache.size,4);
  await assert.rejects(query({},[]),{code:"FORBIDDEN"});
  assert.equal((await query({},[root],{query:"omega"})).total,1);
  await writeFile(file,"alpha Team B Status 2");
  await utimes(file,stamp,stamp);
  assert.match((await query()).hits[0].snippet,/Team B/);
  await writeFile(file,"omega Team A Status 3");
  assert.equal((await query()).total,0);
  await writeFile(next,"alpha Team C Status 4");
  await rename(next,file);
  assert.match((await query()).hits[0].snippet,/Team C/);
  await rename(file,next);
  assert.equal((await query()).hits[0].path,next);
  await rm(next);
  const outside = join(base,"other.txt");
  await writeFile(outside,"alpha Team D Status 5");
  await symlink(outside,file);
  assert.equal((await query()).total,0);
  const batch:any = await runTool("read_multiple_files",{paths:[file],focus:["Team"]},[root],context);
  assert.equal(batch.files[0].error,"FORBIDDEN");
  assert.equal(batch.files[0].excerpt,undefined);
  cache.close();
});

test("focus: filename search reads only the requested page and preserves old listing", async t => {
  const root=await mkdtemp(join(tmpdir(),"0ps-names-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const call=(extra:Record<string,unknown>)=>runTool("search_files",{
    path:root,pattern:"*.txt",...extra},[root],{scopes:["read"]}) as Promise<any>;
  for(let i=0;i<22;i++)await writeFile(join(root,String(100+i)+".txt"),"note\nTeam "+i+"\n");
  const normal=await call({});
  assert.equal(normal.hits.length,22);
  assert.equal(normal.hits[0].excerpt,undefined);
  const first=await call({focus:["Team"]});
  const last=await call({focus:["Team"],offset:20});
  assert.equal(first.total,22);
  assert.equal(first.hits.length,20);
  assert.equal(first.truncated,true);
  assert.deepEqual([...first.hits,...last.hits].map(h=>h.path),normal.hits.map((h:any)=>h.path));
  assert.equal(last.hits[1].excerpt,"Team 21");
  assert.equal(last.truncated,false);
  assert.equal((await call({pattern:"none",focus:["X"]})).total,0);
  for(const focus of [null,"Team",[],[" "],["a\nb"],["x".repeat(65)],Array(9).fill("Team")]){
    await assert.rejects(call({focus}),{code:"BAD_ARGS"});
  }
});

test("focus: approval explains content reads and missing terms differ from clipping", async () => {
  const { describeAction } = await import("../src/permissions.js");
  const { focusText } = await import("../src/context.js");
  assert.match(describeAction("search_files",{path:"/docs",focus:["A"]}),/Dateiinhalte lesen/);
  assert.doesNotMatch(describeAction("search_files",{path:"/docs"}),/Dateiinhalte lesen/);
  assert.deepEqual(focusText("Status offen",["Status","Team"],"",6),
    {snippet:"Status",missing:["Team"],truncated:true});
  assert.equal(focusText("İ".repeat(80)+"\nTeam Grün",["team"]).snippet,"Team Grün");
  assert.equal(focusText("A😀",["A"],"",2).snippet,"A");
});

test("focus: large-text prefilter and warm cache agree with live search", {
  skip: process.platform !== "linux",
}, async t => {
  const root=await mkdtemp(join(tmpdir(),"0ps-focus-large-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for(let i=0;i<20;i++)await writeFile(join(root,i+".txt"),"x".repeat(220000)+"\n"+(i===8?"alpha\nTeam A":"other"));
  const searchMisses=new SearchMissCache();
  const run=()=>runTool("search_file_contents",{path:root,query:"alpha",focus:["Team"]},
    [root],{scopes:["read"],focusOwner:"A",searchMisses}) as Promise<any>;
  const a=await run();
  assert.equal(a.total,1);
  assert.equal(searchMisses.size,19);
  assert.deepEqual(await run(),a);
  await writeFile(join(root,"10.txt"),"alpha\nTeam B");
  assert.equal((await run()).total,2);
});
