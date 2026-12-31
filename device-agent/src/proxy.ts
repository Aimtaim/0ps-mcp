// HTTP proxy support for the agent's two kinds of connections: the WebSocket
// to the gateway and its HTTPS requests. In a network that only lets a proxy
// out, neither worked. Node.js has no proxy support for raw sockets, and for
// fetch only from 22.21 and only when it is switched on at process start.
//
// The proxy is taken from HTTPS_PROXY, HTTP_PROXY, ALL_PROXY and NO_PROXY, in
// capitals or small letters, like curl and npm do. Connections to HTTPS and
// WSS targets go through a tunnel (CONNECT) and stay encrypted end to end.
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, isIP, type Socket } from "node:net";
import { Readable } from "node:stream";
import { connect as tlsConnect } from "node:tls";

type Env = Record<string, string | undefined>;
const variable = (env: Env, ...names: string[]) => {
  for (const name of names) { const value = env[name] ?? env[name.toLowerCase()]; if (value) return value; }
  return undefined;
};

/** True when any proxy variable is set. */
export const proxyConfigured = (env: Env = process.env) => !!variable(env, "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY");

/** The proxy for a target. undefined: connect directly. */
export function proxyFor(target: URL, env: Env = process.env): URL | undefined {
  const secure = target.protocol === "https:" || target.protocol === "wss:";
  const value = variable(env, secure ? "HTTPS_PROXY" : "HTTP_PROXY", "ALL_PROXY");
  if (!value) return undefined;
  const host = target.hostname.replace(/^\[|\]$/g, "").toLowerCase(), port = target.port || (secure ? "443" : "80");
  // The device itself is never reached through a proxy.
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host)) return undefined;
  for (const entry of (variable(env, "NO_PROXY") ?? "").split(",")) {
    const rule = entry.trim().toLowerCase();
    if (rule === "*") return undefined;
    // "example.com", ".example.com" and "*.example.com" cover the name and its subdomains. A port narrows the rule.
    const parts = rule.split(":"), withPort = parts.length === 2 && /^\d+$/.test(parts[1]);
    const name = (withPort ? parts[0] : rule).replace(/^\*?\./, "").replace(/^\[|\]$/g, "");
    if (name && (host === name || host.endsWith("." + name)) && (!withPort || parts[1] === port)) return undefined;
  }
  try {
    const proxy = new URL(value.includes("://") ? value : "http://" + value);
    return proxy.protocol === "http:" || proxy.protocol === "https:" ? proxy : undefined;
  } catch { return undefined; }
}

const proxyPort = (proxy: URL) => Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
// A password with a bare "%" is taken as written.
const plain = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };
const credentials = (proxy: URL) => proxy.username
  ? "Basic " + Buffer.from(plain(proxy.username) + ":" + plain(proxy.password)).toString("base64")
  : undefined;

/**
 * A connection to host:port through the proxy. The proxy only sees the name and the port.
 * The socket is handed over paused, so nothing the target sends early is lost.
 */
export function openTunnel(proxy: URL, host: string, port: number, signal?: AbortSignal): Promise<Socket> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Cancelled"));
    const secure = proxy.protocol === "https:";
    const socket: Socket = secure
      ? tlsConnect({ host: proxy.hostname, port: proxyPort(proxy), servername: proxy.hostname })
      : netConnect(proxyPort(proxy), proxy.hostname);
    let head = Buffer.alloc(0), settled = false;
    const finish = () => {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      socket.off("data", read).off("error", broken).off("close", closed);
    };
    // The code tells the caller what to say. No message carries the proxy address, which can hold a password.
    const fail = (reason: string, code?: string) => {
      if (!settled) { finish(); socket.destroy(); reject(Object.assign(new Error(reason), code ? { code } : {})); }
    };
    const cancel = () => fail("Cancelled"), broken = () => fail("Proxy connection failed", "PROXY_UNREACHABLE"),
      closed = () => fail("Proxy closed the connection", "PROXY_UNREACHABLE");
    const timer = setTimeout(() => fail("Proxy did not answer", "PROXY_TIMEOUT"), 15_000);
    timer.unref?.();
    const read = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) { if (head.length > 16_384) fail("Proxy answer too large", "PROXY_REFUSED"); return; }
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(head.subarray(0, end).toString("latin1"))?.[1];
      if (status !== "200") {
        return status === "407" ? fail("Proxy asks for a sign-in (407). Put user and password into the proxy address.", "PROXY_SIGN_IN")
          : fail(`Proxy refused the connection to ${host} (${status ?? "no status"})`, "PROXY_REFUSED");
      }
      finish();
      socket.pause();
      const rest = head.subarray(end + 4);
      if (rest.length) socket.unshift(rest);
      resolve(socket);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    socket.on("data", read).once("error", broken).once("close", closed);
    socket.once(secure ? "secureConnect" : "connect", () => {
      const target = (host.includes(":") ? `[${host}]` : host) + ":" + port, auth = credentials(proxy);
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ""}\r\n`);
    });
  });
}

async function send(proxy: URL, url: URL, method: string, headers: Headers, body: Buffer | undefined, signal?: AbortSignal): Promise<Response> {
  const secure = url.protocol === "https:", host = url.hostname.replace(/^\[|\]$/g, "");
  let tunnel: Socket | undefined;
  if (secure) {
    try { tunnel = await openTunnel(proxy, host, Number(url.port) || 443, signal); }
    // As fetch reports it: the signal's own reason for a stop, "fetch failed" with the cause for the rest.
    catch (error) { throw signal?.aborted ? signal.reason : new TypeError("fetch failed", { cause: error }); }
  }
  return new Promise((resolve, reject) => {
    const fields: Record<string, string> = {};
    headers.forEach((value, name) => { fields[name] = value; });
    if (body || method === "POST" || method === "PUT" || method === "PATCH") fields["content-length"] = String(body?.length ?? 0);
    const auth = credentials(proxy);
    const request = secure
      // No agent here: Node.js only uses createConnection when there is none.
      ? httpsRequest({ host, port: Number(url.port) || 443, defaultPort: 443, path: url.pathname + url.search, method, headers: fields,
        createConnection: () => tlsConnect({ socket: tunnel, host, ...(isIP(host) ? {} : { servername: host }) }) })
      // Plain HTTP is handed to the proxy with the full address.
      : (proxy.protocol === "https:" ? httpsRequest : httpRequest)({ host: proxy.hostname, port: proxyPort(proxy), path: url.href, method, agent: false,
        headers: { ...fields, host: url.host, ...(auth ? { "proxy-authorization": auth } : {}) } });
    let incoming: IncomingMessage | undefined;
    const cancel = () => {
      const reason = signal?.reason instanceof Error ? signal.reason : new Error("Cancelled");
      incoming?.destroy(reason);
      request.destroy(reason);
    };
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    const done = () => signal?.removeEventListener("abort", cancel);
    request.once("error", error => { done(); reject(signal?.aborted ? error : new TypeError("fetch failed", { cause: error })); });
    request.once("response", message => {
      incoming = message;
      message.once("close", done);
      const answer = new Headers(), status = message.statusCode ?? 502;
      for (let i = 0; i + 1 < message.rawHeaders.length; i += 2) {
        try { answer.append(message.rawHeaders[i], message.rawHeaders[i + 1]); } catch { /* not a valid header */ }
      }
      try {
        const empty = method === "HEAD" || status === 204 || status === 205 || status === 304;
        if (empty) message.resume();
        // Passed on as it arrives, like fetch: a caller that stops at its size limit never holds more than that.
        const response = new Response(empty ? null : Readable.toWeb(message) as unknown as ReadableStream<Uint8Array>,
          { status, statusText: message.statusMessage, headers: answer });
        Object.defineProperty(response, "url", { value: url.href });
        resolve(response);
      } catch (error) {
        message.destroy();
        reject(new TypeError("fetch failed", { cause: error }));
      }
    });
    request.end(body);
  });
}

const nodeFetch = globalThis.fetch;
/**
 * Makes fetch follow the proxy variables, once per process and only when one is set.
 * Every way into the agent calls this: the command line, an updated agent that resumes, and 0ps Connect.
 */
export function installProxyFetch(env: Env = process.env) {
  if (proxyConfigured(env) && globalThis.fetch === nodeFetch) globalThis.fetch = proxiedFetch(env, nodeFetch);
}

/** A fetch that sends through the proxy where one applies and is Node's fetch otherwise. */
export function proxiedFetch(env: Env = process.env, direct: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const first = new Request(input as Parameters<typeof fetch>[0] & (string | URL | Request), init);
    let url = new URL(first.url);
    if (!proxyFor(url, env)) return direct(input, init);
    const headers = new Headers(first.headers);
    // What Node's fetch adds by itself, so the gateway sees the same request either way. The answer is asked for unpacked.
    for (const [name, value] of [["accept", "*/*"], ["accept-language", "*"], ["sec-fetch-mode", "cors"], ["user-agent", "node"], ["accept-encoding", "identity"]]) {
      if (!headers.has(name)) headers.set(name, value);
    }
    let method = first.method, body = first.body ? Buffer.from(await first.arrayBuffer()) : undefined;
    // The caller's own signal. The copy inside the Request above stops following it once that Request is collected,
    // which can happen while the answer is still being read.
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined) ?? undefined;
    for (let hop = 0; ; hop++) {
      const proxy = proxyFor(url, env);
      const response = proxy ? await send(proxy, url, method, headers, body, signal)
        : await direct(url, { method, headers, body, signal, redirect: "manual" });
      const location = response.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(response.status) || !location || first.redirect === "manual") return response;
      await response.body?.cancel().catch(() => {});
      if (first.redirect === "error" || hop >= 10) throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
      const next = new URL(location, url);
      // As fetch does: another site does not get the credentials, and a form post becomes a read.
      if (next.origin !== url.origin) { headers.delete("authorization"); headers.delete("cookie"); }
      if (response.status === 303 || (response.status !== 307 && response.status !== 308 && method === "POST")) {
        method = "GET";
        body = undefined;
        headers.delete("content-type");
      }
      url = next;
    }
  };
}
