import { emitKeypressEvents, type Key } from "node:readline";
import { PassThrough } from "node:stream";
import type { CliLang } from "./cli.js";

export type WatchAction =
  | {type:"pause"|"details"|"filter"|"older"|"newer"|"help"|"quit"|"live"|"search"|"backspace"|"submit"|"escape"}
  | {type:"char";value:string};

export function watchHints(lang:CliLang):string[] {
  return lang === "de" ? [
    "Leertaste  Pause / weiter",
    "D  Kompakt / Details",
    "F  Nur Fehler und Warnungen",
    "↑ ↓  Eine Zeile älter / neuer",
    "/  Werkzeug suchen, Enter anwenden",
    "Esc  Sucheingabe abbrechen",
    "Ende / Esc  Zur Liveansicht",
    "H  Hilfe     Q  Schliessen",
  ] : [
    "Space  Pause / resume",
    "D  Compact / details",
    "F  Errors and warnings only",
    "↑ ↓  One row older / newer",
    "/  Find a tool, Enter to apply",
    "Esc  Cancel search input",
    "End / Esc  Return to live view",
    "H  Help     Q  Close",
  ];
}

// The viewer alone owns these keys. No readline prompts, command strings
// or approval answers are forwarded. Detach when the local viewer disconnects.
export function attachWatchKeys(input:NodeJS.ReadStream, action:(action:WatchAction)=>void):()=>void {
  if (!input.isTTY || typeof input.setRawMode !== "function" || input.destroyed || input.readableEnded ||
      (input === process.stdin && /^(?:dumb|linux)$/i.test(process.env.TERM || ""))) return ()=>{};

  // emitKeypressEvents installs auxiliary stream listeners. Keep those on a
  // disposable stream so returning to the shell never leaves a decoder on stdin.
  const keys = new PassThrough();
  const wasRaw = !!input.isRaw, wasFlowing = input.readableFlowing === true;
  const signals:NodeJS.Signals[] = ["SIGINT","SIGTERM","SIGHUP"];
  if (process.platform !== "win32") signals.push("SIGTSTP","SIGQUIT");
  let closed = false, paste = false, searchLength:number | undefined;

  function detach() {
    if (closed) return;
    closed = true;
    input.off("data",read).off("end",quit).off("close",quit).off("error",quit);
    for (const signal of signals) process.off(signal,quit);
    process.off("exit",detach);
    keys.off("keypress",handleKey);
    keys.destroy();
    if (!wasFlowing) input.pause();
    try { if (input.isRaw !== wasRaw) input.setRawMode(wasRaw); } catch { /* terminal already gone */ }
  }
  function quit() {
    if (closed) return;
    detach();
    action({type:"quit"});
  }
  function read(chunk:Buffer | string) {
    if (!closed) keys.write(chunk);
  }
  function handleKey(char:string | undefined,key:Key) {
    try { press(char,key); }
    catch (error) { detach(); throw error; }
  }
  function press(char:string | undefined,key:Key) {
    if (closed) return;
    // In raw mode Ctrl+Z is an input byte. Close this viewer cleanly instead
    // of suspending the process with the terminal left in raw mode.
    if (key.ctrl) {
      if (["c","d","z"].includes(key.name)) quit();
      return;
    }
    if (key.name === "paste-start") { paste = true; return; }
    if (key.name === "paste-end") { paste = false; return; }
    if (paste) return;
    if (key.name === "escape") {
      const type = searchLength === undefined ? "live" : "escape";
      searchLength = undefined;
      return action({type});
    }
    if (key.meta) return;
    if (key.name === "end") {
      searchLength = undefined;
      return action({type:"live"});
    }
    if (searchLength !== undefined) {
      if (key.name === "return" || key.name === "enter") {
        searchLength = undefined;
        action({type:"submit"});
      } else if (key.name === "backspace" && searchLength > 0) {
        searchLength--;
        action({type:"backspace"});
      } else if (char && /^[a-z0-9_]$/i.test(char) && searchLength < 32) {
        searchLength++;
        action({type:"char",value:char.toLowerCase()});
      }
      return;
    }
    if (char === "/") {
      searchLength = 0;
      return action({type:"search"});
    }
    switch (key.name) {
      case "space": return action({type:"pause"});
      case "d": return action({type:"details"});
      case "f": return action({type:"filter"});
      case "up": return action({type:"older"});
      case "down": return action({type:"newer"});
      case "h": return action({type:"help"});
      case "q": return quit();
    }
  }

  try {
    emitKeypressEvents(keys);
    keys.on("keypress",handleKey);
    input.once("end",quit).once("close",quit).once("error",quit);
    for (const signal of signals) process.once(signal,quit);
    process.once("exit",detach);
    if (!wasRaw) input.setRawMode(true);
    if (!closed) input.on("data",read).resume();
  } catch {
    // A terminal may disappear between the TTY check and raw mode setup.
    detach();
  }
  return detach;
}
