// Bounded parallelism for tool calls from parallel MCP connections.
// Up to `limit` calls run at once; the rest wait FIFO instead of being
// rejected. Calls sharing a write key (same target path) stay serialized
// so two connections cannot interleave edits on one file.
export interface ToolScheduler {
  schedule<T>(writeKeys: string[], run: () => Promise<T>): Promise<T>;
  active(): number;
  queued(): number;
}

export function createToolScheduler(limit = 4): ToolScheduler {
  let running = 0;
  let outstanding = 0;
  const waiters: Array<() => void> = [];
  const keyChains = new Map<string, Promise<void>>();

  const acquire = (): Promise<void> => {
    if (running < limit) {
      running++;
      return Promise.resolve();
    }
    return new Promise((resolve) => waiters.push(resolve));
  };
  const release = () => {
    const next = waiters.shift();
    if (next) next(); // slot handed over, running stays the same
    else running--;
  };

  return {
    active: () => running,
    // Include writers waiting on earlier keys before they can request a slot.
    queued: () => outstanding - running,
    async schedule<T>(writeKeys: string[], run: () => Promise<T>): Promise<T> {
      const keys = [...new Set(writeKeys.filter(Boolean))].sort();
      // Chain behind earlier calls on the same path before taking a slot,
      // so a blocked writer never occupies pool capacity.
      const previous = keys.map((k) => keyChains.get(k) ?? Promise.resolve());
      let unblock!: () => void;
      const mine = new Promise<void>((resolve) => { unblock = resolve; });
      for (const k of keys) keyChains.set(k, mine);
      outstanding++;
      try {
        await Promise.all(previous);
        await acquire();
        try {
          return await run();
        } finally {
          release();
        }
      } finally {
        outstanding--;
        unblock();
        for (const k of keys) {
          if (keyChains.get(k) === mine) keyChains.delete(k);
        }
      }
    },
  };
}

const WRITE_TOOLS: Record<string, string[]> = {
  write_file: ["path"],
  edit_file: ["path"],
  delete_file: ["path"],
  create_directory: ["path"],
  copy_file: ["destination"],
  copy_documents: ["destination"],
  move_file: ["source", "destination"],
};

export function writeKeysFor(tool: string, args: Record<string, unknown>): string[] {
  const fields = WRITE_TOOLS[tool];
  if (!fields) return [];
  return fields
    .map((f) => (typeof args[f] === "string" ? (args[f] as string) : ""))
    .filter(Boolean);
}
