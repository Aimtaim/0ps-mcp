import assert from "node:assert/strict";
import test from "node:test";
import { markdownScope } from "../src/markdown-scope.js";

const query = "Ticket 420", fields = ["Team:", "Status:"];
const scan = (text: string) => markdownScope(text, query, fields)!;
const other = "## Ticket 410\nTeam: Rot\nStatus: erledigt\n";
const target = "## Ticket 420\nTeam: Blau\n", done = "Status: offen\n";
const space = "Zwischenzeile\n".repeat(50);

test("a single ticket owns only its fields, even with distant labels or a missing status", () => {
  for (const [before, item, after] of [["",target+done,""], ["",target+space+done,""],
      [other+space,target+space+done,""], ["",target+space,other]]) {
    const text = before+item+after, m = scan(text);
    assert.equal(m.state,"ok");
    assert.equal(text.slice(m.start,m.end),item);
    assert.deepEqual(m.lines,[before.split("\n").length]);
  }
});

test("repeated ticket or field has no arbitrarily chosen span", () => {
  const duplicate = scan(target+done+space+target+done);
  assert.equal(duplicate.state,"ambiguous");
  assert.deepEqual(duplicate.lines,[1,54]);
  assert.equal(duplicate.start,duplicate.end);
  const repeated = scan(target+"- TEAM: Rot\n"+done);
  assert.equal(repeated.state,"ambiguous");
  assert.deepEqual(repeated.conflicts,["Team:"]);
  assert.deepEqual(repeated.lines,[2,3]);
  assert.equal(repeated.start,repeated.end);
  assert.equal(scan(target.repeat(1000)).lines.length,8);
});

test("exact titles, CRLF, Unicode offsets, all heading levels and nested boundaries", () => {
  const before = "# Ticket 4200\r\n😀\r\n";
  for (let n = 1; n <= 6; n++) {
    const item = "#".repeat(n)+" TICKET 420 ###\r\nTeam: Blau\r\n";
    const text = before+item+"###### Log\r\nStatus: erledigt";
    const m = scan(text);
    assert.deepEqual(m.lines,[3]);
    assert.equal(text.slice(m.start,m.end),item);
  }
  assert.equal(scan(before).state,"missing");
  assert.equal(markdownScope("# Einleitung\nText", "Text", ["Wort"]),undefined);
  assert.equal(markdownScope("### API v2\nOK", "api v2", ["API v2"])!.state,"ok");
});

test("fenced examples and misleading field names cannot supply a value", () => {
  for (const mark of ["```","~~~~"]) {
    const fake = mark+"md\n"+target+"Status: falsch\n"+mark+"\n";
    assert.equal(scan(fake).state,"missing");
    assert.deepEqual(scan(fake+target+done).lines,[6]);
    assert.equal(scan(target+fake).state,"incomplete");
  }
  for (const line of ["SubTeam: Rot", "Hinweis Status: falsch", "Team:   "]) {
    const m = scan("## Ticket 420\n"+line+"\n");
    assert.equal(m.state,"incomplete");
    assert.equal(m.start,m.end);
  }
});
