import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { Interface } from "node:readline/promises";
import { PassThrough } from "node:stream";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Socket } from "node:net";
import { acceptKey, attachWs, FrameParser, wsConnect } from "../src/ws.js";
import { chooseConnection } from "../src/team-setup.js";
import { parseArgs, helpText } from "../src/cli.js";
import { openGuestPanel } from "../src/support-browser.js";
import { listExplorerFolder } from "../src/support-explorer.js";
import { areasOverlap, normalizeSupportAreas, resolveSupportFolderInput, runSupportSession, supportSettingsError, supportTerminal, validSupportArea, validSupportFolder, validateChosenSupportSettings } from "../src/support.js";

const helper = "dev@example.org";
const code = "ABCD-EFGH-JKLM";
const loan = (type:string, other:object = {}) => ({type, expiresAt:Date.now()+20_000, ...other});
const tool = (op:string, path:string, id="a") => loan("tool", {requestId:id, op, input:{path}});
function example(t: TestContext) {
  const tmp=realpathSync(mkdtempSync(join(tmpdir(),"ops-guest-")));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const root=join(tmp, "project");
  mkdirSync(root);
  writeFileSync(join(root, "notes.txt"), "alpha\nbeta");
  writeFileSync(join(root, ".hidden"), "hidden");
  return {tmp,root};
}
async function until(test:()=>boolean) {
  for(let n=0;n<250;n++){ if(test()) return; await pause(5); }
  assert.fail("Timed out waiting for guest response");
}

test("Third interactive choice, isolated from account settings and noninteractive runs", async t=>{
  const {tmp}=example(t);
  assert.equal(parseArgs(["support"]).command,"support");
  assert.equal(parseArgs(["support","~/support-test"]).supportArg,"~/support-test");
  assert.equal(resolveSupportFolderInput("", "/tmp/example"), "/tmp/example");
  assert.equal(resolveSupportFolderInput(".", "/tmp/example"), "/tmp/example");
  assert.equal(resolveSupportFolderInput("sub", "/tmp/example"), "/tmp/example/sub");
  assert.match(helpText("de"), /0ps support \[Ordner\]/);
  for(const lang of ["de","en"] as const) {
    assert.match(helpText(lang), /0ps support/);
    assert.equal(await chooseConnection("connect",true,true,lang,async text=>{
      assert.match(text,/3\).*support/i); return "3";
    }), "support");
    await assert.rejects(chooseConnection("connect",true,true,lang,async()=>"3",false));
  }
  const dir=join(tmp,"localbridge");
  mkdirSync(dir);
  const file=join(dir,"config.json");
  writeFileSync(file,"{unreadable");
  const cli=spawnSync(process.execPath,
    [fileURLToPath(new URL("../src/agent.js",import.meta.url)),"support","--yes","--lang","de"],{
      timeout:5000,cwd:tmp,encoding:"utf8",env:{HOME:tmp,USERPROFILE:tmp,APPDATA:tmp,
        XDG_CONFIG_HOME:tmp,PATH:process.env.PATH,NO_COLOR:"1",SystemRoot:process.env.SystemRoot}});
  assert.equal(cli.status,1);
  assert.match(cli.stderr,/interaktives Terminal/);
  assert.doesNotMatch(cli.stderr,/Konfiguration/);
  assert.equal(readFileSync(file,"utf8"),"{unreadable");
});

test("Support refuses broad roots, hidden folders and oversized server frames",async t=>{
  const {tmp,root}=example(t);
  assert.equal(await validSupportFolder(root),true);
  for(const dir of ["Documents",".private"]) mkdirSync(join(tmp,dir));
  for(const path of [homedir(),tmpdir(),join(tmp,"Documents"),join(tmp,".private")]) {
    assert.equal(await validSupportFolder(path),false);
  }
  assert.throws(()=>new FrameParser(8192).push(Buffer.from([0x81,0x7e,0x40,0x00])),/large/);
});

test("Terminal setup retries only invalid fields and keeps the path supplied via --area", async t=>{
  const {root}=example(t);
  const input=Object.assign(new PassThrough(),{isTTY:true});
  const output=Object.assign(new PassThrough(),{isTTY:true});
  t.mock.getter(process,"stdin",()=>input);
  t.mock.getter(process,"stderr",()=>output);
  const lines:string[]=[];
  t.mock.method(console,"error",(line:string)=>lines.push(line));
  // Reject at the final prompt, before any connection.
  const answers = ["9","30","maybe","","","","nein"];
  t.mock.method(Interface.prototype,"question",async()=>{
    assert.ok(answers.length,"unexpected prompt");
    return answers.shift();
  });
  await assert.rejects(supportTerminal(parseArgs(["diagnose","typo"]),"de"),/setup.*slow.*internet/);
  assert.equal(await supportTerminal(parseArgs(["gast","--no-browser","--area",root]),"de"),0);
  assert.equal(answers.length,0);
  const transcript=lines.join("\n");
  assert.match(transcript,/0, 15, 30, 60, 120/);
  assert.match(transcript,/verify, bypass/);
  assert.match(transcript,/30 Minuten.*einzeln bestätigen.*nur lesen/);
  assert.ok(transcript.includes("Eigener Ordner 1 · " + root));
  assert.match(transcript,/Kein Code erstellt/);
});

test("Loopback support asks on each read, exposes only the approved relative page and never reconnects",async t=>{
  const {root}=example(t);
  const server=createServer();
  let connections=0;
  const frames:any[]=[], questions:string[]=[], lines:string[]=[];
  const stop=new AbortController();
  let socket: ReturnType<typeof attachWs>;
  server.on("upgrade",(req,sock)=>{
    connections++;
    assert.equal(req.url,"/support/guest");
    assert.ok(!req.headers.authorization && !req.headers.cookie);
    const accept=acceptKey(String(req.headers["sec-websocket-key"]));
    sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+accept+"\r\n\r\n");
    socket=attachWs(sock as Socket,text=>frames.push(JSON.parse(text)),()=>{});
    socket.send(loan("code",{code}));
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  t.after(()=>{stop.abort();socket?.close();server.close();});
  const addr=server.address();
  assert.ok(addr && typeof addr!=="string");
  const session=runSupportSession(root,"de",{
    signal:stop.signal, print:line=>lines.push(line),
    ask:async question=>{questions.push(question);return questions.length===5?"":"ja";},
  }, (url,text,close,opts)=>{
    assert.equal(url,"wss://gateway.0ps.ch/support/guest?kind=guest&duration=15&access=verify&permission=read&areas=project");
    return wsConnect("ws://127.0.0.1:"+addr.port+"/support/guest",text,close,opts);
  });
  await until(()=>lines.some(line=>line.includes("Warte auf die Anfrage")));
  if (!process.stderr.isTTY) assert.ok(!lines.join("\n").includes(code));
  assert.deepEqual(frames,[]);
  socket.send(loan("claim",{helper}));
  await until(()=>frames.length===1);
  assert.deepEqual(frames[0],{type:"accept"});
  socket.send(loan("active",{helper}));
  const call=async (op:string, path:string, args:object={})=>{
    const id="r"+frames.length;
    const before=frames.length;
    socket.send({...tool(op,path,id),...args});
    await until(()=>frames.length>before);
    const frame=frames[before];
    assert.equal(frame.type,"result");
    assert.equal(frame.requestId,id);
    return frame;
  };
  const list=await call("list_directory",".");
  assert.deepEqual(list.result.entries.map((x:any)=>x.name),["notes.txt"]);
  assert.equal((await call("get_file_info","notes.txt")).result.size,10);
  const read=await call("read_file","notes.txt",{input:{path:"notes.txt",offset:1,limit:1},root:"/",role:"developer"});
  assert.deepEqual({...read.result,sha256:undefined},{path:"notes.txt",bytes:10,totalLines:2,offset:1,sha256:undefined,lines:["beta"]});
  assert.match(read.result.sha256,/^[a-f0-9]{64}$/);
  assert.match(questions[3],/2–2/);
  assert.equal((await call("read_file","notes.txt")).error.code,"PERMISSION_REQUIRED");
  for (const [op,path] of [["write_file","notes.txt"],["execute_command","."],["read_file","../outside"],
      ["read_file",".hidden"],["read_file","foo\u001b[31m"]]) {
    assert.ok((await call(op,path)).error);
  }
  assert.equal(questions.length,5);
  assert.ok(questions.every(x=>x.includes(helper)));
  assert.match(questions[0],/Sitzung mit diesen Einstellungen/);
  assert.match(questions[1],/Tippe ja, um nur diese Anfrage zu teilen/);
  assert.match(questions[1],/Enter oder nein lehnt ab/);
  assert.match(lines.join(" "),/So geht es weiter:[\s\S]+Nicht in fremde Chats posten[\s\S]+Jeder Abruf|So geht es weiter:/);
  assert.ok(!JSON.stringify(frames).includes(root));
  assert.equal(readFileSync(join(root,"notes.txt"),"utf8"),"alpha\nbeta");
  writeFileSync(join(root,"large.txt"),"a".repeat(140_000));
  assert.equal((await call("read_file","large.txt")).error.code,"TOO_LARGE");
  socket.send({type:"ended"});
  assert.equal(await session,0);
  assert.equal(connections,1);
  assert.match(lines.join(" "),/Empfang unbestätigt/);
  assert.match(lines.join(" "),/Anfrage abgelehnt/);
  assert.match(lines.join(" "),/Anfrage blockiert/);
  assert.match(lines.join(" "),/kleineren Ausschnitt/);
  assert.match(lines.at(-1)!,/Support beendet/);
});

test("No acceptance on denial, malformed sender, privilege changes, expired or out-of-order messages",async t=>{
  const {root}=example(t);
  for(const bad of [
    loan("claim",{helper:"bad\nemail@example.org"}),loan("claim",{helper:"x\u202e@example.org"}),
    loan("claim",{helper,expiresAt:0}),loan("claim",{helper}),loan("active",{helper}),tool("read_file","notes.txt"),
  ]) {
    let send:(m:object)=>void;
    const frames:unknown[]=[], logs:string[]=[];
    const session=runSupportSession(root,"de",{signal:new AbortController().signal,
      print:x=>logs.push(x),ask:async()=>""},async(_,text)=>{
      send=msg=>text(JSON.stringify(msg));
      return {send:x=>frames.push(x),close:()=>{}};
    });
    await until(()=>!!send);
    send(loan("code",{code}));send(bad);
    await session;
    assert.deepEqual(frames,[]);
    assert.doesNotMatch(logs.join(" "),/bad|\u202e/);
  }
});

test("An ended session cancels the local prompt and discards even a late approval",async t=>{
  const {root}=example(t);
  for (const reason of ["guest","helper","expired","closed"]) {
    let send:(msg:object)=>void, close:()=>void;
    let waiting:AbortSignal;
    const frames:unknown[]=[], stop=new AbortController(), logs:string[]=[];
    const session=runSupportSession(root,"en",{signal:stop.signal,print:line=>logs.push(line),
      ask:async (q,signal)=>{
        if(q.includes("read_file")){
          waiting=signal;
          await new Promise<void>(r=>signal.addEventListener("abort",()=>r(),{once:true}));
        }
        return "yes";
      },
    },async (_,text,onClose)=>{
      send=msg=>text(JSON.stringify(msg));close=onClose;
      return {send:x=>frames.push(x),close:()=>{}};
    });
    await until(()=>!!send);
    send(loan("code",{code}));send(loan("claim",{helper}));
    await until(()=>frames.length===1);
    send(loan("active",{helper}));
    send({...tool("read_file","notes.txt"),expiresAt:Date.now()+(reason==="expired"?100:20_000)});
    await until(()=>!!waiting);
    if(reason==="helper") send({type:"ended"});
    else if(reason==="closed") close();
    else if(reason==="expired") await until(()=>logs.some(line=>line.includes("Request expired")));
    stop.abort();
    assert.equal(await session,reason==="closed"?1:reason==="helper"?0:130);
    await pause(5);
    assert.ok(waiting.aborted);
    assert.deepEqual(frames,reason==="expired" ? [{type:"accept"},{type:"result",requestId:"a",error:{code:"TIMEOUT"}}] :
      [{type:"accept"}]);
    assert.doesNotMatch(logs.join(" "),/Shared once|Delivery unconfirmed/);
    assert.match(logs.at(-1)!,reason==="closed"?/Connection lost/:reason==="helper"?/Support ended/:/cancelled/);
  }
});

test("No false success before the first code or after a failed connection",async t=>{
  const {root}=example(t);
  for(const failure of ["disconnect","handshake","malformed"]){
    const lines:string[]=[];
    const result=await runSupportSession(root,"de",{
      signal:new AbortController().signal,print:text=>lines.push(text),ask:async()=>assert.fail("unexpected prompt"),
    },async(_,text,onClose)=>{
      if(failure==="handshake") throw Error("fixture diagnostics not for display");
      if(failure==="disconnect") onClose();
      if(failure==="malformed") text("invalid");
      return {send:()=>assert.fail("unexpected approval"),close:onClose};
    });
    assert.equal(result,1);
    assert.equal(lines.length,1);
    assert.match(lines[0],failure==="malformed"?/Unerwartete Antwort/:/nicht erreichbar/);
    assert.match(lines[0],/Nächster Schritt[\s\S]*npx @0ps\/mcp support --no-browser/);
    assert.doesNotMatch(lines[0],/fixture diagnostics|Support aktiv/);
  }
});

test("Retry after connection loss keeps the diagnosis purpose but never replays permissions or paths",async t=>{
  const {root}=example(t);
  const areas=[{id:"project",label:"Project",path:root}];
  for (const browser of [true,false]) {
    const lines:string[]=[];
    const result=await runSupportSession(areas,"en",{
      signal:new AbortController().signal,print:line=>lines.push(line),
      panel:browser ? {close(){}} as Awaited<ReturnType<typeof openGuestPanel>> : undefined,
    },async()=>{throw Error("fixture details");},"setup",
      {durationMinutes:15,accessMode:"bypass",permission:"write",areas});
    assert.equal(result,1);
    const output=lines.join("\n").replace(/\x1b\[[0-9;]*m/g,"");
    assert.match(output,/Next step/);
    assert.equal(output.trim().split("\n").at(-1)?.trim(),
      "npx @0ps/mcp diagnose setup" + (browser ? "" : " --no-browser"));
    assert.ok(!output.includes(root));
    assert.doesNotMatch(output,/bypass|write|fixture details|--area/);
  }
});

test("Expiry, declined or withdrawn access and incomplete activation have distinct outcomes",async t=>{
  const {root}=example(t);
  for(const reason of ["expired","denied","withdrawn","accepted","active"]){
    const lines:string[]=[], frames:unknown[]=[];
    let send:(m:object)=>void;
    const session=runSupportSession(root,"de",{
      signal:new AbortController().signal,print:text=>lines.push(text),
      ask:async()=>reason==="denied"?"":"ja",
    },async(_,text,onClose)=>{
      send=msg=>text(JSON.stringify(msg));
      return {send:frame=>frames.push(frame),close:onClose};
    });
    await until(()=>!!send);
    send(loan("code",{code,expiresAt:Date.now()+(reason==="expired"?50:5000)}));
    if(reason==="withdrawn") send({type:"ended"});
    else if(reason!=="expired"){
      send(loan("claim",{helper,expiresAt:Date.now()+(reason==="accepted"?100:5000)}));
      if(reason==="active"){
        await until(()=>frames.length===1);
        send(loan("active",{helper,expiresAt:Date.now()+50}));
      }
    }
    assert.equal(await session,reason==="accepted"||reason==="expired"?1:0);
    assert.match(lines.at(-1)!,reason==="expired"?/Code abgelaufen/:reason==="denied"?/abgelehnt/:
      reason==="withdrawn"?/Anfrage beendet/:reason==="accepted"?/nicht rechtzeitig/:/Supportzeit abgelaufen/);
    assert.equal(frames.length,reason==="active"||reason==="accepted"?1:0);
    assert.equal(lines.at(-1)!.includes("npx @0ps/mcp"),reason==="expired"||reason==="accepted");
    if(reason!=="active") assert.doesNotMatch(lines.join(" "),/Support aktiv/);
  }
});

test("An already expired read never prompts and the next read still requires separate approval",async t=>{
  const {root}=example(t);
  const lines:string[]=[], frames:any[]=[], prompts:string[]=[];
  let send:(m:object)=>void;
  const session=runSupportSession(root,"en",{
    signal:new AbortController().signal,print:x=>lines.push(x),
    ask:async question=>{prompts.push(question);return "yes";},
  },async(_,text,onClose)=>{
    send=msg=>text(JSON.stringify(msg));
    return {send:frame=>frames.push(frame),close:onClose};
  });
  await until(()=>!!send);
  send(loan("code",{code}));send(loan("claim",{helper}));
  await until(()=>frames.length===1);
  send(loan("active",{helper}));
  send({...tool("read_file","notes.txt","late"),expiresAt:Date.now()-1});
  await until(()=>frames.length===2);
  assert.deepEqual(frames[1],{type:"result",requestId:"late",error:{code:"TIMEOUT"}});
  assert.equal(prompts.length,1);
  assert.match(lines.at(-1)!,/Request expired/);
  send(tool("read_file","notes.txt","fresh"));
  await until(()=>frames.length===3);
  assert.equal(prompts.length,2);
  assert.deepEqual(frames[2].result.lines,["alpha","beta"]);
  send({type:"ended"});
  assert.equal(await session,0);
});

test("Guest browser and terminal share one decision per question and stopping revokes both", {timeout:20000}, async t=>{
  const {root}=example(t);
  const stop=new AbortController();
  let origin="",ticket="";
  const panel=await openGuestPanel("de",async uri=>{
    const launcher=readFileSync(fileURLToPath(uri),"utf8");
    const local=launcher.match(/http:\/\/127\.0\.0\.1:\d+\/#([\w-]+)/);
    assert.ok(local);
    assert.ok(!launcher.includes(root) && !launcher.includes(code));
    origin=new URL(local[0]).origin;
    ticket=local[1];
    return true;
  },()=>stop.abort());
  t.after(()=>{stop.abort();panel.close();});
  const chosen=panel.chooseFolder(root,[root],async path=>path===root?undefined:"invalid",stop.signal);
  const frames:any[]=[];
  let send:(msg:object)=>void,terminal:(answer:string)=>void,signal:AbortSignal;
  const session=runSupportSession(root,"de",{
    panel,signal:stop.signal,print:()=>{},
    ask:(_,s)=>new Promise<string>(resolve=>{
      terminal=resolve;
      signal=s;
      s.addEventListener("abort",()=>resolve(""),{once:true});
    }),
  },async (_,text)=>{
    send=msg=>text(JSON.stringify(msg));
    return {send:msg=>frames.push(msg),close:()=>{}};
  });
  await until(()=>!!send);
  const page=await fetch(origin);
  assert.equal(page.status,200);
  assert.equal(page.headers.get("cache-control"),"no-store");
  const html=await page.text();
  assert.ok(![code,ticket,root].some(value=>html.includes(value)));
  assert.ok(html.includes("max-width:clamp(42rem,56vw,65rem)"),"responsive column with a bounded reading width");
  assert.ok(html.includes("Mein Gerät ist langsam")&&html.includes("slow:tr("),"purpose shown in plain words");
  assert.ok(!/box-shadow|border-radius|linear-gradient/.test(html),"no cards/decoration");
  assert.ok(html.includes('class="portal-logo"')&&html.includes("data%3Aimage%2Fpng%3Bbase64"),"real gateway logo");
  assert.ok(html.includes('rel="icon" href="data:image/svg+xml,'),"local favicon");
  assert.ok((html.match(/<svg /g)||[]).length>=8,"small gateway icons");
  // Copy feedback identical to gateway COPY_JS (admin-shell.ts).
  assert.ok(html.includes('class="copy" title="Klicken zum Kopieren"'),"gateway copy link title/class");
  assert.ok(html.includes("a.copy{display:inline-block;max-width:100%;overflow-wrap:anywhere;font-family:monospace;font-size:inherit;min-width:20ch}"),"gateway copy link style/width");
  assert.ok(html.includes("a.copy{min-width:min(20ch,100%)!important;display:inline-flex;gap:.3em;padding:10px 0}"),"gateway mobile copy width");
  assert.ok(html.includes("$('copy').dataset.copy=next.code||''")&&html.includes("Math.max((next.code||'').length+3,20)+'ch'"),"gateway copy width formula");
  assert.ok(html.includes("if(a._copying)return")&&html.includes("a._copying=true"),"gateway double-click guard");
  assert.ok(html.includes("navigator.clipboard.writeText(text)")&&html.includes("document.execCommand('copy')"),"gateway clipboard fallback");
  assert.ok(html.includes("tr('erfolgreich kopiert','Copied')")&&html.includes("a.style.color='var(--success)'"),"gateway success text/color");
  assert.ok(html.includes("tr('Kopieren ging nicht','Copy failed')")&&html.includes("a.style.color='var(--alert)'"),"gateway failure text/color");
  assert.ok(html.includes("a.replaceChildren(message)")&&html.includes("a.replaceChildren(...original);delete a._copying;a.style.color='';")&&html.includes("},1600);"),"gateway whole-link swap/restore/duration");
  assert.ok(!html.includes('id="copied"')&&!html.includes("copyFeedback")&&!html.includes("Code markieren und kopieren"),"no local copy variant");
  assert.ok(html.includes("seconds(end)<=60?'danger':'warn'"),"countdown orange then red");
  // One dropped poll must not kill the view while the code is created;
  // only a sustained outage ends it. Reload resumes via tab session key.
  assert.ok(html.includes("if(++failures>=8)finish(false)"),"poll retries transient failures");
  assert.ok(html.includes("failures=0;"),"poll failure counter resets");
  assert.ok(html.includes("sessionStorage.setItem('0ps-guest-access',access)"),"access kept for reload");
  assert.ok(html.includes("sessionStorage.getItem('0ps-guest-access')"),"reload resumes local view");
  assert.ok(html.includes("sessionStorage.removeItem('0ps-guest-access')"),"access cleared on finish");
  assert.ok(html.includes(".warn{color:var(--warning)}")&&html.includes(".danger,#stop{color:var(--alert)}"));
  assert.ok(page.headers.get("content-security-policy")?.includes("img-src data:"));
  assert.ok(html.includes('border="1"'));

  let key=ticket;
  const post=(path:string,id="",from=origin,body?:string)=>fetch(origin+path,{method:"POST",
    headers:{origin:from,"x-0ps-guest":key,"x-0ps-request":id,
      ...(body?{"content-type":"application/json"}:{})},body});
  assert.equal((await post("/open","","https://example.org")).status,403);
  assert.equal((await post("/state")).status,403);
  const opened=await post("/open");
  assert.equal(opened.status,200);
  assert.equal((await post("/open")).status,403);
  key=await opened.text();
  assert.ok(key && key!==ticket);
  async function next(phase:string){
    for(let n=0;n<400;n++){
      const state=await post("/state");
      assert.equal(state.status,200);
      const event=await state.json() as any;
      if(event.phase===phase)return event;
      await pause(10);
    }
    assert.fail("Phase "+phase+" never reached the local page");
  }
  const choose=await next("choose");
  assert.equal(choose.suggested,root);
  assert.deepEqual(choose.suggestions,[root]);
  assert.equal((await post("/folder","","https://example.org",JSON.stringify({path:root}))).status,403);
  const invalid=await post("/folder","",origin,JSON.stringify({path:"/etc"}));
  assert.equal(invalid.status,400);
  assert.equal(await invalid.text(),"invalid");
  assert.equal((await next("choose")).error,"invalid");
  assert.equal((await post("/folder","",origin,JSON.stringify({path:root}))).status,204);
  assert.equal(await chosen,root);
  send(loan("code",{code}));
  // Regression: the old event stream died after the 6s request timeout and
  // approvals never arrived. Polling must still answer well past that.
  await pause(6500);
  assert.equal((await post("/state")).status,200);
  assert.equal((await next("code")).code,code);
  send(loan("claim",{helper}));
  const claim=await next("claim");
  assert.equal(claim.helper,helper);
  assert.equal(claim.folder,root);
  assert.equal((await post("/allow",claim.id,"https://example.org")).status,403);
  assert.equal((await post("/allow")).status,409);
  assert.deepEqual([...frames],[]);
  assert.equal((await post("/allow",claim.id)).status,204);
  await until(()=>frames.length===1);
  assert.deepEqual([...frames],[{type:"accept"}]);
  assert.ok(signal.aborted);

  send(loan("active",{helper}));
  await next("active");
  send(tool("read_file","notes.txt","first"));
  const first=await next("read");
  assert.equal(first.path,"notes.txt");
  assert.equal((await post("/allow",claim.id)).status,409);
  assert.equal((await post("/deny",first.id)).status,204);
  await until(()=>frames.length===2);
  assert.equal(frames[1].error.code,"PERMISSION_REQUIRED");
  send(tool("read_file","notes.txt","second"));
  const second=await next("read");
  assert.notEqual(first.id,second.id);
  terminal("ja");
  await until(()=>frames.length===3);
  assert.deepEqual(frames[2].result.lines,["alpha","beta"]);
  assert.equal((await post("/allow",second.id)).status,409);

  send(tool("read_file","notes.txt","last"));
  await next("read");
  assert.equal((await post("/stop")).status,204);
  assert.equal(await session,130);
  assert.ok(signal.aborted);
  terminal("ja");
  panel.close();
  await assert.rejects(post("/state"));
  assert.equal(frames.length,3);
});

test("Diagnose session confirms each preset tool and blocks files and shell",async()=>{
  const frames:any[]=[],lines:string[]=[];let receive:(text:string)=>void=()=>{};
  const stop=new AbortController();
  const session=runSupportSession("","de",{signal:stop.signal,print:l=>lines.push(l),ask:async()=>"ja"},
    async(url,text)=>{assert.match(url,/kind=diagnose&duration=30&access=verify&permission=read&areas=&purpose=slow/);receive=text;
      return {send:(v:any)=>frames.push(v),close:()=>{}} as any;},"slow");
  const send=(v:any)=>receive(JSON.stringify({expiresAt:Date.now()+60000,...v}));
  send({type:"code",code});await until(()=>lines.some(l=>l.includes("Warte auf die Anfrage")));
  if (!process.stderr.isTTY) assert.ok(!lines.join("\n").includes(code));
  send({type:"claim",helper});await until(()=>frames.length===1);
  send({type:"active",helper});
  send({type:"tool",requestId:"d1",op:"get_system_resources",input:{}});
  await until(()=>frames.length===2);assert.equal(typeof frames[1].result.cpuCount,"number");
  for(const [id,op] of [["d2","read_file"],["d3","execute_command"],["d4","write_file"],["d5","get_permissions"]]){
    const before=frames.length;send({type:"tool",requestId:id,op,input:{path:"x"}});
    await until(()=>frames.length>before);assert.equal(frames[before].error.code,"FORBIDDEN",op);
  }
  stop.abort();assert.equal(await session,130);
});

test("Support flags, known areas and overlap guard",async t=>{
  const opts=parseArgs(["gast","--duration","60","--access","bypass","--area","documents","--area","pictures"]);
  assert.equal(opts.supportDuration,60);assert.equal(opts.supportAccess,"bypass");
  assert.deepEqual(opts.supportAreas,["documents","pictures"]);
  assert.throws(()=>parseArgs(["gast","--duration","45"]));
  assert.throws(()=>parseArgs(["gast","--access","full"]));
  assert.match(helpText("de"),/--duration/);assert.match(helpText("de"),/--area/);
  const {tmp,root}=example(t);
  const documents=join(tmp,"Documents");mkdirSync(documents);
  assert.equal(await validSupportArea(documents,true),true);
  assert.equal(await validSupportArea(documents,false),false);
  assert.equal(areasOverlap([
    {id:"documents",label:"Dokumente",path:tmp},
    {id:"project",label:"Projektordner",path:root}]),true);
});

test("Multi-root bypass reads chosen areas without per-read prompts",async t=>{
  const {tmp}=example(t);
  const documents=join(tmp,"Documents"),pictures=join(tmp,"Pictures");
  mkdirSync(documents);mkdirSync(pictures);
  writeFileSync(join(documents,"brief.txt"),"geheim aber gewählt");
  writeFileSync(join(pictures,"bild.txt"),"bild");
  const frames:any[]=[],questions:string[]=[];let receive:(text:string)=>void=()=>{};
  const stop=new AbortController();
  const areas=[
    {id:"documents",label:"Dokumente",path:documents},
    {id:"pictures",label:"Bilder",path:pictures}];
  const session=runSupportSession(areas,"de",{signal:stop.signal,print:()=>{},
    ask:async q=>{questions.push(q);return "ja";}},
    async(url,text)=>{assert.match(url,/duration=60&access=bypass&permission=read&areas=documents%2Cpictures/);
      receive=text;return {send:(v:any)=>frames.push(v),close:()=>{}} as any;},
    undefined,{durationMinutes:60,accessMode:"bypass",permission:"read",areas});
  const send=(v:any)=>receive(JSON.stringify({expiresAt:Date.now()+60000,...v}));
  await until(()=>receive.length>0);
  send({type:"code",code,durationMinutes:60,accessMode:"bypass",
    areas:areas.map(a=>({id:a.id,label:a.label}))});
  send({type:"claim",helper,durationMinutes:60,accessMode:"bypass",
    areas:areas.map(a=>({id:a.id,label:a.label}))});
  await until(()=>frames.length===1);
  send({type:"active",helper,durationMinutes:60,accessMode:"bypass",
    areas:areas.map(a=>({id:a.id,label:a.label}))});
  send(tool("list_directory",".","root"));
  await until(()=>frames.length===2);
  assert.deepEqual(frames[1].result.entries.map((x:any)=>x.name),["documents","pictures"]);
  send(tool("read_file","documents/brief.txt","read"));
  await until(()=>frames.length===3);
  assert.deepEqual(frames[2].result.lines,["geheim aber gewählt"]);
  assert.equal(frames[2].result.path,"documents/brief.txt");
  send(tool("read_file","documents/../Pictures/bild.txt","escape"));
  await until(()=>frames.length===4);assert.ok(frames[3].error);
  send(tool("write_file","documents/brief.txt","write"));
  await until(()=>frames.length===5);assert.ok(frames[4].error);
  assert.equal(questions.length,1,"only session approval");
  stop.abort();assert.equal(await session,130);
});

test("Diagnose setup bypass allows preset and chosen area, blocks shell",async t=>{
  const {root}=example(t);
  const frames:any[]=[],questions:string[]=[];let receive:(text:string)=>void=()=>{};
  const stop=new AbortController();
  const areas=[{id:"documents",label:"Dokumente",path:root}];
  const session=runSupportSession(areas,"de",{signal:stop.signal,print:()=>{},
    ask:async q=>{questions.push(q);return "ja";}},
    async(url,text)=>{assert.match(url,/kind=diagnose.*access=bypass.*purpose=setup/);
      receive=text;return {send:(v:any)=>frames.push(v),close:()=>{}} as any;},
    "setup",{durationMinutes:30,accessMode:"bypass",permission:"read",areas});
  const send=(v:any)=>receive(JSON.stringify({expiresAt:Date.now()+60000,...v}));
  await until(()=>receive.length>0);
  send({type:"code",code});send({type:"claim",helper});
  await until(()=>frames.length===1);send({type:"active",helper});
  send({type:"tool",requestId:"d",op:"health_check",input:{}});
  await until(()=>frames.length===2);assert.ok(frames[1].result);
  send(tool("read_file","documents/notes.txt","r"));
  await until(()=>frames.length===3);assert.deepEqual(frames[2].result.lines,["alpha","beta"]);
  send({type:"tool",requestId:"s",op:"execute_command",input:{command:"id"}});
  await until(()=>frames.length===4);assert.equal(frames[3].error.code,"FORBIDDEN");
  assert.equal(questions.length,1);
  stop.abort();assert.equal(await session,130);
});

test("Local settings page chooses duration access and areas before code",async t=>{
  const {root}=example(t);const stop=new AbortController();
  let origin="",ticket="";
  const panel=await openGuestPanel("de",async uri=>{
    const launcher=readFileSync(fileURLToPath(uri),"utf8");
    const local=launcher.match(/http:\/\/127\.0\.0\.1:\d+\/#([\w-]+)/);assert.ok(local);
    origin=new URL(local[0]).origin;ticket=local[1];return true;
  },()=>stop.abort());
  t.after(()=>{stop.abort();panel.close();});
  const initial={kind:"guest" as const,durationMinutes:15,accessMode:"verify" as const,permission:"read" as const,
    areas:[{id:"project",label:"Projektordner",path:root}],
    candidates:[{id:"project",label:"Projektordner",path:root},
      {id:"documents",label:"Dokumente",path:root}]};
  const chosen=panel.chooseSettings(initial,async value=>
    value.durationMinutes===120&&value.accessMode==="bypass"?"Bypass max. 60 Minuten":value,stop.signal);
  const html=await (await fetch(origin)).text();
  assert.match(html,/Wobei brauchst du Hilfe/);assert.match(html,/System-Bypass/);
  assert.match(html,/settings-areas/);assert.match(html,/Code erzeugen/);
  assert.match(html,/id="settings-own-areas"/);assert.match(html,/id="open-explorer"/);
  assert.match(html,/Ordner auswählen/);assert.match(html,/Diesen Ordner übernehmen/);
  assert.match(html,/id="explorer-search"/);assert.match(html,/id="explorer-parent"/);
  assert.match(html,/Pfad stattdessen eintragen/);
  assert.match(html,/prefers-color-scheme:dark/);
  assert.match(html,/id="motion-off"/);assert.match(html,/prefers-reduced-motion/);
  // The three wizard stages are mutually exclusive. Until review no code is created.
  for(const heading of ["Anliegen","Freigabe","Prüfen","Was möchtest du erlauben?","Stimmt deine Auswahl?",
    "Vor jeder Aktion (empfohlen)","Nur beim Start der Sitzung","Bis ich die Sitzung beende"])
    assert.ok(html.includes(heading),heading);
  assert.deepEqual([...html.matchAll(/data-topic="(\w+)"/g)].map(m=>m[1]),["setup","slow","internet","files"]);
  assert.match(html,/id="settings-options" hidden/);assert.match(html,/id="settings-review" hidden/);
  assert.match(html,/<select id="theme" aria-label="Darstellung">/);
  assert.match(html,/<option value="system">System<\/option>/);
  assert.match(html,/<details id="settings-files">/);
  assert.match(html,/<details id="history-box" hidden>\s*<summary>/);
  assert.match(html,/id="logo-motion" aria-label="Logo-Animation"/);
  assert.match(html,/@keyframes ops-rise/);
  assert.match(html,/id="rightsRow"/);
  // Confirmation and file access controls stay directly visible.
  assert.doesNotMatch(html.split('<table id="choices">')[1].split('</table>')[0],/<(?:select|details|summary)\b/i);
  assert.deepEqual([...html.matchAll(/name="duration" value="(\d+)"/g)].map(m=>Number(m[1])),[15,30,60,120,0]);
  assert.match(html,/id="settings-duration" role="radiogroup" aria-labelledby="duration-label"/);
  assert.match(html,/id="settings-files"/);assert.match(html,/id="summary-tools"/);
  assert.match(html,/id="summary-purpose"/);assert.match(html,/id="back-options"/);
  assert.match(html,/id="back-topic"/);assert.match(html,/id="settings-next"/);
  assert.match(html,/step!==2\|\|!view/);
  assert.equal((html.match(/post\('settings'/g)??[]).length,1);
  assert.doesNotThrow(()=>new Function(html.split(/<script nonce="[^"]+">/)[1].split("</script>")[0]));
  assert.match(html,/id="settings-summary"/);assert.match(html,/id="summary-duration"/);
  assert.match(html,/id="summary-access"/);assert.match(html,/id="summary-permission"/);
  assert.match(html,/id="summary-areas"/);
  assert.ok(html.indexOf('id="settings-duration"')<html.indexOf('id="settings-summary"'),"settings before summary");
  assert.ok(html.indexOf('id="settings-summary"')<html.indexOf('id="settings-start"'),"summary before code action");
  assert.match(html,/id="settings-start" class="main-action"/);
  assert.match(html,/button\.main-action\{color:var\(--link\);font-weight:bold/);
  assert.match(html,/id="settings-cancel"/);
  assert.match(html,/id="settings-error"[^>]*tabindex="-1"/);
  assert.match(html,/button:focus-visible,a:focus-visible,input:focus-visible/);
  assert.match(html,/\$\('settings-start'\)\.onclick=startSettings/);
  assert.match(html,/id="allow" class="main-action"/);
  assert.ok(!/background:#00c|primary-bar|position:sticky|settings-start-top/.test(html),"no filled blue or sticky bar");
  assert.ok(!/box-shadow|border-radius|linear-gradient/.test(html),"plain, no cards");
  let key=ticket;
  const post=(path:string,body?:string)=>fetch(origin+path,{method:"POST",
    headers:{origin,"x-0ps-guest":key,...(body?{"content-type":"application/json"}:{})},body});
  key=await (await post("/open")).text();
  const state=await (await post("/state")).json() as any;
  assert.equal(state.phase,"settings");assert.equal(state.settings.candidates[0].path,root);
  const explorer=await post("/explorer",JSON.stringify({path:root}));
  assert.equal(explorer.status,200);
  const listing=await explorer.json() as any;
  assert.equal(listing.path,root);
  assert.ok(!listing.entries.some((e:any)=>e.name==="notes.txt"),"explorer lists no files");
  const refused=await post("/explorer",JSON.stringify({path:"/etc"}));
  assert.equal(refused.status,400,"system folder refused by explorer endpoint");
  const invalid=await post("/settings",JSON.stringify({...initial,durationMinutes:120,accessMode:"bypass"}));
  assert.equal(invalid.status,400);
  const valid={...initial,durationMinutes:60,accessMode:"bypass"};
  assert.equal((await post("/settings",JSON.stringify(valid))).status,204);
  assert.deepEqual(await chosen,valid);
});

async function fakeSession(t:TestContext, areas:any[], settings:any, purpose?:any) {
  const frames:any[]=[],questions:string[]=[],lines:string[]=[];
  let receive:(text:string)=>void=()=>{};
  const stop=new AbortController();
  const session=runSupportSession(areas,"de",{signal:stop.signal,print:l=>lines.push(l),
    ask:async q=>{questions.push(q);return "ja";}},
    async(url,text)=>{receive=text;return {send:(v:any)=>frames.push(v),close:()=>{}} as any;},
    purpose,settings);
  const send=(v:any)=>receive(JSON.stringify({expiresAt:Date.now()+60000,...v}));
  await until(()=>receive.length>0);
  send({type:"code",code});send({type:"claim",helper});
  await until(()=>frames.length===1);send({type:"active",helper});
  const call=async(op:string,input:object,id:string)=>{
    const before=frames.length;
    send({type:"tool",requestId:id,op,input});
    await until(()=>frames.length>before);
    return frames[before];
  };
  t.after(async()=>{stop.abort();await session;});
  return {frames,questions,lines,call,stop,session};
}

test("Nested areas deduplicate to the outer area instead of a dead end",async t=>{
  const {root}=example(t);
  const bilder=join(root,"bilder");mkdirSync(bilder);
  writeFileSync(join(bilder,"bild.txt"),"bild");
  const areas=[
    {id:"project",label:"Projektordner",path:root},
    {id:"custom-1",label:"Eigener Ordner 1",path:bilder},
    {id:"custom-2",label:"Eigener Ordner 2",path:root}];
  assert.deepEqual(normalizeSupportAreas(areas).map(a=>a.id),["project"]);
  assert.deepEqual(normalizeSupportAreas([...areas].reverse()).map(a=>a.id),["project"]);
  const s=await fakeSession(t,areas,
    {durationMinutes:60,accessMode:"bypass",permission:"read",areas});
  const read=await s.call("read_file",{path:"bilder/bild.txt"},"nested");
  assert.deepEqual(read.result.lines,["bild"]);
  assert.equal(s.questions.length,1,"only session approval");
});

test("Write permission verify: each change confirmed, read blocks write",async t=>{
  const {root}=example(t);
  const areas=[{id:"project",label:"Projektordner",path:root}];
  const s=await fakeSession(t,areas,
    {durationMinutes:30,accessMode:"verify",permission:"write",areas});
  const created=await s.call("write_file",{path:"neu.txt",content:"hallo\n"},"w1");
  assert.equal(created.result.bytes,6);assert.match(created.result.sha256,/^[a-f0-9]{64}$/);
  assert.equal(readFileSync(join(root,"neu.txt"),"utf8"),"hallo\n");
  const again=await s.call("write_file",{path:"neu.txt",content:"blind"},"w2");
  assert.equal(again.error.code,"ALREADY_EXISTS");
  const appended=await s.call("write_file",
    {path:"neu.txt",content:"welt\n",append:true,expectedSha256:created.result.sha256},"w3");
  assert.equal(appended.result.appended,true);
  assert.equal(readFileSync(join(root,"neu.txt"),"utf8"),"hallo\nwelt\n");
  const edited=await s.call("edit_file",
    {path:"neu.txt",oldText:"welt",newText:"0ps",expectedSha256:appended.result.sha256},"w4");
  assert.ok(edited.result.sha256);
  assert.equal(readFileSync(join(root,"neu.txt"),"utf8"),"hallo\n0ps\n");
  const mkdir=await s.call("create_directory",{path:"unter"},"w5");
  assert.equal(mkdir.result.created,true);
  const escape=await s.call("write_file",{path:"../evil.txt",content:"x"},"w6");
  assert.ok(escape.error);
  const secret=await s.call("write_file",{path:".env",content:"x"},"w7");
  assert.ok(secret.error);
  // session + create + blind overwrite attempt + append + edit + mkdir;
  // traversal/secret shapes never prompt
  assert.equal(s.questions.length,6);
  assert.match(s.questions[1],/Diese Datei mit 6 Bytes erstellen/);
  assert.match(s.questions[1],/nur diese Änderung zu erlauben/);
  assert.ok(s.lines.some(line=>line.includes("Wähle einen anderen Namen")));
  assert.ok(s.lines.some(l=>l.includes("Geändert: write_file neu.txt")));
});

test("Write permission bypass: no per-write prompts, still area bound",async t=>{
  const {root}=example(t);
  const areas=[{id:"project",label:"Projektordner",path:root}];
  const s=await fakeSession(t,areas,
    {durationMinutes:60,accessMode:"bypass",permission:"write",areas});
  const created=await s.call("write_file",{path:"auto.txt",content:"a"},"b1");
  assert.ok(created.result.sha256);
  const edited=await s.call("edit_file",
    {path:"auto.txt",oldText:"a",newText:"b",expectedSha256:created.result.sha256},"b2");
  assert.ok(edited.result.sha256);
  assert.equal(readFileSync(join(root,"auto.txt"),"utf8"),"b");
  assert.equal(s.questions.length,1,"only session approval");
  assert.ok(s.lines.some(l=>l.includes("System-Bypass: write_file auto.txt")));
});

test("Permission gates and specific settings errors",()=>{
  const area={id:"project",label:"Projektordner",path:"/tmp/x"};
  const base={durationMinutes:30,accessMode:"verify" as const,permission:"write" as const,areas:[area]};
  assert.equal(supportSettingsError(base,"guest",undefined,"de"),null);
  assert.equal(supportSettingsError(base,"diagnose","setup","de"),null);
  assert.match(supportSettingsError(base,"diagnose","slow","de")!,/nur beim Diagnose-Zweck/);
  assert.match(supportSettingsError({...base,areas:[]},"guest",undefined,"de")!,
    /mindestens einen Bereich/);
  assert.match(supportSettingsError({...base,durationMinutes:120,accessMode:"bypass"},"guest",undefined,"de")!,
    /maximal 60 Minuten/);
  const opts=parseArgs(["gast","--permission","write"]);
  assert.equal(opts.supportPermission,"write");
  assert.throws(()=>parseArgs(["gast","--permission","full"]));
  assert.match(helpText("de"),/--permission/);
});

test("Diagnose setup write in chosen area, slow blocks files",async t=>{
  const {root}=example(t);
  const areas=[{id:"documents",label:"Dokumente",path:root}];
  const s=await fakeSession(t,areas,
    {durationMinutes:30,accessMode:"bypass",permission:"write",areas},"setup");
  const created=await s.call("write_file",{path:"documents/fix.txt",content:"fix"},"s1");
  assert.ok(created.result.sha256);
  assert.equal(readFileSync(join(root,"fix.txt"),"utf8"),"fix");
  const shell=await s.call("execute_command",{command:"id"},"s2");
  assert.equal(shell.error.code,"FORBIDDEN");
});

test("Exact nested flow: project plus bilder validates after dedupe",async t=>{
  const {root}=example(t);
  const bilder=join(root,"bilder");mkdirSync(bilder);
  const areas=[
    {id:"project",label:"Projektordner",path:root},
    {id:"custom-2",label:"Eigener Ordner 2",path:bilder}];
  const checked=await validateChosenSupportSettings(
    {durationMinutes:60,accessMode:"bypass",permission:"write",areas} as any,
    {known:[],current:root,diagnoseMode:false,lang:"de",candidates:areas});
  assert.equal(typeof checked,"object",String(checked));
  assert.deepEqual(checked.areas.map((a:any)=>a.id),["project"],
    "contained bilder area is neither validated nor sent");
  assert.equal(checked.permission,"write");
});

test("Raw HTML explorer lists only safe directories with search and pages",async t=>{
  const {root}=example(t);
  for(const name of ["alpha","beta","gamma",".versteckt","my-secrets"])mkdirSync(join(root,name));
  writeFileSync(join(root,"alpha","datei.txt"),"x");
  symlinkSync(join(root,"alpha"),join(root,"link"));
  const listing=await listExplorerFolder(root,[root],"",0,2);
  assert.ok(listing);assert.equal(listing.path,root);assert.equal(listing.parent,null);
  assert.deepEqual(listing.entries.map(e=>e.name),["alpha","beta"]);
  assert.equal(listing.total,3,"files, hidden, secret and symlink folders omitted");
  const page2=await listExplorerFolder(root,[root],"",2,2);
  assert.deepEqual(page2?.entries.map(e=>e.name),["gamma"]);
  const search=await listExplorerFolder(root,[root],"bet",0,50);
  assert.deepEqual(search?.entries.map(e=>e.name),["beta"]);
  const child=await listExplorerFolder(join(root,"alpha"),[root]);
  assert.equal(child?.parent,root);assert.deepEqual(child?.entries,[],"no files listed");
  assert.equal(await listExplorerFolder("/etc",[root]),null,"system folder refused");
  assert.equal(await listExplorerFolder(join(root,".versteckt"),[root]),null,"hidden refused");
  assert.equal(await listExplorerFolder(join(root,"link"),[root]),null,"symlink refused");
});

test("Browser-led support keeps codes, filenames and identity on the local page", async t=>{
  const {root}=example(t);
  for (const lang of ["de","en"] as const) {
    const stop=new AbortController();
    t.after(()=>stop.abort());
    const lines:string[]=[], views:any[]=[], decisions:any[]=[], frames:any[]=[];
    let receive:(s:string)=>void;
    const panel={
      show(view:unknown){ views.push(view); },
      async ask(view:{phase:string}) { decisions.push(view); return view.phase==="claim"?"yes":"no"; },
      close(){},
    } as unknown as Awaited<ReturnType<typeof openGuestPanel>>;
    const session=runSupportSession(root,lang,
      {panel,signal:stop.signal,print:value=>lines.push(value)},async(_,text)=>{
        receive=text;
        return {send:msg=>frames.push(msg),close:()=>{}};
      });
    await until(()=>!!receive);
    const send=(msg:object)=>receive(JSON.stringify(msg));
    send(loan("code",{code}));
    assert.equal(views.at(-1).code,code);
    send(loan("claim",{helper}));
    await until(()=>frames.length===1);
    assert.deepEqual(frames[0],{type:"accept"});
    assert.equal(decisions[0].helper,helper);
    assert.doesNotMatch(lines.join(" "),/Support akti[v]|Support active/);
    send(loan("active",{helper}));
    send(tool("read_file","notes.txt"));
    await until(()=>frames.length===2);
    assert.equal(decisions[1].path,"notes.txt");
    assert.equal(frames[1].error.code,"PERMISSION_REQUIRED");
    send({type:"ended"});
    assert.equal(await session,0);
    const output=lines.join("\n");
    for (const privateValue of [code,helper,root,"notes.txt","alpha","beta"])
      assert.ok(!output.includes(privateValue));
    assert.match(output,lang==="de"?/Code bereit.*\n.*Anfrage.*\n.*Support aktiv.*Strg\+C[\s\S]*Support beendet/:
      /Code ready.*\n.*request.*\n.*Support active.*Ctrl\+C[\s\S]*Support ended/);
  }
});
