require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const cache = require('../src/cache');
const status = require('../src/systemstatus');

test('flags a source whose latest fetch failed', async () => {
  cache.clear();
  cache.setPersistence(null);
  await cache.getOrFetch('espn:cfb:scoreboard:x', async () => 1, 1);
  await new Promise((r) => setTimeout(r, 5));
  await cache.getOrFetch('espn:cfb:scoreboard:x', async () => { throw new Error('ESPN request failed: 503'); }, 1);
  const s = status.build({ env: {} });
  const espn = s.upstream.sources.find((x) => x.name === 'espn');
  assert.strictEqual(espn.label, 'ESPN');
  assert.strictEqual(espn.state, 'failing');
  assert.ok(espn.staleServed >= 1);
  assert.ok(s.warnings.some((w) => /ESPN is failing/.test(w)));
});

test('a later success clears the failing state', async () => {
  await cache.getOrFetch('espn:cfb:other', async () => 2);
  const s = status.build({ env: {} });
  assert.notStrictEqual(s.upstream.sources.find((x) => x.name === 'espn').state, 'failing');
});

test('lists features and database facts', () => {
  const s = status.build({ env: { CFBD_API_KEY: 'k' } });
  assert.ok(s.features.find((f) => /CollegeFootballData/.test(f.name)).on);
  assert.strictEqual(typeof s.database.users, 'number');
  assert.ok(s.version);
});
