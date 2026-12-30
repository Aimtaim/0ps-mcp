// One local supervisor per journaled command. Its private IPC channel
// closes on parent death, independently of the gateway connection.
import { adoptCommandMarker, type CommandMarker, type MarkerTicket } from "./command-journal.js";
import { runCommandTree } from "./command-tree.js";

function supervise() {
  let marker: CommandMarker | undefined;
  let tree: ReturnType<typeof runCommandTree> | undefined;
  let deadline=0, finished=false, stopping=false, timedOut=false;
  let timer=setTimeout(()=>stop(true),10_000);
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  function finish(code:number|null,confirmed:boolean) {
    if (finished) return;
    finished=true;
    clearTimeout(timer);
    clearTimeout(giveUp);
    clearTimeout(retry);
    if (confirmed) marker?.complete();
    function close() {
      if (process.connected) process.disconnect();
    }
    if (!process.connected) return;
    try { process.send!({type:"finished",confirmed,code,timedOut},close); }
    catch { close(); }
  }

  function stop(timeout=false) {
    if (finished) return;
    if (!stopping) timedOut=timeout;
    stopping=true;
    if (!tree) return finish(null,true);
    tree.stop();
    // An unavailable OS utility or unknown group must never be treated as
    // success. Leave durable evidence rather than an immortal supervisor.
    if (!retry) retry=setTimeout(()=>tree?.stop(),3200);
    if (!giveUp) giveUp=setTimeout(()=>process.exit(1),8000);
  }

  process.once("disconnect",()=>stop());
  process.on("error",()=>stop());
  for (const signal of ["SIGTERM","SIGINT","SIGHUP"] as const) process.on(signal,()=>stop());
  process.on("message",(msg:{type?:string; ticket?:MarkerTicket; deadline?:number; command?:string})=>{
    if (finished || !process.connected) return stop();
    if (msg?.type==="stop") return stop();
    if (!marker && msg?.type==="prepare" && msg.ticket && Number.isSafeInteger(msg.deadline)) {
      try { marker=adoptCommandMarker(msg.ticket); }
      catch { return finish(null,false); }
      deadline=msg.deadline!;
      clearTimeout(timer);
      timer=setTimeout(()=>stop(true),Math.max(1,Math.min(120_000,deadline-Date.now())));
      try { process.send!({type:"ready"},error=>{ if (error) stop(); }); }
      catch { stop(); }
      return;
    }
    if (!tree && marker && msg?.type==="run" && typeof msg.command==="string" &&
        msg.command.length>0 && msg.command.length<=10_000) {
      if (Date.now()>=deadline) return stop(true);
      try {
        // The cwd and sanitized environment were fixed on fork. Neither
        // the IPC channel nor the marker is passed to the shell.
        tree=runCommandTree(msg.command,undefined,process.env,true,finish);
        tree.child.once("error",()=>{ /* close follows a failed spawn */ });
        marker.started(tree.child.pid);
      } catch {
        if (tree) stop();
        else finish(null,true);
      }
      return;
    }
    stop();
  });
}

if (process.send && process.connected) supervise();
else process.exitCode=1;
