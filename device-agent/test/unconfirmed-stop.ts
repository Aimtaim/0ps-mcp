import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire, syncBuiltinESMExports } from "node:module";
import type { TestContext } from "node:test";

// Simulate a failed stop in the test process only. The retry uses the real OS.
export async function withUnconfirmedStop(t: TestContext, check: () => Promise<void>) {
  if (process.platform !== "win32") {
    const signals = t.mock.method(process, "kill", () => true);
    try {
      await check();
      assert.equal(signals.mock.callCount(), 2); // SIGTERM, then SIGKILL
    } finally { signals.mock.restore(); }
    return;
  }

  const cp = createRequire(import.meta.url)("node:child_process");
  const calls: string[][] = [];
  const request = t.mock.method(cp, "spawn", (exe: string, args: string[]) => {
    calls.push([exe, ...args]);
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("close", 1));
    return child;
  });
  try {
    syncBuiltinESMExports();
    await check();
    assert.equal(calls.length, 1); // Concurrent stops share the same request.
    assert.match(calls[0].join(" "), /[\\/]System32[\\/]taskkill\.exe \/pid \d+ \/T \/F$/i);
  } finally {
    request.mock.restore();
    syncBuiltinESMExports();
  }
}
