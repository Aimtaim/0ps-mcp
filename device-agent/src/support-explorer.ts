import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { isSecretPath } from "./guard.js";
import { validTeamFolder } from "./team-io.js";

// Shared area validation + the local raw-HTML folder explorer. The explorer
// only ever lists directory names on this device; files and contents never
// leave the local page, and the gateway still receives only area ids/labels.
export async function validAreaPath(folder:string,known:boolean):Promise<boolean> {
  if (!folder || folder.startsWith("\\\\") || folder.startsWith("//") ||
      folder === resolve(tmpdir()) || dirname(folder) === parse(folder).root ||
      /^(appdata|library)$/i.test(basename(folder)) ||
      (!known && /^(documents|dokumente|downloads|desktop|schreibtisch|pictures|bilder)$/i.test(basename(folder)))) return false;
  if (/^\/(etc|proc|sys|dev|boot|root|usr|run)(\/|$)/.test(folder) ||
      /^[a-z]:\\(windows|program files(?: \(x86\))?|programdata)\\/i.test(folder)) return false;
  return validTeamFolder(folder);
}

export interface ExplorerEntry { name:string; path:string; selectable:boolean }
export interface ExplorerListing {
  path:string; parent:string|null; selectable:boolean;
  entries:ExplorerEntry[]; total:number; offset:number; limit:number;
}
const SYSTEM_NAMES=/^(etc|proc|sys|dev|boot|root|usr|run|windows|program files(?: \(x86\))?|programdata|appdata|library)$/i;
const SECRET_NAMES=/(?:^|[-_.])(?:secrets?|credentials?|passwd|passwords?|tokens?|id_rsa|id_ed25519)(?:[-_.]|$)|\.(?:key|p12|pfx|pem|p8|jks|kdbx)$/i;
function within(root:string,path:string):boolean {
  const rel=relative(root,path);
  return rel===""||(rel!==".."&&!rel.startsWith(".."+sep)&&!isAbsolute(rel));
}
function visibleName(name:string):boolean {
  return !!name&&!name.startsWith(".")&&!SYSTEM_NAMES.test(name)&&
    !SECRET_NAMES.test(name)&&!isSecretPath(name)&&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(name);
}
// Roots the explorer may enter: home plus the already-chosen candidate
// folders (so a project outside home stays reachable). Nothing above a
// root, no hidden/secret/system folders, no symlinks, directories only.
export async function listExplorerFolder(
  requested:string|undefined, candidatePaths:string[],
  query="", offset=0, limit=50,
):Promise<ExplorerListing|null> {
  const home=resolve(homedir());
  const roots=[home,...candidatePaths.map(p=>resolve(p))];
  const path=resolve(requested||home);
  if(!roots.some(root=>within(root,path)))return null;
  if(path!==home&&(path.startsWith(".")||!visibleName(basename(path))||isSecretPath(path)))return null;
  try{
    const info=await lstat(path);
    if(!info.isDirectory()||info.isSymbolicLink()||await realpath(path)!==path)return null;
    const names=await readdir(path);
    const dirs:ExplorerEntry[]=[];
    for(const name of names.sort((a,b)=>a.localeCompare(b))){
      if(!visibleName(name))continue;
      const child=join(path,name);
      try{
        const childInfo=await lstat(child);
        if(!childInfo.isDirectory()||childInfo.isSymbolicLink())continue;
        if(await realpath(child)!==child)continue;
      }catch{continue;}
      if(query&&!name.toLowerCase().includes(query.toLowerCase()))continue;
      dirs.push({name,path:child,selectable:await validAreaPath(child,false)});
    }
    const safeOffset=Math.max(0,Math.min(offset,dirs.length));
    const safeLimit=Math.max(1,Math.min(limit,100));
    const parentPath=dirname(path);
    return {path,parent:path!==home&&roots.some(root=>within(root,parentPath))?parentPath:null,
      selectable:path!==home&&await validAreaPath(path,false),
      entries:dirs.slice(safeOffset,safeOffset+safeLimit),
      total:dirs.length,offset:safeOffset,limit:safeLimit};
  }catch{return null;}
}
