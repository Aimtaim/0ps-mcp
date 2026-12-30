// Autostart and the optional terminal command use independent launch paths.
// Inspect the files as data only. Never import an existing installation to identify it.
import fs from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { DEFAULT_GATEWAY } from "./cli.js";
import { stageStartupAgent } from "./startup-handler.js";
import { upgradeable } from "./update-release.js";

const targets = ["app", "startup-app", "cli-app"] as const;
export function isManagedEntry(configPath: string, entry: string) {
  const parent = dirname(resolve(configPath)), file = resolve(entry);
  return targets.some(name => join(parent,name,"agent.js") === file);
}
const parserFiles = [
  "node_modules/typescript/package.json", "node_modules/typescript/LICENSE.txt",
  "node_modules/typescript/ThirdPartyNoticeText.txt", "node_modules/typescript/lib/typescript.js",
];
const parserDirs = ["node_modules", "node_modules/typescript", "node_modules/typescript/lib"];
const pilot = "0.4.20-startup.1";

function owned(stat: fs.Stats) {
  return !process.getuid || stat.uid === process.getuid();
}

// Reject links and junctions, including an alias above the configuration directory.
export function updateDirectory(path: string) {
  const stat = fs.lstatSync(path);
  if (!stat.isDirectory() || !owned(stat) || relative(resolve(path), fs.realpathSync.native(path)) !== "")
    throw Error("unsafe update directory");
  return stat.dev + ":" + stat.ino;
}

export function readOwned(path: string, limit: number) {
  const stat = fs.lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || !owned(stat) || stat.size > limit) throw Error("installation");
  const fd = fs.openSync(path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== stat.dev || opened.ino !== stat.ino) throw Error("installation changed");
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}

function readMarker(path: string) {
  return readOwned(path,1024 * 1024).toString("utf8");
}

function moduleNames(source: string) {
  return new Set(fs.readdirSync(source,{withFileTypes:true})
    .filter(file => file.isFile() && /^[a-zA-Z0-9_-]+\.js$/.test(file.name)).map(file => file.name));
}

function versionAt(dir: string) {
  const versions = [...readMarker(join(dir, "permissions.js")).matchAll(/^export const AGENT_VERSION = "([^"\r\n]+)";\r?$/gm)];
  return versions.length === 1 ? versions[0][1] : undefined;
}

// A legacy CLI install copied dist/ verbatim into app without a package.json.
// Newer installations also have a minimal module marker and a private TS parser.
// Unknown files, extra dependencies and links must never be moved or removed.
function inspect(dir: string, modules: Set<string>, legacy: boolean) {
  const root = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!root?.isDirectory() || !owned(root)) return;
  const stamp = [updateDirectory(dir)];
  const files = new Set<string>();
  function visit(part: string): boolean {
    for (const name of fs.readdirSync(join(dir,part)).sort()) {
      const key = part ? part + "/" + name : name;
      const stat = fs.lstatSync(join(dir,key));
      if (!owned(stat)) return false;
      stamp.push([key, stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join(":"));
      if (stat.isDirectory()) {
        if (!parserDirs.includes(key) || !visit(key)) return false;
      } else {
        if (!stat.isFile() || stat.nlink !== 1 ||
            !(modules.has(key) || key === "package.json" || parserFiles.includes(key))) return false;
        files.add(key);
      }
    }
    return true;
  }
  if (!visit("") || !["agent.js","permissions.js","cli.js"].every(file => files.has(file))) return;
  if (files.has("package.json")) {
    if (readMarker(join(dir,"package.json")).trim() !== '{"type":"module"}') return;
  } else if (!legacy) return;
  if (fs.existsSync(join(dir,"node_modules")) && !parserFiles.every(file => files.has(file))) return;
  const agent = readMarker(join(dir,"agent.js"));
  if (!agent.startsWith("#!/usr/bin/env node") || !agent.includes("LocalBridge Device Agent:") ||
      !agent.includes('from "./permissions.js"') || !agent.includes('from "./cli.js"') ||
      !readMarker(join(dir,"cli.js")).includes('export const DEFAULT_GATEWAY = "' + DEFAULT_GATEWAY + '";')) return;
  const version = versionAt(dir);
  if (!version || (version !== pilot && !upgradeable("0.0.0",version))) return;
  return { version, stamp: stamp.join("|") };
}

// Adoption and removal require an independent, same-version reference (normally npx).
// A command running inside cli-app cannot vouch for its own files.
function verifiedCliApp(configPath: string, sourceEntry: string, version: string) {
  const parent = dirname(resolve(configPath)), live = join(parent,"cli-app"), source = dirname(resolve(sourceEntry));
  const parentId = updateDirectory(parent);
  if (basename(sourceEntry) !== "agent.js" || updateDirectory(source) === updateDirectory(live) ||
      !upgradeable("0.0.0",version) || versionAt(source) !== version) return;
  const modules = moduleNames(source), installed = inspect(live,modules,false);
  if (installed?.version !== version || !modules.has("code-scope.js")) return;
  const matches = (name: string, bytes: Buffer) => readOwned(join(live,name),bytes.length).equals(bytes);
  if (!matches("package.json",Buffer.from('{"type":"module"}\n'))) return;
  for (const name of modules) {
    if (!matches(name,readOwned(join(source,name),8 * 1024 * 1024))) return;
  }
  const parser = dirname(dirname(createRequire(resolve(sourceEntry)).resolve("typescript")));
  if (!relative(parser,join(live,"node_modules","typescript"))) return;
  for (const name of parserFiles) {
    if (!matches(name,fs.readFileSync(join(parser,name.slice("node_modules/typescript/".length))))) return;
  }
  if (updateDirectory(parent) !== parentId || inspect(live,modules,false)?.stamp !== installed.stamp) return;
  return {parent,live,modules,installed};
}

export function matchesCliApp(configPath: string, sourceEntry: string, version: string): boolean {
  try { return !!verifiedCliApp(configPath,sourceEntry,version); }
  catch { return false; }
}

export function removeCliApp(configPath: string, sourceEntry: string, version: string): boolean {
  try {
    if (!fs.lstatSync(join(dirname(resolve(configPath)),"cli-app"),{throwIfNoEntry:false})) return true;
    const checked = verifiedCliApp(configPath,sourceEntry,version);
    if (!checked) return false;
    const {parent,live,modules,installed} = checked;
    // Isolate the verified tree from new launches. Delete only expected names.
    const work = fs.mkdtempSync(join(parent,".0ps-remove-")), moved = join(work,"cli-app");
    try {
      fs.renameSync(live,moved);
      if (inspect(moved,modules,false)?.stamp !== installed.stamp) throw Error("installation changed");
      for (const name of [...modules,"package.json",...parserFiles]) fs.unlinkSync(join(moved,name));
      for (const dir of [...parserDirs].reverse()) fs.rmdirSync(join(moved,dir));
      fs.rmdirSync(moved);
    } catch {
      if (!fs.lstatSync(live,{throwIfNoEntry:false}) && fs.lstatSync(moved,{throwIfNoEntry:false}))
        fs.renameSync(moved,live);
      return false;
    } finally { fs.rmdirSync(work); }
    return true;
  } catch { return false; }
}

type Replacement = { name: string; live: string; staged: string; liveStamp: string; stagedStamp: string };

// stagingDir belongs to the caller and must be a private sibling of the targets.
// A missing sibling is never created. A CLI-only refresh requires its exact entry
// and must never stage service changes, even before pairing.
export async function prepareManagedUpdates(configPath: string, sourceEntry: string, version: string,
  stagingDir: string, requiredEntry?: string, only?: "cli-app") {
  const parent = dirname(resolve(configPath)), work = resolve(stagingDir), source = dirname(resolve(sourceEntry));
  const required = requiredEntry && resolve(requiredEntry);
  if (only !== undefined && (only !== "cli-app" || required !== join(parent,only,"agent.js")))
    throw Error("installation");
  if (required && !isManagedEntry(configPath, required)) throw Error("installation");
  if (dirname(work) !== parent || targets.some(name => join(parent,name) === work) ||
      basename(sourceEntry) !== "agent.js" || !upgradeable("0.0.0",version)) throw Error("installation");
  const parentId = updateDirectory(parent), workId = updateDirectory(work);
  const config = fs.lstatSync(resolve(configPath),{throwIfNoEntry:false});
  if (config && (!config.isFile() || !owned(config) || config.nlink !== 1)) throw Error("unsafe config path");
  updateDirectory(source);
  const modules = moduleNames(source);
  if (versionAt(source) !== version) throw Error("version");
  const plan: Replacement[] = [];
  for (const name of targets) {
    if (only && name !== only) continue;
    const live = join(parent,name), staged = join(work,"next-" + name);
    const installed = inspect(live,modules,name === "app");
    if (!installed) {
      if (join(live,"agent.js") === required) throw Error("unrecognized installation");
      continue;
    }
    const old = installed.version;
    if (old === version) continue;
    const newer = old === pilot ? version === "0.4.20" || upgradeable("0.4.20",version) : upgradeable(old,version);
    if (!newer) {
      if (join(live,"agent.js") === required) throw Error("downgrade");
      continue;
    }
    if (fs.lstatSync(staged,{throwIfNoEntry:false})) throw Error("staging collision");
    await stageStartupAgent(sourceEntry,join(staged,"agent.js"));
    const fresh = inspect(staged,modules,false);
    if (fresh?.version !== version) throw Error("invalid installation");
    plan.push({ name, live, staged, liveStamp: installed.stamp, stagedStamp: fresh.stamp });
  }
  return {
    entries: plan.map(item => join(item.live,"agent.js")),
    activate() {
      if (!plan.length) return;
      const verify = (item: Replacement) => {
        if (updateDirectory(parent) !== parentId || updateDirectory(work) !== workId ||
            inspect(item.live,modules,item.name === "app")?.stamp !== item.liveStamp ||
            inspect(item.staged,modules,false)?.stamp !== item.stagedStamp) throw Error("installation changed");
      };
      plan.forEach(verify);
      // Keep originals outside the caller's cleanup directory until every rename succeeds.
      const previous = fs.mkdtempSync(join(parent,".0ps-previous-"));
      const undo: [string,string][] = [];
      const move = (from: string,to: string) => {
        fs.renameSync(from,to);
        undo.push([to,from]);
      };
      try {
        for (const item of plan) {
          verify(item);
          move(item.live,join(previous,item.name));
          move(item.staged,item.live);
        }
      } catch (err) {
        let failed = false;
        for (const [from,to] of undo.reverse()) {
          try { fs.renameSync(from,to); } catch { failed = true; }
        }
        if (failed) throw Error("rollback incomplete, previous installation retained");
        fs.rmdirSync(previous);
        throw err;
      }
      // A locked old file must not turn a completed swap into a failed handoff.
      try { fs.rmSync(previous,{recursive:true,force:true}); } catch { /* previous copy preserved */ }
    },
  };
}
