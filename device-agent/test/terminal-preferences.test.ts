import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, lstatSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { terminalLogo, type ColorOpts } from "../src/format.js";
import { editTerminalPreferences, loadTerminalPreferences, liveSettings } from "../src/terminal-preferences.js";

function fixture(t:TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),"0ps-display-")));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const config = join(dir,"config.json");
  const file = join(dir,".0ps-terminal-v1");
  const run = async (answers:string[],lang:"de"|"en"="de",style?:ColorOpts) => {
    let output = "";
    const ok = await editTerminalPreferences({config,lang,screen:style ? ()=>style : undefined,
      show:line=>{output+=line+"\n";},ask:async question=>{
      output+=question;
      assert.ok(answers.length,"Unexpected prompt");
      return answers.shift()!;
    }});
    assert.equal(answers.length,0);
    return {output,ok};
  };
  return {dir,config,file,run};
}

test("Display defaults and submenu cancellation do not write any files", async t=>{
  const {dir,config,run} = fixture(t);
  assert.deepEqual(loadTerminalPreferences(config),{});
  const {ok,output} = await run(["invalid","1","0","2","","3","1","4","0","5","",""]);
  assert.ok(ok);
  assert.match(output,/Live-Protokoll\s+Kompakt/);
  assert.match(output,/--logo-setup/);
  assert.doesNotMatch(output,/invalid|Gespeichert/);
  assert.deepEqual(readdirSync(dir),[]);
});

test("Display choices persist independently of pairing and the terminal image profile",async t=>{
  const {config,file,dir,run} = fixture(t);
  const profile = join(dir,".0ps-display-v1-test");
  writeFileSync(config,"private");
  writeFileSync(profile,"0ps-display-v1 image\n");
  const {ok,output} = await run(["1","2","2","2","3","3","4","2","0"],"en");
  assert.ok(ok);
  assert.match(output,/Background\s+Light/);
  assert.doesNotMatch(output,/private/);
  assert.deepEqual(loadTerminalPreferences(config),{live:"details",border:"ascii",theme:"light",logo:"compact"});
  if (process.getuid) assert.equal(lstatSync(file).mode & 0o777,0o600);
  assert.ok((await run(["1","3","2","1","3","2","4","3","5","n","0"])).ok);
  assert.deepEqual(loadTerminalPreferences(config),{live:"off",theme:"dark",logo:"text"});
  assert.ok((await run(["5","j","0"])).ok);
  assert.equal(existsSync(file),false);
  assert.equal(readFileSync(config,"utf8"),"private");
  assert.equal(readFileSync(profile,"utf8"),"0ps-display-v1 image\n");
  assert.equal(readdirSync(dir).length,2);
});

test("Saved choices preview real activity frames and logos without opening the pairing profile",async t=>{
  const {dir,config,run} = fixture(t);
  writeFileSync(config,"not a profile");
  const env = {TERM:"xterm-kitty",COLORTERM:"truecolor",LANG:"de_CH.UTF-8"};
  const style:ColorOpts = {isTty:true,columns:100,rows:42,platform:"linux",env};
  const {ok,output} = await run(["1","2","2","2","3","3","4","2","0"],"de",style);
  assert.ok(ok);
  const samples = output.split("Vorschau · Beispieldaten\n").slice(1);
  assert.equal(samples.length,4);
  const [details,border,light] = samples.map(stripVTControlCharacters);
  assert.match(details,/╭─ Live-Protokoll[\s\S]*#1\s+12:00:01\s+Lesen\s+read_file\s+42 ms\s+OK/);
  assert.match(border,/\+- Live-Protokoll -+/);
  assert.equal(border.split("\n\n")[0],light.split("\n\n")[0]);
  assert.notEqual(samples[1].split("\n\n")[0],samples[2].split("\n\n")[0]);
  const compact = terminalLogo({...style,env:{...env,OPS_THEME:"light",OPS_LOGO:"compact"}});
  assert.ok(samples[3].startsWith(compact+"\n"));
  assert.deepEqual(env,{TERM:"xterm-kitty",COLORTERM:"truecolor",LANG:"de_CH.UTF-8"});
  const same = await run(["4","2","3","0","0"],"de",style);
  assert.doesNotMatch(same.output,/Vorschau|Gespeichert/);
  const reset = await run(["5","y","0"],"en",style);
  assert.match(reset.output,/Preview · Sample data/);
  assert.ok(reset.output.includes(terminalLogo(style)));
  assert.match(stripVTControlCharacters(reset.output),/╭─ Live activity/);
  assert.deepEqual(readdirSync(dir),["config.json"]);
  assert.equal(readFileSync(config,"utf8"),"not a profile");
});

test("Preview follows terminal size, explicit overrides and plain output",async t=>{
  const {run} = fixture(t);
  const style:ColorOpts = {isTty:true,columns:20,rows:5,env:{TERM:"xterm-256color"}};
  const tiny = await run(["1","2","0"],"en",style);
  assert.match(tiny.output,/read_file/);
  const small = await run(["1","1","0"],"en",{...style,columns:19});
  assert.match(small.output,/20 x 5/);
  const off = await run(["1","2","0"],"en",{...style,env:{...style.env,OPS_LIVE:"off"}});
  assert.match(off.output,/Live activity off/);
  assert.doesNotMatch(off.output,/read_file/);
  const plain = await run(["2","2","4","3","0"],"de",{...style,env:{...style.env,NO_COLOR:""}});
  assert.doesNotMatch(plain.output,/\x1b|read_file/);
  const pipe = await run(["1","3","0"],"en",{...style,isTty:false});
  assert.doesNotMatch(pipe.output,/Preview|read_file|\x1b/);
});

test("Foreign preferences, bad enums, shared files and links stay untouched",async t=>{
  const {config,file,run} = fixture(t);
  const valid = "0ps-terminal-v1 details ascii dark text\n";
  const refused = async () => {
    assert.deepEqual(loadTerminalPreferences(config),{});
    const result = await run([]);
    assert.equal(result.ok,false);
    assert.doesNotMatch(result.output,/private|\x1b/);
  };
  for (const raw of ["private\x1b[H",valid.repeat(4),valid+" ",...["details","ascii","dark","text"].map(v=>valid.replace(v,"private"))]) {
    writeFileSync(file,raw,{mode:0o600});
    await refused();
    assert.equal(readFileSync(file,"utf8"),raw);
  }
  if (!process.getuid) return;
  writeFileSync(file,valid);
  chmodSync(file,0o644);
  await refused();
  unlinkSync(file);
  writeFileSync(config,valid,{mode:0o600});
  linkSync(config,file);
  await refused();
  unlinkSync(file);
  symlinkSync(config,file);
  await refused();
  assert.equal(readFileSync(config,"utf8"),valid);
});

test("A stale display menu cannot replace a concurrent selection",async t=>{
  const {config,run} = fixture(t);
  const answers = ["1","3"];
  const ok = await editTerminalPreferences({config,lang:"de",show:()=>{},ask:async()=>{
    if (answers.length === 1) assert.ok((await run(["2","2","0"])).ok);
    assert.ok(answers.length);
    return answers.shift()!;
  }});
  assert.equal(ok,false);
  assert.deepEqual(loadTerminalPreferences(config),{border:"ascii"});
});

test("CLI and environment take priority over stored defaults without mutating the parent environment",async t=>{
  const {config,run} = fixture(t);
  await run(["1","2","2","2","3","3","4","2","0"]);
  assert.equal(liveSettings(config,undefined,false,{}).mode,"details");
  assert.equal(liveSettings(config,undefined,false,{}).env.OPS_THEME,"light");
  const env={OPS_LIVE:"0",OPS_THEME:"dark"};
  assert.equal(liveSettings(config,undefined,false,env).mode,"off");
  assert.equal(liveSettings(config,undefined,true,env).mode,"compact");
  const options=liveSettings(config,"details",false,env);
  assert.equal(options.mode,"details");
  assert.equal(options.env.OPS_THEME,"dark");
  assert.equal(options.env.OPS_LIVE,"ascii");
  assert.deepEqual(env,{OPS_LIVE:"0",OPS_THEME:"dark"});
  assert.equal(liveSettings(config,undefined,false,{OPS_LIVE:"ascii"}).mode,"details");
});
