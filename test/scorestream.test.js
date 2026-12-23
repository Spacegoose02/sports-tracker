require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createScoreStream, boardDelay } = require('../src/scorestream');
const cache = require('../src/cache');

function game(id, { state = 'in', home = 7, away = 3, clock = '10:00', period = 2, date = '2026-11-08T00:30:00Z' } = {}) {
  return {
    id, date,
    status: { state, shortDetail: `${clock} - ${period}`, clock, period, completed: state === 'post' },
    home: { id: 'h', abbreviation: 'HOM', score: home },
    away: { id: 'a', abbreviation: 'AWY', score: away },
  };
}

// A fake request/response pair that records what was written.
function fakeClient(query) {
  const req = new EventEmitter();
  req.query = query;
  const res = new EventEmitter();
  res.chunks = [];
  res.headers = {};
  res.statusCode = 200;
  res.status = (c) => { res.statusCode = c; return res; };
  res.set = (h, v) => { if (typeof h === 'object') Object.assign(res.headers, h); else res.headers[h] = v; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.flushHeaders = () => {};
  res.write = (c) => { res.chunks.push(c); return true; };
  res.end = () => {};
  res.events = () => res.chunks.join('').split('\n\n').filter((b) => b.startsWith('event: scores'))
    .map((b) => JSON.parse(b.split('\n').find((l) => l.startsWith('data: ')).slice(6)));
  return { req, res };
}

function fakeDs() {
  const ds = { boards: { cfb: [game('1'), game('2', { state: 'pre' })], nfl: [game('9')] }, calls: [] };
  ds.getScoreboard = async (opts) => {
    ds.calls.push(opts);
    return { games: (ds.boards[opts.sport] || []).map((g) => JSON.parse(JSON.stringify(g))) };
  };
  return ds;
}

test('pushes only the games that changed, only to pages watching that sport', async () => {
  const ds = fakeDs();
  const stream = createScoreStream({ ds, env: {} });
  const a = fakeClient({ sports: 'cfb' });
  const b = fakeClient({ sports: 'nfl' });
  stream.handler(a.req, a.res);
  stream.handler(b.req, b.res);
  assert.strictEqual(a.res.headers['Content-Type'], 'text/event-stream; charset=utf-8');
  assert.match(a.res.chunks[0], /event: hello/);

  await stream.flush(); // first look: remembers the boards, pushes nothing
  assert.deepStrictEqual(a.res.events(), []);
  assert.ok(ds.calls.every((c) => c.maxAgeMs === 7000), 'asks for a copy newer than the live interval');

  ds.boards.cfb[0].home.score = 14;
  ds.boards.cfb[0].status.clock = '4:12';
  await stream.flush();
  const pushed = a.res.events();
  assert.strictEqual(pushed.length, 1);
  assert.strictEqual(pushed[0].sport, 'cfb');
  assert.deepStrictEqual(pushed[0].games.map((g) => g.id), ['1']);
  assert.strictEqual(pushed[0].games[0].home.score, 14);
  assert.deepStrictEqual(b.res.events(), [], 'the NFL page hears nothing about college football');

  await stream.flush(); // no change, no push
  assert.strictEqual(a.res.events().length, 1);
  stream.closeAll();
});

test('a closed page stops getting events', async () => {
  const ds = fakeDs();
  const stream = createScoreStream({ ds, env: {} });
  const a = fakeClient({ sports: 'cfb' });
  stream.handler(a.req, a.res);
  await stream.flush();
  a.req.emit('close');
  assert.strictEqual(stream.stats().clients, 0);
  ds.boards.cfb[0].home.score = 21;
  await stream.flush();
  assert.deepStrictEqual(a.res.events(), []);
  stream.closeAll();
});

test('rejects unknown sports, honors LIVE_PUSH=false and the connection cap', () => {
  const stream = createScoreStream({ ds: fakeDs(), env: { LIVE_STREAM_MAX: '1' } });
  const bad = fakeClient({ sports: 'curling' });
  stream.handler(bad.req, bad.res);
  assert.strictEqual(bad.res.statusCode, 400);
  const one = fakeClient({ sports: 'cfb' });
  stream.handler(one.req, one.res);
  const two = fakeClient({ sports: 'cfb' });
  stream.handler(two.req, two.res);
  assert.strictEqual(two.res.statusCode, 503);
  stream.closeAll();

  const off = createScoreStream({ ds: fakeDs(), env: { LIVE_PUSH: 'false' } });
  const c = fakeClient({ sports: 'cfb' });
  off.handler(c.req, c.res);
  assert.strictEqual(c.res.statusCode, 404);
});

test('overlayBoard: newer pushed copies replace older board copies, never the reverse', async () => {
  const ds = fakeDs();
  const stream = createScoreStream({ ds, env: {} });
  const a = fakeClient({ sports: 'cfb' });
  stream.handler(a.req, a.res);
  ds.boards.cfb[0].home.score = 14;
  await stream.flush();

  // A week board cached a little earlier still says 7.
  const older = { week: 11, games: [game('1', { home: 7 }), game('3')] };
  const out = stream.overlayBoard(older, 'cfb');
  assert.notStrictEqual(out, older);
  assert.strictEqual(out.games[0].home.score, 14);
  assert.strictEqual(out.games[0].home.abbreviation, 'HOM', 'keeps the board\'s own fields');
  assert.strictEqual(out.games[1], older.games[1], 'untouched games are the same objects');
  assert.strictEqual(out.week, 11);

  // A board that is further along than the pushed copy wins.
  const newer = { games: [game('1', { home: 21 })] };
  assert.strictEqual(stream.overlayBoard(newer, 'cfb'), newer);
  // Other sports are untouched.
  assert.strictEqual(stream.overlayBoard(older, 'nba'), older);
  stream.closeAll();
});

test('a changed game drops its cached summary so the game page refetches', async () => {
  const ds = fakeDs();
  const stream = createScoreStream({ ds, env: {} });
  const a = fakeClient({ sports: 'cfb' });
  stream.handler(a.req, a.res);
  await stream.flush();
  cache.set('espn:cfb:summary:1', { old: true }, 60000);
  ds.boards.cfb[0].away.score = 10;
  await stream.flush();
  assert.strictEqual(cache.get('espn:cfb:summary:1'), undefined);
  stream.closeAll();
});

test('boardDelay: fast while live, sooner before a start, slow otherwise', () => {
  const now = Date.parse('2026-11-08T00:00:00Z');
  assert.strictEqual(boardDelay([game('1')], now, 8000), 8000);
  assert.strictEqual(boardDelay([game('1', { state: 'pre', date: '2026-11-08T00:20:00Z' })], now, 8000), 30000);
  assert.strictEqual(boardDelay([game('1', { state: 'post' })], now, 8000), 120000);
});

test('cache.expire: refetches on next read but keeps the stale fallback', async () => {
  cache.set('t:expire', 'old', 60000);
  assert.strictEqual(cache.expire('t:expire', 60000), false, 'younger than the limit');
  assert.strictEqual(cache.expire('t:expire'), true);
  assert.strictEqual(cache.get('t:expire'), undefined);
  const v = await cache.getOrFetch('t:expire', async () => { throw new Error('down'); });
  assert.strictEqual(v, 'old');
});

test('GET /api/live/stream answers an uncompressed event stream at once', async () => {
  const { startApp } = require('./helpers');
  const http = require('node:http');
  const scorestream = require('../src/scorestream');
  const app = await startApp({});
  try {
    const first = await new Promise((resolve, reject) => {
      const req = http.get(`${app.url}/api/live/stream?sports=cfb`, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
        res.once('data', (chunk) => {
          resolve({ type: res.headers['content-type'], encoding: res.headers['content-encoding'], body: String(chunk) });
          req.destroy();
        });
      });
      req.on('error', reject);
    });
    assert.match(first.type, /^text\/event-stream/);
    assert.strictEqual(first.encoding, undefined);
    assert.match(first.body, /event: hello/);
  } finally {
    scorestream.shared.closeAll();
    await app.close();
  }
});
