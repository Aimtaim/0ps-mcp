import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPanel } from "../src/project-panel.js";
import { projectChannel } from "../src/project-channel.js";
import { digest, directoryIdentity, setupReceipt, type RecordEntry } from "../src/project-records.js";
import { acceptKey, attachWs } from "../src/ws.js";

async function fixture(t:TestContext,team:boolean,wrongWelcome=false,privateWrite=false) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),"ops-transport-")));
  const root=join(dir,"folder");
  await mkdir(root);
  await writeFile(join(root,"sample.txt"),"sample text");
  const session={method:"otp" as const,token:randomUUID(),email:"owner@example.invalid",expiresAt:Date.now()+120000};
  const token=randomUUID(),teamId=randomUUID(),memberId=randomUUID();
  const item:RecordEntry={id:randomUUID(),name:"Sample",root,identity:await directoryIdentity(root),created:Date.now()};
  if(team) {
    item.teamId=teamId;
    item.limits={minutes:15,people:[{id:memberId,role:"developer"}]};
  }else if(privateWrite){
    item.privateRole="developer";
    item.privateMinutes=30;
  }
  const events=new EventEmitter(),controller=new AbortController();
  const requests:{url:string;method:string;auth:string;body:Record<string,unknown>}[]=[];
  const projections:{id:string;receipt:string;enabled:boolean;name:string}[]=[];
  const checks:{proof:string;auth:string;confirmed:number}[]=[];
  let response:"allow"|"denied"|"missing"|"wrong"|"legacy"="allow";
  let ended=0,confirmed=0;
  const server=createServer(async(req,res)=>{
    if(req.url==="/auth/projects"&&req.method==="GET"){
      const proof=req.headers["x-0ps-project-write"];
      if(typeof proof==="string"){
        checks.push({proof,auth:req.headers.authorization!,confirmed});
        if(response!=="legacy"){
          const id=proof.split(":").at(-1)!;
          res.writeHead(response==="denied"?403:204,
            response==="missing"?{}:{"x-0ps-project-write":response==="wrong"?randomUUID():id});
          return res.end();
        }
      }
      res.writeHead(200,{"content-type":"application/json"});
      return res.end(JSON.stringify({email:session.email,teams:[{id:teamId,name:"Team",
        members:[{id:memberId,name:"L",role:"developer"}],projects:projections}]}));
    }
    let data="";
    for await(const chunk of req)data+=chunk;
    const body=JSON.parse(data);
    requests.push({url:req.url!,method:req.method!,auth:req.headers.authorization!,body});
    res.writeHead(200,{"content-type":"application/json","connection":"close"});
    res.end(JSON.stringify({...body,deviceToken:token,ownerId:session.email}));
  });
  let peer:ReturnType<typeof attachWs>,hello:Record<string,unknown>,upgrade:string;
  const mode=team||privateWrite?"ask":"read-only";
  server.on("upgrade",(req,socket)=>{
    upgrade=req.url!;
    const key=acceptKey(req.headers["sec-websocket-key"]!);
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"+
      "Sec-WebSocket-Accept: "+key+"\r\n\r\n");
    peer=attachWs(socket as Socket,text=>{
      const msg=JSON.parse(text);
      if(msg.type==="hello"){
        hello=msg;
        peer.send({type:"welcome",deviceId:wrongWelcome?randomUUID():msg.deviceId,permissionMode:mode});
      } else if(msg.type==="result")events.emit("result",msg);
    },()=>{});
  });
  t.after(async()=>{
    controller.abort();
    peer?.close();
    server.close();
    server.closeAllConnections();
    await rm(dir,{recursive:true,force:true});
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();
  assert.ok(address && typeof address==="object");
  const gateway="http://127.0.0.1:"+address.port;
  const logs:string[]=[];
  const parentDeviceId=randomUUID();
  const start=(expiresAt?:number)=>projectChannel(dir,item,gateway,session,async()=>{confirmed++;return true;},
    (_action,_target,status)=>logs.push(status),()=>{ended++;events.emit("ended")},controller.signal,expiresAt,parentDeviceId);
  async function call(tool:string,args:Record<string,unknown>){
    const requestId=randomUUID();
    const next=once(events,"result",{signal:AbortSignal.timeout(4000)});
    peer.send({type:"tool",requestId,tool,args});
    const [reply]=await next;
    assert.equal(reply.requestId,requestId);
    return reply;
  }
  function checkHandshake(){
    assert.equal(requests.length,1);
    assert.equal(requests[0].url,"/auth/device/pair");
    assert.equal(requests[0].method,"POST");
    assert.equal(requests[0].auth,"Bearer "+session.token);
    const {body}=requests[0];
    assert.equal(body.deviceId,item.id);
    for(const value of [hello,body]){
      assert.equal(value.parentDeviceId,parentDeviceId);
      assert.equal(value.folderKind,team?"team":"private");
      assert.equal(value.folderTeamId,team?teamId:undefined);
      assert.ok(!("parentToken" in value));
    }
    assert.deepEqual(body.allowedDirs,[root]);
    assert.equal(body.permissionMode,mode);
    assert.deepEqual(body.scopes,team||privateWrite?["read","write"]:["read"]);
    assert.equal(upgrade,"/agent?deviceId="+item.id);
    assert.equal(hello.deviceId,item.id);
    assert.equal(hello.permissionMode,mode);
    assert.equal(hello.token,token);
    assert.equal(hello.teamRootHash,team?digest(root):undefined);
    assert.equal(hello.privateProjectRootHash,team?undefined:digest(root));
    assert.equal(hello.localProjectReceipt,team?setupReceipt(item):undefined);
    assert.equal(JSON.stringify(hello).includes(root),false);
    if(team)assert.equal(typeof hello.teamEpoch,"string");
    else assert.ok(!("teamEpoch" in hello));
    return hello.teamEpoch;
  }
  async function disconnect(stop:()=>void) {
    const done=once(events,"ended",{signal:AbortSignal.timeout(4000)});
    peer.close();
    await done;
    stop();
    assert.equal(ended,1);
  }
  return {start,checkHandshake,call,disconnect,root,teamId,memberId,item,logs,dir,session,gateway,requests,projections,
    checks,replyWith:(mode:typeof response)=>{response=mode},ended:()=>ended,confirmed:()=>confirmed};
}

test("project channel pairs one private read-only folder, reads and disconnects", {timeout:12000},async t=>{
  const f=await fixture(t,false);
  const stop=await f.start();
  f.checkHandshake();
  const args={path:"sample.txt",allowedDirs:[f.root],grantScopes:["read"]};
  assert.deepEqual((await f.call("read_file",args)).result.lines,["sample text"]);
  assert.equal((await f.call("write_file",{...args,grantScopes:["read","write"],content:"changed"})).error.code,"FORBIDDEN");
  assert.equal((await f.call("read_file",{...args,path:"../outside.txt"})).error.code,"FORBIDDEN");
  assert.equal(await readFile(join(f.root,"sample.txt"),"utf8"),"sample text");
  assert.equal(f.confirmed(),0);
  assert.deepEqual(f.logs,["Erledigt","Abgelehnt","Abgelehnt"]);
  await f.disconnect(stop);
  const saved=JSON.parse(await readFile(join(f.dir,f.item.id+".credential"),"utf8"));
  assert.equal(saved.binding,digest(JSON.stringify([f.gateway,f.session.email,f.root,f.item.identity,null,null])));
});

test("timed private write pairing binds role and duration and never grants a shell", {timeout:12000},async t=>{
  const f=await fixture(t,false,false,true);
  await assert.rejects(f.start(),/FORBIDDEN/);
  await assert.rejects(f.start(Date.now()-1),/FORBIDDEN/);
  await assert.rejects(f.start(Date.now()+31*60000),/FORBIDDEN/);
  assert.equal(f.requests.length,0);
  const stop=await f.start(Date.now()+30*60000);
  f.checkHandshake();
  const args={path:"draft.txt",content:"result",allowedDirs:[f.root],permissionMode:"ask",grantScopes:["read","write"]};
  assert.equal((await f.call("write_file",{...args,grantScopes:["read"]})).error.code,"FORBIDDEN");
  assert.equal((await f.call("execute_command",args)).error.code,"FORBIDDEN");
  assert.equal(f.confirmed(),0);
  assert.equal((await f.call("write_file",args)).result.path,"draft.txt");
  assert.equal(f.confirmed(),1);
  assert.equal(await readFile(join(f.root,"draft.txt"),"utf8"),"result");
  assert.deepEqual(f.checks,[]);
  await f.disconnect(stop);
  f.item.privateMinutes="unlimited";
  await assert.rejects(f.start(),/FORBIDDEN/);
  f.item.privateMinutes=30;
  f.item.privateRole="reader";
  await assert.rejects(f.start(Date.now()+30*60000),/FORBIDDEN/);
  assert.equal(f.requests.length,1);
});

test("project chat imports expose only safe error codes and keep the device approval", {timeout:12000},async t=>{
  const f=await fixture(t,true),stop=await f.start();
  const args={teamEpoch:f.checkHandshake(),teamId:f.teamId,memberId:f.memberId,root:f.root,
    actor:"member@example.invalid",accessId:randomUUID(),role:"developer",op:"write_file",expiresAt:Date.now()+30000};
  const existing={path:"sample.txt",content:"replacement",overwrite:false};
  const image={path:"plan.png",encoding:"base64",content:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9kAAAAASUVORK5CYII="};
  const error=async(changes:object,code:string)=>{
    const response=await f.call("team_file",{...args,...changes});
    assert.deepEqual(response.error,{code,message:"Project request unavailable"});
    assert.equal(response.result,undefined);
  };
  await error({input:existing},"FORBIDDEN");
  await error({chatSave:true,input:existing},"ALREADY_EXISTS");
  assert.equal(await readFile(join(f.root,"sample.txt"),"utf8"),"sample text");
  await error({chatImport:true,input:{...image,content:"bad format"}},"BAD_ARGS");
  await error({chatImport:true,input:{...image,content:Buffer.alloc(1_000_001).toString("base64")}},"TOO_LARGE");
  await error({chatImport:true,input:image,memberId:randomUUID()},"FORBIDDEN");
  f.replyWith("denied");
  await error({chatImport:true,input:image},"FORBIDDEN");
  await assert.rejects(readFile(join(f.root,image.path)),{code:"ENOENT"});
  f.replyWith("allow");
  assert.equal((await f.call("team_file",{...args,chatImport:true,input:image})).result.path,image.path);
  await error({chatImport:true,input:image},"ALREADY_EXISTS");
  assert.equal((await readFile(join(f.root,image.path))).toString("base64"),image.content);
  assert.equal(f.confirmed(),5);
  assert.equal(f.checks.length,5);
  await f.disconnect(stop);
});

test("project channel enforces the local team, membership, epoch and write prompt", {timeout:12000},async t=>{
  const f=await fixture(t,true);
  const stop=await f.start();
  const teamEpoch=f.checkHandshake();
  const accessId=randomUUID();
  const args={teamEpoch,teamId:f.teamId,memberId:f.memberId,root:f.root,role:"developer",
    actor:"member@example.invalid",expiresAt:Date.now()+30000,op:"write_file",input:{path:"new.txt",content:"result"}};
  const read=await f.call("team_file",{...args,op:"read_file",input:{path:"sample.txt"}});
  assert.deepEqual(read.result.lines,["sample text"]);
  for(const wrong of [{teamId:randomUUID()},{memberId:randomUUID()},{teamEpoch:randomUUID()},
    {accessId:undefined},{accessId:"invalid"},{accessId:"00000000-0000-1000-8000-000000000000"}]){
    assert.equal((await f.call("team_file",{...args,accessId,...wrong})).error.code,"FORBIDDEN");
  }
  assert.equal(f.confirmed(),0);
  assert.deepEqual(f.checks,[]);
  assert.equal((await f.call("team_file",{...args,accessId})).result.path,"new.txt");
  assert.equal(f.confirmed(),1);
  assert.deepEqual(f.checks,[{
    proof:[f.teamId,f.memberId,f.item.id,teamEpoch,accessId].join(":"),
    auth:"Bearer "+f.session.token,confirmed:1
  }]);
  assert.equal(await readFile(join(f.root,"new.txt"),"utf8"),"result");
  await f.disconnect(stop);
});

test("a team write must still be authorized after local approval, even on a legacy gateway",{timeout:12000},async t=>{
  const f=await fixture(t,true);
  const stop=await f.start();
  const teamEpoch=f.checkHandshake();
  const args={teamEpoch,teamId:f.teamId,memberId:f.memberId,accessId:randomUUID(),
    root:f.root,role:"developer",actor:"member@example.invalid",expiresAt:Date.now()+30000,
    op:"write_file",input:{path:"blocked.txt",content:"should never be saved"}};
  let count=0;
  for(const mode of ["denied","missing","wrong","legacy"] as const){
    f.replyWith(mode);
    assert.equal((await f.call("team_file",args)).error.code,"FORBIDDEN",mode);
    count++;
    assert.equal(f.confirmed(),count,mode);
    assert.equal(f.checks.length,count,mode);
    assert.equal(f.checks.at(-1)?.confirmed,count,mode);
    await assert.rejects(readFile(join(f.root,"blocked.txt")),{code:"ENOENT"});
  }
  await f.disconnect(stop);
});

test("a welcome for a different device never opens the channel", {timeout:12000},async t=>{
  const f=await fixture(t,false,true);
  await assert.rejects(f.start(),/OFFLINE/);
  f.checkHandshake();
  assert.equal(f.ended(),0);
  assert.deepEqual(f.logs,[]);
});

test("private panel starts the clock at connection and asks again before changing a file",{timeout:12000},async t=>{
  const f=await fixture(t,false,false,true);
  const questions:string[]=[];
  const panel=await createPanel({demo:false,configPath:join(f.dir,"private.json"),gateway:f.gateway,
    session:f.session,confirm:async question=>{questions.push(question);return questions.length===1}},async()=>f.root);
  t.after(()=>panel.close());
  const run=async(action:string,data={})=>await panel.request({action,...data}) as any;
  const {key}=await run("pick");
  const data={key,name:"Privat",privateRole:"developer",privateMinutes:1};
  await assert.rejects(run("save",{...data,privateMinutes:"1"}),/INVALID/);
  await assert.rejects(run("save",{...data,teamId:f.teamId,limits:{minutes:1,people:[]}}),/TEAM/);
  const saved=await run("save",data);
  assert.equal(saved.expiresAt,undefined);
  assert.equal(saved.records[0].privateRole,"developer");
  assert.equal(saved.records[0].privateMinutes,1);
  assert.equal(f.requests.length,0);
  const {id}=saved.records[0],start=Date.now();
  const opened=await run("connect",{id});
  assert.ok(opened.expiresAt>=start+60000&&opened.expiresAt<=Date.now()+60000);
  assert.equal(opened.current,id);
  assert.equal(opened.review,"");
  assert.equal(opened.portal,f.gateway+"/geraete#projekt="+id);
  assert.equal(opened.steps.at(-1).action,"Mit deinem Konto verbunden");
  assert.equal(f.requests[0].body.permissionMode,"ask");
  assert.deepEqual(f.requests[0].body.scopes,["read","write"]);
  const args={path:"draft.txt",content:"draft",allowedDirs:[f.root],permissionMode:"ask",grantScopes:["read","write"]};
  assert.equal((await f.call("write_file",args)).error.code,"FORBIDDEN");
  assert.equal(questions.length,2);
  assert.match(questions[0],/1 Minute/);
  assert.match(questions[1],/draft\.txt/);
  await assert.rejects(readFile(join(f.root,"draft.txt")),{code:"ENOENT"});
  const stopped=await run("stop",{id});
  assert.equal(stopped.expiresAt,undefined);
  assert.equal(stopped.portal,"");
});

test("panel confirms before pairing, matches the account receipt and stops only the selected project",{timeout:12000},async t=>{
  const f=await fixture(t,true);
  let confirmed=false;
  const panel=await createPanel({demo:false,configPath:join(f.dir,"test.json"),gateway:f.gateway,
    session:f.session,confirm:async()=>confirmed},async()=>f.root);
  t.after(()=>panel.close());
  const run=async(action:string,data={})=>await panel.request({action,...data}) as any;
  const {key}=await run("pick");
  const limits={minutes:"unlimited",people:[{id:f.memberId,role:"developer",minutes:45}]};
  const saved=await run("save",{name:"Werkstatt",key,teamId:f.teamId,limits});
  const id=saved.records[0].id;
  assert.equal(f.requests.length,0);
  await assert.rejects(run("connect",{id}),/CANCELLED/);
  assert.equal((await run("state")).portal,"");
  assert.equal((await run("state")).steps.at(-1).status,"Nicht verbunden");
  assert.equal(f.requests.length,0);
  confirmed=true;
  const opened=await run("connect",{id});
  assert.equal(f.requests.length,1);
  assert.equal(opened.current,id);
  assert.match(opened.review,/#projekt=/);
  assert.equal(opened.portal,"");
  assert.equal(opened.synced,false);
  await assert.rejects(run("stop",{id:randomUUID()}),/INVALID/);
  const row={id:randomUUID(),name:"Werkstatt",enabled:true,receipt:digest("other")};
  f.projections.push(row);
  assert.equal((await run("refresh")).synced,false);
  row.receipt=digest(JSON.stringify([f.teamId,id,f.root,"unlimited",[[f.memberId,"developer"]]]));
  assert.equal((await run("refresh")).synced,false);
  row.receipt=digest(JSON.stringify([f.teamId,id,f.root,"unlimited",[[f.memberId,"developer",45]]]));
  const ok=await run("refresh");
  assert.equal(ok.synced,true);
  assert.equal(ok.portal,f.gateway+"/teams?team="+f.teamId+"&view=devices");
  assert.equal(ok.review,"");
  assert.equal(ok.steps.at(-1).action,"Teamzuordnung bestätigt");
  assert.equal((await run("stop",{id})).current,"");
  assert.equal((await run("state")).steps.at(-1).status,"Getrennt");
});

test("a refused welcome never yields a connection or portal link",{timeout:12000},async t=>{
  const f=await fixture(t,false,true);
  const panel=await createPanel({demo:false,configPath:join(f.dir,"private.json"),gateway:f.gateway,
    session:f.session,confirm:async()=>true},async()=>f.root);
  t.after(()=>panel.close());
  const run=async(action:string,data={})=>await panel.request({action,...data}) as any;
  const {key}=await run("pick");
  const saved=await run("save",{name:"Private folder",key});
  assert.equal(saved.portal,"");
  await assert.rejects(run("connect",{id:saved.records[0].id}),/OFFLINE/);
  const result=await run("state");
  assert.equal(result.current,"");
  assert.equal(result.portal,"");
  assert.equal(result.steps.at(-1).action,"Verbindung fehlgeschlagen");
  assert.equal(result.steps.at(-1).status,"Nicht verbunden");
});
