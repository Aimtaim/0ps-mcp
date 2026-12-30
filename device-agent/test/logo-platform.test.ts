import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { terminalDemo, terminalLogo } from "../src/format.js";
import { manageLogoFont } from "../src/logo-font.js";
import { setLogoDefault } from "../src/terminal-logo.js";
import { displayStatus, restoreDisplay } from "../src/terminal-display.js";

const screen = {isTty:true, columns:96, rows:30, platform:"linux" as const};
const images = /\x1b(?:P|_G|\]1337;)/;
const kitty = {TERM:"xterm-kitty"};
const mac = {TERM_PROGRAM:"iTerm.app", ITERM_SESSION_ID:"local-id"};
const wt = {WT_SESSION:"tab-id", WT_PROFILE_ID:"profile-id"};
const config = join(tmpdir(),randomUUID(),"config.json");

test("Explicit graphics settings do not leak into relays or incompatible terminals", () => {
  for (const OPS_LOGO of ["sixel","kitty","iterm"]) {
    for (const flags of [
      {SSH_CONNECTION:"remote"}, {SSH_TTY:"tty"}, {SSH_CLIENT:"remote"}, {MOSH_CONNECTION:"remote"},
      {SUDO_USER:"user"}, {TERM_PROGRAM:"Apple_Terminal"}, {TERM_PROGRAM:"screen"},
      {TERM_PROGRAM:"vscode"}, {TMUX:"1"}, {ZELLIJ_SESSION_NAME:"name"}, {ALACRITTY_WINDOW_ID:"id"},
      {...wt, TERM_PROGRAM:"WezTerm"},
    ]) {
      const env = {...kitty, LANG:"de_CH.UTF-8", OPS_LOGO, ...flags};
      assert.doesNotMatch(terminalDemo("de",{...screen,env}),images);
      assert.match(terminalLogo({...screen,env}),/[▀▄█]/);
    }
  }
  for (const OPS_LOGO of ["kitty","iterm"]) {
    assert.doesNotMatch(terminalLogo({...screen,platform:"win32",env:{...wt,OPS_LOGO}}),images);
  }
  // A local user can still opt in to SIXEL on an xterm configured for it.
  const xterm = {TERM:"xterm-256color",LANG:"C.UTF-8",XTERM_VERSION:"XTerm(372)"};
  assert.doesNotMatch(terminalLogo({...screen,env:xterm}),images);
  assert.match(terminalLogo({...screen,env:{...xterm,OPS_LOGO:"sixel"}}),/^\x1bP/);
});

test("Recognised Unicode hosts work without LANG but explicit locales win", () => {
  for (const env of [
    {TERM:"foot"}, {TERM:"foot-direct"}, {TERM_PROGRAM:"vscode"},
    {TERM:"xterm-256color", VTE_VERSION:"6800", GNOME_TERMINAL_SERVICE:"session"},
  ]) {
    const out = terminalLogo({...screen,env});
    if (env.TERM?.startsWith("foot")) assert.match(out,/^\x1bP/);
    else assert.match(out,/[▀▄█]/);
    for (const LC_ALL of ["C","POSIX","de_CH.ISO8859-1"])
      assert.equal(terminalLogo({...screen,env:{...env,LC_ALL}}),"0ps");
  }
  assert.equal(terminalLogo({...screen,env:{TERM:"xterm-256color"}}),"0ps");
});

test("Status follows actual logo selection across image, grid and text sizes", () => {
  for (const [platform,env,label,prefix,minimum] of [
    ["linux",kitty,"PNG (Kitty)","\x1b_G",50],
    ["darwin",mac,"PNG (iTerm)","\x1b]1337;",50],
    ["linux",{TERM:"foot"},"SIXEL","\x1bP",72],
    ["win32",wt,"SIXEL","\x1bP",72],
    ["linux",{...wt,WSL_DISTRO_NAME:"local",OPS_LOGO:"sixel"},"SIXEL","\x1bP",72],
  ] as const) {
    const opts = {...screen,platform,env};
    restoreDisplay(config,opts,()=>true);
    for (const [columns,rows] of [[96,30],[minimum,22],[minimum-1,22],[34,18],[33,18],[96,17],[96,30]]) {
      const style = {...opts,columns,rows};
      const out = terminalLogo(style);
      const status = displayStatus(config,style,"en")?.summary;
      assert.ok(status);
      assert.doesNotMatch(status,/\x1b|tab-id|local-id|profile-id/);
      if (columns >= minimum && rows >= 22) {
        assert.ok(out.startsWith(prefix));
        assert.ok(status.includes("Logo  ·  "+label));
      } else {
        const plain = columns < 34 || rows < 18;
        assert.equal(out === "0ps",plain);
        assert.ok(status.includes("Logo  ·  " + (plain ? "0ps" : "Compact lettering")));
        assert.ok(stripVTControlCharacters(out).split("\n").every(row=>[...row].length < columns));
        assert.doesNotMatch(out,images);
      }
    }
  }
});

test("Grid-only hosts show the active fallback without suggesting a GNOME font install", () => {
  for (const env of [{TERM_PROGRAM:"Apple_Terminal"}, {TERM_PROGRAM:"vscode"}, {...kitty,SSH_TTY:"remote"}]) {
    const opts = {...screen,env};
    const info = displayStatus(config,opts,"de");
    assert.equal(info?.includeDiagnostics,false);
    assert.match(info.summary,/Logo  ·  Tornado-Raster/);
    assert.match(info.summary,/--logo=demo/);
    assert.doesNotMatch(info.summary,/--logo-install|--logo-setup|remote/);
    assert.doesNotMatch(terminalLogo(opts),images);
  }
  const limited = displayStatus(config,{...screen,columns:34,env:{...kitty,LC_ALL:"C"}},"de");
  assert.match(limited.summary,/UTF-8/);
  assert.ok(limited.summary.split("\n").every(line => line.length <= 34));
  const remote = manageLogoFont("status","de",{...wt,SSH_CONNECTION:"remote",OPS_LOGO:"sixel"},"win32",screen);
  assert.match(remote.message,/Raster aktiv/);
  assert.doesNotMatch(remote.message,/--logo=sixel|remote/);
});

test("A saved compact or text preference explains how to return to the terminal profile",()=>{
  for (const mode of ["compact","text"] as const) {
    const env={...wt};
    setLogoDefault(env,{mode});
    const status=displayStatus(config,{...screen,platform:"win32",env},"de");
    assert.ok(status);
    assert.match(status.summary,/Automatisch/);
    assert.match(status.summary,/npx.cmd @0ps\/mcp display/);
    assert.doesNotMatch(status.summary,/Raster aktiv|nicht bestätigt|OPS_LOGO|--logo-setup/);
    assert.equal(status.includeDiagnostics,false);
  }
});
