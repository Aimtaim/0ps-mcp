import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, request, type IncomingMessage } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installProxyFetch, openTunnel, proxiedFetch, proxyConfigured, proxyFor } from "../src/proxy.js";
import { acceptKey, encodeFrame, wsConnect } from "../src/ws.js";

const listen = (server: Server) => new Promise<number>(resolve => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

// A proxy for the tests. Whatever name a client asks for, it connects to the
// one target on this machine, so the clients can use names that do not exist.
async function fakeProxy(t: TestContext, target: number, answer?: string) {
  const seen: { kind: string; target: string; auth?: string }[] = [];
  const proxy = createHttpServer((req, res) => {
    seen.push({ kind: req.method ?? "", target: req.url ?? "", auth: req.headers["proxy-authorization"] });
    const { host: _host, "proxy-authorization": _auth, ...headers } = req.headers;
    const url = new URL(req.url ?? "");
    const forward = request({ host: "127.0.0.1", port: target, path: url.pathname + url.search, method: req.method, headers: { ...headers, host: url.host } },
      (reply: IncomingMessage) => { res.writeHead(reply.statusCode ?? 502, reply.headers); reply.pipe(res); });
    forward.on("error", () => res.destroy());
    res.on("close", () => forward.destroy());
    req.pipe(forward);
  });
  proxy.on("connect", (req, client) => {
    seen.push({ kind: "CONNECT", target: req.url ?? "", auth: req.headers["proxy-authorization"] });
    if (answer) { client.end(answer); return; }
    const upstream = connect(target, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  const port = await listen(proxy);
  t.after(() => { proxy.closeAllConnections(); proxy.close(); });
  return { url: "http://127.0.0.1:" + port, seen };
}

test("proxy: which address goes through which proxy", () => {
  const env = { HTTPS_PROXY: "http://proxy.corp:3128", http_proxy: "plain.corp:8080", NO_PROXY: "intern.example, .lan, *.dev.example, files.example:8443, 10.1.2.3" };
  const via = (address: string, e: Record<string, string | undefined> = env) => proxyFor(new URL(address), e)?.host;
  assert.equal(via("https://gateway.0ps.ch/health"), "proxy.corp:3128");
  assert.equal(via("wss://gateway.0ps.ch/agent"), "proxy.corp:3128");
  assert.equal(via("http://example.org/"), "plain.corp:8080");
  assert.equal(via("ws://example.org/"), "plain.corp:8080");
  // The device itself and the names in NO_PROXY are reached directly.
  for (const direct of ["https://localhost:8787/", "http://127.0.0.1:11434/api", "http://[::1]:3000/", "https://app.localhost/",
    "https://intern.example/", "https://api.intern.example/", "https://printer.lan/", "https://a.dev.example/", "https://files.example:8443/", "https://10.1.2.3/"]) {
    assert.equal(via(direct), undefined, direct);
  }
  assert.equal(via("https://files.example/"), "proxy.corp:3128");
  assert.equal(via("https://notintern.example/"), "proxy.corp:3128");
  assert.equal(via("https://gateway.0ps.ch/", { ...env, no_proxy: "*", NO_PROXY: undefined }), undefined);
  assert.equal(via("https://gateway.0ps.ch/", { ALL_PROXY: "https://user:pw@secure.corp" }), "secure.corp");
  // No variable, another kind of proxy or nonsense: connect directly.
  for (const e of [{}, { HTTPS_PROXY: "" }, { HTTPS_PROXY: "socks5://proxy.corp:1080" }, { HTTPS_PROXY: "http://[" }]) assert.equal(via("https://gateway.0ps.ch/", e), undefined);
  assert.equal(proxyConfigured({}), false);
  assert.equal(proxyConfigured({ https_proxy: "http://proxy.corp:3128" }), true);
});

test("proxy: fetch is replaced once, and only when a proxy is set", t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  installProxyFetch({});
  installProxyFetch({ HTTPS_PROXY: "" });
  assert.equal(globalThis.fetch, original);
  installProxyFetch({ https_proxy: "http://proxy.corp:3128" });
  const replaced = globalThis.fetch;
  assert.notEqual(replaced, original);
  // A second way into the agent in the same process changes nothing.
  installProxyFetch({ HTTPS_PROXY: "http://other.corp:3128" });
  assert.equal(globalThis.fetch, replaced);
});

test("proxy: the WebSocket to the gateway goes through a tunnel", async t => {
  const gateway = createServer(socket => {
    socket.once("data", chunk => {
      const key = /Sec-WebSocket-Key: (.+)\r\n/.exec(chunk.toString())?.[1] ?? "";
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
      socket.write(encodeFrame(JSON.stringify({ hello: "device" })));
    });
  });
  const port = await listen(gateway);
  t.after(() => gateway.close());
  const proxy = await fakeProxy(t, port);
  const received = new Promise<string>(resolve => {
    wsConnect("ws://gateway.example.test:8080/agent?deviceId=7", resolve, () => {}, { env: { HTTP_PROXY: proxy.url.replace("//", "//kim:s%3Acret@") } })
      .then(connection => t.after(() => connection.close()));
  });
  assert.equal(await received, '{"hello":"device"}');
  assert.deepEqual(proxy.seen, [{ kind: "CONNECT", target: "gateway.example.test:8080", auth: "Basic " + Buffer.from("kim:s:cret").toString("base64") }]);

  // Without a proxy for this address nothing goes to the proxy.
  const direct = new Promise<string>(resolve => {
    wsConnect(`ws://127.0.0.1:${port}/agent`, resolve, () => {}, { env: { HTTP_PROXY: proxy.url } }).then(connection => t.after(() => connection.close()));
  });
  assert.equal(await direct, '{"hello":"device"}');
  assert.equal(proxy.seen.length, 1);
});

test("proxy: a refusal says what the proxy answered", async t => {
  const refused = await fakeProxy(t, 1, "HTTP/1.1 403 Forbidden\r\n\r\n");
  await assert.rejects(openTunnel(new URL(refused.url), "gateway.example.test", 443),
    { message: "Proxy refused the connection to gateway.example.test (403)", code: "PROXY_REFUSED" });
  const login = await fakeProxy(t, 1, "HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\n\r\n");
  await assert.rejects(wsConnect("wss://gateway.example.test/agent", () => {}, () => {}, { env: { HTTPS_PROXY: login.url } }),
    { message: /sign-in \(407\)/, code: "PROXY_SIGN_IN" });
  const closing = await fakeProxy(t, 1, "");
  await assert.rejects(openTunnel(new URL(closing.url), "gateway.example.test", 443), { message: "Proxy closed the connection", code: "PROXY_UNREACHABLE" });
  await assert.rejects(openTunnel(new URL("http://127.0.0.1:1"), "gateway.example.test", 443), { message: "Proxy connection failed", code: "PROXY_UNREACHABLE" });
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(openTunnel(new URL(refused.url), "gateway.example.test", 443, stopped.signal), /Cancelled/);

  // fetch reports these the way fetch does: "fetch failed" with the cause, and the caller's time limit as such.
  await assert.rejects(proxiedFetch({ HTTPS_PROXY: refused.url })("https://gateway.example.test/health"),
    (error: Error & { cause?: { code?: string } }) => error instanceof TypeError && error.message === "fetch failed" && error.cause?.code === "PROXY_REFUSED");
  const silent = createServer(() => { /* accepts and never answers */ });
  const port = await listen(silent);
  t.after(() => silent.close());
  const waiting = "http://127.0.0.1:" + port;
  await assert.rejects(proxiedFetch({ HTTPS_PROXY: waiting })("https://gateway.example.test/health", { signal: AbortSignal.timeout(100) }), { name: "TimeoutError" });
  const stop = new AbortController();
  const pending = assert.rejects(wsConnect("wss://gateway.example.test/agent", () => {}, () => {}, { env: { HTTPS_PROXY: waiting }, signal: stop.signal }), /Cancelled/);
  setTimeout(() => stop.abort(), 50);
  await pending;
});

test("proxy: fetch sends through the proxy and behaves like fetch", async t => {
  const calls: string[] = [];
  const service = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk)).on("end", () => {
      calls.push(`${req.method} ${req.url} ${req.headers.host} ${req.headers.authorization ?? "-"} ${Buffer.concat(chunks).toString()}`);
      if (req.url === "/moved") { res.writeHead(302, { location: "/final?x=1" }); res.end(); }
      else if (req.url === "/away") { res.writeHead(307, { location: "http://other.example.test/final" }); res.end(); }
      else if (req.url === "/empty") { res.writeHead(204); res.end(); }
      else if (req.url === "/slow") { /* never answers */ }
      else if (req.url === "/endless") {
        res.writeHead(200);
        const more = setInterval(() => res.write(Buffer.alloc(65536)), 5);
        res.once("close", () => clearInterval(more));
      }
      else if (req.url === "/headers") { res.writeHead(200); res.end(JSON.stringify(req.headers)); }
      else { res.writeHead(200, { "content-type": "application/json", "set-cookie": ["a=1", "b=2"] }); res.end(JSON.stringify({ path: req.url, method: req.method })); }
    });
  });
  const port = await listen(service);
  t.after(() => { service.closeAllConnections(); service.close(); });
  const proxy = await fakeProxy(t, port);
  const direct: string[] = [];
  const viaProxy = proxiedFetch({ HTTP_PROXY: proxy.url, NO_PROXY: "direct.example.test" },
    (async (input: unknown) => { direct.push(String(input)); return new Response("direct"); }) as typeof fetch);

  const posted = await viaProxy("http://service.example.test/api/items?page=2", { method: "POST", body: JSON.stringify({ name: "Büro" }),
    headers: { "content-type": "application/json", authorization: "Bearer device" } });
  assert.deepEqual([posted.status, posted.ok, posted.url, posted.headers.get("content-type")], [200, true, "http://service.example.test/api/items?page=2", "application/json"]);
  assert.deepEqual(await posted.json(), { path: "/api/items?page=2", method: "POST" });
  assert.deepEqual(posted.headers.getSetCookie(), ["a=1", "b=2"]);
  assert.equal(calls[0], 'POST /api/items?page=2 service.example.test Bearer device {"name":"Büro"}');
  assert.equal(proxy.seen[0].target, "http://service.example.test/api/items?page=2");

  // Redirects: followed, a post becomes a read, another site does not get the credentials.
  assert.deepEqual(await (await viaProxy("http://service.example.test/moved", { method: "POST", body: "x" })).json(), { path: "/final?x=1", method: "GET" });
  await viaProxy("http://service.example.test/away", { headers: { authorization: "Bearer device" } });
  assert.equal(calls.at(-1), "GET /final other.example.test - ");
  await assert.rejects(viaProxy("http://service.example.test/moved", { redirect: "error" }), TypeError);
  assert.equal((await viaProxy("http://service.example.test/moved", { redirect: "manual" })).status, 302);
  const empty = await viaProxy("http://service.example.test/empty");
  assert.deepEqual([empty.status, await empty.text()], [204, ""]);

  // Addresses without a proxy use the fetch of Node.js, with the arguments as given.
  assert.equal(await (await viaProxy("http://direct.example.test/x")).text(), "direct");
  assert.equal(await (await viaProxy(`http://127.0.0.1:${port}/local`)).text(), "direct");
  assert.deepEqual(direct, ["http://direct.example.test/x", `http://127.0.0.1:${port}/local`]);

  // The gateway sees the headers that the fetch of Node.js sends, and the caller's own.
  const sent = await (await viaProxy("http://service.example.test/headers", { headers: { accept: "application/json" } })).json() as Record<string, string>;
  assert.deepEqual([sent.accept, sent["user-agent"], sent["accept-language"], sent["sec-fetch-mode"], sent["accept-encoding"], sent["proxy-authorization"]],
    ["application/json", "node", "*", "cors", "identity", undefined]);
  // A post without a body states its length, as fetch does.
  const bare = await (await viaProxy("http://service.example.test/headers", { method: "POST" })).json() as Record<string, string>;
  assert.deepEqual([bare["content-length"], bare["transfer-encoding"]], ["0", undefined]);

  // A time limit ends a request that gets no answer, and one whose answer never ends.
  await assert.rejects(viaProxy("http://service.example.test/slow", { signal: AbortSignal.timeout(100) }), { name: "TimeoutError" });
  const endless = await viaProxy("http://service.example.test/endless", { signal: AbortSignal.timeout(300) });
  await assert.rejects(endless.arrayBuffer(), { name: "TimeoutError" });
  // The answer arrives in pieces: a caller that stops at its limit has read no more than that.
  const large = await viaProxy("http://service.example.test/endless"), reader = large.body!.getReader();
  let read = 0;
  while (read < 200_000) read += (await reader.read()).value?.length ?? 0;
  await reader.cancel();
  assert.ok(read < 2_000_000, String(read));
});

test("proxy: errors name no proxy password, and early bytes of the target are kept", async t => {
  const refused = await fakeProxy(t, 1, "HTTP/1.1 502 Bad Gateway\r\n\r\n");
  const withLogin = new URL(refused.url.replace("//", "//kim:s3cret-word@"));
  for (const attempt of [openTunnel(withLogin, "gateway.example.test", 443),
    wsConnect("wss://gateway.example.test/agent", () => {}, () => {}, { env: { HTTPS_PROXY: withLogin.href } }),
    proxiedFetch({ HTTPS_PROXY: withLogin.href })("https://gateway.example.test/health")]) {
    const error = await attempt.then(() => assert.fail("expected a refusal"), (reason: Error) => reason);
    assert.doesNotMatch(String(error) + String(error.stack) + String(error.cause), /s3cret|kim/);
  }
  assert.equal(refused.seen[0].auth, "Basic " + Buffer.from("kim:s3cret-word").toString("base64"));
  // Signs in the password: encoded ones are decoded, a bare "%" is taken as written.
  for (const [written, sent] of [["k%40corp:p%3Aw", "k@corp:p:w"], ["kim:100%sure", "kim:100%sure"]]) {
    await assert.rejects(openTunnel(new URL(refused.url.replace("//", `//${written}@`)), "gateway.example.test", 443), { code: "PROXY_REFUSED" });
    assert.equal(refused.seen.at(-1)?.auth, "Basic " + Buffer.from(sent).toString("base64"));
  }

  // A target that speaks first: what arrives together with the proxy's answer belongs to the target.
  const eager = createServer(socket => socket.once("data", () => socket.write("HTTP/1.1 200 Connection established\r\n\r\nhello")));
  const port = await listen(eager);
  t.after(() => eager.close());
  const socket = await openTunnel(new URL("http://127.0.0.1:" + port), "gateway.example.test", 443);
  t.after(() => socket.destroy());
  assert.equal(await new Promise<string>(resolve => socket.once("data", chunk => resolve(String(chunk))).resume()), "hello");
});

// A certificate for one name that is its own authority, made here so that no key is kept in the repository.
const der = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts), n = body.length;
  return Buffer.concat([Buffer.from([tag, ...(n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255])]), body]);
};
function certificateFor(name: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const oid = (hex: string) => der(6, Buffer.from(hex, "hex")), yes = der(1, Buffer.from([255]));
  const algorithm = der(0x30, oid("2a8648ce3d040302"));                                        // ecdsa-with-SHA256
  const subject = der(0x30, der(0x31, der(0x30, oid("550403"), der(0x0c, Buffer.from(name)))));  // CN
  const time = (at: number) => der(0x17, Buffer.from(new Date(at).toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z"));
  const body = der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, Buffer.from([1])), algorithm, subject,
    der(0x30, time(Date.now() - 3_600_000), time(Date.now() + 3_600_000)), subject, publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, der(0x30,
      der(0x30, oid("551d13"), yes, der(4, der(0x30, yes))),                                    // may sign: it signs itself
      der(0x30, oid("551d11"), der(4, der(0x30, der(0x82, Buffer.from(name))))))));            // the DNS name
  const signed = der(0x30, body, algorithm, der(3, Buffer.from([0]), sign("sha256", body, privateKey)));
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${signed.toString("base64").replace(/(.{64})/g, "$1\n")}\n-----END CERTIFICATE-----\n` };
}

test("proxy: HTTPS and WSS stay encrypted to the gateway and check its certificate", async t => {
  const { key, cert } = certificateFor("gateway.example.test");
  const gateway = createHttpsServer({ key, cert }, (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ path: req.url, host: req.headers.host, auth: req.headers.authorization }));
  });
  gateway.on("upgrade", (req, socket) => {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(String(req.headers["sec-websocket-key"]))}\r\n\r\n`);
    socket.write(encodeFrame(JSON.stringify({ hello: req.url })));
  });
  const port = await listen(gateway);
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  const proxy = await fakeProxy(t, port);
  const folder = await mkdtemp(join(tmpdir(), "0ps-proxy-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, "authority.pem"), cert);

  // A fresh process, as on a device: the proxy from the environment, the authority the way Node.js takes extra ones.
  const script = `
    import { proxiedFetch } from ${JSON.stringify(new URL("../src/proxy.js", import.meta.url).href)};
    import { wsConnect } from ${JSON.stringify(new URL("../src/ws.js", import.meta.url).href)};
    const out = {};
    const viaProxy = proxiedFetch(process.env, () => { throw new Error("went around the proxy"); });
    try {
      const answer = await viaProxy(process.argv[1] + "/health?x=1", { headers: { authorization: "Bearer device" } });
      out.fetch = [answer.status, await answer.json()];
    } catch (error) { out.fetch = String(error.cause?.code ?? error.cause ?? error); }
    try {
      out.socket = await new Promise((resolve, reject) => {
        wsConnect(process.argv[1].replace("https", "wss") + "/agent?deviceId=7", resolve, () => {}).catch(reject);
      });
    } catch (error) { out.socket = String(error.code ?? error); }
    console.log(JSON.stringify(out));
    process.exit(0);`;
  const run = (address: string, authority: boolean) => new Promise<{ fetch: unknown; socket: unknown }>((resolve, reject) => {
    execFile(process.execPath, ["--input-type=module", "-e", script, address], { timeout: 30_000, env: { ...process.env, HTTPS_PROXY: proxy.url,
      NO_PROXY: "", ALL_PROXY: "", NODE_EXTRA_CA_CERTS: authority ? join(folder, "authority.pem") : "" } },
    (error, stdout, stderr) => error ? reject(new Error(stderr || String(error))) : resolve(JSON.parse(stdout)));
  });

  assert.deepEqual(await run("https://gateway.example.test", true), {
    fetch: [200, { path: "/health?x=1", host: "gateway.example.test", auth: "Bearer device" }], socket: '{"hello":"/agent?deviceId=7"}' });
  assert.deepEqual(proxy.seen.map(entry => entry.kind + " " + entry.target), ["CONNECT gateway.example.test:443", "CONNECT gateway.example.test:443"]);
  // The proxy cannot stand in for the gateway: an unknown authority and a certificate for another name are refused.
  assert.deepEqual(await run("https://gateway.example.test", false), { fetch: "DEPTH_ZERO_SELF_SIGNED_CERT", socket: "DEPTH_ZERO_SELF_SIGNED_CERT" });
  assert.deepEqual(await run("https://other.example.test", true), { fetch: "ERR_TLS_CERT_ALTNAME_INVALID", socket: "ERR_TLS_CERT_ALTNAME_INVALID" });
});
