import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { attachWatchKeys, watchHints, type WatchAction } from "../src/watch-controls.js";

function terminal() {
  return Object.assign(new PassThrough(), {
    isTTY:true, isRaw:false,
    setRawMode(raw:boolean) { this.isRaw = raw; return this; },
  }) as unknown as NodeJS.ReadStream & PassThrough;
}

function viewer(t:TestContext, input=terminal()) {
  const actions:WatchAction[] = [];
  const before = process.listenerCount("SIGINT");
  const detach = attachWatchKeys(input,event=>actions.push(event));
  t.after(detach);
  const clean = () => {
    assert.equal(input.isRaw,false);
    assert.ok(input.isPaused());
    for (const name of ["data","keypress","end","close","error"]) assert.equal(input.listenerCount(name),0);
    assert.equal(process.listenerCount("SIGINT"),before);
  };
  return {input,actions,detach,clean};
}

test("Watch shortcuts work across split input packets and quit restores the terminal", t=>{
  const {input,actions,clean,detach} = viewer(t);
  assert.ok(input.isRaw);
  input.write(" DfH\x1b[");
  input.write("A\x1b[B\x1b[F\x1b[4~");
  input.write("\x1b[200~q/ d\r\x1b[201~");
  input.write("Qfd");
  assert.deepEqual(actions.map(a=>a.type),["pause","details","filter","help","older","newer","live","live","quit"]);
  clean();
  detach();
  clean();
});

test("Search accepts only a bounded ASCII tool name, with editing and no shortcuts", t=>{
  const {input,actions} = viewer(t);
  input.write("/\x7fQFdH_REA0\x7fD; /é$\x1b[A\r");
  assert.equal(actions[0].type,"search");
  assert.equal(actions.map(a=>a.type==="char" ? a.value : "").join(""),"qfdh_rea0d");
  assert.deepEqual(actions.filter(a=>a.type!=="char").map(a=>a.type),["search","backspace","submit"]);
  actions.length = 0;
  input.write("/"+"a".repeat(100)+"\x08Z\nq");
  assert.equal(actions.filter(a=>a.type==="char").length,33);
  assert.deepEqual(actions.slice(-4),[{type:"backspace"},{type:"char",value:"z"},{type:"submit"},{type:"quit"}]);
});

test("Escape cancels text entry and otherwise resumes live mode",async t=>{
  const {input,actions} = viewer(t);
  input.write("/a\x1b");
  await wait(550);
  input.write("D\x1b");
  await wait(550);
  input.write("/\x1b[Fq");
  assert.deepEqual(actions.map(a=>a.type),["search","char","escape","details","live","search","live","quit"]);
});

test("Quit, raw control keys, EOF and I/O errors stop only the viewer", t=>{
  for (const key of ["q","\x03","\x04","\x1a","end","close","error"]) {
    const {input,actions,clean} = viewer(t);
    if (key.length === 1) input.write(key);
    else input.emit(key);
    assert.deepEqual(actions,[{type:"quit"}]);
    clean();
  }
});

test("The viewer removes its signal hooks and disconnect restores prior raw and flowing state",t=>{
  // Invoke only the newly installed callback. Never send real signals.
  const signal = process.platform === "win32" ? "SIGTERM" : "SIGTSTP";
  const previous = process.listeners(signal);
  const view = viewer(t);
  const handler = process.listeners(signal).find(fn=>!previous.includes(fn));
  assert.ok(handler);
  handler(signal);
  assert.deepEqual(view.actions,[{type:"quit"}]);
  assert.deepEqual(process.listeners(signal),previous);
  view.clean();
  const input = terminal();
  input.setRawMode(true);
  input.resume();
  const connected = viewer(t,input);
  connected.detach();
  assert.ok(input.isRaw && input.readableFlowing);
  assert.equal(input.listenerCount("data"),0);
  assert.deepEqual(connected.actions,[]);
});

test("Pipes, absent raw support and failing TTY setup do not consume input",t=>{
  const pipe = terminal();
  pipe.isTTY = false;
  const raw = t.mock.method(pipe,"setRawMode");
  viewer(t,pipe).detach();
  assert.equal(raw.mock.callCount(),0);
  assert.equal(pipe.listenerCount("data"),0);
  const unsupported = terminal();
  unsupported.setRawMode = undefined;
  viewer(t,unsupported).detach();
  assert.equal(unsupported.listenerCount("data"),0);
  const broken = terminal();
  broken.setRawMode = ()=>{throw Error("closed");};
  viewer(t,broken).clean();
});

test("Keyboard help fits narrow DE and EN watch views",()=>{
  for (const lang of ["de","en"] as const) {
    const hints = watchHints(lang);
    assert.ok(hints.every(line=>line.length <= 35 && !/[\r\n\x1b]/.test(line)));
    assert.match(hints.join(" "),lang==="de" ? /Leertaste.*Werkzeug.*Schliessen/ : /Space.*tool.*Close/);
  }
});
