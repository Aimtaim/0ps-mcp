// Minimales RFC6455 WebSocket (Text-Frames) ohne Dependencies.
// Client kann ws:// und wss:// (TLS, fuer https://gateway.0ps.ch noetig).
import { createHash, randomBytes } from "node:crypto";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { openTunnel, proxyFor } from "./proxy.js";

export function acceptKey(key: string): string {
  return createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
}

export function encodeRawFrame(payload: Buffer, opcode: number, mask = false): Buffer {
  const len = payload.length;
  let head: Buffer;
  if (len < 126) head = Buffer.from([0x80 | opcode, (mask ? 0x80 : 0) | len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = (mask ? 0x80 : 0) | 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = (mask ? 0x80 : 0) | 127; head.writeBigUInt64BE(BigInt(len), 2); }
  if (!mask) return Buffer.concat([head, payload]);
  const key = randomBytes(4);
  const masked = Buffer.from(payload.map((b, i) => b ^ key[i % 4]));
  return Buffer.concat([head, key, masked]);
}

export function encodeFrame(text: string, mask = false): Buffer {
  return encodeRawFrame(Buffer.from(text), 0x1, mask);
}

export class FrameParser {
  constructor(private maxFrameBytes = Infinity) {}
  buf = Buffer.alloc(0);
  // A message may arrive in several frames (RFC 6455, 5.4): a first frame
  // without FIN, then continuation frames. A proxy between gateway and device
  // is allowed to split a message this way. Collect the pieces and hand out
  // the complete message under the opcode of its first frame.
  private parts: Buffer[] | null = null;
  private partsOpcode = 0;
  private partsBytes = 0;
  push(chunk: Buffer): { opcode: number; payload: Buffer }[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: { opcode: number; payload: Buffer }[] = [];
    for (;;) {
      if (this.buf.length < 2) break;
      const fin = (this.buf[0] & 0x80) !== 0;
      const opcode = this.buf[0] & 0x0f;
      const masked = (this.buf[1] & 0x80) !== 0;
      let len = this.buf[1] & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) break; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) break; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      if (len > this.maxFrameBytes) throw new Error("Frame too large");
      const keyOff = off; if (masked) off += 4;
      if (this.buf.length < off + len) break;
      let payload = this.buf.subarray(off, off + len);
      if (masked) { const k = this.buf.subarray(keyOff, keyOff + 4); payload = Buffer.from(payload.map((b, i) => b ^ k[i % 4])); }
      const data = Buffer.from(payload);
      this.buf = this.buf.subarray(off + len);
      // Control frames (close, ping, pong) are never split and may arrive
      // between the pieces of a message.
      if (opcode >= 8) { out.push({ opcode, payload: data }); continue; }
      if (opcode === 0) {
        if (!this.parts) throw new Error("Unexpected continuation frame");
        this.parts.push(data);
        this.partsBytes += data.length;
      } else {
        if (this.parts) throw new Error("Unfinished fragmented message");
        if (fin) { out.push({ opcode, payload: data }); continue; }
        this.parts = [data];
        this.partsOpcode = opcode;
        this.partsBytes = data.length;
      }
      // The limit applies to the whole message, not to each piece.
      if (this.partsBytes > this.maxFrameBytes) throw new Error("Frame too large");
      if (fin) {
        out.push({ opcode: this.partsOpcode, payload: Buffer.concat(this.parts) });
        this.parts = null;
      }
    }
    return out;
  }
}

export function attachWs(socket: Socket, onText: (t: string) => void, onClose: () => void) {
  const parser = new FrameParser();
  socket.on("data", (chunk: Buffer) => {
    let frames: ReturnType<FrameParser["push"]>;
    // A malformed sequence ends the connection. The close event reports it.
    try { frames = parser.push(chunk); } catch { socket.destroy(); return; }
    for (const f of frames) {
      if (f.opcode === 1) onText(f.payload.toString());
      else if (f.opcode === 9) socket.write(Buffer.from([0x8a, 0])); // pong (wie bisher)
      else if (f.opcode === 8) { socket.end(); onClose(); }
    }
  });
  socket.on("close", onClose);
  socket.on("error", onClose);
  return { send: (msg: unknown) => socket.write(encodeFrame(JSON.stringify(msg))), close: () => socket.destroy() };
}

// --- Client ---

export interface WsEndpoint { secure: boolean; hostname: string; port: number; path: string }

/** Reine URL-Zerlegung (testbar): wss = TLS/443, ws = klar/80. */
export function wsEndpoint(urlStr: string): WsEndpoint {
  const url = new URL(urlStr);
  if (!["ws:", "wss:"].includes(url.protocol)) throw new Error("Invalid WebSocket scheme");
  const secure = url.protocol === "wss:";
  return {
    secure,
    hostname: url.hostname.replace(/^\[|\]$/g, ""),
    port: Number(url.port || (secure ? 443 : 80)),
    path: url.pathname + url.search,
  };
}

/** Exponentielles Reconnect-Backoff 1s..30s mit Jitter (testbar). */
export function reconnectDelayMs(currentMs: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, Math.max(1_000, currentMs || 1_000));
  return Math.round(base + random() * Math.min(1_000, base * 0.25));
}
export function nextBackoffMs(currentMs: number): number {
  return Math.min(30_000, Math.max(1_000, (currentMs || 1_000) * 2));
}

type WsOptions = { signal?: AbortSignal; maxFrameBytes?: number; env?: Record<string, string | undefined> };

/** Connects directly, or through the proxy that the environment names for this address. */
export function wsConnect(urlStr: string, onText: (t: string) => void, onClose: () => void,
    options: WsOptions = {}): Promise<{ send(m: unknown): void; close(): void }> {
  const proxy = proxyFor(new URL(urlStr), options.env);
  if (!proxy) return wsOpen(urlStr, onText, onClose, options);
  const ep = wsEndpoint(urlStr);
  return openTunnel(proxy, ep.hostname, ep.port, options.signal).then(tunnel => wsOpen(urlStr, onText, onClose, options, tunnel));
}

function wsOpen(urlStr: string, onText: (t: string) => void, onClose: () => void,
    options: WsOptions, tunnel?: Socket): Promise<{ send(m: unknown): void; close(): void }> {
  return new Promise((resolveP, rejectP) => {
    if (options.signal?.aborted) { tunnel?.destroy(); return rejectP(new Error("Cancelled")); }
    const ep = wsEndpoint(urlStr);
    const url = new URL(urlStr);
    const key = randomBytes(16).toString("base64");
    const socket: Socket = ep.secure
      ? tlsConnect(tunnel ? { socket: tunnel, servername: ep.hostname } : { host: ep.hostname, port: ep.port, servername: ep.hostname })
      : tunnel ?? netConnect(ep.port, ep.hostname);
    const cancel = () => socket.destroy();
    options.signal?.addEventListener("abort", cancel, { once:true });
    const upgrade = () => {
      socket.write(`GET ${ep.path} HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    };
    // A plain tunnel is already connected. It arrives paused and flows once the listeners below are in place.
    if (tunnel && !ep.secure) { upgrade(); tunnel.resume(); }
    else socket.once(ep.secure ? "secureConnect" : "connect", upgrade);
    let handshook = false;
    let closed = false;
    const fireClose = () => { if (!closed) { closed = true; onClose(); } };
    const handshakeTimer = setTimeout(() => {
      if (!handshook) { socket.destroy(); rejectP(new Error("websocket handshake timeout")); fireClose(); }
    }, 15_000);
    handshakeTimer.unref?.();
    let handshakeBuf = Buffer.alloc(0);
    const parser = new FrameParser(options.maxFrameBytes);
    const handleFrames = (chunk: Buffer) => {
      let frames: ReturnType<FrameParser["push"]>;
      try { frames = parser.push(chunk); } catch { socket.destroy(); fireClose(); return; }
      for (const f of frames) {
        if (f.opcode === 1) onText(f.payload.toString());
        else if (f.opcode === 9) socket.write(encodeRawFrame(f.payload, 0xa, true)); // pong, maskiert
        else if (f.opcode === 8) { socket.destroy(); fireClose(); }
      }
    };
    socket.on("data", (chunk: Buffer) => {
      if (!handshook) {
        handshakeBuf = Buffer.concat([handshakeBuf, chunk]);
        const idx = handshakeBuf.indexOf("\r\n\r\n");
        const fail = (reason: string) => {
          clearTimeout(handshakeTimer);
          socket.destroy();
          rejectP(new Error(reason));
        };
        if ((idx < 0 ? handshakeBuf.length : idx) > 32768) return fail("WebSocket header too large");
        if (idx < 0) return;
        const [status, ...fields] = handshakeBuf.subarray(0, idx).toString("latin1").split("\r\n");
        const headers = new Headers();
        for (const field of fields) {
          const at = field.indexOf(":");
          if (at < 1) return fail("Invalid WebSocket header");
          try { headers.append(field.slice(0, at), field.slice(at + 1).trim()); }
          catch { return fail("Invalid WebSocket header"); }
        }
        if (!/^HTTP\/1\.1 101(?: |$)/.test(status) ||
            headers.get("upgrade")?.toLowerCase() !== "websocket" ||
            !headers.get("connection")?.toLowerCase().split(",").some(v => v.trim() === "upgrade") ||
            headers.get("sec-websocket-accept") !== acceptKey(key) ||
            headers.has("sec-websocket-extensions") || headers.has("sec-websocket-protocol")) {
          return fail("WebSocket upgrade rejected");
        }
        handshook = true;
        clearTimeout(handshakeTimer);
        resolveP({ send: (m) => socket.write(encodeFrame(JSON.stringify(m), true)), close: () => socket.destroy() });
        const rest = handshakeBuf.subarray(idx + 4);
        handshakeBuf = Buffer.alloc(0);
        if (rest.length) queueMicrotask(() => handleFrames(rest));
        return;
      }
      handleFrames(chunk);
    });
    socket.on("error", (e) => { if (!handshook) { clearTimeout(handshakeTimer); rejectP(e); } fireClose(); });
    socket.on("close", () => {
      options.signal?.removeEventListener("abort", cancel);
      clearTimeout(handshakeTimer);
      if (!handshook) rejectP(new Error("Connection closed before WebSocket upgrade"));
      fireClose();
    });
  });
}

// One timer per authenticated socket. The gateway already auto-responds
// to this exact JSON ping without waking the Durable Object.
export function startHeartbeat(ping: () => void, expire: () => void) {
  const interval = 10_000, retry = 3_000;
  // The first probe and its retry each get one response window.
  const deadline = interval + 2 * retry;
  let lastReply = Date.now();
  let probes = 0, sentAt = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  function stop() {
    stopped = true;
    clearTimeout(timer);
  }
  function stale() {
    if (stopped) return true;
    // A suspended machine may have buffered inbound frames before its
    // timers get a chance to run. Re-establish the session before use.
    if (Date.now() - lastReply < deadline) return false;
    stop();
    expire();
    return true;
  }
  function tick() {
    if (stale()) return;
    // Count attempts even when the wall clock moves backwards.
    if (probes === 2) { stop(); expire(); return; }
    probes++;
    sentAt = Date.now();
    timer = setTimeout(tick, retry);
    ping();
  }
  timer = setTimeout(tick, interval);
  return {
    stop, stale,
    pong() {
      if (!probes || stale()) return;
      lastReply = Date.now();
      // A reply to a retry cannot be attributed to either probe.
      const rtt = probes===1 && lastReply>=sentAt ? lastReply-sentAt : undefined;
      probes = 0;
      clearTimeout(timer);
      timer = setTimeout(tick, interval);
      return rtt;
    },
  };
}
