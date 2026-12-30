import { test } from "node:test";
import assert from "node:assert/strict";
import { loginComparisonBlock } from "../src/format.js";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { helpText, LANGUAGES, parseArgs } from "../src/cli.js";
import {
  getSession, LoginError, logoutSession, pairWithSession, pollGoogleSession,
  startGoogleTerminal, startOtp, unpairDevice, verifyOtp, type LoginFetchFn,
} from "../src/login.js";

function fakeFetch(
  responses: { status: number; body: unknown }[],
  seen?: { url: string; method: string; headers: Record<string, string>; body?: string }[],
): LoginFetchFn {
  let i = 0;
  return async (url, init) => {
    seen?.push({ url, method: init.method, headers: init.headers, body: init.body });
    const r = responses[Math.min(i++, responses.length - 1)];
    return { ok: r.status < 300, status: r.status, json: async () => r.body };
  };
}

test("CLI: login/logout/--email, Hilfe nennt beide", () => {
  assert.equal(parseArgs(["login"]).command, "login");
  assert.equal(parseArgs(["logout"]).command, "logout");
  assert.equal(parseArgs(["login", "--email", "a@example.test"]).email, "a@example.test");
  assert.equal(parseArgs(["login", "--email=a@example.test"]).email, "a@example.test");
  assert.match(helpText(), /0ps login/);
  assert.match(helpText(), /0ps logout/);
});

test("OTP: start + verify liefert Session, Code nur im Verify-Body", async () => {
  const seen: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const fetchFn = fakeFetch([
    { status: 200, body: { challengeId: "ch1", expiresInSec: 600 } },
    { status: 200, body: { sessionToken: "sess", email: "a@example.test", method: "otp", expiresAt: 123 } },
  ], seen);
  const start = await startOtp(fetchFn, "https://gw", "a@example.test");
  assert.equal(start.challengeId, "ch1");
  const session = await verifyOtp(fetchFn, "https://gw", "ch1", "a@example.test", "424242");
  assert.deepEqual(session, { token: "sess", email: "a@example.test", method: "otp", expiresAt: 123 });
  assert.equal(seen[0].url, "https://gw/auth/otp/start");
  assert.equal(seen[1].url, "https://gw/auth/otp/verify");
  assert.deepEqual(JSON.parse(seen[0].body!), { email: "a@example.test", lang: "en" });
  assert.deepEqual(JSON.parse(seen[1].body!), {
    challengeId: "ch1", email: "a@example.test", code: "424242", terminalFactor: true,
  });
  await assert.rejects(
    verifyOtp(fakeFetch([{ status: 401, body: { code: "OTP_INVALID" } }]),
      "https://gw", "ch1", "a@example.test", "000000"),
    (e: unknown) => e instanceof LoginError && e.code === "otp_invalid");
});

test("OTP: send only the selected 0ps locale and email for all ten languages", async () => {
  const email = "mail@example.invalid";
  const languages = LANGUAGES.map(({ code }) => code);
  assert.equal(languages.length, 10);
  for (const lang of languages) {
    const seen = [];
    const fetchFn = fakeFetch([{ status: 200, body: { challengeId: "test", expiresInSec: 600 } }], seen);
    await startOtp(fetchFn, "https://gateway.invalid", email, lang);
    assert.equal(seen.length, 1);
    assert.deepEqual(JSON.parse(seen[0].body), { email, lang });
  }
});

test("OTP login honours flag, environment, profile and system locale before falling back to English", t => {
  const home = mkdtempSync(join(tmpdir(), "ops-mail-lang-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = join(home, "profile.json");
  const mock = join(home, "mail.mjs");
  const email = "mail@example.invalid";
  // Stop at the first request, without opening a socket or requesting a code.
  writeFileSync(mock, `
    process.stdin.isTTY = process.stderr.isTTY = true;
    globalThis.fetch = async (url, init) => {
      console.log(JSON.stringify([url, init.method, JSON.parse(init.body)]));
      return Response.json({}, {status: 404});
    };
  `);
  const run = (expected: string, saved?: string, override?: string, flag?: string, locale = "fr_CH.UTF-8") => {
    writeFileSync(config, JSON.stringify({ language: saved, gateway: "https://gateway.invalid" }));
    const result = spawnSync(process.execPath, ["--import", pathToFileURL(mock).href,
      fileURLToPath(new URL("../src/agent.js", import.meta.url)), "login", "--email", email,
      "--config", config, ...(flag ? ["--lang", flag] : [])], {
      cwd: home, timeout: 10000, encoding: "utf8",
      env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, SystemRoot: process.env.SystemRoot,
        NO_COLOR: "1", OPS_NO_UPDATE_CHECK: "1", OPS_LANG: override, LANG: locale },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), ["https://gateway.invalid/auth/otp/start", "POST", { email, lang: expected }]);
  };
  run("ja", "it", "pt", "ja");
  run("pt", "it", "pt_BR");
  run("it", "it");
  run("fr");
  run("en", "invalid", "invalid", undefined, "C.UTF-8");
});

test("Flag aus (404): klare not_enabled-Meldung mit Browser-Fallback", async () => {
  const fetchFn = fakeFetch([{ status: 404, body: { code: "NOT_FOUND" } }]);
  await assert.rejects(startOtp(fetchFn, "https://gw", "a@example.test"),
    (e: unknown) => e instanceof LoginError && e.code === "not_enabled" &&
      /nicht aktiviert/.test(e.message) && /Browser-Kopplung/.test(e.message));
  await assert.rejects(startGoogleTerminal(fetchFn, "https://gw"),
    (e: unknown) => e instanceof LoginError && e.code === "not_enabled");
  await assert.rejects(getSession(fetchFn, "https://gw", "tok"),
    (e: unknown) => e instanceof LoginError && e.code === "not_enabled");
});

test("Google-Terminal: start + pending/approved Polling", async () => {
  const fetchFn = fakeFetch([
    { status: 200, body: { flowToken: "ft", authUrl: "/auth/google?terminalFlow=abc", expiresInSec: 600, intervalSec: 1 } },
    { status: 200, body: { status: "pending", intervalSec: 1 } },
    { status: 200, body: { status: "approved", sessionToken: "sess", email: "a@example.test", method: "google", expiresAt: 99 } },
  ]);
  const start = await startGoogleTerminal(fetchFn, "https://gw");
  assert.equal(start.authUrl, "https://gw/auth/google?terminalFlow=abc");
  const sleeps: number[] = [];
  const session = await pollGoogleSession(
    { fetchFn, sleep: async (ms) => { sleeps.push(ms); } }, "https://gw", start);
  assert.equal(session.method, "google");
  assert.deepEqual(sleeps, [1000, 1000]);
  await assert.rejects(
    pollGoogleSession(
      { fetchFn: fakeFetch([{ status: 200, body: { status: "expired" } }]),
        sleep: async () => {} },
      "https://gw", start),
    /abgelaufen/);
});


const terminalPath = "/auth/terminal/confirm?id=otp_0123456789abcdefGH-_12";
const secondFactor = {
  status: "factor_required", authUrl: terminalPath, comparisonCode: "007120",
  flowToken: "fixture-flow", intervalSec: 3, expiresInSec: 300,
};
const approvedOtp = {
  status: "approved", method: "otp", email: "a@example.test", sessionToken: "fixture-session", expiresAt: 123,
};

test("OTP 202: only the public link and comparison number reach the browser prompt", async () => {
  const calls: { url: string; method: string; headers: Record<string,string>; body?: string }[] = [];
  const fetchFn = fakeFetch([
    { status: 202, body: secondFactor },
    { status: 200, body: { status: "pending" } },
    { status: 200, body: approvedOtp },
  ], calls);
  const steps: string[] = [];
  const session = await verifyOtp(fetchFn, "https://gw/mcp", "challenge", "A@example.test", "456123", {
    async confirm(...args) {
      assert.equal(calls.length, 1);
      assert.deepEqual(args, ["https://gw" + terminalPath, "007120"]);
      steps.push("confirm");
    },
    async sleep(ms) { steps.push("sleep " + ms); },
  });
  assert.deepEqual(steps, ["confirm", "sleep 3000", "sleep 3000"]);
  assert.deepEqual(session, { method: "otp", token: "fixture-session", email: "a@example.test", expiresAt: 123 });
  assert.deepEqual(JSON.parse(calls[0].body!), {
    challengeId: "challenge", email: "A@example.test", code: "456123", terminalFactor: true,
  });
  for (const call of calls.slice(1)) {
    assert.equal(call.method, "POST");
    assert.equal(call.url, "https://gw/auth/terminal/google/poll");
    assert.deepEqual(JSON.parse(call.body!), { flowToken: "fixture-flow" });
    assert.equal(call.headers.authorization, undefined);
  }
});

test("OTP 202: invalid URLs, mixed sessions and malformed factors stop before the browser", async () => {
  let prompts = 0;
  const paths = ["https://other.invalid"+terminalPath, "https://gw"+terminalPath,
    "//other.invalid"+terminalPath, terminalPath+"&token=hidden", terminalPath+"#fragment",
    terminalPath.slice(0,-1), terminalPath+"a", terminalPath.replace("otp_", "bad_"),
    terminalPath.replace("_0", "_%"), "/auth/google?terminalFlow=abc"];
  for (const patch of [...paths.map(authUrl => ({authUrl})),
      {comparisonCode:undefined}, {comparisonCode:"00001"}, {comparisonCode:"0000000"},
      {comparisonCode:123456}, {comparisonCode:"0123a5"}, {status:"approved"},
      {flowToken:""}, {sessionToken:"hidden"}, {expiresInSec:0}, {intervalSec:0}]) {
    const fetchFn = fakeFetch([{status:202, body:{...secondFactor, ...patch}}]);
    await assert.rejects(verifyOtp(fetchFn,"https://gw","c","a@example.test","456123",
      {async confirm(){prompts++;}}), {code:"bad_response"});
  }
  assert.equal(prompts, 0);
});

test("OTP approval binds the method and account and never reflects provider tokens on errors", async () => {
  const run = (body: unknown, status = 200) => verifyOtp(fakeFetch([
    {status:202,body:secondFactor}, {status,body},
  ]), "https://gw", "c", "a@example.test", "456123", {async confirm(){}, async sleep(){}});
  for (const patch of [{method:undefined},{method:"google"},{method:"unknown"},
      {email:"other@example.test"},{sessionToken:undefined}]) {
    await assert.rejects(run({...approvedOtp,...patch}), {code:"bad_response"});
  }
  await assert.rejects(run({status:"consumed"}), /abgebrochen/);
  await assert.rejects(run({status:"expired"}), /Anmeldung ist abgelaufen/);
  for (const promise of [() => run({status:"fixture-flow"}), () => run({error:"fixture-session"}, 403)]) {
    await assert.rejects(promise(), (e: unknown) => e instanceof LoginError && !/fixture-/.test(e.message));
  }
  let clock = 0;
  await assert.rejects(verifyOtp(fakeFetch([{status:202,body:secondFactor}]), "https://gw", "c", "a@example.test", "456123", {
    async confirm(){}, now:()=>clock, async sleep(){clock=300000;},
  }), {code:"expired"});
});

test("Google requests terminal factors and checks optional six-digit comparison numbers", async () => {
  const body = {flowToken:"fixture-flow",authUrl:"/auth/google?terminalFlow=public",comparisonCode:"000071"};
  const start = await startGoogleTerminal(async (url, init) => {
    assert.equal(url,"https://gw/auth/terminal/google/start");
    assert.deepEqual(JSON.parse(init.body!), {terminalFactor:true});
    return Response.json(body);
  }, "https://gw");
  assert.equal(start.comparisonCode,"000071");
  for (const comparisonCode of ["123", "1234567", 123456, null, "12345a"]) {
    await assert.rejects(startGoogleTerminal(fakeFetch([{status:200, body:{...body,comparisonCode}}]),"https://gw"),
      {code:"bad_response"});
  }
  await assert.rejects(pollGoogleSession({
    fetchFn:fakeFetch([{status:200,body:approvedOtp}]),async sleep(){},
  }, "https://gw", start), {code:"bad_response"});
});

test("Session pruefen, Logout best effort, direkt koppeln mit Bearer", async () => {
  const seen: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const fetchFn = fakeFetch([
    { status: 200, body: { email: "a@example.test", method: "otp", expiresAt: 5 } },
    { status: 401, body: { code: "UNAUTHORIZED" } },
    { status: 200, body: { ok: true, revoked: true } },
    { status: 200, body: { deviceToken: "dt", deviceId: "dev1", scopes: ["read"], allowedDirs: ["/docs"], permissionMode: "ask" } },
  ], seen);
  assert.equal((await getSession(fetchFn, "https://gw", "sess"))?.email, "a@example.test");
  assert.equal(await getSession(fetchFn, "https://gw", "alt"), null);
  assert.equal(await logoutSession(fetchFn, "https://gw", "sess"), true);
  const paired = await pairWithSession(fetchFn, "https://gw", "sess", {
    deviceId: "dev1", name: "PC", os: "linux",
    allowedDirs: ["/docs"], scopes: ["read", "write"], permissionMode: "ask",
  });
  assert.equal(paired.deviceToken, "dt");
  assert.deepEqual(paired.scopes, ["read"]);
  assert.deepEqual(seen.map((c) => c.headers.authorization),
    ["Bearer sess", "Bearer alt", "Bearer sess", "Bearer sess"]);
  // 401 beim Koppeln = session_expired (Agent meldet sich erneut an).
  await assert.rejects(
    pairWithSession(fakeFetch([{ status: 401, body: {} }]), "https://gw", "sess", {
      deviceId: "dev1", name: "PC", os: "linux", allowedDirs: [], scopes: ["read"],
    }),
    (e: unknown) => e instanceof LoginError && e.code === "session_expired");
  // Logout ohne Netz: false statt Fehler.
  assert.equal(await logoutSession(
    async () => { throw new Error("offline"); }, "https://gw", "sess"), false);
});

test("unpairDevice: revoked/unauthorized/unavailable, wirft nie", async () => {
  const seen: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  assert.equal(await unpairDevice(
    fakeFetch([{ status: 200, body: { ok: true } }], seen),
    "https://gw", "sess", "dev1"), "revoked");
  assert.equal(seen[0].url, "https://gw/auth/device/unpair");
  assert.deepEqual(JSON.parse(seen[0].body ?? "{}"), { deviceId: "dev1" });
  assert.equal(await unpairDevice(
    fakeFetch([{ status: 401, body: {} }]), "https://gw", "sess", "dev1"),
    "unauthorized");
  // Altes Gateway ohne Route (404) und offline: ehrlich unavailable.
  assert.equal(await unpairDevice(
    fakeFetch([{ status: 404, body: {} }]), "https://gw", "sess", "dev1"),
    "unavailable");
  assert.equal(await unpairDevice(
    async () => { throw new Error("offline"); }, "https://gw", "sess", "dev1"),
    "unavailable");
});

test("Terminal comparison uses two equal groups of three, including leading zeros", () => {
  const seen = new Set<string>();
  for (const digit of "0123456789") {
    const code = "00" + digit + digit + "12";
    const label = code.slice(0,3) + " " + code.slice(3);
    const render = (columns: number) => loginComparisonBlock(code,"de",{
      columns, rows:24, isTty:true, env:{NO_COLOR:"1", LANG:"C"},
    }).split("\n");
    const narrow = render(38), wide = render(75);
    for (const lines of [narrow,wide]) {
      assert.ok(lines.includes(label));
      assert.equal(lines.filter(l => l === label).length,1);
      assert.match(lines.slice(-2).join(" "),/übereinstimmen/);
      assert.equal(lines[1],"");
      assert.equal(lines[9],"");
    }
    const glyph = narrow.slice(2,9).map((row,i) => {
      assert.match(row,/^[ #]+$/);
      assert.equal(row.slice(17,20),"   ");
      assert.equal(row.slice(12,17),row.slice(20,25));
      assert.equal(wide[i+2],row.replace(/./g,"$&$&"));
      return row.slice(12,17);
    });
    seen.add(glyph.join("\n"));
  }
  assert.equal(seen.size,10);
});

test("Terminal comparison respects viewport, locale, light and dark palette and plain output", () => {
  const tty = {isTty:true,columns:80,rows:24};
  const render = (opts: Parameters<typeof loginComparisonBlock>[2]) =>
    loginComparisonBlock("012345","en",{...tty,platform:"linux",env:{NO_COLOR:"1",LANG:"de_CH.UTF-8"},...opts});
  for (const columns of [22,32,37,38,54,74,75,80,122]) {
    const text = render({columns});
    assert.ok(text.split("\n").every(line => line.length<=columns));
    assert.equal(text.includes("█"),columns>37);
    assert.ok(text.includes("\n012 345\n"));
    assert.doesNotMatch(text,/\x1b/);
  }
  assert.doesNotMatch(render({rows:17}),/[#█]/);
  assert.match(render({rows:18}),/█/);
  for (const [theme,index] of [["dark","141"],["light","91"]]) {
    const text=render({env:{TERM:"xterm-256color",OPS_THEME:theme,LANG:"en_US.UTF-8"}});
    assert.ok(text.includes("\x1b[38;5;"+index+"m"));
    const teal = theme === "light" ? 23 : 79;
    assert.equal(text.split("\x1b[38;5;" + teal + "m").length - 1, 5);
    assert.equal(text.replace(/\x1b\[[0-9;]*m/g, ""), render({}));
  }
  for (const opts of [{env:{TERM:"dumb"}},{env:{OPS_PLAIN:"1"}}]) {
    assert.equal(render(opts),"  Browser comparison number: 012345\n  Confirm only if the numbers match.");
  }
  for (const env of [{},{NO_COLOR:"1"},{OPS_PLAIN:"1"},{TERM:"dumb"},
                     {FORCE_COLOR:"1",OPS_LOGO:"sixel",LANG:"de_CH.UTF-8"}]) {
    const pipe = {isTty:false,env};
    const english = render(pipe);
    const german = loginComparisonBlock("012345","de",pipe);
    assert.match(english,/directly in your terminal/);
    assert.match(german,/direkt im Terminal/);
    assert.doesNotMatch(english+german, /012|345|█|#|\x1b/);
  }
  for (const invalid of ["","12X456","12345","1234567","12345\n","12\x1b345"]) {
    assert.throws(()=>loginComparisonBlock(invalid,"en"),/Invalid browser comparison number/);
  }
});

test("Browser time counts towards the same OTP deadline, even after a retry", async () => {
  let now=0, polls=0;
  const states: string[] = [];
  await assert.rejects(verifyOtp(async () => {
    if (!polls++) return Response.json({...secondFactor,expiresInSec:9},{status:202});
    throw Error("private response");
  },"https://gw","c","a@example.test","456123",{
    now:()=>now, async sleep(ms){now+=ms;},
    async confirm(){now+=4000;},
    onProgress(state,end){states.push(state);assert.equal(end,9000);}
  }),{code:"expired"});
  assert.deepEqual(states,["pending","network"]);
  assert.equal(polls,2);
  assert.equal(now,9000);
});

test("A successful HTTP response without a usable session cannot verify a login", async () => {
  for(const body of [{}, {email:""}, {email:"a@example.test\n"}, {email:"\x1b[32ma@example.test"}]){
    await assert.rejects(getSession(fakeFetch([{status:200,body}]),"https://gw","s"),{code:"bad_response"});
  }
});
