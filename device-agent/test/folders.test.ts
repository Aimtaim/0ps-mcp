import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { folderView, type FolderProfile } from "../src/folder-view.js";
import { manageFolders } from "../src/folders.js";
import { enableTeam, teamHello } from "../src/team-setup.js";

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "0ps-folders-")));
  t.after(() => rm(root, { force:true, recursive:true }));
  const configPath = join(root, "config.json");
  const parent = join(root, "Work"), child = join(parent,"App"), nested = join(child,"Images"),
    other = join(parent,"Apple"), extra = join(root, "New,  files");
  for (const p of [parent, child, nested, other, extra]) await mkdir(p);
  const profile: FolderProfile = { name:"Workstation", token:"private-token", allowedDirs:[parent,child,nested,other],
    scopes:["read","write","shell"], permissionMode:"ask" };
  const save = async () => {
    const source = JSON.stringify({...profile, language:"en", session:{token:"secret",email:"hidden@example.org"}, future:42});
    await writeFile(configPath,source);
    return source;
  };
  const contents = async () => readFile(configPath,"utf8");
  const output: string[] = [];
  const run = async (choices: string[], running = () => null as number | null, beforeAnswer = async (_prompt:string) => {}) => {
    const source = await save();
    await manageFolders(profile, {
      configPath, source, lang:"de", interactive:true, style:{isTty:false,columns:86}, running,
      show:s => output.push(s), expand:p => resolve(p),
      ask:async prompt => {
        output.push(prompt);
        await beforeAnswer(prompt);
        assert.ok(choices.length, "unexpected question " + prompt);
        return choices.shift()!;
      },
    });
    assert.equal(choices.length,0);
    const text = output.join("\n");
    assert.doesNotMatch(text,/private-token|hidden@example|secret|\x1b/);
    return {source, text, saved: JSON.parse(await contents())};
  };
  return {root,parent,child,nested,other,extra,profile,run,contents,save,configPath,output};
}

test("Team root, ancestor, descendant and prefix sibling are distinct. Team writes always ask.", async t => {
  const {profile,child} = await fixture(t);
  enableTeam(profile,child);
  profile.permissionMode="system-bypass";
  profile.scopes!.push("system-read");
  const out = await folderView(profile,"de",{isTty:false,columns:92});
  assert.match(out,/1\) +\[Enthält Team\][\s\S]*2\) +\[Teamgeräte\][\s\S]*3\) +\[Im Team\][\s\S]*4\) +\[Meine Geräte\]/);
  assert.match(out,/Team +Lesen erlaubt .*Schreiben nur mit Bestätigung .*Shell gesperrt/);
  assert.match(out,/Systemrechte/);
  assert.match(out,/Eigene +Lesen systemweit/);
  assert.match(out,/Startverzeichnis/);
  assert.match(out,/open team/);
  profile.permissionMode="read-only";
  const english = await folderView(profile,"en",{isTty:false,columns:86});
  assert.match(english,/Team +Read allowed .*Write blocked .*Shell blocked/);
  assert.doesNotMatch(english,/System permissions/);
  profile.permissionMode="custom";
  profile.permissionRules={read:"deny",write:"allow",shell:"ask"};
  const custom = await folderView(profile,"en",{isTty:false});
  assert.match(custom,/Team +Read blocked .*Write blocked .*Shell blocked/);
});

test("A preview does not modify a profile. A negative or empty answer leaves every byte intact.", async t => {
  const {extra,run,contents,profile} = await fixture(t);
  for (const cancel of ["", "n", "0"]) {
    const {source,text} = await run(["1",extra,"2","1","5",cancel]);
    assert.equal(await contents(),source);
    assert.ok(text.indexOf("Berechtigungsvorschau") < text.indexOf("Lokal speichern?"));
    assert.ok(text.includes(extra));
    assert.equal(profile.allowedDirs.length,4);
  }
});

test("Saving preserves unrelated fields, team epoch, original profile and files. Removing a covered child explains why access remains.", async t => {
  const {extra,run,profile,child,nested,configPath} = await fixture(t);
  enableTeam(profile,child);
  const {text,saved,source} = await run(["1",'"'+extra+'"',"2","3","5","j"]);
  assert.match(text,/Bleibt erreichbar über/);
  assert.match(text,/Ältere Dienste/);
  assert.ok(text.includes("npx @0ps/mcp@latest"));
  assert.match(text,/Neue Ordner brauchen/);
  assert.deepEqual(saved,{...JSON.parse(source),allowedDirs:[...profile.allowedDirs.filter(p=>p!==nested),extra]});
  assert.ok((await stat(nested)).isDirectory());
  if (process.platform!=="win32") assert.equal((await stat(configPath)).mode & 0o777,0o600);
});

test("Team changes require a separate explicit confirmation and a valid prior local folder", async t => {
  const {run,profile,child,extra,contents} = await fixture(t);
  const declined = await run(["3","2","5","j"]);
  assert.equal(await contents(),declined.source);
  assert.match(declined.text,/TEAM eingeben/);
  assert.match(declined.text,/Not-Aus/);
  const {saved} = await run(["1",extra,"3","5","3","2","5","TEAM"]);
  assert.equal(saved.teamFolder,child);
  assert.ok(await teamHello(saved));
  assert.ok(!profile.teamEpoch);
  profile.scopes=["write"];
  const blocked=await run(["3","2","0"]);
  assert.equal(await contents(),blocked.source);
  assert.match(blocked.text,/Leserecht/);
});

test("A team folder cannot disappear or switch silently. Disabling team keeps personal access.", async t => {
  const {run,profile,child,other} = await fixture(t);
  enableTeam(profile,child);
  const {saved,text} = await run(["2","2","3","4","4","5","ja"]);
  assert.match(text,/zuerst die Teamfreigabe/);
  assert.match(text,/bisherige Freigabe/);
  assert.deepEqual(saved.allowedDirs,profile.allowedDirs);
  assert.ok(!("teamEpoch" in saved || "teamFolder" in saved));
  const switched = await run(["4","3","4","5","TEAM"]);
  assert.equal(switched.saved.teamFolder,other);
  assert.notEqual(switched.saved.teamEpoch,profile.teamEpoch);
  assert.ok(await teamHello(switched.saved));
});

test("Inactive team selection is visible, cannot be reactivated by adding its old path", async t => {
  const {run,profile,extra,contents} = await fixture(t);
  enableTeam(profile,extra);
  const result = await run(["1",extra,"5","0"]);
  assert.match(result.text,/Team inaktiv/);
  assert.equal(await contents(),result.source);
});

test("The directory containing the active profile cannot be newly shared with the team", async t => {
  const {root,profile,run,contents}=await fixture(t);
  profile.allowedDirs=[root];
  const {source,text}=await run(["3","1","0"]);
  assert.match(text,/ohne Profile/);
  assert.equal(await contents(),source);
});

test("Missing folders, duplicates, privileged paths and team subfolders cannot become new private roots", async t => {
  const {run,root,child,profile,parent} = await fixture(t);
  enableTeam(profile,child);
  const sub = join(child,"Build"), hidden = join(root,".hidden");
  await mkdir(sub); await mkdir(hidden);
  const {text,saved} = await run(["1",sub,"1",hidden,"1",root,"1",parent,"1",join(root,"missing"),"0"]);
  assert.match(text,/Teambereich/);
  assert.match(text,/bereits eingetragen/);
  assert.match(text,/Projektordner/);
  assert.deepEqual(saved.allowedDirs,profile.allowedDirs);
});

test("A running agent permits preview only, including a start while confirming", async t => {
  const {run,contents,save} = await fixture(t);
  const {source,text} = await run(["2","1","5","0"],()=>42);
  assert.match(text,/Agent läuft/);
  assert.doesNotMatch(text,/Lokal speichern\?/);
  assert.equal(await contents(),source);
  let running = false;
  const original = await save();
  await assert.rejects(run(["2","1","5","j"],()=>running?42:null,async p => {
    if(p.includes("Lokal speichern")) running=true;
  }),/Nichts gespeichert/);
  assert.equal(await contents(),original);
});

test("No overwrite after concurrent profile change or replacement of a selected directory",async t=>{
  const {run,contents,configPath,extra,other,save} = await fixture(t);
  await assert.rejects(run(["1",extra,"5","j"],undefined,async p=>{
    if (p.includes("Lokal speichern")) await writeFile(configPath,"{}");
  }),/Nichts gespeichert/);
  assert.equal(await contents(),"{}");
  const original=await save();
  await assert.rejects(run(["1",extra,"5","j"],undefined,async p=>{
    if (p.includes("Lokal speichern")) {
      await rename(extra,extra+"-old");
      await mkdir(extra);
    }
  }),/Nichts gespeichert/);
  assert.equal(await contents(),original);
  await assert.rejects(run(["1",extra,"5","j"],undefined,async p=>{
    if (p.includes("Lokal speichern")) {
      await rm(extra,{recursive:true});
      await symlink(other,extra,"junction");
    }
  }),/Nichts gespeichert/);
  assert.equal(await contents(),original);
});

test("An empty list is an explicit local choice and does not delete the folder",async t=>{
  const {run,profile,child} = await fixture(t);
  profile.allowedDirs=[child];
  const {saved,text}=await run(["2","1","5","j"]);
  assert.deepEqual(saved.allowedDirs,[]);
  assert.match(text,/Keine lokalen Ordner/);
  assert.ok((await stat(child)).isDirectory());
});

test("CLI folders list and piped input never edit or print account credentials. Paths are single-line.",async t=>{
  const {profile,save,contents,configPath,root,child} = await fixture(t);
  enableTeam(profile,child);
  profile.name="Example\x1b[0m\nInjected";
  profile.allowedDirs.push(join(root,"name\n\x1b[2J\u202E"));
  const original=await save();
  const exec=(args:string[])=>spawnSync(process.execPath,[
    fileURLToPath(new URL("../src/agent.js",import.meta.url)),"folders",...args,"--config",configPath,"--lang","en"],{
    input:"2\n1\n5\ny\n",encoding:"utf8",timeout:12000,env:{...process.env,HOME:root,OPS_NO_UPDATE_CHECK:"1",NO_COLOR:"1"}
  });
  for(const args of [[],["list"]]){
    const out=exec(args);
    assert.equal(out.status,0,out.stderr);
    assert.match(out.stdout,/\[Team devices\]/);
    assert.doesNotMatch(out.stdout+out.stderr,/private-token|hidden@example|secret|Save locally|Choose team folder|\x1b|\nInjected|\u202E/);
  }
  assert.equal(exec(["--yes"]).status,2);
  assert.equal(await contents(),original);
});

test("arrow selection uses the same draft, saved-profile inspection is read-only and undo preserves the original team epoch",async t=>{
  const {profile,configPath,child,extra,contents,save}=await fixture(t);
  enableTeam(profile,child);
  const source=await save();
  const answers=["6","7",extra,"4","u","5","j"];
  let checks=0;
  await manageFolders(profile,{
    configPath,source,lang:"en",interactive:true,style:{isTty:false},running:()=>null,
    pick:async()=>extra, expand:p=>p, show:()=>{},
    ask:async()=>{assert.ok(answers.length);return answers.shift()!;},
    inspect:async path=>{
      assert.equal(path,extra);
      assert.equal(await contents(),source);
      assert.ok(!profile.allowedDirs.includes(extra));
      checks++;
      return "checked";
    },
  });
  assert.equal(checks,1);
  assert.deepEqual(JSON.parse(await contents()),{...JSON.parse(source),allowedDirs:[...profile.allowedDirs,extra]});
});

test("interactive menu keeps its shortcuts aligned at desktop and mobile widths", async t => {
  const {profile, configPath, save, contents} = await fixture(t);
  const source = await save();
  for (const lang of ["de", "en"] as const) for (const columns of [24, 38, 92]) {
    const messages: string[] = [];
    const choices = ["2", "1", "0"];
    await manageFolders(profile, {
      configPath, source, lang, interactive:true, style:{isTty:true, columns, env:{LANG:"en_US.UTF-8"}},
      running:()=>null, expand:p=>p, show:s=>messages.push(s), inspect:async()=>"unused",
      ask:async()=>{ assert.ok(choices.length); return choices.shift()!; },
    });
    const menu = messages.at(-2)!;
    assert.match(menu, /\x1b\[[\d;]+m1\)/);
    const text = menu.replace(/\x1b\[[\d;]+m/g, "");
    assert.deepEqual(text.match(/[0-7U]\)/g), ["1)", "2)", "3)", "4)", "5)", "6)", "7)", "U)", "0)"]);
    assert.ok(text.split("\n").every(row=>row.length <= columns));
    if (columns === 92) assert.match(text, /1\).*2\)/);
    else assert.doesNotMatch(text, /1\).*2\)/);
    assert.match(messages.at(-1)!, /^\n(Nichts gespeichert|Nothing saved)/);
    assert.equal(await contents(), source);
  }
});
