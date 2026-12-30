import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, {type TestContext} from "node:test";
import { applyBind, bindTargets, mergeToml, validateBindUrl, BindError, type BindTarget } from "../src/bind.js";
import { parseArgs } from "../src/cli.js";

const URL = "https://gateway.0ps.ch/mcp";
const now = new Date("2026-12-21T22:00:00Z");
async function target(t: TestContext, id: BindTarget["id"] = "cursor") {
  const dir = await mkdtemp(join(tmpdir(), "0ps-bind-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const config = bindTargets(process.platform, dir, {}, () => false).find(c => c.id === id)!;
  return {dir, config, path:config.configPath};
}

test("only local clients with a supported file are written; Codex and ChatGPT share one file", () => {
  const list = bindTargets("darwin", "/home/u", {CODEX_HOME:"/home/agent"}, p => p.includes("ChatGPT"));
  assert.deepEqual(list.map(c => c.id), ["chatgpt","codex","cursor"]);
  assert.equal(list[0].configPath, join("/home/agent","config.toml"));
  assert.equal(list[1].configPath, list[0].configPath);
  assert.equal(list[2].configPath, join("/home/u",".cursor","mcp.json"));
  assert.deepEqual(list.map(c => c.detected), [true,false,false]);
});

test("only secure endpoints and literal loopback development URLs", () => {
  for (const url of [URL, "https://example.org/foo/mcp", "http://localhost:8080/mcp",
    "http://127.0.0.1/mcp","http://[::1]/mcp"]) validateBindUrl(url);
  for (const url of ["http://example.org/mcp", "http://127.1/mcp", "https://u:p@example.org/mcp",
    URL+"?q=1", URL+"#fragment", URL+'\nfoo/mcp', 'https://example.org/a"/mcp', "not a url"])
    assert.throws(() => validateBindUrl(url), BindError);
});

test("Cursor: create privately, preserve original content, back up once and repeat", async t => {
  const {config, path} = await target(t);
  const first = await applyBind(config, URL, now);
  assert.ok(first.created && !first.backupPath);
  const original = '{"note":{"mcpServers":{}},"large":12345678901234567890,"mcpServers":{"b":{"url":"x"}}}';
  await writeFile(path, original);
  const result = await applyBind(config, URL, now);
  const content = await readFile(path,"utf8");
  const parsed = JSON.parse(content);
  assert.deepEqual(parsed.mcpServers, {"0ps":{url:URL}, b:{url:"x"}});
  assert.deepEqual(parsed.note, {mcpServers:{}});
  assert.ok(content.includes("12345678901234567890"));
  assert.equal(await readFile(result.backupPath!, "utf8"), original);
  assert.equal((await applyBind(config,URL,now)).status,"already");
  if (process.platform !== "win32") {
    for (const file of [path,result.backupPath!]) assert.equal((await stat(file)).mode & 0o777,0o600);
  }
});

test("refuse invalid JSON, custom servers and conflicting backup paths", async t => {
  const {config,path} = await target(t);
  await applyBind(config,URL);
  for (const body of ["{bad", '[]', '{"mcpServers":[]}', '{"mcpServers":{"0ps":{"command":"local"}}}',
    '{"mcpServers":{},"mcpServers":{}}']) {
    await writeFile(path,body);
    await assert.rejects(applyBind(config,URL),BindError);
    assert.equal(await readFile(path,"utf8"),body);
  }
  await writeFile(path,"{}");
  const result = await applyBind(config,URL,now);
  await writeFile(path,'{"a":1}');
  await assert.rejects(applyBind(config,URL,now),{code:"EEXIST"});
  assert.equal(await readFile(path,"utf8"),'{"a":1}');
  assert.equal(await readFile(result.backupPath!,"utf8"),"{}");
});

test("TOML keeps comments, disabled settings and subtables, refuses to replace conflicts", () => {
  const old = 'model = "x"\r\n[mcp_servers.other]\r\nurl = "https://example.com/mcp"\r\n';
  const added = mergeToml(old, URL);
  assert.equal(added.content, old + '\r\n[mcp_servers.0ps]\r\nurl = "' + URL + '"\r\n');
  assert.ok(mergeToml(added.content,URL).already);
  const custom = '[mcp_servers."0ps"] # main\nurl = "'+URL+'" # keep\nenabled = false\n[mcp_servers.0ps.http_headers]\nX = "1"';
  assert.deepEqual(mergeToml(custom,URL),{already:true,content:custom});
  for (const content of ['[mcp_servers.0ps]\ncommand = "run"', '[mcp_servers."0ps"]\nurl = "other"',
    "mcp_servers = {}", '[mcp_servers]\n0ps = {}', "[mcp_servers.0ps.headers]\nX = 1",
    "[mcp_servers.0ps", "[mcp_servers.0ps]\nurl =\n"]) {
    assert.throws(()=>mergeToml(content,URL),BindError);
  }
});

test("Codex and ChatGPT use the same idempotent file", async t => {
  const {dir,config,path} = await target(t,"codex");
  await applyBind(config, URL);
  await writeFile(path,'model = "x"\n');
  const result = await applyBind(config,URL);
  const chat = bindTargets(process.platform,dir,{},()=>true).find(c => c.id==="chatgpt")!;
  assert.equal((await applyBind(chat,URL)).status,"already");
  assert.equal(await readFile(result.backupPath!,"utf8"),'model = "x"\n');
  assert.equal((await readdir(join(dir,".codex"))).length,2);
});

test("refuses symbolic links and manual-only clients", {skip:process.platform==="win32"}, async t => {
  const {config,path,dir} = await target(t);
  await assert.rejects(applyBind({...config,id:"claude"},URL),BindError);
  const other = join(dir,"other.json");
  await writeFile(other,"{}");
  await symlink(dir,join(dir,".cursor"));
  await assert.rejects(applyBind(config,URL),BindError);
  await rm(join(dir,".cursor"));
  await symlink(other,join(dir,"mcp.json"));
  await assert.rejects(applyBind({...config,configPath:join(dir,"mcp.json")},URL),BindError);
  assert.equal(await readFile(other,"utf8"),"{}");
});

test("parseArgs bind: app argument and unknown app", () => {
  assert.equal(parseArgs(["bind"]).command, "bind");
  assert.equal(parseArgs(["bind", "cursor"]).bindArg, "cursor");
  assert.equal(parseArgs(["bind", "all", "--yes"]).bindArg, "all");
  assert.equal(parseArgs(["bind", "--yes"]).yes, true);
  assert.throws(() => parseArgs(["bind", "nope"], "en"), /Unknown app/);
});
