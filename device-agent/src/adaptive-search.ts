import type { Scope } from "./scope.js";
import type { DefinitionMemo } from "./code-scope.js";
import { fingerprint } from "./context.js";

// One instance per authenticated socket. Keys are opaque digests, never queries,
// document contents or paths. Version slots refer to the exact ordered path list.
type Plan = { layout: string; misses: (string | undefined)[]; until: number };
type Next = { key: string; streak: number; until: number };
type State = {
  seen: Map<string, number>;
  trialUntil: number;
  lastSize: number;
  ranges: Map<string, { until: number; span: Scope | null }>;
  plans: Map<string, Plan>;
  next: Map<string, Next>;
  previous?: string;
  expected?: string;
  touched: number;
  sequence: number;
};
type Options = { policy?: "adaptive" | "lru"; now?: () => number };
const TTL = 30_000, PARTITIONS = 8, PLANS = 32, SLOTS = 4096, HISTORY = 64, RANGES = 64;
function touch<T>(m: Map<string,T>, k: string, v: T, max: number) {
  m.delete(k);
  if (m.size >= max) m.delete(m.keys().next().value!);
  m.set(k, v);
}

export class AdaptiveSearch {
  private readonly groups = new Map<string, State>();
  private readonly clock: () => number;
  private readonly learning: boolean;
  private closed = false;
  private metrics = { calls: 0, observed: 0, stores: 0, hits: 0, skipped: 0,
    trials: 0, rangeHits: 0, rangeStores: 0, predictions: 0, correct: 0, wrong: 0, protected: 0, evictions: 0 };

  constructor(options: Options = {}) {
    this.clock = options.now ?? Date.now;
    // The fixed policy is a measurement control with identical capacity.
    this.learning = options.policy !== "lru";
  }

  stats() { return { ...this.metrics, partitions: this.groups.size,
    ranges: [...this.groups.values()].reduce((n,g) => n + g.ranges.size, 0),
    plans: [...this.groups.values()].reduce((n,g) => n + g.plans.size, 0) }; }
  reset() { this.groups.clear(); }
  close() { this.closed = true; this.reset(); }

  // Start only after all permission and path checks for this search.
  begin(partition: string, query: string, focused: boolean) {
    if (this.closed) return;
    const at = this.clock();
    const key = fingerprint([partition, query]);
    for (const [id, state] of this.groups) {
      if (at < state.touched || at - state.touched >= TTL) this.groups.delete(id);
    }
    const g: State = this.groups.get(partition) ??
      { trialUntil: 0, lastSize: 0, ranges: new Map(), seen: new Map(), plans: new Map(), next: new Map(), touched: at, sequence: 0 };
    const sequence = ++g.sequence;
    g.touched = at;
    touch(this.groups, partition, g, PARTITIONS);
    this.metrics.calls++;
    let free = SLOTS;
    for (const [k,p] of g.plans) {
      if (p.until <= at) g.plans.delete(k);
      else free -= p.misses.length;
    }
    for (const [k,r] of g.ranges) if (r.until <= at) g.ranges.delete(k);
    for (const [k,until] of g.seen) if (until <= at) g.seen.delete(k);
    for (const [k,next] of g.next) if (next.until <= at) g.next.delete(k);
    const old = g.plans.get(key);
    // Seed three slots for short loops. Then avoid per-file indexing for
    // one-off searches. Focused search already tracked versions by default.
    const regular = !!old || !this.learning || focused || g.seen.size < 3 ||
      (g.seen.get(key) ?? 0) > at;
    // After a repeat, track one new term on its first search. Under pressure
    // fall back to the normal two-observation policy. Never evict for a trial.
    const trial = !regular && g.trialUntil > at && g.plans.size < PLANS && free >= g.lastSize;
    const track = regular || trial;
    const expected = g.expected;
    const follow = g.next.get(key);
    const predicted = this.learning && follow && follow.streak >= 2 ? follow.key : undefined;
    // An interrupted or overlapping request must not invent a transition.
    const previous = g.previous;
    g.previous = g.expected = undefined;
    if (!track) this.metrics.observed++;
    const valid = (now: number) => !this.closed && g.sequence === sequence &&
      this.groups.get(partition) === g && now >= at && now - at < TTL;
    // Hold only offsets and line numbers, never an AST, path, query or excerpt.
    // Range entries are independent of the negative-plan file budget.
    const definitions: DefinitionMemo | undefined = focused && this.learning ? {
      get: digest => {
        const now = this.clock();
        const r = g.ranges.get(digest);
        if (!r || !valid(now) || now >= r.until) return;
        // Keep hot definitions through a stream of other symbols without
        // extending their original expiration.
        touch(g.ranges, digest, r, RANGES);
        this.metrics.rangeHits++;
        return r.span && { ...r.span, lines: [...r.span.lines] };
      },
      remember: (digest, span) => {
        if (!valid(this.clock())) return;
        if (span && (span.kind !== "definition" || span.conflicts ||
            (span.state !== "ok" && span.state !== "missing"))) return;
        const copy = span && { kind: span.kind, state: span.state, start: span.start,
          end: span.end, lines: [...span.lines] };
        touch(g.ranges, digest, { until: at + TTL, span: copy }, RANGES);
        this.metrics.rangeStores++;
      }
    } : undefined;
    const commit = (layout: string, misses: (string | undefined)[], skipped: number) => {
      const now = this.clock();
      if (!valid(now)) return;
      if (trial) { g.trialUntil = 0; this.metrics.trials++; }
      if (this.learning && !focused && skipped && old) {
        g.trialUntil = old.until;
        g.lastSize = misses.length;
      }
      if (skipped) { this.metrics.hits++; this.metrics.skipped += skipped; }
      if (this.learning) {
        if (expected) {
          if (expected === key) this.metrics.correct++;
          else this.metrics.wrong++;
        }
        if (previous) {
          const f = g.next.get(previous);
          touch(g.next, previous, { key, until: now + TTL, streak: f?.key === key ? Math.min(3, f.streak + 1) : 1 }, HISTORY);
        }
        touch(g.seen, key, now + TTL, HISTORY);
        g.previous = key;
        g.expected = predicted;
        if (predicted) this.metrics.predictions++;
      }
      if (!track || !misses.some(Boolean) || misses.length > SLOTS) return;
      if (trial && misses.length > free) return;
      // Reusing a negative must not extend its lifetime indefinitely.
      const until = skipped && old ? old.until : at + TTL;
      if (until <= now) return;
      g.plans.delete(key);
      // Budget by file slots, so short searches do not crowd out other useful
      // queries. Protect the predicted successor only under actual pressure.
      let slots = misses.length;
      for (const p of g.plans.values()) slots += p.misses.length;
      while (g.plans.size >= PLANS || slots > SLOTS) {
        const keys = g.plans.keys();
        let victim = keys.next().value!;
        if (victim === predicted && g.plans.size > 1) {
          victim = keys.next().value!;
          this.metrics.protected++;
        }
        slots -= g.plans.get(victim)!.misses.length;
        g.plans.delete(victim);
        this.metrics.evictions++;
      }
      g.plans.set(key, { layout, misses, until });
      this.metrics.stores++;
    };
    return { track, old, commit, definitions };
  }
}

export function configuredSearch(env: NodeJS.ProcessEnv = process.env) {
  return process.platform === "linux" && env.LOCALBRIDGE_ADAPTIVE_SEARCH === "1"
    ? new AdaptiveSearch() : undefined;
}
