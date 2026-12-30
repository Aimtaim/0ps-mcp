// Web updates accept only a newer stable release of this single npm package.
// Verify the registry's published signing key before unpacking. Never execute
// npm hooks, resolve a caller-supplied URL or use archive paths on disk.
import {createHash, verify} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {compareVersions, NPM_LATEST_URL} from "./check.js";

const packageName="@0ps/mcp";
const keyId="SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U";
// https://registry.npmjs.org/-/npm/v1/keys. Key rotation requires a local upgrade.
const registryKey=Buffer.from("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==","base64");
const stable=/^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/;
export const upgradeable=(installed:string,target:unknown):target is string=>
  typeof target==="string" && stable.test(target) && stable.test(installed) && compareVersions(target,installed)>0;

function archiveURL(version:string){
  return "https://registry.npmjs.org/@0ps/mcp/-/mcp-"+version+".tgz";
}
export function signedIntegrity(meta:any,version:string):string {
  const dist=meta?.dist;
  if(!stable.test(version) || meta?.name!==packageName || meta.version!==version || meta.deprecated ||
      dist?.tarball!==archiveURL(version) || typeof dist.integrity!=="string" ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dist.integrity) || !Array.isArray(dist.signatures)) throw Error("metadata");
  const message=Buffer.from(packageName+"@"+version+":"+dist.integrity);
  const ok=dist.signatures.some((s:any)=>s?.keyid===keyId && typeof s.sig==="string" &&
    verify("sha256",message,{key:registryKey,format:"der",type:"spki"},Buffer.from(s.sig,"base64")));
  if(!ok)throw Error("signature");
  return dist.integrity;
}

async function getBytes(url:string,limit:number,signal:AbortSignal,fetcher:typeof fetch){
  const res=await fetcher(url,{signal,redirect:"error",credentials:"omit",headers:{"cache-control":"no-cache"}});
  if(!res.ok || !res.body || Number(res.headers.get("content-length"))>limit)throw Error("download");
  const reader=res.body.getReader(), chunks:Buffer[]=[];
  let size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit)throw Error("size");
      chunks.push(Buffer.from(value));
    }
  }finally{await reader.cancel().catch(()=>{});}
  return Buffer.concat(chunks);
}

// Strict subset of npm tarballs: regular files, flat JS modules and metadata.
// No links, nested module paths, executable permissions or dependency scripts.
export function releaseFiles(bytes:Buffer, integrity:string, version:string) {
  if("sha512-"+createHash("sha512").update(bytes).digest("base64")!==integrity)throw Error("integrity");
  const tar=gunzipSync(bytes,{maxOutputLength:8*1024*1024});
  const files=new Map<string,Buffer>(), seen=new Set<string>();
  let manifest:any=null, pos=0;
  if(tar.length%512)throw Error("truncated");
  while(pos+512<=tar.length){
    const header=tar.subarray(pos,pos+512);
    if(header.every(b=>b===0))break;
    const sizeText=header.toString("latin1",124,136).replace(/\0.*$/s,"").trim();
    if(!/^[0-7]+$/.test(sizeText) || ![0,48].includes(header[156]) ||
        header.subarray(345,500).some(b=>b!==0))throw Error("archive");
    const size=parseInt(sizeText,8);
    pos+=512;
    if(size>tar.length-pos || seen.size>=256)throw Error("size");
    const name=header.toString("latin1",0,100).replace(/\0.*$/s,"");
    if(seen.has(name.toLowerCase()))throw Error("duplicate");
    seen.add(name.toLowerCase());
    const body=tar.subarray(pos,pos+size);
    pos+=Math.ceil(size/512)*512;
    const mod=/^package\/dist\/([a-zA-Z0-9_-]+\.js)$/.exec(name);
    if(mod && !/^(?:com\d|lpt\d|nul|con|prn|aux)\./i.test(mod[1]))files.set(mod[1],body);
    else if(name==="package/package.json")manifest=JSON.parse(body.toString("utf8"));
    else if(name!=="package/LICENSE" && name!=="package/README.md")throw Error("unexpected file");
  }
  if(pos+1024>tar.length || tar.subarray(pos).some(b=>b!==0) ||
     manifest?.name!==packageName || manifest.version!==version || manifest.type!=="module" ||
     manifest.bin?.["0ps"]!=="dist/agent.js" || Object.keys(manifest.dependencies??{}).some(k=>k!=="typescript") ||
     !files.has("agent.js") || !files.has("permissions.js") || !files.has("code-scope.js"))throw Error("package");
  return files;
}

export async function downloadRelease(version:string, signal:AbortSignal, fetcher:typeof fetch=fetch) {
  const meta=JSON.parse((await getBytes(NPM_LATEST_URL,512*1024,signal,fetcher)).toString("utf8"));
  const integrity=signedIntegrity(meta,version);
  const data=await getBytes(archiveURL(version),3*1024*1024,signal,fetcher);
  return releaseFiles(data,integrity,version);
}

export async function writeModules(folder:string, files:Map<string,Buffer>){
  await mkdir(folder,{mode:0o700});
  for(const [name,data] of files) {
    if(!/^[a-zA-Z0-9_-]+\.js$/.test(name))throw Error("module");
    await writeFile(join(folder,name),data,{flag:"wx",mode:0o600});
  }
}
