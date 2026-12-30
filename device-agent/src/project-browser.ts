import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createPanel, type ProjectOptions } from "./project-panel.js";
import { projectPage } from "./project-view.js";

const key=()=>randomBytes(32).toString("base64url");
const errors=["PAIR_CONFLICT","REVOKED_LINKED","REVOKED","IN_ACCOUNT","LOGIN","OFFLINE","TEAM","DUPLICATE","PROJECT_CONFLICT","PRIVATE_FOLDER","NAME","LIMIT","STORE","CHANGED","FORBIDDEN","BUSY","CONFIRM_TIMEOUT","CANCELLED","NO_PICKER","CLOSED","INVALID"];
type Panel=Awaited<ReturnType<typeof createPanel>>;

// Real sessions can only be claimed once through the launcher's private handoff.
// Standalone demo tabs have separate panels. The linked test accounts share
// one simulated device for this server's lifetime, with a session per tab.
export async function serveProjects(options:ProjectOptions,open:(url:string)=>Promise<void>){
  let ticket=key(),host="",closed=false,launch="",opening=false;
  const validUntil=Date.now()+90_000;
  const preview=options.demo?options.preview:undefined;
  let shared:Panel|undefined;
  const sessions=new Map<string,{panel:Panel;until:number}>();
  const clean=()=>{
    if(launch)void rm(launch,{recursive:true,force:true}).catch(()=>{});
    launch="";ticket="";
  };
  const expiry=()=>Date.now()+(options.demo?90:30)*60000;
  const server=createServer({maxHeaderSize:8192,headersTimeout:5000,requestTimeout:10000},async(req,res)=>{
    res.setHeader("cache-control","no-store");
    res.setHeader("referrer-policy","no-referrer");
    res.setHeader("x-content-type-options","nosniff");
    res.setHeader("cross-origin-resource-policy","same-origin");
    res.setHeader("cross-origin-opener-policy","same-origin");
    res.setHeader("x-frame-options","DENY");
    const nonce=key();
    res.setHeader("content-security-policy","default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; img-src data:; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'");
    const reply=(status:number,data:any={},html=false)=>{
      res.writeHead(status,{"content-type":(html?"text/html":"application/json")+"; charset=utf-8"});
      res.end(html?data:JSON.stringify(data));
    };
    const h=req.headers,len=Number(h["content-length"]||0);
    if(!host||closed||req.socket.remoteAddress!=="127.0.0.1"||h.host!==host||h["transfer-encoding"]||
      !Number.isSafeInteger(len)||len<0||len>8192)return reply(403);
    if(req.method==="GET"&&req.url==="/"&&!len)return reply(200,projectPage(nonce,options.demo,preview?.origin),true);
    if(req.method!=="POST"||h.origin!=="http://"+host||
       (h["sec-fetch-site"]&&h["sec-fetch-site"]!=="same-origin")||
       h["content-type"]!=="application/json"||typeof h["x-0ps-project"]!=="string")return reply(403);
    const auth=h["x-0ps-project"];
    try{
      if(req.url==="/open"){
        if(len||opening||sessions.size>=12||
          (options.demo?auth!=="demo":(!ticket||ticket!==auth||Date.now()>=validUntil)))return reply(403);
        opening=true;clean();
        try{
          const panel=shared??await createPanel(options);
          if(closed){panel.close();return reply(403)}
          if(preview)shared=panel;
          const access=key();
          sessions.set(access,{panel,until:expiry()});
          return reply(200,{access});
        }finally{opening=false}
      }
      const session=sessions.get(auth);
      if(!session||session.until<=Date.now())return reply(403);
      if(req.url==="/close"&&!options.demo&&!len){
        sessions.delete(auth);
        session.panel.close();
        return reply(200);
      }
      if(req.url!=="/action")return reply(403);
      const chunks:Buffer[]=[];
      for await(const chunk of req)chunks.push(chunk);
      const data=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if(session.until<=Date.now()||closed)return reply(403);
      if(data.action!=="state"&&data.action!=="confirmation")session.until=expiry();
      const result=await session.panel.request(data);
      // A connected tab may be open longer than the setup timeout. Its local
      // heartbeat never extends the separate project or member deadlines.
      if(!options.demo&&data.action==="state"&&"current" in result&&result.current)session.until=expiry();
      return reply(200,result);
    }catch(e){
      const error=errors.includes(e.message)?e.message:"FAILED";
      return reply(400,{error});
    }
  });
  function close(){
    if(closed)return;
    closed=true;clean();clearInterval(timer);
    if(shared)shared.close();
    else for(const {panel} of sessions.values())panel.close();
    sessions.clear();server.close();server.closeAllConnections();
  }
  const timer=setInterval(()=>{
    for(const [id,s] of sessions)if(s.until<Date.now()){if(s.panel!==shared)s.panel.close();sessions.delete(id)}
    if(!options.demo&&!sessions.size&&!opening&&(!ticket||Date.now()>validUntil))close();
  },5000);
  timer.unref();
  try{
    await new Promise<void>((resolve,reject)=>{
      server.once("error",reject);server.listen(0,"127.0.0.1",()=>{server.off("error",reject);resolve()});
    });
    server.on("error",close);
    const addr=server.address();
    if(!addr||typeof addr==="string")throw Error("OFFLINE");
    host="127.0.0.1:"+addr.port;
    const url="http://"+host+"/";
    if(options.demo)await open(url);
    else{
      launch=await mkdtemp(join(process.platform==="linux"?homedir():tmpdir(),".0ps-projects-"));
      const file=join(launch,"open.html");
      await writeFile(file,'<!doctype html><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url='+url+'#'+ticket+'"><title>0ps</title>',{flag:"wx",mode:0o600});
      await open(pathToFileURL(file).href);
    }
    return {close,url};
  }catch(error){close();throw error}
}
