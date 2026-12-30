import { test } from "node:test";
import assert from "node:assert/strict";
import { CliError, helpText, parseArgs } from "../src/cli.js";

const languages = ["de", "en"] as const;
const terminal = {
  platform: "linux" as const, columns: 80, rows: 24, isTty: true,
  env: { TERM: "xterm-256color", LANG: "de_CH.UTF-8" },
};

test("help all opens only the reference, command-specific help still takes precedence", () => {
  for (const lang of languages) {
    for (const args of [["help"], ["--help"], ["-h"], ["help", "help"]]) {
      const opts = parseArgs(args, lang);
      assert.equal(opts.command, "help");
      assert.equal(opts.helpAll, undefined);
      assert.equal(opts.helpTopic, undefined);
    }
    const all = parseArgs(["help", "all", "--lang", lang], lang);
    assert.equal(all.command, "help");
    assert.equal(all.helpAll, true);
    assert.equal(all.helpTopic, undefined);
    assert.equal(all.lang, lang);
    assert.throws(() => parseArgs(["help", "all", "unpair"], lang), CliError);
    assert.throws(() => parseArgs(["all"], lang), CliError);
    for (const args of [["help", "run"], ["run", "--help"]]) {
      const opts = parseArgs(args, lang);
      assert.equal(opts.command, "help");
      assert.equal(opts.helpTopic, "run");
      assert.equal(helpText(lang, terminal, opts.helpTopic, "overview"), helpText(lang, terminal, "run"));
    }
  }
});

test("overview keeps the same copyable commands in wide, stacked and plain output", () => {
  for (const lang of languages) {
    for (const columns of [24, 32, 42, 56, 57, 75, 76, 80, 92]) for (const isTty of [true, false]) {
      const opts = { ...terminal, columns, isTty };
      const output = helpText(lang, opts, undefined, "overview");
      const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
      if (!isTty) assert.equal(plain, output);
      assert.ok(plain.split("\n").every(line => line.length <= columns), plain);
      if (columns >= 76) assert.ok(plain.split("\n").length <= terminal.rows, plain);
      assert.match(plain, lang === "de" ? /Eigene Geräte.*Teams.*Support.*Anzeige.*Hilfe/s :
        /My devices.*Teams.*Support.*Display.*Help/s);
      for (const args of ["menu", "", "watch", "check", "folders", "open team", "support", "display", "help logo", "help live", "help all"]) {
        const command = ("npx @0ps/mcp " + args).trim();
        assert.ok(plain.split("\n").some(line => line.includes(command + "  ") || line.endsWith(command)), command);
        assert.doesNotThrow(() => parseArgs(command.split(" ").slice(2), lang));
      }
      assert.doesNotMatch(plain, /--yes|--allow|--purge|--permission|--gateway/);
    }
  }
});

test("full reference keeps advanced flags and omits Linux font commands on other terminals", () => {
  for (const lang of languages) {
    const reference = (platform: NodeJS.Platform, env = {}) =>
      helpText(lang, { ...terminal, isTty: false, platform, env }, undefined, "all");
    const linux = reference("linux");
    assert.match(linux, /0ps help all/);
    for (const item of ["menu","display","watch","help live","help logo","setup","--logo","--logo-setup"])
      assert.ok(linux.includes("0ps " + item) || linux.includes("npx @0ps/mcp " + item), item);
    assert.match(linux, /--gateway/);
    assert.match(linux, /--logo-install/);
    assert.match(linux, /--logo-remove/);
    for (const text of [reference("win32"), reference("darwin"), reference("linux", { WSL_DISTRO_NAME: "Ubuntu" })]) {
      assert.match(text, /--logo-status/);
      assert.doesNotMatch(text, /--logo-install|--logo-remove/);
    }
  }
});

test("menu and display stay on the default profile, watch accepts only its viewer options", () => {
  for (const lang of languages) {
    for (const command of ["menu", "display", "watch"] as const) {
      assert.equal(parseArgs([command],lang).command, command);
      assert.equal(parseArgs([command,"--lang",lang],lang).lang, lang);
      assert.equal(parseArgs([command,"--lang="+lang],lang).lang, lang);
      for (const flag of ["-v","--version"]) assert.equal(parseArgs([command,flag],lang).version,true);
      for (const prefix of [[command], [command,"-h"], ["help",command]]) {
        for (const rejected of [["extra"],["--yes"],["--purge"],["--no-browser"],["--email=private-data"],
          ["--mode","ask"],["--gateway","private-data"],["--logo-setup"],["--area=private-data"],
          ...(command === "watch" ? [] : [["--live=compact"],["--config","private-data"]])]) {
          assert.throws(() => parseArgs([...prefix,...rejected],lang), (e: unknown) => {
            assert.ok(e instanceof CliError);
            assert.equal(e.next, "npx @0ps/mcp " + command + " --help");
            assert.doesNotMatch(e.message, /private-data/);
            return true;
          });
        }
      }
    }
    for (const mode of ["compact","details"]) {
      const result = parseArgs(["watch","--config","test profile","--live="+mode,"--lang",lang],lang);
      assert.equal(result.config, "test profile");
      assert.equal(result.live,mode);
      assert.equal(result.command,"watch");
      assert.equal(parseArgs(["watch","--help","--live",mode],lang).helpTopic,"watch");
    }
    for (const rejected of [["--live","off"],["--live=raw"],["--live"],["--live=compact","--live=details"],
      ["--config"],["--config=one","--config=two"],["--config=path\nname"]]) {
      assert.throws(() => parseArgs(["watch", ...rejected],lang), (e: unknown) => {
        assert.ok(e instanceof CliError);
        assert.equal(e.next, "npx @0ps/mcp watch --help");
        assert.doesNotMatch(e.message, /\boff\b/);
        return true;
      });
    }
  }
});

test("live and logo are help topics only, each example is copyable without a shortcut", () => {
  for (const lang of languages) for (const topic of ["live","logo"] as const) {
    const args = parseArgs(["help",topic,"--lang="+lang],lang);
    assert.equal(args.command,"help");
    assert.equal(args.helpTopic,topic);
    assert.throws(() => parseArgs([topic],lang), (e: unknown) =>
      e instanceof CliError && e.next==="npx @0ps/mcp help " + topic);
    const out = helpText(lang,{isTty:false,columns:24},args.helpTopic,"overview");
    assert.match(out,topic==="live" ? /watch[\s\S]*--live compact[\s\S]*--live details[\s\S]*--live off/ :
      /--logo[\s\S]*--logo-status[\s\S]*display[\s\S]*--logo-setup/);
    for (const line of out.split("\n")) {
      if (line.trim().startsWith("npx ")) assert.doesNotThrow(() => parseArgs(line.trim().split(" ").slice(2),lang));
      else assert.ok(line.length<=24,line);
    }
    assert.equal(parseArgs(["--logo-setup"],lang).logo,"setup");
    assert.throws(() => parseArgs(["--logo-setup","--lang",lang],lang),CliError);
  }
});

test("the full reference distinguishes a support session from local status and diagnostic checks", () => {
  for (const lang of languages) {
    const ref = helpText(lang,{...terminal,isTty:false},undefined,"all");
    assert.match(ref,/0ps diagnose \[\w+\]\s+(?:Support|Prepare support)/);
    assert.match(ref,/0ps status\s+(?:Gespeicherte Ordner|Show saved folders)/);
    assert.match(ref,/0ps check\s+(?:Verbindungs-Test|Connection test)/);
    assert.match(ref,/0ps doctor\s+(?:Einrichtung ohne persönliche Pfade|Check setup without showing personal paths)/);
  }
});
