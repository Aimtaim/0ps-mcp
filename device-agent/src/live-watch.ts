import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import type { CliLang } from "./cli.js";
import { attachWatchKeys } from "./watch-controls.js";
import { LiveHistory, LiveLog, WatchView, type LiveMode } from "./live-log.js";

// One local endpoint per agent, no TCP listener or log file. A client must
// prove access to the same paired profile. No pairing token crosses the pipe.
type Profile = {deviceId:string; token?:string};
function endpoint(profile:Profile, pid:number) {
  if (!profile.token || typeof profile.token !== "string" || !profile.deviceId) return;
  const key = createHmac("sha256",profile.token).update("0ps/watch/v1\0"+pid+"\0"+profile.deviceId).digest();
  const name = "0ps-watch-" + createHmac("sha256",key).update("endpoint").digest("hex").slice(0,32);
  return {
    path:process.platform === "win32" ? "\\\\.\\pipe\\"+name : "/tmp/"+name+".sock",
    proof:(nonce:Buffer) => createHmac("sha256",key).update("viewer\0").update(nonce).digest(),
  };
}

// Bound both incomplete and authenticated connections. A viewer cannot
// submit actions or approvals, and a slow viewer cannot block the agent.
export function serveActivity(profile:Profile, history:LiveHistory) {
  const endpointInfo = endpoint(profile,process.pid);
  if (!endpointInfo) return {close(){}};
  const {path,proof} = endpointInfo;
  const sockets = new Set<Socket>();
  const readers = new Set<Socket>();
  let closed = false;
  let timer:NodeJS.Timeout | undefined;
  const frame = () => JSON.stringify(history.snapshot())+"\n";
  const unsubscribe = history.subscribe(() => {
    if (!readers.size || timer) return;
    timer = setTimeout(()=>{
      timer = undefined;
      if (!readers.size) return;
      const message = frame();
      for (const socket of readers) {
        if (socket.writableNeedDrain || socket.destroyed) socket.destroy();
        else socket.write(message);
      }
    },100);
    timer.unref();
  });
  const server = createServer(socket=>{
    if (closed) { socket.destroy(); return; }
    sockets.add(socket);
    socket.unref();
    socket.on("error",()=>socket.destroy());
    socket.once("close",()=>{ sockets.delete(socket); readers.delete(socket); });
    socket.setTimeout(3000,()=>socket.destroy());
    const nonce = randomBytes(32);
    const expected = proof(nonce);
    let response = Buffer.alloc(0);
    socket.on("data",chunk=>{
      if (readers.has(socket) || response.length+chunk.length > expected.length) { socket.destroy(); return; }
      response = Buffer.concat([response,chunk]);
      if (response.length < expected.length) return;
      if (!timingSafeEqual(expected,response)) { socket.destroy(); return; }
      socket.setTimeout(0);
      readers.add(socket);
      socket.write(frame());
    });
    socket.write(nonce);
  });
  function close() {
    if (closed) return;
    closed = true;
    unsubscribe();
    clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
    server.close();
  }
  server.maxConnections = 8;
  server.on("error",close);
  try {
    server.listen(path,()=>{
      if (closed) { server.close(); return; }
      if (process.platform !== "win32") {
        try { chmodSync(path,0o600); } catch { close(); }
      }
    });
    server.unref();
  } catch { close(); }
  return {close};
}

type WatchResult = "stopped" | "unavailable" | "ended";
export function readActivity(profile:Profile,pid:number,history:LiveHistory,signal:AbortSignal):Promise<WatchResult> {
  if (signal.aborted) return Promise.resolve("stopped");
  const info = endpoint(profile,pid);
  if (!info) return Promise.resolve("unavailable");
  return new Promise(resolve=>{
    let socket:Socket;
    try { socket = createConnection(info.path); }
    catch { resolve("unavailable"); return; }
    let received = false;
    let nonce = Buffer.alloc(0);
    let pending = "";
    const stop = ()=>socket.destroy();
    signal.addEventListener("abort",stop,{once:true});
    socket.setTimeout(3500,stop);
    socket.on("error",stop);
    socket.once("close",()=>{
      signal.removeEventListener("abort",stop);
      resolve(signal.aborted ? "stopped" : received ? "ended" : "unavailable");
    });
    socket.on("data",chunk=>{
      if (nonce.length < 32) {
        if (nonce.length+chunk.length>32) { stop(); return; }
        nonce = Buffer.concat([nonce,chunk]);
        if (nonce.length===32) socket.write(info.proof(nonce));
        return;
      }
      pending += chunk.toString("utf8");
      // All labels and protocol fields are ASCII. No remote text is printed.
      for (;;) {
        const i = pending.indexOf("\n");
        if (i>32768 || (i<0 && pending.length>32768)) { stop(); return; }
        if (i<0) return;
        try {
          if (!history.restore(JSON.parse(pending.slice(0,i)))) { stop(); return; }
        } catch { stop(); return; }
        if (!received) { received=true; socket.setTimeout(0); }
        pending=pending.slice(i+1);
      }
    });
  });
}

export async function watchActivity(profile:Profile,pid:number,lang:CliLang,env:NodeJS.ProcessEnv,mode:LiveMode) {
  const de = lang==="de";
  const history = new LiveHistory(lang);
  const view = new LiveLog(lang,true,process.stderr,env,mode,history,new WatchView(lang,mode));
  let release=()=>{};
  const controller = new AbortController();
  const stop = ()=>controller.abort();
  const detach = history.subscribe(()=>{
    if (view.enabled) return;
    console.error(de ? "Nur Anzeige · Strg+C schliesst diese Ansicht. Freigaben am Gerät bestätigen."
      : "Read only · Ctrl+C closes this view. Confirm requests on the device.");
    view.open(false);
    if (view.enabled) {
      release = attachWatchKeys(process.stdin,key=>key.type==="quit" ? stop() : view.key(key));
    } else {
      console.error(de ? "Das Live-Protokoll benötigt ein Terminal mit Farben und Cursorsteuerung."
        : "Live activity needs a terminal with colours and cursor controls.");
      stop();
    }
  });
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
  try {
    const result = await readActivity(profile,pid,history,controller.signal);
    if (result==="unavailable") {
      console.error(de ? "Live-Ansicht nicht erreichbar. Prüfe das Profil und die Version des laufenden Agenten."
        : "Live activity unavailable. Check the profile and version of the running agent.");
      return 1;
    }
    if (view.enabled) console.error("\n"+history.summary());
    if (result==="ended") console.error(de ? "Verbindung zur Live-Ansicht beendet." : "Live activity disconnected.");
    return view.enabled ? 0 : 1;
  } finally {
    release();
    detach();
    view.close();
    process.off("SIGINT",stop);
    process.off("SIGTERM",stop);
  }
}
