// The launcher belongs to the user. No global npm install, service or shell profile.
import fs from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { commandOnPath, planShim, shimContent } from "./cli.js";
import { matchesCliApp, prepareManagedUpdates, removeCliApp, updateDirectory } from "./managed-updates.js";
import { stageStartupAgent } from "./startup-handler.js";
import { downloadRelease, writeModules } from "./update-release.js";

export type Location = { home: string; config: string; pathEnv?: string };
const win = process.platform === "win32";

function directory(path: string) {
  const stamp = updateDirectory(path);
  if (!win && (fs.lstatSync(path).mode & 0o022)) throw Error("shared directory");
  return stamp;
}

export function personalDirectory(dir: string) {
  if (!isAbsolute(dir) || dirname(dir) === dir) throw Error("invalid directory");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return directory(dir);
}

function contents(path: string) {
  const f = fs.lstatSync(path, {throwIfNoEntry:false});
  if (!f) return null;
  if (!f.isFile() || f.nlink !== 1 || f.size > 16384 ||
      (!win && (f.uid !== process.getuid() || (f.mode & 0o022)))) return "";
  const fd = fs.openSync(path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const actual = fs.fstatSync(fd);
    if (f.dev !== actual.dev || f.ino !== actual.ino || !actual.isFile()) throw Error("launcher changed");
    return fs.readFileSync(fd, "utf8");
  } finally { fs.closeSync(fd); }
}

export function commandPlan(loc: Location) {
  const entry = join(dirname(loc.config), "cli-app", "agent.js");
  if (!isAbsolute(loc.home) || !isAbsolute(entry) || (win && !process.env.APPDATA)) throw Error("invalid home");
  const args = {platform:process.platform, ...loc, entry};
  const target = planShim({...args, existing:null});
  const plan = planShim({...args, existing:contents(target.path)});
  const collision = commandOnPath("0ps", loc.pathEnv, file => {
    if (!relative(resolve(file), plan.path)) return false;
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  }, win);
  return {...plan, entry, collision};
}
type Plan = ReturnType<typeof commandPlan>;

export function hasLocalCommand(loc: Location) {
  try {
    const plan = commandPlan(loc);
    if (plan.collision || plan.pathHint || !["ours","legacy"].includes(plan.action)) return false;
    fs.accessSync(plan.path, fs.constants.X_OK);
    return plan.action === "legacy" || fs.lstatSync(plan.entry).isFile();
  } catch { return false; }
}

function checkPlan(loc: Location, original: Plan) {
  const current = commandPlan(loc);
  if (current.path !== original.path || current.action !== original.action || current.collision ||
      current.action === "foreign") throw Error("launcher changed");
}

// Only an explicit setup from a newer CLI can refresh an existing copy.
// Use the same signed release and swap checks as managed service updates.
async function refresh(loc: Location, plan: Plan, version: string, running: () => boolean) {
  if (running()) throw Error("active");
  const root = dirname(loc.config), stamp = directory(root);
  const files = await downloadRelease(version, AbortSignal.timeout(28000));
  if (directory(root) !== stamp) throw Error("directory changed");
  const tmp = fs.mkdtempSync(join(root, ".0ps-cli-"));
  const id = directory(tmp);
  try {
    const dist = join(tmp,"dist");
    await writeModules(dist,files);
    const update = await prepareManagedUpdates(loc.config, join(dist,"agent.js"), version, tmp, plan.entry, "cli-app");
    if (!update.entries.length || running()) throw Error("cannot refresh");
    checkPlan(loc,plan);
    update.activate();
  } finally {
    if (directory(root) === stamp && directory(tmp) === id) fs.rmSync(tmp,{recursive:true, force:true});
  }
}

export async function installCommand(loc: Location, plan: Plan, source: string, version: string,
  allowRefresh: boolean, running: () => boolean) {
  checkPlan(loc, plan);
  const root = dirname(loc.config);
  const parent = personalDirectory(root);
  const bin = personalDirectory(plan.dir);
  const app = dirname(plan.entry);
  if (fs.lstatSync(app,{throwIfNoEntry:false})) {
    directory(app);
    // A different installation must never be adopted by a launcher.
    if (!matchesCliApp(loc.config,source,version)) {
      if (!allowRefresh || plan.action !== "ours") throw Error("unknown installation");
      await refresh(loc, plan, version, running);
    }
  } else {
    await stageStartupAgent(source, plan.entry);
  }
  if (directory(root) !== parent || directory(plan.dir) !== bin) throw Error("directory changed");
  checkPlan(loc,plan);
  if (plan.action === "ours") return;
  // Link a fully written file exclusively, so a competing setup cannot be overwritten.
  const tmp = fs.mkdtempSync(join(plan.dir,".0ps-"));
  try {
    const file = join(tmp,"launcher");
    fs.writeFileSync(file, plan.content, {flag:"wx",mode:0o700});
    if (plan.action === "legacy") {
      checkPlan(loc,plan);
      fs.unlinkSync(plan.path);
    }
    try { fs.linkSync(file,plan.path); }
    catch (error) {
      if (plan.action === "legacy") fs.writeFileSync(plan.path,shimContent(win),{flag:"wx",mode:0o700});
      throw error;
    }
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}

export function removeCommand(loc: Location, original: Plan, source: string, version: string, legacyOnly = false) {
  const plan = commandPlan(loc);
  if (plan.action !== original.action || plan.action === "foreign") throw Error("launcher changed");
  if (plan.action === "ours" || plan.action === "legacy") {
    directory(plan.dir);
    fs.unlinkSync(plan.path);
  }
  if (legacyOnly) return true;
  if (!fs.lstatSync(dirname(plan.entry), {throwIfNoEntry:false})) return true;
  directory(dirname(loc.config));
  return removeCliApp(loc.config, source, version);
}
