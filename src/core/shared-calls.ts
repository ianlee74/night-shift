import { shared as forAll } from "./call-signal.js";

/**
 * Shared upstream calls for one connection: identical reads are made once (`once`), and requests
 * that can be answered by one call are gathered and run together (`batch`). It only holds what was
 * fetched with the connection's own credentials; it never decides what a pipeline may see, so a
 * connector filters to its own scope after a shared call.
 */

export const BATCH_WINDOW_MS = 150;
export const SHARED_MAX = 500;

export interface SharedApi {
  /**
   * One call for every instance of this connection asking the same key within maxAgeMs; failures
   * aren't kept. With a `reader` (an object of yours, e.g. one per instance), a result already given
   * to that reader isn't given again: it gets a fresh call, so reuse is only ever for others.
   */
  once<T>(key: string, maxAgeMs: number, run: () => Promise<T>, reader?: object): Promise<T>;
  /** Gathers requests with the same key made within a short window and runs them together; each caller gets its own result. */
  batch<Req, Res>(key: string, req: Req, run: (reqs: Req[]) => Promise<Res[]>): Promise<Res>;
}

export interface SharedClock {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
}

const realClock: SharedClock = { now: () => Date.now(), setTimer: (fn, ms) => setTimeout(fn, ms) };

interface Entry {
  p: Promise<unknown>;
  /** When the result stops being reused (set once it settles). */
  until: number;
  settled: boolean;
  /** Readers already given this result. */
  served: WeakSet<object>;
}

interface Pending {
  reqs: unknown[];
  waiters: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[];
  run: (reqs: unknown[]) => Promise<unknown[]>;
}

/** The store for one connection. */
export class SharedStore implements SharedApi {
  private entries = new Map<string, Entry>();
  private pending = new Map<string, Pending>();

  constructor(
    private readonly clock: SharedClock = realClock,
    private readonly windowMs = BATCH_WINDOW_MS,
    private readonly max = SHARED_MAX,
    /** false: results kept under a minute aren't reused (calls made at once still share one run). For a store only one instance uses. */
    private readonly reuseShort = true,
  ) {}

  get size() {
    return this.entries.size;
  }

  once<T>(key: string, maxAgeMs: number, run: () => Promise<T>, reader?: object): Promise<T> {
    const now = this.clock.now();
    const e = this.entries.get(key);
    // A reader that was already given this result gets a fresh one: reuse is for other readers.
    if (e && (!e.settled || e.until > now) && !(reader && e.settled && e.served.has(reader))) {
      // Touch for the LRU.
      this.entries.delete(key);
      this.entries.set(key, e);
      if (reader) e.served.add(reader);
      return e.p as Promise<T>;
    }
    if (e) this.entries.delete(key);
    const entry: Entry = { p: undefined as unknown as Promise<unknown>, until: 0, settled: false, served: new WeakSet() };
    if (reader) entry.served.add(reader);
    entry.p = forAll(() => Promise.resolve().then(run))
      .then(
        (v) => {
          entry.settled = true;
          entry.until = this.clock.now() + (!this.reuseShort && maxAgeMs < 60_000 ? 0 : maxAgeMs);
          return v;
        },
        (err) => {
          if (this.entries.get(key) === entry) this.entries.delete(key);
          throw err;
        },
      );
    this.entries.set(key, entry);
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
    return entry.p as Promise<T>;
  }

  batch<Req, Res>(key: string, req: Req, run: (reqs: Req[]) => Promise<Res[]>): Promise<Res> {
    return new Promise<Res>((resolve, reject) => {
      let b = this.pending.get(key);
      if (!b) {
        const created: Pending = { reqs: [], waiters: [], run: run as Pending["run"] };
        b = created;
        this.pending.set(key, created);
        forAll(() => this.clock.setTimer(() => {
          if (this.pending.get(key) === created) this.pending.delete(key);
          void this.flush(created);
        }, this.windowMs));
      }
      b.reqs.push(req);
      b.waiters.push({ resolve: resolve as (v: unknown) => void, reject });
    });
  }

  private async flush(b: Pending) {
    try {
      const out = await b.run(b.reqs);
      if (!Array.isArray(out) || out.length !== b.reqs.length) throw new Error("A shared batch returned the wrong number of results");
      b.waiters.forEach((w, i) => w.resolve(out[i]));
    } catch (e) {
      for (const w of b.waiters) w.reject(e);
    }
  }

  clear() {
    this.entries.clear();
  }
}

/** One store per connection id. */
export class SharedCalls {
  private stores = new Map<string, SharedStore>();

  constructor(private readonly clock?: SharedClock) {}

  for(id: string): SharedStore {
    let s = this.stores.get(id);
    if (!s) {
      s = new SharedStore(this.clock);
      this.stores.set(id, s);
    }
    return s;
  }

  clear(id: string) {
    this.stores.get(id)?.clear();
    this.stores.delete(id);
  }

  clearAll() {
    for (const s of this.stores.values()) s.clear();
    this.stores.clear();
  }
}
