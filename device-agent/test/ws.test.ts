import { test } from "node:test";
import assert from "node:assert";
import { createServer } from "node:net";
import { acceptKey, startHeartbeat, wsConnect } from "../src/ws.js";

test("wsConnect: Query-String (deviceId) bleibt im Upgrade-Request", async () => {
  let requestLine = "";
  const server = createServer((socket) => {
    socket.once("data", (chunk) => {
      const text = chunk.toString();
      requestLine = text.split("\r\n")[0];
      const key = /Sec-WebSocket-Key: (.+)\r\n/.exec(text)?.[1] ?? "";
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n" +
        `Connection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const conn = await wsConnect(
      `ws://127.0.0.1:${port}/agent?deviceId=dev-123`, () => {}, () => {});
    assert.equal(requestLine, "GET /agent?deviceId=dev-123 HTTP/1.1");
    conn.close();
  } finally {
    server.close();
  }
});

test("wsConnect stops when the gateway cannot confirm the upgrade", async () => {
  for (const response of ["", "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: invalid\r\n\r\n"]) {
    const server = createServer(socket => socket.once("data", () => socket.end(response)));
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const port = (server.address() as { port: number }).port;
    try {
      await assert.rejects(wsConnect(`ws://127.0.0.1:${port}/agent`,()=>{},()=>{}),/upgrade/);
    } finally { server.close(); }
  }
});

test("a single lost pong retries, then returns to the idle cadence", t => {
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1000});
  let sent=0, expired=0;
  const hb=startHeartbeat(()=>{sent++},()=>{expired++});
  t.mock.timers.tick(9_999);
  assert.equal(sent,0);
  t.mock.timers.tick(1);
  assert.equal(sent,1);
  t.mock.timers.tick(3_000);
  assert.equal(sent,2);
  hb.pong();
  t.mock.timers.tick(9_999);
  assert.equal(sent,2);
  t.mock.timers.tick(1);
  assert.equal(sent,3);
  hb.pong();
  hb.stop();
  t.mock.timers.tick(60_000);
  assert.deepEqual([sent,expired],[3,0]);
});

test("a silent socket expires once, late pongs cannot reopen it", t => {
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1000});
  let sent=0, expired=0;
  const hb=startHeartbeat(()=>{sent++},()=>{expired++});
  for (const ms of [10_000,3_000,3_000]) t.mock.timers.tick(ms);
  assert.deepEqual([sent,expired],[2,1]);
  hb.pong();
  assert.equal(hb.stale(),true);
  t.mock.timers.tick(60_000);
  assert.deepEqual([sent,expired],[2,1]);
});

test("a buffered frame cannot revive a session after a long sleep", t => {
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1000});
  let expired=0;
  const hb=startHeartbeat(()=>{},()=>{expired++});
  t.mock.timers.tick(10_000);
  t.mock.timers.setTime(3_601_000);
  hb.pong();
  assert.equal(hb.stale(),true);
  assert.equal(expired,1);
});

test("backwards wall clock changes cannot make silent sessions immortal", t => {
  t.mock.timers.enable({apis:["setTimeout","Date"],now:100_000});
  let expired=0;
  const hb=startHeartbeat(()=>{},()=>{expired++});
  t.mock.timers.tick(10_000);
  t.mock.timers.tick(3_000);
  // Use a separate wall clock reading. Timer progression stays monotonic.
  t.mock.method(Date,"now",()=>0);
  t.mock.timers.tick(3_000);
  assert.equal(hb.stale(),true);
  assert.equal(expired,1);
});

test("heartbeat keeps the socket when the retry arrives before the deadline", t => {
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1000});
  let sent=0, expired=0;
  const hb=startHeartbeat(()=>{sent++},()=>{expired++});
  for(const ms of [10_000,3_000,2_999]) t.mock.timers.tick(ms);
  assert.deepEqual([sent,expired],[2,0]);
  hb.pong();
  t.mock.timers.tick(9_999);
  assert.deepEqual([sent,expired],[2,0]);
  t.mock.timers.tick(1);
  assert.deepEqual([sent,expired],[3,0]);
  hb.stop();
});

test("a buffered reply at the 16-second deadline cannot extend the session", t => {
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1000});
  let sent=0, expired=0;
  const hb=startHeartbeat(()=>{sent++},()=>{expired++});
  t.mock.timers.tick(10_000);
  t.mock.timers.setTime(17_000);
  hb.pong();
  assert.equal(hb.stale(),true);
  t.mock.timers.tick(30_000);
  assert.deepEqual([sent,expired],[1,1]);
});

test("an extra pong cannot postpone the next supervised probe", t => {
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1000});
  let sent=0, expired=0;
  const hb=startHeartbeat(()=>{sent++},()=>{expired++});
  t.mock.timers.tick(10_000);
  t.mock.timers.tick(3_000);
  hb.pong();
  t.mock.timers.tick(900);
  hb.pong();
  t.mock.timers.tick(9_100);
  assert.deepEqual([sent,expired],[3,0]);
  hb.stop();
});

test("heartbeat measures one matched reply, ignoring duplicates and ambiguous retries",t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1000});
  const heartbeat=startHeartbeat(()=>{},()=>{});
  t.mock.timers.tick(10000);
  t.mock.timers.tick(38);
  assert.equal(heartbeat.pong(),38);
  assert.equal(heartbeat.pong(),undefined);
  t.mock.timers.tick(10000);
  t.mock.timers.tick(3200);
  assert.equal(heartbeat.pong(),undefined);
  heartbeat.stop();
});
