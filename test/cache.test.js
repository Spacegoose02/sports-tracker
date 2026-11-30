require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const cache = require('../src/cache');
const store = require('../src/upstreamstore');

test('serves the last good value when a refetch fails, and marks the request stale', async () => {
  cache.clear();
  cache.setPersistence(null);
  const v1 = await cache.getOrFetch('t:stale', async () => ({ n: 1 }), 1);
  assert.deepStrictEqual(v1, { n: 1 });
  await new Promise((r) => setTimeout(r, 5));
  let since;
  const v2 = await cache.requestContext.run({}, async () => {
    const v = await cache.getOrFetch('t:stale', async () => { throw new Error('ESPN down'); }, 1);
    since = cache.staleness();
    return v;
  });
  assert.deepStrictEqual(v2, { n: 1 });
  assert.ok(since && since <= Date.now());
  assert.ok(cache.getStats().staleServed >= 1);
});

test('fresh values are not marked stale', async () => {
  cache.clear();
  const since = await cache.requestContext.run({}, async () => {
    await cache.getOrFetch('t:fresh', async () => 5);
    return cache.staleness();
  });
  assert.strictEqual(since, null);
});

test('throws when there is no old copy at all', async () => {
  cache.clear();
  cache.setPersistence(null);
  await assert.rejects(cache.getOrFetch('t:none', async () => { throw new Error('boom'); }), /boom/);
});

test('falls back to the saved SQLite copy after a restart', async () => {
  cache.clear();
  cache.setPersistence(store);
  await cache.getOrFetch('t:disk', async () => ({ games: [1, 2] }));
  assert.deepStrictEqual(store.load('t:disk').value, { games: [1, 2] });
  cache.clear(); // "restart"
  const v = await cache.getOrFetch('t:disk', async () => { throw new Error('down'); });
  assert.deepStrictEqual(v, { games: [1, 2] });
  cache.setPersistence(null);
});

test('shared in-flight fetch marks every waiting request stale', async () => {
  cache.clear();
  cache.setPersistence(null);
  await cache.getOrFetch('t:shared', async () => 'old', 1);
  await new Promise((r) => setTimeout(r, 5));
  const failing = async () => { await new Promise((r) => setTimeout(r, 10)); throw new Error('down'); };
  const run = () => cache.requestContext.run({}, async () => {
    const v = await cache.getOrFetch('t:shared', failing, 1);
    return [v, cache.staleness()];
  });
  const [a, b] = await Promise.all([run(), run()]);
  assert.strictEqual(a[0], 'old');
  assert.strictEqual(b[0], 'old');
  assert.ok(a[1] && b[1]);
});

test('prunes saved copies older than the keep window', () => {
  store.save('t:old', { x: 1 }, Date.now() - 48 * 60 * 60 * 1000);
  store.pruneOld();
  assert.strictEqual(store.load('t:old'), undefined);
});

test('API answers built from stale data carry X-Data-Stale-Since', async () => {
  const express = require('express');
  cache.clear();
  cache.setPersistence(null);
  await cache.getOrFetch('t:route', async () => ({ ok: 1 }), 1);
  await new Promise((r) => setTimeout(r, 5));
  const app = express();
  app.use(cache.staleMiddleware);
  app.get('/stale', async (req, res) => res.json(await cache.getOrFetch('t:route', async () => { throw new Error('down'); }, 1)));
  app.get('/fresh', async (req, res) => res.json(await cache.getOrFetch('t:route2', async () => 1)));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const stale = await fetch(`${base}/stale`);
    assert.deepStrictEqual(await stale.json(), { ok: 1 });
    assert.ok(Date.parse(stale.headers.get('x-data-stale-since')) > 0);
    assert.strictEqual(stale.headers.get('cache-control'), 'no-store');
    const fresh = await fetch(`${base}/fresh`);
    assert.strictEqual(fresh.headers.get('x-data-stale-since'), null);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
