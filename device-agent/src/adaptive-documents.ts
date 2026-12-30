// Local to one authenticated agent connection. Never serialize documents, keys
// or learning state into tool replies, audit records or the filesystem.
import { constants, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { extname } from "node:path";
import { performance } from "node:perf_hooks";
import { fingerprint } from "./context.js";
import { isSecretPath } from "./guard.js";
import { IMAGE_EXT, type ExtractResult } from "./documents.js";

const formats = new Set([".pdf",".docx",".xlsx",".odt",".ods",...IMAGE_EXT]);
export const candidateDocument = (path: string) =>
  formats.has(extname(path).toLowerCase()) && !isSecretPath(path);

const TTL = 30_000, SLOTS = 8, MAX_BYTES = 2 * 1024 * 1024, HISTORY = 64;
type Entry = { version:string; value:ExtractResult; bytes:number; expires:number; uses:number };
type Options = { policy?: "adaptive" | "lru"; now?: () => number };

// Start with room for a full working set. A long scan shortens the next
// trial in this partition. Verified hits grow it again, up to capacity.
type Window = { cold:number; limit:number; until:number; recent:Set<string> };
const WINDOWS = 8;
function identity(s:BigIntStats) {
  if (!s.isFile() || !s.ino || !s.ctimeNs || !s.mtimeNs || s.size > 20_000_000n) return;
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join("/");
}
async function version(path:string, forHit:boolean) {
  try {
    if (!forHit) return identity(await lstat(path,{bigint:true}));
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { return identity(await file.stat({bigint:true})); }
    finally { await file.close(); }
  } catch { return; }
}

export class AdaptiveDocuments {
  private readonly windows = new Map<string,Window>();
  private readonly entries = new Map<string,Entry>();
  private readonly seen = new Map<string,number>();
  private readonly changes = new Map<string,{version:string; until:number}>();
  private readonly now: () => number;
  private readonly adaptive: boolean;
  private timer?: ReturnType<typeof setTimeout>;
  private epoch = 0;
  private closed = false;
  private bytes = 0;
  private metrics = {hits:0, misses:0, stores:0, declined:0, evictions:0, invalidated:0, expired:0, volatile:0, probes:0, bypasses:0, scans:0};

  constructor(options: Options = {}) {
    this.now = options.now ?? (() => performance.now());
    this.adaptive = options.policy !== "lru";
  }
  stats() {
    this.expire(this.now());
    return {...this.metrics, bytes:this.bytes, entries:this.entries.size, history:this.seen.size, windows:this.windows.size};
  }
  reset() {
    this.epoch++;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.entries.clear();
    this.windows.clear();
    this.seen.clear();
    this.changes.clear();
    this.bytes = 0;
  }
  close() { this.closed = true; this.reset(); }
  private remove(key: string, entry: Entry) {
    this.bytes -= entry.bytes;
    this.entries.delete(key);
  }
  private expire(at: number) {
    for (const [key,w] of this.windows) if (w.until <= at) this.windows.delete(key);
    for (const [key,e] of this.entries) if (e.expires <= at) {
      this.remove(key,e);
      this.metrics.expired++;
    }
    for (const [key,change] of this.changes) if (change.until <= at) this.changes.delete(key);
    for (const [key,until] of this.seen) if (until <= at) this.seen.delete(key);
  }
  private scheduleExpiry() {
    if (this.timer || this.closed || (!this.entries.size && !this.seen.size && !this.changes.size && !this.windows.size)) return;
    let next = Infinity;
    for (const w of this.windows.values()) next = Math.min(next,w.until);
    for (const e of this.entries.values()) next = Math.min(next,e.expires);
    for (const change of this.changes.values()) next = Math.min(next,change.until);
    for (const expiry of this.seen.values()) next = Math.min(next,expiry);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.expire(this.now());
      this.scheduleExpiry();
    }, Math.max(1,Math.ceil(next-this.now())));
    this.timer.unref();
  }

  private remember(digest:string, at:number) {
    if (this.seen.has(digest)) return;
    if (this.seen.size >= HISTORY) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(digest,at+TTL);
    this.scheduleExpiry();
  }

  private scan(partition:string, key:string, at:number, known:boolean) {
    let w = this.windows.get(partition);
    if (!w) {
      if (this.windows.size >= WINDOWS) this.windows.delete(this.windows.keys().next().value!);
      w = {cold:0,limit:SLOTS,until:at+TTL,recent:new Set()};
      this.windows.set(partition,w);
      this.scheduleExpiry();
    }
    const returning = w.recent.has(key);
    w.recent.delete(key);
    if (w.recent.size >= HISTORY) w.recent.delete(w.recent.values().next().value!);
    w.recent.add(key);
    // A repeated path may be a revised document. It always gets a version
    // check, and only a verified hit counts as evidence of useful reuse.
    if (returning || known) {
      w.cold = 0;
      return false;
    }
    if (++w.cold <= w.limit) return false;
    if (w.cold === w.limit+1) w.limit = Math.max(2,Math.floor(w.limit/2));
    return true;
  }

  async extract(partition:string, path:string, load:()=>Promise<ExtractResult>,
      hint?:BigIntStats): Promise<ExtractResult> {
    if (!partition || this.closed || !candidateDocument(path)) return load();
    const epoch = this.epoch;
    const key = fingerprint([partition,path]);
    const start = this.now();
    this.expire(start);
    const resident = this.entries.get(key);
    const generation = hint && identity(hint);
    if (this.adaptive && this.scan(partition,key,start,!!resident || this.changes.has(key))) {
      this.metrics.scans++;
      this.metrics.misses++;
      this.metrics.declined++;
      this.metrics.bypasses++;
      const result = await load();
      // A generation digest can help admit a subsequent read. It can never
      // supply a hit, and holding on to this text is deliberately avoided.
      if (generation && epoch === this.epoch && result.status === "ok" && this.now()-start<TTL)
        this.remember(fingerprint([key,generation]),this.now());
      return result;
    }
    // A changed generation is a definite miss. An apparent hit always
    // requires a fresh readable file descriptor, never just a stat hint.
    const verifyHit = !!resident && (!hint || generation === resident.version);
    if (verifyHit || !hint) this.metrics.probes++;
    const before = verifyHit || !hint ? await version(path,verifyHit) : generation;
    if (!before || this.closed || epoch !== this.epoch) return load();
    const at = this.now();
    this.expire(at);
    // A size hint is never sufficient to read a cached value. A concurrent
    // insertion during this lookup is left to the next fully checked call.
    const old = resident && this.entries.get(key) === resident ? resident : undefined;
    if (old && old.version === before) {
      this.entries.delete(key);
      old.uses = Math.min(4,old.uses+1);
      this.entries.set(key,old);
      this.metrics.hits++;
      const window = this.windows.get(partition);
      if (window) window.limit = Math.min(SLOTS,window.limit*2);
      return {...old.value};
    }
    if (old) {
      this.remove(key,old);
      this.metrics.invalidated++;
    }
    this.metrics.misses++;
    if (this.adaptive) {
      // A single edit is common. After two revisions stop retaining a moving
      // target until the same version is read again. Keep only version metadata.
      const previous = this.changes.get(key);
      if (old || previous) {
        const moving = previous && previous.version !== before;
        this.changes.delete(key);
        if (old || moving) {
          if (this.changes.size >= HISTORY) this.changes.delete(this.changes.keys().next().value!);
          this.changes.set(key,{version:before,until:at+TTL});
          this.scheduleExpiry();
        }
        if (moving) {
          this.metrics.volatile++;
          this.metrics.bypasses++;
          this.metrics.declined++;
          return load();
        }
      }
    }
    const result = await load();
    if (epoch !== this.epoch || result.status !== "ok" || !result.text || result.detail !== undefined)
      return result;
    const bytes = Math.max(Buffer.byteLength(result.text),2*result.text.length);
    if (bytes > MAX_BYTES) return result;
    this.metrics.probes++;
    if (await version(path,false) !== before || epoch !== this.epoch) return result;
    const now = this.now();
    if (now < at || now-at >= TTL) return result;
    this.expire(now);
    // A concurrent extraction might have finished first. Don't count that
    // as a separate learned return or extend an existing entry's lifetime.
    if (this.entries.has(key)) return result;
    const seenKey = fingerprint([key,before]);
    const repeat = this.seen.has(seenKey);
    if (this.adaptive) {
      if (!repeat) this.remember(seenKey,now);
      // Fill free space immediately. At capacity a one-off scan only creates
      // bounded history. A return visit can replace the least used resident.
      if (!repeat && (this.entries.size >= SLOTS || this.bytes+bytes > MAX_BYTES)) {
        this.metrics.declined++;
        return result;
      }
    }
    while (this.entries.size >= SLOTS || this.bytes+bytes > MAX_BYTES) {
      let [victim, weakest] = this.entries.entries().next().value!;
      if (this.adaptive) {
        for (const [k,e] of this.entries) if (e.uses < weakest.uses) {
          victim=k; weakest=e;
        }
      }
      this.remove(victim,weakest);
      this.metrics.evictions++;
    }
    // Detach slices of large parser buffers before retaining the text.
    const value = {...result, text:Buffer.from(result.text,"utf16le").toString("utf16le")};
    this.entries.set(key,{value,version:before,expires:now+TTL,bytes,uses:repeat ? 2 : 1});
    this.bytes += bytes;
    this.metrics.stores++;
    this.scheduleExpiry();
    return result;
  }
}

export function configuredDocuments(env:NodeJS.ProcessEnv = process.env) {
  return process.platform === "linux" && env.LOCALBRIDGE_ADAPTIVE_DOCUMENTS !== "0"
    ? new AdaptiveDocuments() : undefined;
}
