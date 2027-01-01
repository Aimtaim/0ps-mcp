import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alreadyRunningText, compareVersions, connectionCheckLines,
  fetchLatestVersion, parseLatestVersion, updateNotice,
} from "../src/check.js";
import { helpText, parseArgs } from "../src/cli.js";
import { doctorExitCode, doctorReport, runDoctor, serviceHealth, type DoctorInput } from "../src/doctor.js";
import { serviceStatus } from "../src/service.js";

test("Versionen vergleichen und Latest parsen", () => {
  assert.equal(compareVersions("0.4.10", "0.4.9"), 1);
  assert.equal(compareVersions("0.4.5", "0.4.5"), 0);
  assert.equal(compareVersions("0.4.4", "0.4.5"), -1);
  assert.equal(parseLatestVersion({ version: "0.4.6" }), "0.4.6");
  assert.equal(parseLatestVersion({ version: "kaputt" }), null);
  assert.equal(parseLatestVersion(null), null);
  for (const version of ["1.2.3-rc.1", "0.4.6\nnot a version", "0.4.6\x1b[2J"]) {
    assert.equal(parseLatestVersion({version}), null);
  }
});

test("A newer CLI adds an advisory without embedding an action in the status row", () => {
  assert.equal(updateNotice("0.4.5", "0.4.6", "de"), "0.4.6 verfügbar (CLI 0.4.5)");
  assert.equal(updateNotice("0.4.5", "0.4.6", "en"), "0.4.6 available (CLI 0.4.5)");
  assert.equal(updateNotice("0.4.5", "0.4.5", "de"), null);
  assert.equal(updateNotice("0.4.5", null, "de"), null);
});

test("Update-Check offline still", async () => {
  assert.equal(await fetchLatestVersion(async () => { throw new Error("offline"); }), null);
  assert.equal(await fetchLatestVersion(async () => ({ ok: false, json: async () => ({}) })), null);
  assert.equal(await fetchLatestVersion(async () => ({ ok: true, json: async () => ({ version: "0.4.6" }) })), "0.4.6");
});

test("Verbindungs-Test: Status je Zeile mit naechstem Schritt", () => {
  const lines = connectionCheckLines({
    gateway: "https://gateway.0ps.ch", gatewayOk: true,
    loginEmail: "demo@example.invalid", paired: true, deviceName: "pop-os",
    mode: "system-bypass", rawSet: false, runningPid: 123,
    updateLine: updateNotice("0.4.5", "0.4.6", "de"), canUpdate:true,
  }, "de", {platform:"linux"});
  assert.ok(lines.length >= 7);
  assert.match(lines[0], /^\[ok\]\s+Gateway:\s+erreichbar/);
  assert.match(lines[1], /angemeldet als demo@example\.invalid/);
  assert.match(lines[2], /pop-os lokal gekoppelt/);
  assert.match(lines[4], /^\[i\]\s+RAW:.*optional/);
  assert.equal(lines.at(-1)?.trim(), "npx @0ps/mcp open devices");
  assert.match(lines[5], /läuft lokal \(PID 123\)/);
  assert.match(lines.join("\n"), /\[i\]\s+Update:\s+0\.4\.6 verfügbar/);
  const miss = connectionCheckLines({
    gateway: "https://gateway.0ps.ch", gatewayOk: false,
    loginEmail: null, loginExpired: true, paired: false,
    deviceName: "pop-os", rawSet: true, runningPid: null,
  }, "en");
  assert.match(miss.join("\n"), /not reachable[\s\S]*npx @0ps\/mcp check/);
  for (const text of ["session expired", "not paired", "not chosen", "not running"]) {
    assert.match(miss.join("\n"), new RegExp(text));
  }
  assert.deepEqual(miss.filter(line => line.includes("npx")), ["  npx @0ps/mcp check"]);
  // Behind a proxy both outcomes say so, and a failure points at the variable.
  const base = { gateway: "https://gateway.0ps.ch", loginEmail: null, paired: true, deviceName: "pop-os", rawSet: true, proxy: true };
  assert.match(connectionCheckLines({ ...base, gatewayOk: true }, "de")[0], /^\[ok\]\s+Gateway:\s+erreichbar über den Proxy · https:\/\/gateway\.0ps\.ch$/);
  assert.match(connectionCheckLines({ ...base, gatewayOk: true }, "en")[0], /reachable through the proxy · /);
  const blocked = (lang: "de" | "en") => connectionCheckLines({ ...base, gatewayOk: false }, lang).join(" ").replace(/\s+/g, " ");
  assert.match(blocked("de"), /nicht erreichbar \(über den Proxy\).*Proxy-Adresse in HTTPS_PROXY/);
  assert.match(blocked("en"), /not reachable \(through the proxy\).*proxy address in HTTPS_PROXY/);
});

test("check prioritises one actionable, copyable step in both languages", () => {
  const input = {gateway:"https://gateway.0ps.ch", gatewayOk:true, loginEmail:null,
    paired:true, deviceName:"pop-os", mode:"ask", rawSet:false, runningPid:42};
  for (const lang of ["de", "en"] as const) {
    for (const [changes, command] of [
      [{loginIssue:"storage", paired:false}, "npx @0ps/mcp check"],
      [{loginIssue:"unverified", runningPid:null}, "npx @0ps/mcp check"],
      [{paired:false, runningPid:null, mode:undefined}, "npx @0ps/mcp"],
      [{paired:false}, "npx @0ps/mcp status"],
      [{runningPid:null, loginExpired:true}, "npx @0ps/mcp"],
      [{loginExpired:true}, "npx @0ps/mcp login"],
      [{mode:undefined}, "npx @0ps/mcp mode"],
      [{mode:undefined, loginExpired:true}, "npx @0ps/mcp mode"],
    ] as const) {
      const lines = connectionCheckLines({...input, ...changes}, lang, {columns:32, isTty:false, env:{}});
      assert.ok(lines.every(line => line.length <= 32), lines.join("\n"));
      assert.deepEqual(lines.filter(line => line.includes("npx")).map(line => line.trim()), [command]);
      const headline = lang === "de" ? "Nächster Schritt" : "Next step";
      if (command.endsWith(" login")) {
        assert.ok(lines.some(line => line.startsWith("Optional")));
        assert.ok(!lines.includes(headline));
      } else assert.ok(lines.includes(headline));
    }
    for (const rawSet of [true,false]) {
      const clean = connectionCheckLines({...input, rawSet}, lang);
      assert.doesNotMatch(clean.join("\n"), /npx|\[!\]/);
    }
  }
});

test("Only ok is green, values line up and fallback commands work without a global CLI", () => {
  const input = {gateway:"https://gateway.0ps.ch", gatewayOk:true, loginEmail:null,
    loginExpired:true, paired:true, deviceName:"pop-os", mode:"ask", rawSet:false, runningPid:42};
  const tty=connectionCheckLines(input,"de",{isTty:true,env:{}});
  const plain=connectionCheckLines(input,"de",{isTty:false,env:{}});
  assert.deepEqual(tty.map(s=>s.replace(/\x1b\[[0-9;]*m/g, "")),plain);
  assert.equal(tty.filter(s=>s.startsWith("[\x1b[1;32mok\x1b[0m]")).length,3);
  assert.equal(tty[1],plain[1]);
  assert.match(plain[1],/^\[i\]\s+Login:\s+Terminal-Sitzung abgelaufen$/);
  assert.match(plain[3],/^\[i\].*ask \(lokal gespeichert\)/);
  assert.doesNotMatch(plain.join("\n"),/\[!\]|Nächster Schritt/);
  assert.equal(plain.at(-1)?.trim(), "npx @0ps/mcp login");
  assert.equal(plain.filter(line => line.startsWith("[")).length,6);
  assert.equal(plain[0].indexOf("erreichbar"),plain[1].indexOf("Terminal"));
  assert.equal(plain[0].indexOf("erreichbar"),plain[4].indexOf("Passwort"));
  for(const env of [{NO_COLOR:""},{TERM:"dumb"}]) {
    assert.deepEqual(connectionCheckLines(input,"de",{isTty:true,env}),plain);
  }
  const narrow=connectionCheckLines(input,"de",{isTty:false,columns:32});
  assert.ok(narrow.every(s=>s.length<=32));
  assert.ok(narrow.some(s=>s.trim()==="npx @0ps/mcp login"));
  assert.doesNotMatch(connectionCheckLines({...input,deviceName:"\x1b[31m\n[ok]"},"de",{isTty:false}).join(""),/\x1b|\n/);
});

test("Duplicate launches explain the PID, foreground and autostart without advising an update", () => {
  assert.equal(parseArgs(["check"]).command, "check");
  assert.match(helpText("en"), /0ps check\s+Connection test/);
  assert.match(helpText("de"), /0ps check\s+Verbindungs-Test/);
  for (const lang of ["de","en"] as const) {
    for (const installed of [true,false]) {
      const run = installed ? "0ps" : "npx @0ps/mcp";
      for (const columns of [32,78]) {
        const text = alreadyRunningText(847312,lang,installed,columns);
        const words = text.replace(/\s+/g, " ");
        assert.match(words,lang === "de" ? /läuft schon für dieses Gerät .*PID 847312/ : /already running for this device .*PID 847312/);
        assert.match(words,lang === "de" ? /CLI-Version.*nicht ersetzt/ : /CLI version.*was not replaced/);
        assert.match(words,lang === "de" ? /ursprünglichen Terminal Strg\+C.*Autostart/ : /Ctrl\+C in the original terminal.*autostart/);
        assert.doesNotMatch(text,/unpair|logout|update|raw-passwort|kill|stoeren|Fuer/);
        const lines = text.split("\n");
        assert.ok(lines.every(line => line.length <= columns));
        assert.ok(lines.includes("  " + run + " watch"));
        assert.ok(lines.includes("  " + run + " check"));
        assert.ok(lines.includes("  " + run + " status"));
        if (columns === 78) assert.ok(lines.length <= 10);
      }
    }
    const lines=connectionCheckLines({gateway:"https://example.test",gatewayOk:true,
      loginEmail:null,paired:true,deviceName:"PC",mode:"ask",rawSet:true,runningPid:null,canUpdate:true,
      updateLine:updateNotice("0.4.5","0.4.6",lang)},lang,{columns:32,isTty:false});
    assert.ok(lines.some(line=>line.trim()==="npx @0ps/mcp@latest update"));
    assert.ok(lines.every(line=>line.length<=32));
  }
});

test("doctor reads real serviceStatus labels in both languages without starting services", async () => {
  for (const lang of ["de", "en"] as const) {
    const status = async (platform: string, active: string, enabled: string) =>
      serviceHealth(await serviceStatus(platform, "/no-service-here", {}, async (_, args) =>
        ({ stdout: args[1] === "is-active" ? active : enabled }), lang));
    assert.equal(await status("linux", "active", "enabled"), "active");
    assert.equal(await status("linux", "active", "transient"), "active");
    assert.equal(await status("linux", "inactive", "enabled"), "registered");
    assert.equal(await status("linux", "inactive", "disabled"), "unknown");
    assert.equal(await status("win32", "", "sample"), "registered");
    assert.equal(await status("darwin", "", "sample"), "registered");
  }
  assert.equal(serviceHealth(["Autostart: /usr/active/localbridge.service (active, enabled)"]), "unknown");
});

test("doctor preserves privacy and prioritises hard failures over optional settings", async () => {
  const healthy = async () => ({ok:true, json:async()=>({ok:true})});
  const input: DoctorInput = {nodeVersion:"v22.0.0", gateway:"https://internal.invalid/private",
    paired:true, mode:"ask", directoryCount:1, accessibleDirectories:1, rawConfigured:true, serviceStatus:"active"};
  for (const lang of ["de", "en"] as const) {
    for (const [changes, command, exit] of [
      [{paired:false, mode:undefined, rawConfigured:false}, "npx @0ps/mcp", 1],
      [{nodeVersion:"v18.0.0", paired:false}, "node --version", 1],
      [{mode:"system-bypass"}, "npx @0ps/mcp status", 0],
      [{mode:undefined}, "npx @0ps/mcp mode", 0],
      [{accessibleDirectories:0, rawConfigured:false}, "npx @0ps/mcp status", 0],
      [{serviceStatus:"registered"}, "npx @0ps/mcp status", 0],
    ] as const) {
      const checks = await runDoctor({...input, lang, ...changes}, healthy);
      const report = doctorReport(checks, lang, 32).replace(/\x1b\[[0-9;]*m/g, "");
      assert.equal(doctorExitCode(checks), exit);
      assert.match(report, lang === "de" ? /Nur Lesezugriffe/ : /Read-only diagnostic/);
      assert.doesNotMatch(report, /internal|private|--yes|--purge/);
      const lines = report.split("\n");
      assert.ok(lines.every(line => line.length <= 32), report);
      assert.deepEqual(lines.filter(line => /npx|node --/.test(line)).map(line => line.trim()), [command]);
    }
    const offline = await runDoctor({...input, lang, paired:false}, async () => { throw Error("secret"); });
    assert.equal(doctorExitCode(offline), 1);
    const report = doctorReport(offline, lang);
    assert.match(report, /npx @0ps\/mcp status/);
    assert.doesNotMatch(report, /internal|private|secret/);
    const clean = await runDoctor({...input, lang}, healthy);
    assert.doesNotMatch(doctorReport(clean, lang), /npx|\[WARN\]|\[FAIL\]/);
    // Behind a proxy the report says so and points at the variable, without a host name.
    const flat = (checks: Awaited<ReturnType<typeof runDoctor>>) => doctorReport(checks, lang).replace(/\s+/g, " ");
    assert.match(flat(await runDoctor({...input, lang, proxy:true}, healthy)),
      lang === "de" ? /Erreichbar \(über den Proxy\)/ : /responds \(through the proxy\)/);
    assert.match(flat(await runDoctor({...input, lang, proxy:true}, async () => { throw Error("secret"); })),
      lang === "de" ? /nicht erreichbar \(über den Proxy\).*Proxy-Adresse in HTTPS_PROXY/ : /not reachable \(through the proxy\).*proxy address in HTTPS_PROXY/);
  }
});

import { bigCode, clearTerminal, colorsEnabled, errorBlock, okBlock, paintLogo, pairingCodeBlock, terminalTheme, warnText } from "../src/format.js";
test("Compact results distinguish errors from success without colour or large banners", () => {
  const opts = { columns: 32, isTty: true, env: { NO_COLOR: "1" } };
  const de = errorBlock("RAW-Passwörter stimmen nicht überein, nichts gespeichert.", "npx @0ps/mcp raw-passwort", "de", opts);
  assert.match(de.trim(), /^\[Fehler\] RAW-Passwörter/);
  assert.match(de, /nichts\s+gespeichert\./);
  assert.match(de, /\n\nNächster Schritt\n  npx @0ps\/mcp raw-passwort\n$/);
  assert.doesNotMatch(de, /888888|\x1b|\[OK\]/);
  assert.ok(de.trim().split("\n").every(line => line.length <= 32));
  assert.match(errorBlock("Unknown command", "0ps help", "en", opts), /\[Error\] Unknown command\n\nNext step\n  0ps help/);
  assert.match(okBlock("Gerät gekoppelt", "0ps check", "de", opts), /\[OK\] Gerät gekoppelt\n\nNächster Schritt\n  0ps check/);
  assert.match(okBlock("Signed in", "0ps", "en", opts), /\[OK\] Signed in\n\nNext step\n  0ps/);
  for (const text of [warnText("Modus"), alreadyRunningText(123, "de")]) {
    assert.doesNotMatch(text, /\[(?:OK|Fehler|Error)\]/);
  }
});

test("Kopplungs-Code bleibt lesbar, der Link kopierbar und die Bestätigung privat", () => {
  const url = "https://gateway.0ps.ch/device?code=ABCD-2345";
  const plain = {isTty:true, columns:78, rows:24, env:{OPS_PLAIN:"1"}};
  const de = pairingCodeBlock("ABCD-2345", url, 600, "de", plain);
  assert.ok(de.includes(url) && de.includes("ABCD-2345") && de.includes("10 min"));
  assert.ok(de.includes("eigenen Konto") && de.includes("Rechte"));
  assert.ok(!de.includes("senden") && !de.includes(bigCode("ABCD-2345")));
  assert.ok(de.split("\n").length < 12);
  const en = pairingCodeBlock("ABCD-2345", url, 27, "en", plain);
  assert.match(en,/27 s/);
  assert.match(en,/private/);
  assert.doesNotMatch(en,/trusted person/);
});

test("Redirected pairing and support output never includes a code, link or graphic", async () => {
  const { displayCode, terminalOnlyNotice } = await import("../src/format.js");
  const url="https://gateway.example/device?code=A4HX-N27K";
  for (const lang of ["de","en"] as const) {
    const notice=terminalOnlyNotice(lang);
    assert.match(notice,lang==="de" ? /direkt im Terminal/ : /directly in your terminal/);
    for (const env of [{}, {NO_COLOR:"1"}, {OPS_PLAIN:"1"}, {TERM:"dumb"},
                       {LANG:"de_CH.UTF-8",FORCE_COLOR:"1",OPS_LOGO:"sixel"}]) {
      const pipe={isTty:false,rows:32,columns:120,env};
      for(const code of ["A4HX-N27K","ABCD-EFGH-2345","unexpected\ntext"]) {
        assert.equal(displayCode(code,pipe,lang),notice);
        assert.equal(pairingCodeBlock(code,url,600,lang,pipe),notice);
      }
    }
  }
});

test("Untrusted terminal text cannot break a status line or change a comparison", async () => {
  const { kvLine, flowHeading, statusLine } = await import("../src/format.js");
  const opts={isTty:true,env:{NO_COLOR:"1"}};
  const name="PC\r\n\u2028\u2029\u202e\u2066\u001b\u009bTest";
  for(const line of [kvLine("Device",name), flowHeading(name,1,2,name,opts), statusLine("ok","OK",name,opts,"")]) {
    assert.doesNotMatch(line,/[\p{Cc}\p{Cf}\u2028\u2029]/u);
    assert.match(line,/PC +Test/);
  }
  const url="https://gateway.example/device?code=A4HX-N27K";
  assert.throws(()=>pairingCodeBlock("A4HX-N27K",url+"\u202e",600,"de",opts),/Invalid device comparison/);
  assert.throws(()=>pairingCodeBlock("A4HX-\rN27K",url,600,"de",opts),/Invalid device comparison/);
});

test("Clear nur im TTY, Check: gekoppelt ohne Login ist ok (Gerätetoken)", () => {
  let out = "";
  clearTerminal(true, (t) => { out += t; });
  assert.equal(out, "\x1b[2J\x1b[H");
  out = "";
  clearTerminal(false, (t) => { out += t; });
  assert.equal(out, "");
  const paired = connectionCheckLines({
    gateway: "https://gateway.0ps.ch", gatewayOk: true,
    loginEmail: null, paired: true, deviceName: "pop-os",
    mode: "system-bypass", rawSet: true, runningPid: 123,
  }, "de").join("\n");
  assert.match(paired, /\[i\]\s+Login:\s+Terminal-Anmeldung optional/);
  const unpaired = connectionCheckLines({
    gateway: "https://gateway.0ps.ch", gatewayOk: true,
    loginEmail: null, paired: false, deviceName: "pop-os",
    rawSet: true, runningPid: null,
  }, "de").join("\n");
  assert.match(unpaired, /\[i\]\s+Login:\s+Anmeldung beim Koppeln möglich/);
});

test("Farben: Theme, NO_COLOR, Pipe, OK gruen ERROR rot Code weiss/schwarz", () => {
  assert.equal(terminalTheme({ COLORFGBG: "15;0" }), "dark");
  assert.equal(terminalTheme({ COLORFGBG: "0;15" }), "light");
  assert.equal(terminalTheme({ OPS_THEME: "light", COLORFGBG: "15;0" }), "light");
  assert.equal(colorsEnabled({ env: { NO_COLOR: "" }, isTty: true }), false);
  assert.equal(colorsEnabled({ env: {}, isTty: false }), false);
  assert.equal(colorsEnabled({ env: { TERM: "dumb" }, isTty: true }), false);
  assert.ok(paintLogo("LOGO", { env: { COLORFGBG: "15;0" }, isTty: true }).startsWith("\x1b[1;97m"));
  assert.ok(paintLogo("LOGO", { env: { COLORFGBG: "0;15" }, isTty: true }).startsWith("\x1b[1;30m"));
  assert.equal(paintLogo("LOGO", { env: { NO_COLOR: "1" }, isTty: true }), "LOGO");
  assert.ok(okBlock("fertig", "weiter", "de", { env: {}, isTty: true }).includes("\x1b[1;32m"));
  assert.ok(errorBlock("kaputt", "weiter", "de", { env: {}, isTty: true }).includes("\x1b[1;31m"));
  const dark = pairingCodeBlock("ABCD-2345", "https://gateway.0ps.ch/device", 600, "de", { env: { COLORFGBG: "15;0" }, isTty: true });
  assert.ok(dark.includes("\x1b[1;97m"));
  assert.ok(dark.includes("ABCD-2345"));
  const pipe = pairingCodeBlock("ABCD-2345", "https://gateway.0ps.ch/device", 600, "de", { env: {}, isTty: false });
  assert.ok(!pipe.includes("\x1b["));
});

test("Unavailable sessions never display a cached identity as verified", () => {
  for (const lang of ["de","en"] as const) {
    for (const loginIssue of ["storage","unverified"] as const) {
      const text = connectionCheckLines({ gateway:"https://example.test", gatewayOk:true,
        paired:true, loginIssue, loginEmail:"cached@example.org", deviceName:"PC", rawSet:false },lang).join("\n");
      assert.doesNotMatch(text,/cached@|\[ok\]\s+Login|\blogin\b|session expired|Sitzung abgelaufen/);
      assert.match(text,/npx @0ps\/mcp check/);
      if (loginIssue === "storage") assert.doesNotMatch(text,/\[ok\]\s+Gateway|Internet/);
    }
  }
});

test("Comparison codes fit interactive screens and keep one selectable exact line", async () => {
  const { displayCode, flowHeading } = await import("../src/format.js");
  for (const code of ["A4HX-N27K", "ABCD-EFGH-2345"]) {
    for (const columns of [24,40,46,48,59,60,71,72,77,78,90,92,93,132]) {
      const output=displayCode(code,{env:{NO_COLOR:"1",LANG:"de_CH.UTF-8"},isTty:true,columns,rows:26});
      const lines=output.split("\n");
      assert.equal(lines.at(-1),code);
      assert.equal(lines.filter(line=>line===code).length,1);
      assert.ok(lines.every(line=>line.length<=columns));
      assert.equal(lines.length,columns>=code.length*5+1?7:1);
      assert.doesNotMatch(output,/\x1b/);
    }
    for (const options of [{isTty:true,rows:14,env:{NO_COLOR:"1"}},{isTty:true,env:{TERM:"dumb"}},{isTty:true,env:{OPS_PLAIN:"1",NO_COLOR:"1"}}])
      assert.equal(displayCode(code,{env:{},columns:132,rows:26,...options}),code);
  }
  const title=flowHeading("Eigenes Gerät",2,3,"Rechte festlegen",{isTty:false,columns:32,env:{}});
  assert.match(title,/0ps.*Eigenes Gerät\n2\/3  Rechte festlegen/);
});

test("Comparison alphabet keeps every letter and digit distinct in text and graphics", async () => {
  const { blockType, cellType, vteType } = await import("../src/code-type.js");
  const { codeMasks, codeHeight } = await import("../src/terminal-art.js");
  const alphabet = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789");
  for (const ch of alphabet) {
    assert.equal(vteType[ch].length, 5);
    assert.ok(vteType[ch].every(row => [...row].length === 8 && row.trim()));
    assert.equal(cellType[ch].length, 5);
    assert.ok(cellType[ch].every(row => row.length === 7 && /^[ #]+$/.test(row) && row.trim()));
    assert.equal(blockType[ch].length, 5);
    assert.ok(blockType[ch].every(row => row.length === 6 && row.trim()));
    assert.equal(codeMasks[ch].length, codeHeight / 6);
    assert.ok(codeMasks[ch].every(row => row.length === 3));
  }
  for (const table of [blockType, cellType, vteType, codeMasks]) {
    assert.equal(new Set(alphabet.map(ch => JSON.stringify(table[ch]))).size, alphabet.length);
  }
});

test("GNOME without a verified logo font keeps the desktop tornado, even with sloped code glyphs", async () => {
  const {terminalLogo,terminalDemo} = await import("../src/format.js");
  const {desktopLogo,mosaicLogo} = await import("../src/terminal-logo.js");
  const {displayStatus} = await import("../src/terminal-display.js");
  const env = {TERM:"xterm-256color",LANG:"de_CH.UTF-8",VTE_VERSION:"6800",GNOME_TERMINAL_SERVICE:":1.23"};
  for (const OPS_THEME of ["dark","light","unknown"] as const) {
    for (const COLORTERM of ["truecolor",""]) {
      const rgb = !!COLORTERM;
      const tty = {platform:"linux" as const, isTty:true, env:{...env,OPS_THEME,COLORTERM}};
      const full = desktopLogo(rgb ? "rgb" : "indexed",OPS_THEME);
      const compact = mosaicLogo(rgb,OPS_THEME,true);
      for (const [columns,rows,expected] of [[192,46,full],[62,24,full],[61,24,compact],[62,23,compact],
          [56,24,compact],[34,18,compact],[33,18,"0ps"],[62,17,"0ps"]] as const) {
        const style = {...tty,columns,rows};
        assert.equal(terminalLogo(style),expected);
        assert.ok(terminalDemo("de",style).startsWith(expected+"\n"));
        assert.ok(helpText("de",style).startsWith(expected+"\n"));
        const label = expected === full ? "Tornado-Raster" : expected === compact ? "Kompakter Schriftzug" : "0ps";
        assert.ok(displayStatus("no-profile",style,"de")?.summary.includes("Logo  ·  " + label));
      }
      const render = (OPS_LOGO:string) => terminalLogo({...tty,columns:192,rows:46,env:{...tty.env,OPS_LOGO}});
      assert.equal(render("auto"),full);
      assert.equal(render("blocks"),full);
      assert.equal(render("compact"),compact);
      assert.equal(render("mosaic"),mosaicLogo(rgb,OPS_THEME));
    }
  }
});

test("Local VTE draws sloped comparison glyphs with no optional font, and honours explicit settings", async () => {
  const {displayCode,loginComparisonBlock} = await import("../src/format.js");
  const env = {TERM:"xterm-256color",LANG:"de_CH.UTF-8",COLORTERM:"truecolor",VTE_VERSION:"6800",GNOME_TERMINAL_SERVICE:":1.23"};
  const tty = {platform:"linux" as const, env, isTty:true, columns:120, rows:30};
  const diagonals = /[\u{1fb00}-\u{1fb6f}]/u;
  for (const [label, min] of [["027 591",56],["A4HX-N27K",76],["QI1K-0234-WXYZ",116]] as const) {
    const render = (style: typeof tty) => label.includes(" ") ?
      loginComparisonBlock(label.replace(" ",""),"de",style) : displayCode(label,style);
    for (const columns of [min-1,min,min+1,160]) {
      const output = render({...tty,columns});
      const lines = output.replace(/\x1b\[[0-9;]*m/g,"").split("\n");
      assert.equal(diagonals.test(output),columns >= min);
      assert.equal(lines.filter(line => line === label).length,1);
      assert.ok(lines.every(line=>[...line].length < columns));
      assert.doesNotMatch(output,/\x1b(?!\[[0-9;]+m)|undefined|NaN|[\u{109000}-\u{10bfff}]/u);
    }
    for (const flags of [{OPS_LOGO:"blocks"},{OPS_LOGO:"compact"},{NO_COLOR:"1"},{OPS_PLAIN:"1"},
         {VTE_VERSION:"6700"},{TERM_PROGRAM:"vscode"},{SSH_TTY:"tty"},{CI:"1"},{TMUX:"tmux"}])
      assert.doesNotMatch(render({...tty,env:{...env,...flags}}),diagonals);
    assert.doesNotMatch(render({...tty,isTty:false}),diagonals);
  }
});

test("SIXEL code comparison keeps a text line and excludes control characters", async () => {
  const { displayCode, loginComparisonBlock } = await import("../src/format.js");
  const env = { LANG:"de_CH.UTF-8", TERM:"xterm-256color", OPS_LOGO:"sixel" };
  const tty = { isTty:true, columns:90, rows:26, env };
  for (const [text, label, width] of [
    [displayCode("A4HX-N27K",tty), "A4HX-N27K",270],
    [displayCode("ABCD-EFGH-2345",tty),"ABCD-EFGH-2345",420],
    [loginComparisonBlock("012345","de",tty),"012 345",210],
  ] as const) {
    assert.ok(text.includes('\x1bP0;1;0q"1;1;' + width + ';48'));
    assert.equal(text.split("\x1b\\\r").length,2);
    assert.ok(text.split("\x1b\\\r")[1].replace(/\x1b\[[0-9;]*m/g, "").split("\n").includes(label));
  }
  const code = "A4HX-N27K";
  for (const changes of [{NO_COLOR:"1"}, {TMUX:"1"}, {STY:"1"}, {OPS_PLAIN:"1"},
                         {TERM:"dumb"}, {OPS_LOGO:"text"}]) {
    assert.doesNotMatch(displayCode(code, {...tty,env:{...env,...changes}}), /\x1bP/);
  }
  assert.doesNotMatch(displayCode(code, {...tty,isTty:false,env:{...env,FORCE_COLOR:"1"}}),/A4HX|N27K|\x1b/);
  assert.doesNotMatch(displayCode(code, {...tty,columns:53}),/\x1bP/);
  assert.match(displayCode(code, {...tty,columns:54}),/\x1bP/);
  assert.doesNotMatch(displayCode("ABCD-EFGH-2345", {...tty,columns:83}),/\x1bP/);
  assert.throws(()=>displayCode("A4HX-\x1b\nN2\u202e7K",tty),/Invalid comparison code/);
});

test("Interactive results use icons and labels while redirected output keeps plain markers", async () => {
  const { statusLine } = await import("../src/format.js");
  const opts = { columns:40,isTty:true,env:{LANG:"de_CH.UTF-8",COLORTERM:"truecolor"} };
  const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const done = okBlock("Gerät gekoppelt.", "npx @0ps/mcp status", "de", opts);
  const failed = errorBlock("Code abgelaufen.", "npx @0ps/mcp", "de", opts);
  assert.match(done,/48;2;[^m]+m ✓ OK /);
  assert.match(failed,/48;2;[^m]+m × Fehler /);
  assert.ok(plain(done).includes("✓ OK  Gerät gekoppelt."));
  assert.ok(plain(failed).includes("× Fehler  Code abgelaufen."));
  assert.equal(statusLine("ok","OK","Done",{...opts,isTty:false}),"[OK] Done");
  const checks = [
    {status:"ok", label:"Gateway",detail:"erreichbar"},
    {status:"warn", label:"Ordner",detail:"keine Freigabe"},
    {status:"fail", label:"Anmeldung",detail:"keine Sitzung"},
  ] as const;
  for (const columns of [24,35,36,48,64,80]) {
    const lines = plain(doctorReport(checks, "de", columns, opts)).split("\n");
    assert.ok(lines.every(line => line.length <= columns));
    if (columns >= 36) {
      assert.equal(lines[0].indexOf("Gateway"),lines[1].indexOf("Ordner"));
      assert.equal(lines[1].indexOf("Ordner"),lines[2].indexOf("Anmeldung"));
    }
  }
});

test("Gateway diagnostics distinguish a website, timeouts, DNS and server outages without echoing external messages", async () => {
  const { probeGateway }=await import("../src/doctor.js");
  const gateway="https://gw.test";
  for(const [issue, reply, command] of [
    ["invalid",()=>new Response("<html>private</html>"),"status"],
    ["invalid",()=>Response.json({ok:true,service:"other"}),"status"],
    ["busy",()=>new Response("private",{status:503}),"check"],
    ["dns",()=>{throw Error("private",{cause:{code:"ENOTFOUND"}});},"status"],
    ["timeout",()=>{throw new DOMException("private","TimeoutError");},"check"],
    ["certificate",()=>{throw new TypeError("fetch failed",{cause:{code:"SELF_SIGNED_CERT_IN_CHAIN",message:"private"}});},"check"],
    ["certificate",()=>{throw new TypeError("fetch failed",{cause:{code:"CERT_NOT_YET_VALID"}});},"check"],
    ["network",()=>{throw Error("private");},"check"],
  ] as const){
    const gatewayIssue=await probeGateway(gateway,async ()=>reply());
    assert.equal(gatewayIssue,issue);
    for(const lang of ["de","en"] as const){
      const text=connectionCheckLines({gateway,gatewayIssue,gatewayOk:false,loginEmail:null,
        paired:true,deviceName:"pc",rawSet:true},lang,{isTty:false}).join("\n");
      assert.doesNotMatch(text,/private|<html>|\[ok\]\s+Gateway/);
      assert.ok(text.endsWith("npx @0ps/mcp "+command),text);
      // A refused certificate names the two usual causes, in the check and in the doctor report.
      const doctor=doctorReport(await runDoctor({lang,nodeVersion:"v22.0.0",gateway,paired:true,mode:"ask",directoryCount:1,
        accessibleDirectories:1,rawConfigured:true,serviceStatus:"active"},async ()=>reply()),lang);
      for(const report of [text,doctor]){
        assert.equal(/NODE_EXTRA_CA_CERTS/.test(report),issue==="certificate",report);
        assert.equal(/Datum und Uhrzeit|date and time/.test(report.replace(/\s+/g," ")),issue==="certificate",report);
      }
      assert.doesNotMatch(doctor,/private/);
    }
  }
  assert.equal(await probeGateway(gateway,async()=> Response.json({ok:true,service:"localbridge-gateway"})),undefined);
});

test("Local status never conflates a process with a verified gateway connection",async()=>{
  const { localStatus }=await import("../src/check.js");
  const opts={isTty:true,env:{LANG:"de_CH.UTF-8",TERM:"xterm-256color"}};
  assert.match(localStatus(true,42,"de",opts),/✓ OK .*Lokal gekoppelt.*Agent läuft/);
  assert.match(localStatus(false,42,"de",opts),/! Prüfen .*Nicht gekoppelt/);
  assert.match(localStatus(true,null,"en",opts),/i Info .*No running agent/);
  assert.doesNotMatch(localStatus(true,42,"en",opts),/online|connected/i);
});

test("Only SIXEL renders comparison masks automatically, codes stay selectable on every TTY", async () => {
  const { displayCode, loginComparisonBlock } = await import("../src/format.js");
  for (const TERM of ["foot", "xterm-kitty", "xterm-ghostty", "xterm-256color", "wezterm"]) {
    const env = { TERM, LANG: "de_CH.UTF-8" };
    const tty = { isTty:true, columns:90, rows:26, env };
    for (const [out, label] of [[displayCode("A4HX-N27K", tty), "A4HX-N27K"],
        [loginComparisonBlock("012345","de",tty), "012 345"]]) {
      assert.equal(out.includes("\x1bP"), TERM === "foot");
      assert.doesNotMatch(out, /\x1b[_\]]/);
      assert.ok(out.replace(/\x1b\[[0-9;]*m/g, "").split("\n").includes(label));
    }
    assert.doesNotMatch(displayCode("A4HX-N27K", { ...tty, isTty:false }), /A4HX|N27K|\x1b/);
  }
});

test("Only an eligible, stopped device offers a manual update. Connection issues take priority.", () => {
  for (const lang of ["de","en"] as const) {
    const base = {gateway:"https://gateway.0ps.ch",gatewayOk:true,loginEmail:null,loginExpired:true,
      paired:true,mode:"ask",rawSet:false,deviceName:"test",runningPid:47,canUpdate:true,
      updateLine:updateNotice("0.4.47","0.4.48",lang)};
    for (const [changes,expected] of [
      [{}, "open devices"], [{runningPid:null}, "@latest update"],
      [{canUpdate:false}, "login"], [{canUpdate:false, runningPid:null}, ""],
      [{mode:undefined}, "mode"], [{paired:false, runningPid:null}, ""],
      [{gatewayOk:false, gatewayIssue:"timeout"}, "check"],
      [{gatewayOk:false, gatewayIssue:"dns"}, "status"],
      [{loginIssue:"storage", runningPid:null}, "check"],
      [{loginIssue:"unsupported"}, "status"],
      [{loginIssue:"unsupported",paired:false,runningPid:null}, ""],
    ] as const) {
      const lines=connectionCheckLines({...base,...changes},lang,{columns:32,isTty:false,env:{},platform:"linux"});
      const command="npx @0ps/mcp"+(expected && !expected.startsWith("@") ? " " : "")+expected;
      assert.deepEqual(lines.filter(line=>line.includes("npx")).map(s=>s.trim()),[command],lines.join("\n"));
      assert.ok(lines.every(line=>line.length<=32),lines.join("\n"));
    }
  }
});

test("doctor treats missing optional settings as information and describes the saved mode", async () => {
  const healthy = async () => ({ ok:true, json:async () => ({ ok:true }) });
  const input: DoctorInput = {
    nodeVersion:"v22.0.0", gateway:"https://internal.invalid/private", paired:true,
    mode:"read-only", directoryCount:1, accessibleDirectories:1, rawConfigured:false, serviceStatus:"unknown",
  };
  const env = { LANG:"de_CH.UTF-8", TERM:"xterm-256color", COLORTERM:"truecolor" };
  for (const lang of ["de", "en"] as const) {
    const checks = await runDoctor({ ...input, lang }, healthy);
    assert.equal(doctorExitCode(checks), 0);
    const info = checks.filter(c => c.status === "info");
    assert.deepEqual(info.map(c => c.label), [lang === "de" ? "RAW-Verschlüsselung" : "RAW encryption", "Autostart"]);
    assert.ok(info.every(c => c.next === undefined));
    for (const columns of [32, 78]) {
      const plain = doctorReport(checks, lang, columns, { isTty:false, env });
      assert.equal(doctorReport(checks, lang, columns, { isTty:true, env:{ ...env, NO_COLOR:"1" } }), plain);
      assert.equal(plain.match(/^\[INFO\]/gm)?.length, 2);
      const tty = doctorReport(checks, lang, columns, { isTty:true, env });
      if (columns === 78) assert.equal(tty.match(/48;2;18;51;80m i Info /g)?.length, 2);
      else assert.equal(tty, plain);
      for (const text of [plain, tty.replace(/\x1b\[[0-9;]*m/g, "")]) {
        assert.ok(text.split("\n").every(line => line.length <= columns), text);
        assert.doesNotMatch(text, /WARN|FAIL|npx|internal|private|Nächster Schritt|Next step/);
        assert.match(text.replace(/\s+/g, " "), lang === "de" ? /read-only \(lokal gespeichert\)/ : /read-only \(saved locally\)/);
      }
    }
    for (const change of [{ mode:"system-bypass" }, { serviceStatus:"registered" }] as const) {
      const warnings = await runDoctor({ ...input, lang, ...change }, healthy);
      assert.equal(doctorExitCode(warnings), 0);
      const warning = warnings.find(c => c.status === "warn");
      assert.ok(warning);
      assert.equal(warning.next?.command, "npx @0ps/mcp status");
      if ("mode" in change) assert.match(warning.detail, lang === "de" ? /System-Bypass \(lokal gespeichert\)/ : /System bypass \(saved locally\)/);
      const report = doctorReport(warnings, lang, 32, { isTty:false });
      assert.doesNotMatch(report, /raw-passwort/);
      assert.match(report, /npx @0ps\/mcp status$/);
    }
  }
});

test("The optional 0ps lettering keeps a unique four-row shape for every code character on both grids", async () => {
  const {fontRows} = await import("../src/code-type.js");
  const {layouts} = await import("../src/code-font-data.js");
  for (const grid of ["", "19"]) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-";
    const seen = new Set<string>();
    for (const ch of alphabet) {
      const rows = fontRows(ch, "code", grid);
      assert.equal(rows.length, 4);
      assert.ok(rows.every(row => [...row].length === 6));
      assert.match(rows.join(""), /^[ \u{10b000}-\u{10bfff}]+$/u);
      const [, ,base,letters] = layouts["code"+grid];
      const first = base + letters.indexOf(ch)*24;
      assert.ok([...rows.join("")].every((c,i) => c === " " || c.codePointAt(0) === first + i));
      seen.add(rows.join(""));
    }
    assert.equal(seen.size, alphabet.length);
    for (const label of ["OK", "ERROR", "FEHLER"]) {
      const rows = fontRows(label, "result", grid);
      assert.equal(rows.length, 2);
      assert.ok(rows.every(row => [...row].length === 3*label.length));
    }
    assert.throws(()=>fontRows("AB\x1b", "code", grid), /Invalid terminal glyph/);
  }
});

test("Demo has no login side effects and suppresses sample codes, art and labels in pipes", async () => {
  const {terminalDemo} = await import("../src/format.js");
  assert.equal(parseArgs(["--logo=demo"]).logo, "demo");
  for(const extra of [["--logo=demo","--yes"],["login","--logo=demo"],["--logo=demo","--logo-install"]])
    assert.throws(()=>parseArgs(extra));
  const env={TERM:"xterm-256color",LANG:"de_CH.UTF-8",COLORTERM:"truecolor",VTE_VERSION:"6800"};
  for(const lang of ["de","en"] as const) {
    const pipe=terminalDemo(lang,{isTty:false,env:{...env,FORCE_COLOR:"1"}});
    assert.equal(pipe,"0ps");
    for (const columns of [32, 38, 40, 41, 54, 55, 56, 78, 85, 120]) {
      const tty={columns,rows:32,isTty:true,env};
      const sample=terminalDemo(lang,tty);
      assert.doesNotMatch(sample,/https?:|\x1b[_\]P]|[\u{10b000}-\u{10bfff}]/u);
      const plain=sample.replace(/\x1b\[[\d;]*m/g,"");
      assert.match(plain,/^027 591$/m);
      assert.match(plain,/^A4HX-N27K$/m);
      assert.ok(plain.split("\n").every(row=>[...row].length<=columns));
    }
  }
});

test("Final results fit both languages while brief messages and constrained terminals keep labels",async()=>{
  const {statusLine} = await import("../src/format.js");
  for(const lang of ["de","en"] as const) {
    const opts = {columns:60,rows:25,isTty:true,env:{TERM:"xterm-256color",LANG:"de_CH.UTF-8",COLORTERM:"truecolor"}};
    for(const render of [okBlock,errorBlock]) {
      const final=render("Test", "npx @0ps/mcp login", lang, opts);
      assert.match(final,/[\u2580-\u259f]/);
      assert.match(final,/\nTest\n/);
      assert.match(final,/npx @0ps\/mcp login/);
      for(const small of [{rows:20},{columns:38},{isTty:false},{env:{...opts.env,NO_COLOR:"1"}},
        {env:{...opts.env,OPS_PLAIN:"1"}},{env:{...opts.env,TERM:"dumb"}}]){
        const compact = render("Test","npx @0ps/mcp login",lang,{...opts,...small});
        assert.doesNotMatch(compact,/[\u2580-\u259f\u{10b000}-\u{10bfff}]/u);
        assert.match(compact,/(OK|Fehler|Error)/);
      }
    }
    assert.equal(statusLine("ok","OK","Test",opts).split("\n").length,1);
  }
});

test("a matching older running agent points owners to the update page on Linux and macOS", () => {
  const base = {gateway:"https://gateway.0ps.ch",gatewayOk:true,loginEmail:null,paired:true,mode:"ask",
    deviceName:"PC",runningPid:4812,canUpdate:true,rawSet:true,runtime:{version:"0.4.1",matches:true}};
  for (const platform of ["linux","darwin"] as const) {
    const render = (matches:boolean) => connectionCheckLines({...base,runtime:{...base.runtime,matches}},
      "de",{platform,isTty:false,columns:38}).join("\n");
    assert.match(render(true),/npx @0ps\/mcp open devices$/);
    assert.match(render(false),/npx @0ps\/mcp folders check$/);
  }
});

test("Linux avoids sending an older team agent back to an unsupported browser update",()=>{
  const base={gateway:"https://gateway.0ps.ch",gatewayOk:true,loginEmail:null,paired:true,mode:"ask",
    deviceName:"PC",runningPid:4812,canUpdate:true,team:true,rawSet:true};
  const render=(ownerTeamUpdate?:boolean)=>connectionCheckLines({...base,runtime:{version:"0.4.51",matches:true,ownerTeamUpdate}},
    "de",{platform:"linux",isTty:false,columns:68}).join("\n");
  assert.match(render(),/zweiten\s+Terminal[\s\S]*npx @0ps\/mcp@latest update$/);
  assert.doesNotMatch(render(),/open devices/);
  assert.match(render(true),/npx @0ps\/mcp open devices$/);
});

test("Windows offers the guided command for a newer CLI, only with an eligible local profile", () => {
  const base = {gateway:"https://gateway.0ps.ch",gatewayOk:true,loginEmail:null,paired:true,mode:"ask",
    deviceName:"PC",runningPid:4812,canUpdate:true,rawSet:true,runtime:{version:"0.4.1",matches:true}};
  for (const lang of ["de","en"] as const) {
    const render = (extra:Partial<typeof base>) => connectionCheckLines({...base,...extra},lang,
      {platform:"win32",isTty:false,columns:38}).join("\n");
    assert.match(render({}),/npx @0ps\/mcp@latest update$/);
    for(const changes of [{canUpdate:false},{paired:false},{gatewayOk:false},
      {runtime:{version:"0.4.1",matches:false}},{runtime:{version:"9.9.9",matches:true}}])
      assert.doesNotMatch(render(changes),/@latest update/);
  }
});
