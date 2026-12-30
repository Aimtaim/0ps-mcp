// Personal login preference. Only local values define the installation, never
// data from the WebSocket. Even in bypass modes this requires a local decision.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { startupPreference } from "./startup-preference.js";
import type { ServiceSpec } from "./service.js";

type Choice = "enable" | "disable";
type Options = {
  spec: ServiceSpec;
  // The running copy can be newer than the launcher's npx cache.
  sourceEntry?: string;
  active: () => boolean;
  verifyTeam?: () => Promise<boolean>;
  approve: (action: Choice, deadline: number) => Promise<boolean | null>;
};
const failed = (code: string) => ({ok:false as const,code});

// The npx cache and the optional terminal command can both be removed.
// Materialize only compiled modules after consent. Leave existing installs intact.
export async function stageStartupAgent(entry: string, destination: string) {
  const source=dirname(entry), target=dirname(destination);
  const modules = (await readdir(source,{withFileTypes:true}))
    .filter(f=>f.isFile() && /^[a-zA-Z0-9_-]+\.js$/.test(f.name)).map(f=>f.name);
  if (!modules.includes("agent.js") || basename(entry)!=="agent.js") throw Error();
  const existing=await lstat(target).catch(e=>{ if(e.code!=="ENOENT") throw e; return null; });
  if (existing && !existing.isDirectory()) throw Error();
  const tmp=existing ? null : await mkdtemp(join(dirname(target),"startup-stage-"));
  try {
    // code-scope uses TypeScript at runtime. Preserve its parser alongside
    // compiled files even if npm clears the cache before the next login.
    const files=new Map(modules.map(file=>[file,join(source,file)]));
    files.set("package.json","");
    if(modules.includes("code-scope.js")){
      const parser=createRequire(import.meta.url).resolve("typescript");
      const base=dirname(dirname(parser));
      for (const file of ["package.json","LICENSE.txt","ThirdPartyNoticeText.txt","lib/typescript.js"]){
        files.set(join("node_modules","typescript",file),join(base,file));
      }
      if(tmp)await mkdir(join(tmp,"node_modules","typescript","lib"),{recursive:true,mode:0o700});
      else for(const part of ["node_modules","node_modules/typescript","node_modules/typescript/lib"]){
        if(!(await lstat(join(target,part))).isDirectory()) throw Error();
      }
    }
    for (const [file,from] of files) {
      const bytes=from ? await readFile(from) : Buffer.from('{"type":"module"}\n');
      if (tmp) await writeFile(join(tmp,file),bytes,{flag:"wx",mode:0o600});
      else {
        const path=join(target,file);
        if (!(await lstat(path)).isFile() || !bytes.equals(await readFile(path))) throw Error();
      }
    }
    if (tmp) await rename(tmp,target);
  } finally {
    if (tmp) await rm(tmp,{recursive:true,force:true});
  }
}

export function startupHandler(opts:Options, apply= startupPreference) {
  let busy=false;
  return async (action:unknown) => {
    if (!opts.active() || (action!=="status" && action!=="enable" && action!=="disable")) {
      return failed("startup_unsupported");
    }
    if (busy) return failed("BUSY");
    busy=true;
    const deadline=Date.now()+45_000;
    const spec={...opts.spec};
    const source=spec.agentPath;
    const needsCopy=/[\\/]_npx[\\/]|[\\/]cli-app[\\/]agent\.js$/i.test(source);
    if(needsCopy)spec.agentPath=join(dirname(spec.configPath),"startup-app","agent.js");
    let rejection="";
    try {
      if(opts.verifyTeam && !await opts.verifyTeam())return failed("startup_conflict");
      const result=await apply(action,spec,async()=>{
        if(action==="status" || !opts.active() || Date.now()>=deadline) return false;
        const answer=await opts.approve(action,deadline);
        if(answer===null)rejection="startup_interactive";
        if(answer!==true || !opts.active() || Date.now()>=deadline) return false;
        if(opts.verifyTeam && !await opts.verifyTeam())return false;
        if(action==="enable" && needsCopy) {
          try { await stageStartupAgent(opts.sourceEntry ?? source,spec.agentPath); }
          catch { rejection="startup_install_required";return false; }
        }
        return (!opts.verifyTeam || await opts.verifyTeam()) && opts.active() && Date.now()<deadline;
      });
      return rejection ? failed(rejection) : result;
    }catch{return failed("startup_failed");}
    finally{busy=false;}
  };
}

export function startupQuestion(action:Choice,de:boolean) {
  return action==="enable"
    ? de?"0ps auf diesem Gerät bei jeder Anmeldung im Hintergrund starten?":"Start 0ps in the background whenever you sign in on this device?"
    : de?"Automatischen Start von 0ps auf diesem Gerät ausschalten?":"Turn off automatic startup of 0ps on this device?";
}

// A background agent may have a local desktop but no terminal. The strings
// are fixed, with no device, server, user or path values in a command.
export async function desktopStartupConsent(action:Choice, de:boolean, deadline:number):Promise<boolean|null>{
  return desktopConsent(startupQuestion(action,de),deadline);
}

export function ownerUpdateQuestion(de:boolean) {
  return de ? "Künftig signierte 0ps-Updates nach Identitätsprüfung des Eigentümers im Konto automatisch installieren und neu verbinden? Auf diesem Gerät entfällt die weitere Rückfrage."
    : "Automatically install signed 0ps updates and reconnect after owner verification in the account? No further prompt on this device.";
}
export function desktopOwnerUpdateConsent(de:boolean,deadline:number){
  return desktopConsent(ownerUpdateQuestion(de),deadline);
}

export function updateQuestion(version:string,de:boolean){
  if(!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version))throw Error("Invalid update version");
  return de ? "0ps auf diesem Gerät auf Version "+version+" aktualisieren und neu verbinden? Nur bestätigen, wenn du das Update selbst angefordert hast."
    : "Update 0ps on this device to version "+version+" and reconnect? Confirm only if you requested this update.";
}

export async function desktopUpdateConsent(version:string,de:boolean,deadline:number){
  return desktopConsent(updateQuestion(version,de),deadline);
}

// Only fixed labels and checked numbers may enter a desktop dialog. File
// names, diffs and other user-controlled text never appear in process args.
export function recoveryCode(preview: string): string {
  return createHash("sha256").update(preview, "utf8").digest("hex").slice(0,8).toUpperCase();
}
export function recoveryQuestion(args: Record<string, unknown>, de: boolean, preview?: string): string {
  if (args.action === "list" || args.action === "preview")
    return de ? "Lokale Sicherungen verschlüsselt im 0ps-Dashboard anzeigen?" : "Show encrypted local backups in the 0ps dashboard?";
  const ids = args.ids;
  const settings = args.settings as {enabled:boolean; days:number; maxMiB:number};
  if (args.action === "restore" && Array.isArray(ids) && ids.length && ids.length <= 100) {
    if (!preview) throw Error("Preview required");
    const code = recoveryCode(preview);
    return de ? "Auf diesem Gerät " + ids.length + " ausgewählte Änderungen rückgängig machen? Nur bestätigen, wenn im Dashboard der Prüfcode " + code + " steht."
      : "Undo " + ids.length + " selected changes on this device? Confirm only if the dashboard shows code " + code + ".";
  }
  if (args.action !== "configure" || typeof settings?.enabled !== "boolean" ||
      !Number.isInteger(settings.days) || settings.days < 1 || settings.days > 90 ||
      !Number.isInteger(settings.maxMiB) || settings.maxMiB < 1 || settings.maxMiB > 1024) throw Error("Invalid request");
  const limits = settings.days + (de ? " Tage, " : " days, ") + settings.maxMiB + " MiB";
  return de ? "Sicherungen für dieses Gerät " + (settings.enabled ? "aktivieren" : "deaktivieren") +
    " (" + limits + ")? Bei kleineren Grenzen können ältere Sicherungen entfallen."
    : (settings.enabled ? "Enable" : "Disable") + " local backups (" + limits + ")? Lower limits may remove older backups.";
}
export function desktopRecoveryConsent(args:Record<string,unknown>,de:boolean,deadline:number,preview?:string){
  return desktopConsent(recoveryQuestion(args,de,preview),deadline);
}

async function desktopConsent(question:string,deadline:number):Promise<boolean|null>{
  const timeout=deadline-Date.now();
  if(timeout<1000)return false;
  const seconds=Math.floor(timeout/1000);
  const run=promisify(execFile);
  try {
    if(process.platform==="linux"){
      if(!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)return null;
      await run("/usr/bin/zenity",["--question","--title=0ps","--default-cancel","--timeout="+seconds,"--text="+question],{timeout});
      return true;
    }
    if(process.platform==="darwin"){
      const answer=await run("/usr/bin/osascript",["-e",'display dialog "'+question+'" with title "0ps" buttons {"Cancel", "OK"} default button "Cancel" cancel button "Cancel" giving up after '+seconds],{timeout});
      return answer.stdout.includes("button returned:OK") && !answer.stdout.includes("gave up:true");
    }
    if(process.platform==="win32"){
      const prompt="(New-Object -ComObject WScript.Shell).Popup('"+question+"',"+seconds+",'0ps',292)";
      const answer=await run("powershell.exe",["-NoProfile","-NonInteractive","-Command",prompt],{timeout,windowsHide:true});
      return answer.stdout.trim()==="6";
    }
  }catch(err){
    return (err as NodeJS.ErrnoException).code==="ENOENT"?null:false;
  }
  return null;
}
