import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  CliError,
  COMMANDS, webAddress, browserCommand, cliLang, commandOnPath, configPathFor, defaultAllowedDir, effectiveLang, helpText, LANGUAGES, languageChoiceText, languageSavedText, terminalLogo, normalizeLang, parseArgs, parseLanguageAnswer, planShim, resolveGateway, shimContent, shimPathHint, tipsText,
} from "../src/cli.js";
import { pollAction, pollDeviceToken, startDeviceFlow, type FetchFn } from "../src/pairing.js";
import { launchdPlist, serviceStatus, systemdUnit, windowsTaskScript } from "../src/service.js";
import { wsEndpoint } from "../src/ws.js";
import { doctorExitCode, gatewayHealth, runDoctor, serviceHealth } from "../src/doctor.js";

test("open uses fixed links without starting terminal login or local team sharing", () => {
  const base = resolveGateway(undefined, {});
  assert.equal(webAddress(base, parseArgs(["open"]).webPage), "https://console.0ps.ch/");
  for (const page of ["console", "team", "login", "admin"] as const) {
    const opts = parseArgs(["open", page, "--no-browser"]);
    assert.equal(opts.command, "open");
    assert.equal(opts.noBrowser, true);
    assert.equal(opts.webPage, page);
    assert.equal(webAddress(base + "/mcp", opts.webPage), "https://" + page + ".0ps.ch/");
    assert.equal(webAddress("https://test.example/x/", page), "https://test.example/x" + ({console:"/",team:"/teams",login:"/login",admin:"/admin"})[page]);
    for (const lang of ["de", "en"] as const) assert.ok(helpText(lang).includes("0ps open " + (page==="console"?"[console]":page)));
  }
  for (const [page,path] of [["devices","/geraete"],["sessions","/einstellungen/sitzungen"]] as const) {
    const opts = parseArgs(["open",page,"--no-browser"]);
    assert.equal(opts.noBrowser,true);
    assert.equal(webAddress(base,opts.webPage),base + path);
    assert.equal(webAddress("https://test.example/x/",page),"https://test.example/x" + path);
    for (const lang of ["de","en"] as const) assert.ok(helpText(lang).includes("0ps open " + page));
  }
  assert.equal(webAddress("http://localhost:8787", "team"), "http://localhost:8787/teams");
  assert.equal(webAddress("https://gateway.0ps.ch.example/mcp", "admin"), "https://gateway.0ps.ch.example/admin");
  assert.equal(parseArgs(["login"]).command, "login");
  assert.equal(parseArgs(["team"]).command, "team");
  assert.equal(parseArgs(["team", "off"]).teamOff, true);
  for (const arg of ["https://example.org", "team?next=foo", "admin/path", "constructor", "..", "--allow", "--purge", "--yes"]) {
    assert.throws(() => parseArgs(["open", arg]));
  }
  assert.throws(() => parseArgs(["open","team","admin"]));
  assert.throws(() => webAddress("https://example.org/?device=abc", "team"));
});

test("doctor: health request is read-only, no auth header or redirect", async () => {
  let called = false;
  const ok = await gatewayHealth("https://example.test/", async (url, init) => {
    called = true;
    assert.equal(url, "https://example.test/health");
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.deepEqual(init.headers, { accept: "application/json" });
    return { ok: true, json: async () => ({ ok: true }) };
  });
  assert.equal(called, true);
  assert.equal(ok, true);
  assert.equal(await gatewayHealth("https://example.test", async () => ({ ok: false, json: async () => ({ ok: true }) })), false);
  assert.equal(await gatewayHealth("https://example.test", async () => { throw new Error("offline"); }), false);
  assert.equal(await gatewayHealth("https://example.test", async () => ({ ok: true, json: async () => ({ disconnected: true }) })), false);
});

test("doctor: warns about bypass, optional setup and unknown remote token validity", async () => {
  const input = { nodeVersion: "v22.19.0", gateway: "https://example.test", paired: true,
    mode: "system-bypass", directoryCount: 2, accessibleDirectories: 1,
    rawConfigured: false, serviceStatus: "registered" as const };
  const healthy = async () => ({ ok: true, json: async () => ({ ok: true }) });
  const checks = await runDoctor(input, healthy);
  assert.equal(doctorExitCode(checks), 0);
  assert.equal(checks.find(c => c.label === "Permission mode")?.status, "warn");
  assert.equal(checks.find(c => c.label === "Allowed folders")?.status, "warn");
  assert.match(checks.find(c => c.label === "Pairing")?.detail ?? "", /remote validity not checked/);
  const failed = await runDoctor({ ...input, paired: false, nodeVersion: "v12.0.0" }, healthy);
  assert.equal(doctorExitCode(failed), 1);
  assert.equal(serviceHealth(["Autostart-Datei: x", "systemd: enabled=enabled active=active"]), "active");
  assert.equal(serviceHealth(["systemd: enabled=enabled active=inactive"]), "registered");
  assert.equal(serviceHealth(["Dienststatus: unbekannt"]), "unknown");
});

test("keine Argumente = koppeln + verbinden", () => {
  const o = parseArgs([]);
  assert.equal(o.command, "connect");
  assert.deepEqual(o.allow, []);
});

test("nur Flags = connect, --allow mehrfach, --flag=wert, --scope validiert", () => {
  const o = parseArgs(["--allow", "/a", "--allow=/b", "--no-browser", "--name", "PC",
    "--scope", "read", "--scope=write"]);
  assert.equal(o.command, "connect");
  assert.deepEqual(o.allow, ["/a", "/b"]);
  assert.deepEqual(o.scopes, ["read", "write"]);
  assert.equal(o.noBrowser, true);
  assert.equal(o.name, "PC");
  assert.deepEqual(parseArgs(["--scope", "system-read"]).scopes, ["system-read"]);
  assert.throws(() => parseArgs(["--scope", "alles"], "de"), /Unbekannter Scope/);
  assert.throws(() => parseArgs(["--scope", "alles"], "en"), /Unknown scope/);
});

test("Support limits cannot be silently ignored by a device command", () => {
  for (const lang of ["de", "en"] as const) {
    const flags = [["--duration", "0"], ["--permission", "read"], ["--access", "verify"], ["--area", "private-path\n\x1b[2J"]];
    for (const cmd of [[], ["connect"], ["run"], ["install"], ["team"], ["team", "off"], ["mode"], ["unpair"]]) {
      for (const [flag, value] of flags) {
        for (const form of [[flag, value], [flag + "=" + value]]) {
          assert.throws(() => parseArgs([...cmd, ...form], lang), (err: unknown) => {
            assert.ok(err instanceof CliError);
            assert.ok(err.message.includes(flag));
            assert.match(err.message, lang === "de" ? /gilt nur für/ : /only applies to/);
            assert.doesNotMatch(err.message, /private-path|\x1b|verify|--yes/);
            const device = flag === "--permission" && ["connect","install","run"].includes(cmd[0] ?? "connect");
            if (device) assert.match(err.message, /--mode read-only/);
            assert.equal(err.next, device ? "npx @0ps/mcp mode --help" : "npx @0ps/mcp support --help");
            return true;
          });
        }
      }
    }
    for (const command of ["support", "gast", "diagnose"]) {
      const args = command === "diagnose" ? ["diagnose", "setup"] : [command];
      const opts = parseArgs([...args, "--area", "project", "--access=verify", "--duration", "0", "--permission=read"], lang);
      assert.equal(opts.supportDuration, 0);
      assert.equal(opts.supportPermission, "read");
      assert.equal(opts.supportAccess, "verify");
      assert.deepEqual(opts.supportAreas, ["project"]);
    }
    for (const args of [["--area", "private-path", "--help"], ["connect", "--permission=read", "-h"],
      ["help", "team", "--access", "verify"], ["support", "--duration", "15", "--help"]]) {
      const opts = parseArgs(args, lang);
      assert.equal(opts.command, "help");
      assert.doesNotMatch(helpText(lang, {isTty:false}, opts.helpTopic), /private-path/);
    }
    const support = helpText(lang, {isTty:false}, "support");
    for (const [flag] of flags) assert.ok(support.includes(flag));
    assert.throws(() => parseArgs(["connect", "--duraton", "15"], lang), (err: unknown) =>
      err instanceof CliError && !err.next?.includes("--duration"));
  }
});

test("folders accepts a read-only list and never accepts changes or confirmations via arguments", () => {
  for (const lang of ["de", "en"] as const) {
    const edit = parseArgs(["folders", "--lang=" + lang, "--config", "my profile"], lang);
    assert.equal(edit.command, "folders");
    assert.ok(!edit.foldersList);
    assert.equal(edit.config, "my profile");
    assert.equal(edit.lang, lang);
    const list = parseArgs(["folders", "list", "--config=my profile", "--lang", lang], lang);
    assert.equal(list.command, "folders");
    assert.equal(list.foldersList, true);
    assert.equal(list.config, edit.config);
    assert.equal(list.lang, lang);
    for (const extra of [["--yes"], ["-y"], ["--purge"], ["--no-browser"], ["--allow", "private-path"],
      ["--permission=read"], ["--scope", "read"], ["--mode=ask"], ["--gateway", "private-url"], ["--config"],
      ["--lang="], ["--help", "--yes"], ["add", "private-path"], ["private-path\n\x1b[2J"]]) {
      for (const prefix of [["folders"], ["folders", "list"], ["help", "folders"]]) {
        assert.throws(() => parseArgs([...prefix, ...extra], lang), (error: unknown) => {
          assert.ok(error instanceof CliError);
          assert.equal(error.next, "npx @0ps/mcp folders --help");
          assert.doesNotMatch(error.message, /private-path|private-url|\x1b/);
          return true;
        });
      }
    }
  }
});

test("folders help explains the local preview, confirmation and team member access", () => {
  for (const lang of ["de", "en"] as const) {
    const args = parseArgs(["folders", "list", "--help", "--config", "private-path"], lang);
    assert.equal(args.command, "help");
    assert.equal(args.helpTopic, "folders");
    const text = helpText(lang, {columns:32, isTty:false}, args.helpTopic).replace(/\s+/g, " ");
    assert.match(text, lang === "de" ? /Eigene Ordner.*Team-Ordner.*Agenten beenden.*Vorschau.*bestätige.*Mitglied/
      : /your folders.*team folder.*Stop the agent.*preview.*confirm.*member/);
    assert.doesNotMatch(text, /private-path/);
    assert.match(helpText(lang, {isTty:false}), /0ps folders\s[\s\S]*0ps folders list/);
    assert.match(helpText(lang, {isTty:false}, "status"), /npx @0ps\/mcp folders list/);
  }
});

test("Folder help checks status first and shows how to keep two folders in one command", () => {
  for (const lang of ["de", "en"] as const) for (const topic of ["connect", "run", "install"] as const) {
    const hint = "--allow ./A --allow ./B";
    for (const columns of [24, 32, 78]) {
      const text = helpText(lang, {columns, isTty:false}, topic);
      const flat = text.replace(/\s+/g, " ");
      assert.match(flat, lang === "de" ? /ersetzt --allow die gespeicherte Ordnerliste.*im selben Aufruf/
        : /--allow replaces the saved folder list.*in the same command/);
      assert.ok(text.indexOf("npx @0ps/mcp status") >= 0 && text.indexOf("npx @0ps/mcp status") < text.indexOf(hint));
      const example = "npx @0ps/mcp " + topic + " " + hint;
      assert.ok(text.split("\n").some(line => line.trim() === example));
      assert.ok(text.split("\n").every(line => line.length <= columns || line.trim() === example));
      assert.deepEqual(parseArgs([topic, ...hint.split(" ")], lang).allow, ["./A", "./B"]);
    }
  }
});

test("Subcommands und Fehler", () => {
  assert.equal(parseArgs(["install"]).command, "install");
  assert.equal(parseArgs(["run"]).command, "run");
  assert.equal(parseArgs(["status"]).command, "status");
  assert.equal(parseArgs(["doctor"]).command, "doctor");
  assert.equal(parseArgs(["uninstall", "--purge"]).purge, true);
  assert.throws(() => parseArgs(["bogus"], "en"), /Unknown command/);
  assert.throws(() => parseArgs(["bogus"], "de"), /Unbekannter Befehl/);
  assert.throws(() => parseArgs(["--bogus"], "en"), /Unknown option/);
  assert.throws(() => parseArgs(["--allow"], "de"), /braucht einen Wert/);
  assert.throws(() => parseArgs(["--allow"], "en"), /needs a value/);
});

test("Correction hints show one known command and never echo option values or private arguments", () => {
  for (const lang of ["de", "en"] as const) {
    for (const [args, target, correction] of [
      [["open", "teams"], "open team"],
      [["team", "open"], "open team"],
      [["help", "stauts"], "status --help"],
      [["stauts"], "status"],
      [["unpiar"], "unpair --help"],
      [["udpate"], "update --help"],
      [["bimd"], "bind --help"],
      [["open", "--no-broswer"], "open --help", "--no-browser"],
      [["login", "--emial=secret@example.test"], "login --help", "--email"],
      [["support", "--duraton", "secret"], "support --help", "--duration"],
      [["--allwo", "secret"], "help", "--allow"],
      [["--secret-token"], "help"],
      [["login", "--email", "--config", "secret"], "login --help", lang === "de" ? "E-Mail-Adresse" : "email address"],
      [["support", "--duration="], "support --help", lang === "de" ? "Minuten" : "minutes"],
      [["team", "off", "secret\n\x1b[2J"], "team --help"],
      [["bind", "secret"], "bind --help"],
      [["open", "secret"], "open --help"],
    ] as const) {
      assert.throws(() => parseArgs([...args], lang), (error: unknown) => {
        assert.ok(error instanceof CliError);
        const text = error.message + "\n" + error.next;
        assert.doesNotMatch(text, /secret|example\.test|\x1b|--yes|--purge|--emial|--allwo/);
        if (correction) assert.ok(text.includes(correction), text);
        assert.deepEqual(text.split("\n").filter(line => line.startsWith("npx ")), ["npx @0ps/mcp " + target]);
        parseArgs(target.split(" "), lang);
        return true;
      });
    }
  }
});

test("Help maps private folders to My devices and shared projects to Teams, including plain output", () => {
  for (const lang of ["de","en"] as const) {
    const de = lang === "de";
    for (const isTty of [false, true]) for (const columns of [24, 32, 56, 78, 92]) {
      const opts = {isTty, columns, rows:24, env:{TERM:"xterm-256color", LANG:"de_CH.UTF-8", OPS_THEME:"dark"}};
      const overview = helpText(lang, opts).replace(/\x1b\[[0-9;]*m/g, "");
      const lines = overview.split("\n");
      const devices = lines.indexOf(de ? "Eigene Geräte" : "My devices");
      const teams = lines.indexOf("Teams");
      const setup = lines.indexOf(de ? "Einrichtung" : "Setup");
      assert.ok(devices >= 0 && devices < teams && teams < setup);
      const block = (start:number, end:number) => lines.slice(start + 1, end).join(" ").replace(/\s+/g, " ");
      const own = block(devices, teams), shared = block(teams, setup);
      assert.match(own, /0ps open devices.*0ps projects (?:«Meine Geräte»|Choose My devices)/);
      assert.doesNotMatch(own, /\bteams?\b|\bprojekte\b|\bproject\b/i);
      assert.match(shared, de ? /0ps open team Projekte.*0ps projects «Teamgeräte».*Projekt im Konto bestätigen.*0ps team Team-Modus/
        : /0ps open team Manage projects.*0ps projects Choose Team devices.*confirm the project.*0ps team Set up team mode/);
      assert.match(shared, /0ps team off/);
      assert.doesNotMatch(shared, /0ps (?:open devices|install|connect)\b/);
      assert.doesNotMatch(overview, /Gerät und Teams|Device and teams/);
      assert.match(overview.replace(/\s+/g, " "), /--team ID (?:Nur bei|Only for) projects/);
      if (isTty) {
        assert.match(overview, de ? /Schnellstart · Geräte[\s\S]*Schnellstart · Teams/ :
          /Quick start · Devices[\s\S]*Quick start · Teams/);
      }
    }
    const topic = helpText(lang, {columns:32,isTty:false}, "projects").replace(/\s+/g, " ");
    assert.match(topic, de ? /«Meine Geräte».*nur mit deinem Konto.*open devices.*«Teamgeräte».*«Projekt hinzufügen».*open team/
      : /“My devices”.*your account only.*open devices.*“Team devices”.*Add project.*open team/);
    assert.match(topic, de ? /--team.*wählt das Team vor.*Bestätigung/ : /--team.*preselects the team.*confirm sharing/);
  }
});

test("Interactive help highlights quick starts and preserves commands on narrow or plain terminals", () => {
  const env = { TERM: "xterm-256color", LANG: "de_CH.UTF-8", OPS_THEME: "dark" };
  const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
  for (const lang of ["de", "en"] as const) {
    for (const columns of [24, 32, 48, 56, 58, 76, 92]) {
      const opts = { isTty:true, env, columns, rows:24 };
      const full = helpText(lang, opts);
      const clean = strip(full);
      assert.ok(full.includes("\x1b[1;38;5;141m" + (lang === "de" ? "Schnellstart" : "Quick start")));
      assert.match(clean, /npx @0ps\/mcp check[\s\S]*npx @0ps\/mcp open team[\s\S]*npx @0ps\/mcp team --help/);
      assert.ok(clean.split("\n").every(line => line.length <= columns || line.trim() === "npx @0ps/mcp@latest update"), clean);
      for (const topic of COMMANDS) {
        if (topic === "help") continue;
        const rich = helpText(lang, opts, topic);
        const plain = helpText(lang, {...opts, isTty:false}, topic);
        assert.equal(strip(rich),plain);
        assert.doesNotMatch(plain,/\x1b/);
        assert.ok(plain.split("\n").every(line => line.length <= columns || line.startsWith("npx ")), plain);
      }
    }
    for (const opts of [{isTty:false,env:{...env,FORCE_COLOR:"1"}}, {isTty:true,env:{...env,NO_COLOR:"1"}},
                        {isTty:true,env:{...env,OPS_PLAIN:"1"}}, {isTty:true,env:{...env,TERM:"dumb"}}]) {
      assert.doesNotMatch(helpText(lang,opts), /Schnellstart|Quick start|\x1b/);
    }
  }
});

test("help topic and command --help are equivalent, specific and safe to copy", () => {
  for (const lang of ["de", "en"] as const) {
    for (const topic of COMMANDS) {
      const expected = topic === "help" ? undefined : topic;
      for (const args of [["help", topic], [topic, "--help"], [topic, "-h"]]) {
        const opts = parseArgs(args, lang);
        assert.equal(opts.command, "help");
        assert.equal(opts.helpTopic, expected);
      }
      if (!expected) continue;
      const text = helpText(lang, {columns:32, isTty:false}, topic);
      const lines = text.split("\n");
      assert.equal(lines[0], "0ps  ·  " + topic);
      assert.doesNotMatch(text, /\x1b|--yes|system-bypass/);
      const commands = lines.filter(line => line.trim().startsWith("npx "));
      if (topic === "open") assert.equal(commands.length, 6);
      else assert.ok(commands.length > 0 && commands.length <= 4);
      assert.ok(commands.some(line => parseExample(line).command === topic), topic);
      for (const line of commands) {
        assert.match(line.trim(), /^npx @0ps\/mcp(?:@latest)?(?: |$)/);
        assert.notEqual(parseExample(line).command, "help");
      }
      assert.ok(lines.every(line => line.length <= 32 || commands.includes(line)), text);
      function parseExample(line: string) {
        return parseArgs(line.trim().split(" ").slice(2), lang);
      }
    }
    const overview = helpText(lang, {columns:32, isTty:false});
    assert.ok(overview.includes("npx @0ps/mcp team --help"));
    assert.ok(overview.split("\n").every(line => line.length <= 32));
  }
});

test("team help distinguishes browser access from local changes and never echoes arguments", () => {
  const args = parseArgs(["team", "off", "--help", "--config", "private/path", "--lang", "de"]);
  assert.equal(args.command, "help");
  assert.equal(args.lang, "de");
  const text = helpText("de", {isTty:false}, args.helpTopic);
  assert.match(text, /npx @0ps\/mcp open team[\s\S]*Strg\+C[\s\S]*npx @0ps\/mcp status[\s\S]*npx @0ps\/mcp team\n[\s\S]*npx @0ps\/mcp team off$/);
  assert.doesNotMatch(text, /private\/path|unpair|logout/);
  assert.equal(parseArgs(["open", "team", "-h"]).helpTopic, "open");
  for (const args of [["--help"], ["-h"], ["help"], ["help", "help"], ["--lang", "de", "-h"]]) {
    assert.equal(parseArgs(args).helpTopic, undefined);
  }
  assert.throws(() => parseArgs(["help", "not-a-command"], "de"), /Unbekanntes Hilfethema/);
  assert.throws(() => parseArgs(["help", "constructor"], "en"), /Unknown help topic/);
});

test("Gateway: Flag > Env > Config > Default, Slash getrimmt", () => {
  assert.equal(resolveGateway(undefined, {}), "https://gateway.0ps.ch");
  assert.equal(resolveGateway(undefined, { LB_GATEWAY: "https://x/" }), "https://x");
  assert.equal(resolveGateway("https://y/", { LB_GATEWAY: "https://x" }), "https://y");
  assert.equal(resolveGateway(undefined, {}, "https://cfg"), "https://cfg");
});

test("Config-Pfad pro Plattform", () => {
  assert.equal(
    configPathFor("win32", "C:\\Users\\b", { APPDATA: "C:\\Users\\b\\AppData\\Roaming" }),
    join("C:\\Users\\b\\AppData\\Roaming", "LocalBridge", "config.json"));
  assert.equal(
    configPathFor("darwin", "/Users/b", {}),
    join("/Users/b", "Library", "Application Support", "LocalBridge", "config.json"));
  assert.equal(configPathFor("linux", "/home/b", {}), join("/home/b", ".config", "localbridge", "config.json"));
  assert.equal(
    configPathFor("linux", "/home/b", { XDG_CONFIG_HOME: "/xdg" }),
    join("/xdg", "localbridge", "config.json"));
});

test("Default-Ordner: Dokumente > Documents > Home", () => {
  const home = "/home/b";
  assert.equal(defaultAllowedDir(home, (p) => p.endsWith("Dokumente")), join(home, "Dokumente"));
  assert.equal(defaultAllowedDir(home, (p) => p.endsWith("Documents")), join(home, "Documents"));
  assert.equal(defaultAllowedDir(home, () => false), home);
});

test("Browser-Command pro Plattform", () => {
  assert.deepEqual(browserCommand("linux", "https://x"), { command: "xdg-open", args: ["https://x"] });
  assert.deepEqual(browserCommand("darwin", "https://x"), { command: "open", args: ["https://x"] });
  assert.deepEqual(browserCommand("win32", "https://x"), { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", "https://x"] });
  assert.equal(browserCommand("freebsd", "https://x"), null);
});

test("Polling-Statuslogik", () => {
  assert.deepEqual(pollAction("pending", 5), { action: "wait", intervalSec: 5 });
  assert.deepEqual(pollAction("slow_down", 5), { action: "wait", intervalSec: 10 });
  assert.deepEqual(pollAction("approved", 5), { action: "approved" });
  assert.equal(pollAction("denied", 5).action, "fail");
  assert.equal(pollAction("expired", 5).action, "fail");
  assert.equal(pollAction("revoked", 5).action, "fail");
  assert.equal(pollAction("consumed", 5).action, "fail");
});

function fakeFetch(responses: { status: number; body: unknown }[]): FetchFn {
  let i = 0;
  return async () => {
    const r = responses[Math.min(i++, responses.length - 1)];
    return { ok: r.status < 300, status: r.status, json: async () => r.body };
  };
}

test("Device-Flow: start + pending/slow_down/approved mit bestaetigten Werten", async () => {
  const fetchFn = fakeFetch([
    { status: 200, body: { deviceCode: "dc", userCode: "ABCD-1234", verificationUrl: "https://gw/device?code=ABCD-1234", expiresInSec: 600, intervalSec: 2 } },
    { status: 200, body: { status: "pending", intervalSec: 2 } },
    { status: 429, body: { status: "slow_down", intervalSec: 2 } },
    { status: 200, body: { status: "approved", deviceToken: "tok", deviceId: "dev1", scopes: ["read"], allowedDirs: ["/home/b/Dokumente"] } },
  ]);
  const start = await startDeviceFlow(fetchFn, "https://gw", {
    deviceId: "dev1", name: "PC", os: "linux", allowedDirs: ["/home/b/Dokumente"], scopes: ["read", "write"],
  });
  assert.equal(start.userCode, "ABCD-1234");
  const sleeps: number[] = [];
  const result = await pollDeviceToken(
    { fetchFn, sleep: async (ms) => { sleeps.push(ms); } }, "https://gw", start);
  assert.equal(result.deviceToken, "tok");
  assert.equal(result.deviceId, "dev1");
  assert.deepEqual(result.scopes, ["read"]);
  assert.deepEqual(result.allowedDirs, ["/home/b/Dokumente"]);
  assert.deepEqual(sleeps, [2000, 2000, 7000]); // slow_down erhoeht das Intervall
});

test("Device-Flow: denied/expired/revoked sind klare Fehler", async () => {
  const start = { deviceCode: "dc", userCode: "X", verificationUrl: "https://gw", expiresInSec: 600, intervalSec: 1 };
  await assert.rejects(
    pollDeviceToken({ fetchFn: fakeFetch([{ status: 200, body: { status: "denied" } }]), sleep: async () => {} },
      "https://gw", start),
    /abgelehnt/);
  await assert.rejects(
    pollDeviceToken({ fetchFn: fakeFetch([{ status: 200, body: { status: "expired" } }]), sleep: async () => {} },
      "https://gw", start),
    /abgelaufen/);
  await assert.rejects(
    pollDeviceToken({ fetchFn: fakeFetch([{ status: 409, body: { status: "revoked", code: "CONFLICT" } }]), sleep: async () => {} },
      "https://gw", start),
    /widerrufen/);
});

test("Autostart-Generatoren enthalten Pfade, kein Token", () => {
  const spec = { nodePath: "/usr/bin/node", agentPath: "/opt/lb/dist/agent.js", gateway: "https://gateway.0ps.ch", configPath: "/home/b/.config/localbridge/config.json" };
  const unit = systemdUnit(spec);
  assert.match(unit, /^Description=LocalBridge Device Agent$/m);
  assert.match(unit, /ExecStart="\/usr\/bin\/node" "\/opt\/lb\/dist\/agent\.js" "run"/);
  assert.match(unit, /WantedBy=default\.target/);
  const plist = launchdPlist(spec);
  assert.match(plist, /ch\.0ps\.localbridge/);
  assert.match(plist, /<string>\/opt\/lb\/dist\/agent\.js<\/string>/);
  const ps = windowsTaskScript({ ...spec, nodePath: "C:\\node.exe", agentPath: "C:\\lb\\agent.js", configPath: "C:\\cfg\\config.json" });
  assert.ok(ps.includes("$name = 'LocalBridge'"));
  assert.ok(ps.includes("Register-ScheduledTask -TaskName $name -TaskPath '\\'"));
  assert.match(ps, /-AtLogOn -User \$me\.Name/);
  assert.match(ps, /-UserId \$me\.Name -LogonType Interactive -RunLevel Limited/);
  assert.match(ps, /-Principal \$principal/);
  assert.doesNotMatch(ps, /-Force|(?:Stop|Unregister|Disable|Enable|Set)-ScheduledTask/);
  assert.match(ps, /Start-ScheduledTask -InputObject \$created/);
  assert.match(ps, /Write-Host .*"LocalBridge".*0ps/);
  for (const text of [unit, plist, ps]) assert.doesNotMatch(text, /deviceToken|token/i);
});

test("wsEndpoint: wss = TLS-Port 443, ws = 80", () => {
  assert.deepEqual(wsEndpoint("wss://gateway.0ps.ch/agent?deviceId=1"),
    { secure: true, hostname: "gateway.0ps.ch", port: 443, path: "/agent?deviceId=1" });
  assert.deepEqual(wsEndpoint("ws://127.0.0.1:8787/agent"),
    { secure: false, hostname: "127.0.0.1", port: 8787, path: "/agent" });
});

test("Explicit text tornado fits both sizes and keeps the wordmark aligned in every colour mode", () => {
  const base = { TERM: "xterm-256color", LANG: "de_CH.UTF-8", OPS_LOGO: "text" };
  for (const [columns, rows, height] of [[80, 24, 8], [50, 22, 8], [49, 24, 5], [32, 18, 5], [80, 21, 5]]) {
    const tty = { isTty: true, columns, rows };
    const indent = height === 8 ? 22 : 14;
    const plain = terminalLogo({ ...tty, env: { ...base, NO_COLOR: "" } });
    assert.match(plain, /^[ \n\u2580-\u259f]+$/);
    assert.match(plain, height === 8 ? /██ ▗█▛ ██  ██/ : /▟▛ ▟█▌ █▀▀█▌/);
    const wordmark = plain.split("\n").map(line => line.slice(indent));
    assert.equal(wordmark.filter(Boolean).length, height === 8 ? 6 : 4);
    for (const env of [base, { ...base, COLORTERM: "truecolor" }, { ...base, NO_COLOR: "" }]) {
      const logo = terminalLogo({ ...tty, env });
      const lines = logo.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
      assert.equal(lines.length, height);
      assert.ok(lines.every(row => row.length < columns && row.trimEnd() === row));
      assert.ok(lines.every(row => row.slice(0, indent).trim() && !row.slice(indent - 2, indent).trim()));
      assert.deepEqual(lines.map(line => line.slice(indent)), wordmark);
      assert.ok(lines.at(-1)!.endsWith("▖"));
    }
  }
});

test("Tornado shades match the terminal palette and never bleed into help or the wordmark", () => {
  for (const [theme, rim, word] of [["light", 17, 30], ["dark", 231, 97]] as const) {
    const env = { TERM: "xterm-256color", LANG: "de_CH.UTF-8", OPS_THEME: theme, OPS_LOGO: "text" };
    const opts = { isTty: true, columns: 80, rows: 24, env };
    const logo = terminalLogo(opts);
    assert.ok(logo.includes("\x1b[38;5;" + rim + "m"));
    assert.match(logo, /;48;5;/);
    assert.doesNotMatch(logo, /(?:38|48);2;/);
    assert.ok(logo.includes("\x1b[0m" + " ".repeat(6) + "\x1b[" + word + "m"));
    for (const lang of ["de", "en"] as const) assert.ok(helpText(lang, opts).startsWith(logo + "\n"));
    for (const rgb of [{ ...env, COLORTERM: "truecolor" }, { ...env, TERM: "xterm-direct" }]) {
      const shaded = terminalLogo({ ...opts, env: rgb });
      assert.match(shaded, /\x1b\[38;2;\d+;\d+;\d+;48;2;\d+;\d+;\d+m▀/);
      assert.ok(shaded.split("\n").every(line => line.endsWith("\x1b[0m")));
      assert.doesNotMatch(shaded, /(?:38|48);5;/);
      assert.doesNotMatch(terminalLogo({ ...opts, env: { ...rgb, NO_COLOR: "1" } }), /\x1b/);
    }
  }
});

test("The standalone logo preview is never part of another command", () => {
  assert.equal(parseArgs(["--logo"]).logo, true);
  assert.equal(parseArgs([]).logo, undefined);
  for (const args of [["--logo", "team"], ["unpair", "--logo"], ["team", "--logo"]])
    assert.throws(() => parseArgs(args));
  for (const lang of ["de", "en"] as const) assert.match(helpText(lang, { isTty: false }), /--logo/);
});

test("Logo font actions are standalone and never triggered by a command or flag value", () => {
  assert.equal(parseArgs(["--logo"]).logoAction, undefined);
  assert.equal(parseArgs(["install"]).logoAction, undefined);
  for (const action of ["install", "status", "remove"]) {
    const flag = "--logo-" + action;
    const parsed = parseArgs([flag]);
    assert.equal(parsed.logoAction, action);
    assert.equal(parsed.logo, undefined);
    assert.equal(parseArgs(["--name=" + flag]).logoAction, undefined);
    for (const lang of ["de", "en"] as const) {
      assert.ok(helpText(lang, { isTty:false, platform:"linux", env:{} }).includes("0ps " + flag));
      for (const argv of [[flag, "--yes"], ["--logo", flag], [flag, "check"], ["install", flag],
          ["--version", flag], [flag, flag], [flag + "=private"]]) {
        assert.throws(() => parseArgs(argv, lang), (error: unknown) => {
          assert.ok(error instanceof CliError);
          assert.match(error.message, lang === "de" ? /allein/ : /on its own/);
          assert.equal(error.next, "npx @0ps/mcp " + (argv[0] === "--logo" ? "--logo" : flag));
          return true;
        });
      }
    }
  }
});

test("Explicit SIXEL fits the screen and stays out of redirected output", () => {
  const tty = { isTty: true, columns: 72, rows: 22 };
  const env = { TERM: "xterm-256color", LANG: "de_CH.UTF-8", COLORTERM: "truecolor", OPS_LOGO: "sixel" };
  const variants = new Set<string>();
  for (const OPS_THEME of ["dark", "light", "unknown"]) {
    const opts = { ...tty, env: { ...env, OPS_THEME } };
    const logo = terminalLogo(opts);
    assert.match(logo, /^\x1bP0;1;0q"1;1;360;132[\x20-\x7e]+\x1b\\\r$/);
    assert.equal(logo.match(/#\d+;2;/g)?.length, 16);
    assert.ok(helpText("de", opts).startsWith(logo + "\n"));
    variants.add(logo);
  }
  assert.equal(variants.size, 3);
  for (const override of [{ OPS_LOGO: "" }, { OPS_LOGO: "auto" }, { TERM: "alacritty" },
    { TERM: "tmux-256color" }, { TERM: "screen" }, { TMUX: "1" }, { STY: "demo" },
    { NO_COLOR: "" }, { FORCE_COLOR: "0" }, { OPS_PLAIN: "1" }, { TERM: "dumb" }]) {
    const current = { ...env, ...override };
    assert.equal(terminalLogo({ ...tty, env: current }),
      terminalLogo({ ...tty, env: { ...current, OPS_LOGO: undefined } }));
  }
  for (const size of [{ columns: 71 }, { rows: 21 }])
    assert.doesNotMatch(terminalLogo({ ...tty, env, ...size }), /\x1bP/);
  const pipe = { ...tty, isTty: false, env: { ...env, FORCE_COLOR: "1" } };
  assert.equal(terminalLogo(pipe), "0ps");
  assert.doesNotMatch(helpText("en", pipe), /\x1bP/);
});

test("Logo keeps basic ANSI terminals on their own palette", () => {
  const env = { TERM: "xterm", LANG: "en_US.UTF-8", COLORFGBG: "15;0", OPS_LOGO: "text" };
  const tty = { isTty: true, columns: 80, rows: 24 };
  const logo = terminalLogo({ ...tty, env });
  assert.match(logo, /\x1b\[95m/);
  assert.doesNotMatch(logo, /\x1b\[38;/);
  assert.equal(logo.replace(/\x1b\[[0-9;]*m/g, ""), terminalLogo({ ...tty, env: { ...env, FORCE_COLOR: "0" } }));
});

test("Logo respects default text colour and Windows Terminal without LANG", () => {
  const tty = { isTty: true, columns: 80, rows: 24 };
  const logo = terminalLogo({ ...tty, env: { WT_SESSION: "test", TERM: "xterm-256color" } });
  assert.match(logo, /\x1b\[38;2;/);
  assert.doesNotMatch(logo, /\x1b\[(?:97|30)m/);
  assert.equal(terminalLogo({ ...tty, env: { WT_SESSION: "test", LC_ALL: "C" } }), "0ps");
  assert.equal(terminalLogo({ ...tty, columns:31, env:{LANG:"C.UTF-8"} }), "0ps");
  assert.equal(terminalLogo({ ...tty, rows:17, env:{LANG:"C.UTF-8"} }), "0ps");
});

test("Logo is plain text on narrow, non-UTF8, redirected and simple terminals", () => {
  const env = { TERM: "xterm", LANG: "en_GB.utf8" };
  const tty = { env, isTty: true, columns: 80, rows: 24 };
  for (const opts of [{ isTty:false }, { columns:22 }, { rows:14 }, {env:{...env, LC_ALL:"C"}},
    {env:{...env, TERM:"dumb"}}, {env:{...env, OPS_PLAIN:"1"}}]) {
    assert.equal(terminalLogo({ ...tty, ...opts }), "0ps");
  }
  assert.equal(terminalLogo({...tty,env:{...env, FORCE_COLOR:"1"},isTty:false}), "0ps");
});

test("Sprache: Systemvorgabe und explizite Auswahl", () => {
  assert.equal(cliLang({}), "en");
  assert.equal(effectiveLang({}, undefined), "en");
  assert.equal(effectiveLang({}, "de"), "de");
  assert.equal(effectiveLang({ OPS_LANG: "fr" }, "de"), "fr");
  assert.equal(effectiveLang({ LANG: "de_CH.UTF-8" }), "de");
  for (const {code} of LANGUAGES) {
    assert.equal(effectiveLang({ LANG: code + "_CH.UTF-8" }), code);
    assert.equal(effectiveLang({}, undefined, () => code + "-CH"), code);
  }
  assert.equal(effectiveLang({ LC_MESSAGES: "fr_CH.UTF-8", LANG: "de_CH.UTF-8" }), "fr");
  assert.equal(cliLang({ LANG: "fr_CH.UTF-8" }), "en");
  assert.equal(effectiveLang({ LANG: "de_CH.UTF-8" }, "en"), "en");
  assert.equal(effectiveLang({ LANG: "de_CH.UTF-8", LC_ALL: "C" }), "en");
  assert.equal(LANGUAGES.length, 10);
  assert.equal(normalizeLang("de-CH"), "de");
  assert.equal(normalizeLang("日本語"), "ja");
  assert.equal(parseLanguageAnswer(""), "en");
  assert.equal(parseLanguageAnswer("2"), "de");
  assert.equal(parseLanguageAnswer("zh"), "zh");
  assert.equal(parseLanguageAnswer("xx"), undefined);
  assert.match(languageChoiceText(), /10\) 中文 \(zh\)/);
  assert.match(languageSavedText("de"), /Sprache gespeichert: Deutsch/);
  assert.equal(parseArgs(["language", "fr"]).langArg, "fr");
  assert.equal(parseArgs(["--lang", "ja"]).lang, "ja");
  assert.throws(() => parseArgs(["language", "xx"], "en"), /Unknown language/);
  assert.throws(() => parseArgs(["language", "xx"], "de"), /Unbekannte Sprache/);
  assert.match(helpText("de"), /Gerät/);
  assert.match(helpText("de"), /Pläne/);
  assert.doesNotMatch(helpText("de") + helpText("en"), /localbridge|Geraet|Plaene|0PS_LANG/);
  assert.match(helpText("en"), /0ps language/);
});

test("Status findet laufenden Dienst auch unter Agent-Name", async () => {
  const runner = async (_cmd: string, args: string[]) => {
    if (args.includes("localbridge-agent.service")) {
      return { stdout: args.includes("is-active") ? "active\n" : "transient\n" };
    }
    throw new Error("not found");
  };
  const lines = await serviceStatus("linux", "/home/b", {}, runner, "de");
  assert.match(lines.join("\n"), /Dienst:\s+localbridge-agent\.service \(active, transient\)/);
});

test("update uses the existing local setup and rejects configuration or target overrides", () => {
  const options = parseArgs(["update"]);
  assert.deepEqual(options, { ...parseArgs([]), command: "update" });
  assert.equal(parseArgs(["update", "--help"]).command, "help");
  assert.equal(parseArgs(["update", "-v"]).version, true);
  for (const extra of [
    ["other-device"], ["--config", "other.json"], ["--gateway=https://other.invalid"],
    ["--lang", "de"], ["--name=pc"], ["--mode", "ask"], ["--scope=read"],
    ["--allow", "/tmp"], ["--no-browser"], ["--email=test@example.org"],
    ["--yes"], ["-y"], ["--purge"], ["--help","--yes"],
  ]) {
    for (const lang of ["de","en"] as const) {
      assert.throws(() => parseArgs(["update", ...extra], lang), /npx @0ps\/mcp@latest update$/);
    }
  }
  for (const lang of ["de","en"] as const) {
    const help = helpText(lang);
    assert.match(help, /npx @0ps\/mcp setup/);
    assert.match(help, /npx @0ps\/mcp@latest update/);
    assert.match(tipsText(lang), /npx @0ps\/mcp@latest update/);
    assert.match(tipsText(lang,true), /^  npx @0ps\/mcp@latest update /m);
  }
});

test("unpair: Befehl, --yes, Hilfe gruppiert, Tipps mit logout/unpair", () => {
  assert.equal(parseArgs(["unpair"]).command, "unpair");
  assert.equal(parseArgs(["unpair"]).yes, false);
  assert.equal(parseArgs(["unpair", "--yes"]).yes, true);
  assert.equal(parseArgs(["unpair", "-y"]).yes, true);
  for (const lang of ["en", "de"] as const) {
    const help = helpText(lang);
    assert.match(help, /0ps unpair/);
    assert.match(help, /0ps logout/);
    assert.match(help, /npx @0ps\/mcp logout/);
    assert.match(help, /npx @0ps\/mcp unpair/);
    for (const line of help.split("\n")) assert.ok(line.length <= 92, line);
    // Ohne globale Installation: immer npx-Form (kein command not found).
    const tips = tipsText(lang);
    for (const cmd of ["status", "check", "help", "logout", "unpair"]) {
      assert.match(tips, new RegExp(`npx @0ps/mcp ${cmd}`));
      assert.doesNotMatch(tips, new RegExp(`^  0ps ${cmd}`, "m"));
    }
    assert.match(tips, /npx @0ps\/mcp setup/);
    // Global installiert: kurze 0ps-Form, kein npx noetig.
    const short = tipsText(lang, true);
    for (const cmd of ["status", "check", "help", "logout", "unpair"]) {
      assert.match(short, new RegExp(`^  0ps ${cmd}`, "m"));
    }
    assert.doesNotMatch(short.replace("npx @0ps/mcp@latest update",""), /npx/);
  }
  assert.match(helpText("de"), /Anmelden & entfernen:/);
  assert.match(helpText("de"), /Gerät entfernen \(fragt vorher nach\)/);
  assert.match(helpText("en"), /Sign in & remove:/);
});

test("commandOnPath: PATH-Erkennung inkl. Windows-Endungen", () => {
  const exists = (p: string) => p === "/usr/local/bin/0ps" || p === "C:\\bin\\0ps.cmd";
  assert.equal(commandOnPath("0ps", "/usr/bin:/usr/local/bin", exists), true);
  assert.equal(commandOnPath("0ps", "/usr/bin:/bin", exists), false);
  assert.equal(commandOnPath("0ps", undefined, exists), false);
  assert.equal(commandOnPath("0ps", "/tmp/_npx/abc/node_modules/.bin:/usr/bin", p => p.endsWith(".bin/0ps")), false);
  assert.equal(commandOnPath("0ps", "C:\\_npx\\abc\\node_modules\\.bin", () => true, true), false);
  assert.equal(commandOnPath("0ps", "/tmp/node_modules/.bin:/usr/local/bin", exists), true);
  assert.equal(commandOnPath("0ps", "C:\\bin", exists, true), true);
});

test("local launcher preserves arguments and recognizes only exact legacy files", () => {
  const opts = {platform:"linux", home:"/home/x", pathEnv:"/usr/bin", entry:"/home/x/My team's/cli-app/agent.js", existing:null};
  const create = planShim(opts);
  assert.equal(create.action,"create");
  assert.equal(create.path, "/home/x/.local/bin/0ps");
  assert.ok(create.pathHint);
  assert.equal(create.content, "#!/bin/sh\nexec node '/home/x/My team'\\''s/cli-app/agent.js' \"$@\"\n");
  assert.equal(planShim({...opts,existing:create.content}).action,"ours");
  assert.equal(planShim({...opts,existing:shimContent(false)}).action,"legacy");
  assert.equal(planShim({...opts,existing:shimContent(false)+"echo other"}).action,"foreign");
  assert.equal(planShim({...opts,platform:"darwin",pathEnv:"/home/x/.local/bin/:/bin"}).pathHint,false);
  const win = planShim({...opts,platform:"win32",home:"C:\\Users\\x",pathEnv:"C:\\Users\\X\\.local\\bin\\"});
  assert.equal(win.path,"C:\\Users\\x\\.local\\bin\\0ps.cmd");
  assert.equal(win.pathHint,false);
  assert.match(win.content,/cli-app\\agent\.js" %\*/);
  assert.doesNotMatch(win.content,/npx/);
  assert.doesNotMatch(shimPathHint(win,"de"),/setx/i);
  assert.match(shimPathHint(create,"de"),/\.zshrc/);
});

test("setup never accepts forced approval or redirected destinations", () => {
  assert.equal(parseArgs(["setup","remove","--lang","de"]).removeCommand,true);
  for (const extra of [["--yes"],["--purge"],["--allow","."],["--config","profile"],["--gateway","https://example.org"],["--logo-install"],["off"]])
    assert.throws(()=>parseArgs(["setup",...extra]));
});

test("Explicit mosaic uses continuous diagonal strokes with native ink and no terminal queries", () => {
  const tty = { isTty: true, columns: 56, rows: 24 };
  const base = { TERM: "xterm-256color", OPS_LOGO: "mosaic", VTE_VERSION: "6800", LANG: "de_CH.UTF-8", COLORTERM: "truecolor" };
  const clean = (logo: string) => logo.replace(/\x1b\[[0-9;]+m/g, "");
  const logo = terminalLogo({ ...tty, env: base });
  const art = clean(logo);
  assert.match(art, /🭈🭆🭂/u);
  assert.equal(art.split("\n").length, 11);
  assert.ok(art.split("\n").every(line => [...line].length < tty.columns && line.trimEnd() === line));
  assert.doesNotMatch(art, /[\x00-\x09\x0b-\x1f\x7f]/);
  assert.match(logo, /^\x1b\[39m/);
  assert.match(logo, /\x1b\[48;2;/);
  assert.ok(logo.endsWith("\x1b[0m"));
  assert.ok(helpText("de", { ...tty, env: base }).startsWith(logo + "\n"));
  for (const OPS_THEME of ["dark", "light"]) {
    const env = { ...base, OPS_THEME, VTE_VERSION: "8001", COLORTERM: "" };
    const themed = terminalLogo({ ...tty, env });
    assert.match(themed, /\x1b\[38;5;/);
    assert.match(themed, /\x1b\[48;5;/);
    assert.equal(clean(themed), art);
  }
  assert.equal(terminalLogo({ ...tty, env: { ...base, VTE_VERSION: undefined, OPS_LOGO: "mosaic" } }), logo);
  for (const changes of [{columns:55}, {rows:23}])
    assert.doesNotMatch(terminalLogo({ ...tty, env: base, ...changes }), /🭈/u);
  for (const changes of [{VTE_VERSION:"6700"}, {VTE_VERSION:"bad"}, {TERM_PROGRAM:"vscode"},
      {TMUX:"1"}, {STY:"s"}, {CI:"true"}, {XTERM_VERSION:"XTerm(372)"}, {OPS_LOGO:"text"},
      {ALACRITTY_WINDOW_ID:"1"}, {NO_COLOR:""}, {FORCE_COLOR:"0"}])
    assert.doesNotMatch(terminalLogo({ ...tty, env: { ...base, OPS_LOGO:"auto", ...changes } }), /🭈|\x1b[P_\]]/u);
});

test("Auto logo chooses only identified graphics protocols and always respects plain output", () => {
  const tty = { isTty: true, columns: 90, rows: 25 };
  const base = { TERM: "xterm-256color", LANG: "de_CH.UTF-8" };
  for (const [signals, prefix] of [
    [{TERM:"foot"}, "\x1bP"], [{TERM:"foot-direct"}, "\x1bP"],
    [{TERM:"xterm-kitty"}, "\x1b_G"], [{TERM:"xterm-ghostty"}, "\x1b_G"],
    [{TERM_PROGRAM:"iTerm.app", ITERM_SESSION_ID:"1"}, "\x1b]1337;File="],
    [{TERM_PROGRAM:"WezTerm"}, "\x1b]1337;File="],
  ] as const) {
    const env = { ...base, ...signals };
    const logo = terminalLogo({ ...tty, env });
    assert.ok(logo.includes(prefix), env.TERM);
    assert.equal(terminalLogo({ ...tty, env: { ...env, OPS_LOGO: "auto" } }), logo);
    assert.equal(terminalLogo({ ...tty, isTty:false, env: { ...env, FORCE_COLOR:"1" } }), "0ps");
    for (const changes of [{columns:49}, {rows:21}])
      assert.doesNotMatch(terminalLogo({ ...tty, ...changes, env }), /\x1b[P_\]]/);
    for (const changes of [{OPS_LOGO:"text"}, {OPS_LOGO:"typo"}, {NO_COLOR:""}, {FORCE_COLOR:"0"},
        {OPS_PLAIN:"1"}, {CI:"true"}, {STY:"1"}, {TMUX:"1"}, {ZELLIJ:"0"}, {TERM:"screen-256color"},
        {TERM:"tmux-256color"}, {TERM:"dumb"}, {LC_ALL:"C"}, {TERM_PROGRAM:"vscode"}])
      assert.doesNotMatch(terminalLogo({ ...tty, env: { ...env, ...changes } }), /\x1b[P_\]]/);
  }
  for (const hints of [{}, {COLORTERM:"truecolor"}, {TERM_PROGRAM:"iTerm.app"}, {WT_SESSION:"a"},
      {XTERM_VERSION:"XTerm(372)"}, {TERM:"alacritty"}, {TERM_PROGRAM:"Apple_Terminal"}])
    assert.doesNotMatch(terminalLogo({ ...tty, env: { ...base, ...hints } }), /\x1b[P_\]]/);
});

test("Kitty and iTerm reassemble to the same transparent logo and never request a reply", () => {
  const tty = { isTty: true, columns: 80, rows: 24 };
  const images = new Set<string>();
  for (const OPS_THEME of ["light","dark","unknown"]) {
    const env = { TERM:"xterm-256color", LANG:"en_US.UTF-8", OPS_THEME };
    const kitty = terminalLogo({ ...tty, env: { ...env, OPS_LOGO:"kitty" } });
    const iterm = terminalLogo({ ...tty, env: { ...env, OPS_LOGO:"iterm" } });
    const chunks = [...kitty.matchAll(/\x1b_G([^;]+);([a-zA-Z0-9+/=]+)\x1b\\/g)];
    assert.ok(chunks.length > 0);
    assert.equal(chunks.map(m => m[0]).join("") + "\r", kitty);
    for (const [i, match] of chunks.entries()) {
      const last = i === chunks.length - 1;
      assert.equal(match[1], (i === 0 ? "a=T,f=100,t=d,c=38,r=7," : "") + "q=2,m=" + (last ? 0 : 1));
      assert.ok(match[2].length <= 4096 && match[2].length % 4 === 0);
    }
    const data = chunks.map(m => m[2]).join("");
    assert.equal(iterm, "\x1b]1337;File=inline=1;width=38;height=7;preserveAspectRatio=1:" + data + "\x07\r");
    const png = Buffer.from(data,"base64");
    assert.equal(png.subarray(0,8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), 360);
    assert.equal(png.readUInt32BE(20), 132);
    assert.ok(png.includes("tRNS") || png[25] === 6);
    images.add(data);
  }
  assert.equal(images.size, 3);
});

test("Logo font is an explicit, reversible per-user install with a verified font and two sizes", async t => {
  const { existsSync, mkdtempSync, readFileSync, rmSync, readdirSync, statSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { manageLogoFont, canUseLogoFont, canUseCodeFont, fontLogo } = await import("../src/logo-font.js");
  if (process.platform !== "linux" || !existsSync("/usr/bin/fc-match")) return t.skip("Linux fontconfig");
  const home = mkdtempSync(join(tmpdir(), "0ps-logo-"));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const env = { HOME:home, XDG_DATA_HOME:join(home,"data"), XDG_CACHE_HOME:join(home,"cache"),
    LANG:"C.UTF-8", TERM:"xterm-256color", VTE_VERSION:"6800", COLORTERM:"truecolor" };
  const large = { isTty:true, columns: 80, rows: 25, env };
  const normal = terminalLogo(large);
  assert.match(manageLogoFont("status","en",env).message,/--logo-install/);
  assert.deepEqual(readdirSync(home), []);
  const result = manageLogoFont("install","de",env);
  assert.ok(result.ok,result.message);
  const file = join(home,"data","fonts","0ps-terminal","0ps-terminal-v1.ttf");
  const codeFile = join(home,"data","fonts","0ps-terminal","0ps-terminal-codes-v1.ttf");
  const codeInstalled = statSync(codeFile).ctimeMs;
  const first = readFileSync(file);
  assert.ok(manageLogoFont("install","en",env).ok);
  assert.deepEqual(readFileSync(file),first);
  assert.equal(statSync(codeFile).ctimeMs,codeInstalled);
  assert.ok(manageLogoFont("status","de",env).ok);
  const pua = /[\u{109000}-\u{10afff}]/u;
  const installed = statSync(file).ctimeMs;
  const gnome = { ...env, GNOME_TERMINAL_SERVICE: ":1.2" };
  // A new shell, tab or window does not imply a new terminal server.
  assert.equal(canUseLogoFont(gnome, () => installed - 86400000), false);
  assert.equal(canUseLogoFont(gnome, () => installed), false);
  assert.equal(canUseLogoFont(gnome, () => undefined), false);
  assert.equal(canUseLogoFont(gnome, () => { throw Error("proc unavailable"); }), false);
  assert.equal(canUseLogoFont(gnome, () => installed + 2000), true);
  assert.equal(canUseLogoFont(env, () => installed + 2000), false);
  assert.equal(canUseLogoFont({ ...gnome, SSH_TTY: "tty" }, () => installed + 2000), false);
  assert.equal(canUseCodeFont(gnome, () => codeInstalled), false);
  assert.equal(canUseCodeFont(gnome, () => undefined), false);
  assert.equal(canUseCodeFont(gnome, () => { throw Error("proc unavailable"); }), false);
  assert.equal(canUseCodeFont(gnome, () => codeInstalled + 2000), true);
  assert.equal(canUseCodeFont(env, () => codeInstalled + 2000), false);
  for (const session of [{SSH_TTY:"tty"}, {SSH_CONNECTION:"remote"}, {MOSH_CONNECTION:"remote"}, {WT_SESSION:"tty"}])
    assert.equal(canUseCodeFont({ ...gnome, ...session }, () => codeInstalled + 2000), false);
  assert.doesNotMatch(terminalLogo(large), pua);
  assert.match(terminalLogo(large), /[▀▄]/);
  assert.doesNotMatch(terminalLogo(large), /🭈/u);
  assert.match(terminalLogo({ ...large, columns: 56 }), /🭈/u);
  assert.equal(terminalLogo(large), normal);
  assert.notEqual(terminalLogo({ ...large, env: { ...env, OPS_LOGO: "mosaic" } }), normal);
  assert.match(manageLogoFont("status","de",env).message, /Ersatzgrafik/);
  assert.match(manageLogoFont("status","en",env).message, /fallback graphic/);
  for (const [columns,rows,height] of [[56,24,7],[80,24,7],[79,25,7],[80,25,8]]) {
    for (const OPS_THEME of ["dark","light"] as const) for (const OPS_LOGO_GRID of ["19","20"]) {
      const text = fontLogo({ ...env, OPS_LOGO_GRID }, columns, rows, OPS_THEME);
      assert.match(text,pua);
      assert.equal(text.split("\n").length,height);
      assert.ok(text.split("\n").every(line => [...line].length < columns));
      assert.doesNotMatch(text,/\x1b/);
    }
  }
  for (const changes of [{ SSH_TTY:"tty" }, { SSH_CONNECTION:"remote" }, { TERM_PROGRAM:"vscode" },
    { TMUX:"yes" }, { NO_COLOR:"" }, { OPS_LOGO:"text" }, { OPS_LOGO:"mosaic" }, { OPS_PLAIN:"1" },
    { VTE_VERSION:undefined }, { VTE_VERSION:"5000" }])
    assert.doesNotMatch(terminalLogo({ ...large, env:{ ...env, ...changes } }),pua);
  assert.equal(terminalLogo({ ...large,isTty:false }),"0ps");
  assert.ok(manageLogoFont("remove","de",env).ok);
  assert.ok(!existsSync(file));
  assert.ok(!existsSync(codeFile));
  assert.equal(terminalLogo(large),normal);
  assert.ok(manageLogoFont("remove","en",env).ok);
});

test("Adding the code font preserves an existing v1 logo and only enables new glyphs in a fresh session", async t => {
  const { existsSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync, unlinkSync } = await import("node:fs");
  if (process.platform !== "linux" || !existsSync("/usr/bin/fc-match")) return t.skip("Linux fontconfig");
  const { tmpdir } = await import("node:os");
  const { gunzipSync } = await import("node:zlib");
  const { fontGzip } = await import("../src/logo-font-data.js");
  const { manageLogoFont, canUseLogoFont, canUseCodeFont } = await import("../src/logo-font.js");
  const home = mkdtempSync(join(tmpdir(), "0ps-logo-upgrade-"));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const env = { HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: join(home,"cache"), LANG:"C.UTF-8",
    TERM:"xterm-256color", VTE_VERSION:"6800", GNOME_TERMINAL_SERVICE:":1.2" };
  const folder = join(home,"fonts","0ps-terminal");
  const logo = join(folder,"0ps-terminal-v1.ttf"), code = join(folder,"0ps-terminal-codes-v1.ttf");
  mkdirSync(folder, { recursive:true });
  writeFileSync(logo, gunzipSync(Buffer.from(fontGzip,"base64")));
  const first = statSync(logo);
  assert.match(manageLogoFont("status","de",env).message, /Codes und Meldungen.*\n.*--logo-install/);
  assert.match(manageLogoFont("status","en",env).message, /codes and messages.*\n.*--logo-install/);
  assert.equal(canUseCodeFont(env, () => Date.now() + 1000), false);
  assert.equal(existsSync(code), false);
  assert.ok(manageLogoFont("install","en",env).ok);
  assert.equal(statSync(logo).ino, first.ino);
  assert.equal(statSync(logo).ctimeMs, first.ctimeMs);
  const ready = () => Date.now() + 1000;
  assert.equal(canUseLogoFont(env, ready), true);
  assert.equal(canUseCodeFont(env, ready), true);
  writeFileSync(code, "changed");
  assert.equal(canUseCodeFont(env, ready), false);
  assert.equal(canUseLogoFont(env, ready), true);
  for (const action of ["install","remove","status"] as const)
    assert.equal(manageLogoFont(action,"en",env).ok,false);
  assert.equal(statSync(logo).ctimeMs, first.ctimeMs);
  unlinkSync(code);
  assert.ok(manageLogoFont("remove","en",env).ok);
  assert.equal(existsSync(logo), false);
});

test("Font commands leave modified files, foreign files and links alone", async t => {
  if (process.platform !== "linux") return t.skip("Linux only");
  const { manageLogoFont } = await import("../src/logo-font.js");
  const { mkdtempSync,mkdirSync,readFileSync,writeFileSync,lstatSync,symlinkSync,unlinkSync,rmSync,readdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { fontSize } = await import("../src/logo-font-data.js");
  const home = mkdtempSync(join(tmpdir(), "0ps-logo-path-"));
  t.after(() => rmSync(home, { force:true,recursive:true }));
  const env = { HOME:home, XDG_DATA_HOME:home };
  const folder = join(home,"fonts","0ps-terminal");
  const foreign = join(home,"unchanged");
  mkdirSync(folder, { recursive:true });
  const data = Buffer.alloc(fontSize, 18);
  writeFileSync(foreign,data);
  for (const name of ["0ps-terminal-v1.ttf", "0ps-terminal-codes-v1.ttf"]) {
    const file = join(folder, name);
    for (const link of [false,true]) {
      if (link) symlinkSync(foreign,file);
      else writeFileSync(file,data);
      for (const action of ["install","remove","status"] as const)
        assert.equal(manageLogoFont(action,"de",env).ok,false);
      assert.deepEqual(readdirSync(folder), [name]);
      assert.equal(lstatSync(file).isSymbolicLink(),link);
      assert.deepEqual(readFileSync(file),data);
      unlinkSync(file);
    }
  }
  rmSync(folder, {recursive:true});
  symlinkSync(home,folder);
  assert.equal(manageLogoFont("install","en",env).ok,false);
  assert.deepEqual(readFileSync(foreign),data);
});

test("First-run font offer requires a supported local GNOME session and never writes to the profile", async t => {
  const { existsSync, mkdtempSync, readdirSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { offeredFonts } = await import("../src/format.js");
  const home = mkdtempSync(join(tmpdir(), "0ps-offer-"));
  t.after(() => rmSync(home, { recursive:true, force:true }));
  const env = { HOME:home, LANG:"de_CH.UTF-8", TERM:"xterm-256color", VTE_VERSION:"6800", GNOME_TERMINAL_SERVICE:":1.2" };
  const tty = { env, isTty:true, columns:80, rows:25 };
  const local = () => Date.now() - 10000;
  for (const changes of [{ CI:"true" }, { SSH_CLIENT:"remote" }, { SSH_CONNECTION:"remote" }, { SSH_TTY:"tty" },
    { MOSH_CONNECTION:"remote" }, { TMUX:"pane" }, { STY:"screen" }, { ZELLIJ:"1" }, { TERM_PROGRAM:"vscode" },
    { WSL_DISTRO_NAME:"Ubuntu" }, { WSL_INTEROP:"socket" }, { WT_SESSION:"windows" }, { GNOME_TERMINAL_SERVICE:"" },
    { VTE_VERSION:"6700" }, { TERM:"xterm" }, { LANG:"C" }, { NO_COLOR:"" }, { FORCE_COLOR:"0" }, { OPS_PLAIN:"1" },
    { OPS_LOGO:"compact" }, { OPS_LOGO:"text" }, { OPS_LOGO:"mosaic" }, { HOME:"relative" }])
    assert.equal(offeredFonts({ ...tty, env:{ ...env, ...changes } }, local), undefined, JSON.stringify(changes));
  assert.equal(offeredFonts({ ...tty, isTty:false }, local), undefined);
  assert.equal(offeredFonts({ ...tty, columns:40 }, local), undefined);
  assert.equal(offeredFonts({ ...tty, rows:17 }, local), undefined);
  assert.equal(offeredFonts(tty, () => undefined), undefined);
  assert.equal(offeredFonts(tty, () => { throw Error("no /proc"); }), undefined);
  const supported = process.platform === "linux" && existsSync("/usr/bin/fc-match");
  assert.equal(offeredFonts({ ...tty, columns:41, rows:18 }, local), supported ? "both" : undefined);
  assert.deepEqual(readdirSync(home), []);
});

test("Offer missing code glyphs to existing users, never reinstall stale or modified fonts", async t => {
  const { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync, readdirSync } = await import("node:fs");
  if (process.platform !== "linux" || !existsSync("/usr/bin/fc-match")) return t.skip("Linux fontconfig");
  const { tmpdir } = await import("node:os");
  const { gunzipSync } = await import("node:zlib");
  const { offeredFonts } = await import("../src/format.js");
  const home = mkdtempSync(join(tmpdir(), "0ps-offer-upgrade-"));
  t.after(() => rmSync(home, { recursive:true, force:true }));
  const env = { HOME:home, XDG_DATA_HOME:home, LANG:"C.UTF-8", TERM:"xterm", COLORTERM:"truecolor",
    VTE_VERSION:"6800", GNOME_TERMINAL_SERVICE:":1.3" };
  const tty = { env, isTty:true, columns:56, rows:24 };
  const local = () => Date.now() - 10000;
  const folder = join(home,"fonts","0ps-terminal");
  const logo = join(folder,"0ps-terminal-v1.ttf"), code = join(folder,"0ps-terminal-codes-v1.ttf");
  mkdirSync(folder, { recursive:true });
  writeFileSync(logo, gunzipSync(Buffer.from((await import("../src/logo-font-data.js")).fontGzip, "base64")));
  assert.equal(offeredFonts({ ...tty, columns:41, rows:18 }, local), "codes");
  assert.deepEqual(readdirSync(folder), ["0ps-terminal-v1.ttf"]);
  writeFileSync(code, gunzipSync(Buffer.from((await import("../src/code-font-data.js")).fontGzip, "base64")));
  assert.equal(offeredFonts(tty, local), undefined);
  assert.equal(offeredFonts(tty, () => Date.now() + 10000), undefined);
  unlinkSync(logo);
  assert.equal(offeredFonts(tty, local), "logo");
  assert.equal(offeredFonts({ ...tty, columns:55 }, local), undefined);
  assert.equal(offeredFonts({ ...tty, rows:23 }, local), undefined);
  writeFileSync(code, "foreign");
  assert.equal(offeredFonts(tty, local), undefined);
});
