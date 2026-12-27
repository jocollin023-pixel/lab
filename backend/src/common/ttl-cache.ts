/**
 * In-memory cache with a time-to-live and a size cap.
 *
 * Entries older than the TTL are treated as missing. When the cache is full, expired entries are dropped first,
 * then the oldest ones (Map keeps insertion order), so memory stays bounded however many users or keys appear.
 * Values can be promises: `getOrSet` stores the pending promise, so concurrent callers share one computation.
 */
export class TtlCache<V> {
  private entries = new Map<string, { at: number; value: V }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 10_000,
  ) {}

  get size() {
    return this.entries.size;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);

    if (!entry) return undefined;

    if (Date.now() - entry.at >= this.ttlMs) {
      this.entries.delete(key);

      return undefined;
    }

    return entry.value;
  }

  has(key: string) {
    return this.get(key) !== undefined;
  }

  set(key: string, value: V) {
    this.entries.delete(key);
    this.entries.set(key, { at: Date.now(), value });

    if (this.entries.size > this.maxEntries) this.evict();

    return value;
  }

  delete(key: string) {
    this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
  }

  /** The cached value, or the factory's result stored under the key (a rejected promise is not kept) */
  getOrSet(key: string, factory: () => V): V {
    const hit = this.get(key);

    if (hit !== undefined) return hit;

    const value = this.set(key, factory());

    if (value instanceof Promise) value.catch(() => this.entries.get(key)?.value === value && this.entries.delete(key));

    return value;
  }

  /** Changes a cached value in place (keeps its age); does nothing when the key is missing or expired */
  update(key: string, fn: (value: V) => V) {
    const entry = this.entries.get(key);

    if (entry && Date.now() - entry.at < this.ttlMs) entry.value = fn(entry.value);
  }

  private evict() {
    const now = Date.now();

    for (const [key, entry] of this.entries) {
      if (now - entry.at >= this.ttlMs) this.entries.delete(key);
    }

    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries) break;

      this.entries.delete(key);
    }
  }
}
