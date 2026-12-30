import { spawn, type ChildProcess } from "node:child_process";
import { platform } from "node:os";
import { join } from "node:path";

/** Only ever controls a child created here. Journal PIDs are not inputs. */
export function runCommandTree(
  command: string, cwd: string | undefined, env: NodeJS.ProcessEnv, supervised: boolean,
  finish: (code: number | null, confirmed: boolean) => void,
) {
  const windows=platform()==="win32";
  const child:ChildProcess=spawn(command, {
    cwd,env,shell:true,detached:!windows,windowsHide:true,
    // Direct output pipes belong to the agent. Never use them for control.
    stdio:supervised ? ["ignore","inherit","inherit"] : ["ignore","pipe","pipe"],
  });
  let stopping=false, done=false, gone=false;
  let forceTimer:ReturnType<typeof setTimeout> | undefined;
  let closeCode:number | null | undefined;
  let treeStop:"pending" | "confirmed" | "failed" | undefined;

  // Each POSIX command has its own session. The shell may exit before
  // children with independent pipes do. Never target a reused leader.
  function group(): "present" | "gone" | "unknown" {
    const pid=child.pid;
    if (!pid || pid<=1 || gone) return "gone";
    if (child.exitCode===null && child.signalCode===null) return "present";
    try { process.kill(-pid,0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code!=="ESRCH") return "unknown";
      gone=true;
      return "gone";
    }
    try {
      process.kill(pid,0);
      gone=true;
      return "gone";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code==="ESRCH" ? "present" : "unknown";
    }
  }

  function closed(code:number|null) {
    if (done) return;
    closeCode=code;
    // Closing the shell and completing taskkill are separate events.
    if (windows && stopping && child.pid && treeStop!=="confirmed") {
      if (treeStop!=="pending") {
        done=true;
        finish(code,false);
      }
      return;
    }
    if (!windows && (supervised || stopping) && group()!=="gone") {
      setTimeout(()=>closed(code),forceTimer ? 40 : 250);
      return;
    }
    done=true;
    clearTimeout(forceTimer);
    finish(code,true);
  }

  function stop() {
    if (done || forceTimer || treeStop==="pending") return;
    stopping=true;
    if (windows) {
      if (!child.pid || closeCode!==undefined || child.exitCode!==null || child.signalCode!==null) return;
      treeStop="pending";
      let settled=false;
      const settle=(confirmed:boolean)=>{
        if (settled) return; // A late close must not confirm a failed attempt.
        settled=true;
        treeStop=confirmed ? "confirmed" : "failed";
        if (closeCode!==undefined) closed(closeCode);
      };
      try {
        // Resolve the OS utility independently of the command's directory.
        const exe=join(process.env.SystemRoot || "C:\\Windows","System32","taskkill.exe");
        const request=spawn(exe,["/pid",String(child.pid),"/T","/F"],{stdio:"ignore",windowsHide:true});
        request.once("error",()=>settle(false)).once("close",code=>settle(code===0));
      } catch { settle(false); }
      return;
    }
    try {
      if (child.pid && group()!=="present") return;
      if (child.pid) process.kill(-child.pid,"SIGTERM");
      else child.kill("SIGTERM");
    } catch { try { child.kill("SIGTERM"); } catch { /* Already closed. */ } }
    forceTimer=setTimeout(()=>{
      forceTimer=undefined;
      if (done) return;
      try { if (child.pid && group()==="present") process.kill(-child.pid,"SIGKILL"); }
      catch { /* No confirmation until the group is gone. */ }
    },2000);
  }

  child.once("close",closed);
  return {child,stop};
}
