// Lab 1: a cache that shares one computation between simultaneous callers (chapter 2).
// Run: node docs/developer/labs/lab1-shared-cache.mjs
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class NaiveCache {
  map = new Map();

  async getOrSet(key, compute) {
    if (this.map.has(key)) return this.map.get(key);

    const value = await compute(); // others arrive during this wait and find nothing

    this.map.set(key, value);

    return value;
  }
}

class SharedCache {
  map = new Map();

  constructor(ttlMs) {
    this.ttlMs = ttlMs;
  }

  getOrSet(key, compute) {
    const hit = this.map.get(key);

    if (hit && hit.expires > Date.now()) return hit.promise;

    const promise = compute(); // store the promise, not the value
    const entry = { promise, expires: Date.now() + this.ttlMs };

    this.map.set(key, entry);
    promise.catch(() => {
      if (this.map.get(key) === entry) this.map.delete(key); // do not cache an error
    });

    return promise;
  }
}

async function measure(name, cache) {
  let computed = 0;
  const slowQuery = async () => {
    computed++;
    await sleep(50);

    return 42;
  };

  await Promise.all(Array.from({ length: 100 }, () => cache.getOrSet('user:7', slowQuery)));
  console.log(`${name}: 100 callers, ${computed} computation(s)`);

  return computed;
}

await measure('naive cache ', new NaiveCache());

const cache = new SharedCache(200);

await measure('shared cache', cache);
await measure('again       ', cache); // still fresh
await sleep(250);
await measure('after expiry', cache);

const failing = new SharedCache(1000);

await failing.getOrSet('x', async () => { throw new Error('database is down'); }).catch((e) => console.log('error passed on:', e.message));
console.log('next call works:', await failing.getOrSet('x', async () => 'recovered'));
