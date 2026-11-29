'use strict';

const cache = require('../cache');

describe('cache abstraction (memory fallback)', () => {
  const previous = { ...process.env };

  beforeEach(() => {
    delete process.env.REDIS_URL;
    delete process.env.CACHE_REDIS_URL;
    process.env.CACHE_MAX_ENTRIES = '2';
    cache._resetForTests();
  });

  afterAll(() => {
    process.env = previous;
    cache._resetForTests();
  });

  it('stores and reads JSON values, then expires them by TTL', async () => {
    await cache.set('k', { a: 1 }, 30);
    await expect(cache.get('k')).resolves.toEqual({ a: 1 });

    await cache.set('short', 'value', 0.02);
    await new Promise(resolve => setTimeout(resolve, 40));
    await expect(cache.get('short')).resolves.toBeNull();
  });

  it('evicts the least recently used entry, not the first inserted', async () => {
    await cache.set('a', 1);
    await cache.set('b', 2);
    // Touch a so b becomes the least recently used entry.
    await cache.get('a');
    await cache.set('c', 3);

    await expect(cache.get('a')).resolves.toBe(1);
    await expect(cache.get('b')).resolves.toBeNull();
    await expect(cache.get('c')).resolves.toBe(3);
    expect(cache.getStats().maxEntries).toBe(2);
  });

  it('deletes exact keys and prefix patterns', async () => {
    await cache.set('productos:1', { id: 1 });
    await cache.set('productos:2', { id: 2 });
    await cache.del('productos:*');
    await expect(cache.get('productos:1')).resolves.toBeNull();
    await expect(cache.get('productos:2')).resolves.toBeNull();
  });

  it('wrap caches a computed value and reports hits', async () => {
    let calls = 0;
    const first = await cache.wrap('wrapped', async () => {
      calls += 1;
      return { value: 42 };
    });
    const second = await cache.wrap('wrapped', async () => {
      calls += 1;
      return { value: 42 };
    });

    expect(first).toEqual({ value: { value: 42 }, hit: false });
    expect(second).toEqual({ value: { value: 42 }, hit: true });
    expect(calls).toBe(1);
  });
});
