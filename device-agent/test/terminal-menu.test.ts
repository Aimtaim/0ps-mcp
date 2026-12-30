import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs, type CliLang } from "../src/cli.js";
import { chooseTerminalCommand } from "../src/terminal-menu.js";

async function visit(lang:CliLang,...replies:string[]) {
  const lines:string[] = [];
  const args = await chooseTerminalCommand({
    lang,show:line=>lines.push(line),
    ask:async question=>{
      lines.push(question);
      assert.ok(replies.length,"Unexpected prompt");
      return replies.shift()!;
    },
  });
  assert.deepEqual(replies,[]);
  return {args,output:lines.join("\n")};
}

test("Both menu languages route to the same fixed commands and keep normal consent checks",async()=>{
  const routes = [
    ["run","status","folders","open devices"],
    ["open team","projects","team","help team"],
    ["support","diagnose","help support"],
    ["watch","check","doctor","login","bind"],
    ["display","--logo-setup","--logo=demo","--logo-status","help all"],
  ];
  for (const lang of ["de","en"] as const) {
    for (const [i,items] of routes.entries()) for (const [j,route] of items.entries()) {
      const {args,output} = await visit(lang,String(i+1),String(j+1));
      assert.deepEqual(args,route.split(" "));
      const parsed = parseArgs(args,lang);
      assert.ok(!parsed.yes && !parsed.purge && !parsed.teamOff && !parsed.mode && !parsed.modeArg);
      assert.equal(parsed.logoAction,route === "--logo-status" ? "status" : undefined);
      assert.ok(output.split("\n").every(line=>line.length <= 32));
      assert.match(output,lang === "de" ? /Eigene Geräte[\s\S]*Verbindung[\s\S]*Einstellungen/ :
        /My devices[\s\S]*Connection[\s\S]*Settings/);
    }
  }
});

test("Back and Enter leave submenus without connecting or executing a default action",async()=>{
  for (const back of ["0","","  "]) {
    assert.equal((await visit("de",back)).args,undefined);
    assert.equal((await visit("en","1",back,"5",back,back)).args,undefined);
    assert.deepEqual((await visit("de","3",back,"4","1")).args,["watch"]);
  }
});

test("Actions return to the current section until Back, agent starts take over the process",async()=>{
  for (const lang of ["de","en"] as const) {
    for (const [ending,agent] of [[["0"],undefined],[["1","1"],"run"],[["2","3"],"team"]] as const) {
      const replies = ["5","1","2","3","4","5","0","4","1","","1","2","0",...ending];
      const actions:string[] = [];
      const selected = await chooseTerminalCommand({lang,show:()=>{},
        ask:async()=>{ assert.ok(replies.length,"Unexpected prompt"); return replies.shift()!; },
        dispatch:async args=>{ actions.push(args.join(" ")); },
      });
      assert.deepEqual(actions,["display","--logo-setup","--logo=demo","--logo-status","help all","watch","status"]);
      assert.deepEqual(selected,agent ? [agent] : undefined);
      assert.deepEqual(replies,[]);
    }
  }
});

test("Invalid input is never echoed or interpreted as a command",async()=>{
  const {args,output} = await visit("de","update","1e0","6","3","4","--yes","\x1b[31m"," 3 ");
  assert.deepEqual(args,["help","support"]);
  assert.doesNotMatch(output,/update|1e0|--yes|\x1b/);
  assert.equal(output.match(/Wähle 0 bis 5/g)?.length,3);
  assert.equal(output.match(/Wähle 0 bis 3/g)?.length,3);
  await assert.rejects(chooseTerminalCommand({lang:"en",show:()=>{},
    ask:async()=>{throw Error("cancelled");}}),/cancelled/);
});
