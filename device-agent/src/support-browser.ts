import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CliLang } from "./cli.js";
import { guestPage } from "./support-view.js";
import { listExplorerFolder } from "./support-explorer.js";

export interface PanelArea { id:string; label:string; path:string }
export interface PanelSettings {
  kind:"guest"|"diagnose"; purpose?:string; durationMinutes:number;
  accessMode:"verify"|"bypass"; permission:"read"|"write"; areas:PanelArea[]; candidates:PanelArea[];
}
type View =
  | { phase: "starting" | "closed" }
  | { phase: "choose"; suggested: string; suggestions: string[]; error?: string }
  | { phase: "purpose"; error?: string }
  | { phase: "settings"; settings:PanelSettings; error?: string }
  | { phase: "code"; code: string; expires: number }
  | { phase: "connecting" | "active"; helper: string; expires: number; note?: string };
export type Decision =
  | { phase: "claim"; helper: string; deadline: number }
  | { phase: "read"; helper: string; deadline: number; expires: number; path: string; what: string; op: string };
export interface GuestPanel {
  show(view: View): void;
  ask(view: Decision, signal: AbortSignal): Promise<string>;
  chooseFolder(
    suggested: string, suggestions: string[],
    validate: (path: string) => Promise<string | undefined>,
    signal: AbortSignal,
  ): Promise<string | undefined>;
  setFolder(folder: string): void;
  choosePurpose(signal: AbortSignal): Promise<string | undefined>;
  setPurpose(purpose: string): void;
  chooseSettings(initial:PanelSettings,
    validate:(settings:PanelSettings)=>Promise<PanelSettings|string>,
    signal:AbortSignal):Promise<PanelSettings|undefined>;
  setSettings(settings:PanelSettings):void;
  close(): void;
}
const key = () => randomBytes(32).toString("base64url");

// Only the guest CLI can start this page. It has no file API or gateway
// credentials. A private handoff file keeps the one-time key out of argv.
// Opening the page is never consent. Every reply names one pending question.
// The page polls /state instead of holding a stream open: a long-lived
// response was killed by the server request timeout after seconds, after
// which approvals never reached the page and every read timed out.
export async function openGuestPanel(
  lang: CliLang, open: (uri: string) => Promise<boolean>, stop: () => void,
): Promise<GuestPanel> {
  let ticket = key(), access = "", host = "", dir = "", closed = false, folder = "", purpose = "";
  let settings:PanelSettings|undefined;
  let expiry: ReturnType<typeof setTimeout>;
  let current: View | (Decision & { id: string }) = { phase: "starting" };
  let pending: { id: string; deadline: number; resolve: (value: string) => void } | undefined;
  let choosingPurpose: { resolve:(v:string|undefined)=>void } | undefined;
  let choosingSettings: {
    validate:(settings:PanelSettings)=>Promise<PanelSettings|string>;
    resolve:(settings:PanelSettings|undefined)=>void;
  } | undefined;
  let choosing: {
    validate: (path: string) => Promise<string | undefined>;
    resolve: (path: string | undefined) => void;
  } | undefined;

  const clearTicket = () => {
    ticket = "";
    clearTimeout(expiry);
    const old = dir;
    dir = "";
    if (old) void rm(old, { recursive: true, force: true }).catch(() => {});
  };
  const state = () => current.phase === "closed" || current.phase === "choose" ||
      current.phase === "purpose" || current.phase === "settings"
    ? current : { ...current, folder, purpose, settings };
  const show = (view: View) => { if (!closed && !pending && !choosing && !choosingSettings) current = view; };
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000 }, (req, res) => {
    const h = req.headers;
    const reply = (status: number, text = "", type = "text/plain") => {
      res.writeHead(status, { "Content-Type": type + "; charset=utf-8" });
      res.end(text);
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const length = Number(h["content-length"] ?? 0);
    if (!host || h.host !== host || closed || req.socket.remoteAddress !== "127.0.0.1" ||
        h["transfer-encoding"] || !Number.isSafeInteger(length) || length < 0 || length > 8192 ||
        (length > 0 && req.url !== "/folder" && req.url !== "/purpose" && req.url !== "/settings" && req.url !== "/explorer")) return reply(403);
    if (req.method === "GET" && req.url === "/") {
      const nonce = key();
      res.setHeader("Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; connect-src 'self'; img-src data:; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'");
      return reply(200, guestPage(lang, nonce), "text/html");
    }
    if (req.method !== "POST" || h.origin !== "http://" + host ||
        (h["sec-fetch-site"] && h["sec-fetch-site"] !== "same-origin")) return reply(403);
    const auth = h["x-0ps-guest"];
    if (req.url === "/open" && ticket && auth === ticket && Date.now() < validUntil) {
      clearTicket();
      access = key();
      return reply(200, access);
    }
    if (!access || auth !== access) return reply(403);
    if (req.url === "/state") return reply(200, JSON.stringify(state()), "application/json");
    if (req.url === "/stop") {
      reply(204);
      stop();
      return;
    }
    if (req.url === "/explorer") {
      if (!choosingSettings) return reply(409);
      const chunks: Buffer[] = []; let size=0;
      req.on("data",(c:Buffer)=>{size+=c.length;if(size<=4096)chunks.push(c);});
      req.on("end",()=>{ void (async()=>{
        let body:{path?:unknown;query?:unknown;offset?:unknown}={};
        try{body=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{}
        const active=choosingSettings; if(!active)return reply(409);
        const candidates=(settings?.candidates??[]).map(a=>a.path);
        const listing=await listExplorerFolder(
          typeof body.path==="string"?body.path:undefined,candidates,
          typeof body.query==="string"?body.query.slice(0,80):"",
          typeof body.offset==="number"&&Number.isSafeInteger(body.offset)?body.offset:0);
        if(choosingSettings!==active)return reply(409);
        if(!listing)return reply(400,"folder not available");
        return reply(200,JSON.stringify(listing),"application/json");
      })(); }); return;
    }
    if (req.url === "/settings") {
      if (!choosingSettings) return reply(409);
      const chunks: Buffer[] = []; let size=0;
      req.on("data",(c:Buffer)=>{size+=c.length;if(size<=8192)chunks.push(c);});
      req.on("end",()=>{ void (async()=>{
        let value:PanelSettings|undefined;
        try{value=JSON.parse(Buffer.concat(chunks).toString("utf8")) as PanelSettings;}catch{}
        const active=choosingSettings; if(!active)return reply(409);
        if(!value||typeof value!=="object")return reply(400,"invalid settings");
        const checked=await active.validate(value);
        if(choosingSettings!==active)return reply(409);
        if(typeof checked==="string"){
          if(current.phase==="settings")current={...current,error:checked};
          return reply(400,checked);
        }
        choosingSettings=undefined; settings=checked;
        purpose=checked.purpose??purpose;
        folder=checked.areas[0]?.path??folder;
        current={phase:"starting"}; reply(204); active.resolve(checked);
      })(); }); return;
    }
    if (req.url === "/purpose") {
      if (!choosingPurpose) return reply(409);
      const chunks: Buffer[] = []; let size=0;
      req.on("data",(c:Buffer)=>{size+=c.length;if(size<=4096)chunks.push(c);});
      req.on("end",()=>{
        let value=""; try{value=String((JSON.parse(Buffer.concat(chunks).toString("utf8")) as {purpose?:unknown}).purpose??"");}catch{}
        const active=choosingPurpose; if(!active)return reply(409);
        if(!["setup","slow","internet"].includes(value)) return reply(400,"invalid purpose");
        choosingPurpose=undefined; purpose=value; current={phase:"starting"}; reply(204); active.resolve(value);
      }); return;
    }
    if (req.url === "/folder") {
      if (!choosing) return reply(409);
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= 4096) chunks.push(chunk);
      });
      req.on("end", () => {
        void (async () => {
          let path = "";
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { path?: unknown };
            if (typeof body.path === "string") path = body.path;
          } catch { /* invalid body falls through to validation error */ }
          const active = choosing;
          if (!active) return reply(409);
          const error = path ? await active.validate(path) : "invalid";
          if (choosing !== active) return reply(409);
          if (error) {
            if (current.phase === "choose") current = { ...current, error };
            return reply(400, error);
          }
          choosing = undefined;
          folder = path;
          current = { phase: "starting" };
          reply(204);
          active.resolve(path);
        })();
      });
      return;
    }
    if (req.url !== "/allow" && req.url !== "/deny") return reply(404);
    if (!pending || h["x-0ps-request"] !== pending.id || Date.now() >= pending.deadline) return reply(409);
    const answer = pending;
    pending = undefined;
    reply(204);
    answer.resolve(req.url === "/allow" ? "yes" : "no");
  });
  server.maxConnections = 12;
  server.requestTimeout = 10_000;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTicket();
    access = "";
    pending = undefined;
    choosing?.resolve(undefined); choosingPurpose?.resolve(undefined); choosingSettings?.resolve(undefined);
    choosing = undefined;
    current = { phase: "closed" };
    server.close();
    const cleanup = setTimeout(() => server.closeAllConnections(), 300);
    cleanup.unref();
  };
  let validUntil = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    server.on("error", close);
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Local browser unavailable");
    host = "127.0.0.1:" + addr.port;
    // Confined Linux browsers have a private /tmp. Use a private 0700
    // directory they can reach, then remove it on exchange or timeout.
    const base = process.platform === "linux" ? homedir() : tmpdir();
    dir = await mkdtemp(join(base, "0ps-support-"));
    const file = join(dir, "open.html");
    // Only a short-lived browser handoff, never the support code or a folder.
    await writeFile(file, '<!doctype html><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=http://' + host + '/#' + ticket + '"><title>0ps</title>', { mode: 0o600, flag: "wx" });
    validUntil = Date.now() + 45_000;
    expiry = setTimeout(() => { if (ticket) close(); }, 45_000);
    if (!await open(pathToFileURL(file).href)) throw new Error("Local browser unavailable");
  } catch (error) { close(); throw error; }
  return {
    show, close,
    setFolder(value) { folder = value; },
    setPurpose(value) { purpose = value; },
    setSettings(value) { settings=value; purpose=value.purpose??purpose; folder=value.areas[0]?.path??folder; },
    chooseSettings(initial,validate,signal) {
      return new Promise<PanelSettings|undefined>(resolve=>{
        if(closed||signal.aborted||choosingSettings)return resolve(undefined);
        choosingSettings={validate,resolve}; settings=initial;
        current={phase:"settings",settings:initial};
        signal.addEventListener("abort",()=>{
          if(choosingSettings?.resolve===resolve){choosingSettings=undefined;current={phase:"starting"};}
          resolve(undefined);
        },{once:true});
      });
    },
    choosePurpose(signal) {
      return new Promise<string|undefined>(resolve=>{
        if(closed||signal.aborted||choosingPurpose)return resolve(undefined);
        choosingPurpose={resolve}; current={phase:"purpose"};
        signal.addEventListener("abort",()=>{if(choosingPurpose?.resolve===resolve){choosingPurpose=undefined;current={phase:"starting"};}resolve(undefined);},{once:true});
      });
    },
    chooseFolder(suggested, suggestions, validate, signal) {
      return new Promise<string | undefined>(resolve => {
        if (closed || signal.aborted || choosing) return resolve(undefined);
        choosing = { validate, resolve };
        current = { phase: "choose", suggested, suggestions };
        signal.addEventListener("abort", () => {
          if (choosing?.resolve === resolve) {
            choosing = undefined;
            if (current.phase === "choose") current = { phase: "starting" };
          }
          resolve(undefined);
        }, { once: true });
      });
    },
    ask(view, signal) {
      return new Promise<string>(resolve => {
        // With no browser, let the terminal be the only decision source.
        if (signal.aborted || closed) return resolve("no");
        if (pending || Date.now() >= view.deadline) return resolve("no");
        const id = key();
        pending = { id, deadline: view.deadline, resolve };
        signal.addEventListener("abort", () => {
          if (pending?.id === id) pending = undefined;
          resolve("no");
        }, { once: true });
        current = { ...view, id };
      });
    },
  };
}
