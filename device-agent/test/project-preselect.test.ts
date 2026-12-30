import assert from "node:assert/strict";
import { test } from "node:test";
import { checkProjectDevice, parseArgs } from "../src/cli.js";
const team = "aac51b40-4334-4caa-8046-4bc53266e25b";

test("projects can preselect one team from the portal without altering permissions", () => {
  const plain = parseArgs(["projects"]);
  assert.equal(plain.preferredTeamId, undefined);
  assert.deepEqual(parseArgs(["projects", "--team", team]), {...plain, preferredTeamId:team});
  assert.deepEqual(parseArgs(["projects", "--no-browser", "--team="+team]),
    {...plain, preferredTeamId:team, noBrowser:true});
  assert.equal(parseArgs(["projects","--team",team,"--help"]).command,"help");
});

test("team hints require a single canonical team ID and a real projects session", () => {
  for (const args of [
    ["--team"],["--team="],["--team","Demo"],["--team",team+"\n"],["--team","--yes"],
    ["--team",team,"--team="+team],["demo","--team",team],["--team",team,"--yes"],
    ["--team",team.toUpperCase()],["--team",team+";"],["--team",team,"demo"],
  ]) assert.throws(()=>parseArgs(["projects",...args]));
  for (const command of ["team","connect","open","update"]) {
    assert.throws(()=>parseArgs([command,"--team",team]));
  }
});

test("a portal-selected host must match this paired profile before project sign-in",()=>{
  const id="ffd6cd7d-bfdc-43b0-ab9c-9aa6dd8cf38c";
  const picked=parseArgs(["projects","--team",team,"--device",id]);
  assert.equal(picked.projectDeviceId,id);
  assert.deepEqual(parseArgs(["projects","--device="+id,"--team="+team]),picked);
  for(const args of [["--device",id],["--team",team,"--device",""],["--team",team,"--device","Test"],
      ["--team",team,"--device",id,"--device="+id],["--team",team,"--device="+id+"\n"],
      ["demo","--team",team,"--device",id]])assert.throws(()=>parseArgs(["projects",...args]));
  for(const profile of [null,{deviceId:team,token:"t"},{deviceId:id},{deviceId:id,token:" "}])
    assert.throws(()=>checkProjectDevice(id,profile,"de"),/ausgewählten Gerät/);
  checkProjectDevice(id,{deviceId:id,token:"x"},"de");
  checkProjectDevice(undefined,null,"en");
});
