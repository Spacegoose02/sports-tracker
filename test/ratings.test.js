const test = require('node:test');
const assert = require('node:assert');
const r = require('../src/ratings');

let nextId = 1;
function game(home, away, hs, as, extra = {}) {
  const done = hs !== null;
  return {
    id: String(nextId++),
    date: extra.date || '2026-10-01T19:00Z',
    neutralSite: !!extra.neutral,
    conferenceCompetition: extra.conf !== false,
    headline: extra.headline || null,
    postseason: !!extra.postseason,
    status: { state: done ? 'post' : 'pre', completed: done },
    home: { id: home, name: `Team ${home}`, abbreviation: home.toUpperCase(), score: hs },
    away: { id: away, name: `Team ${away}`, abbreviation: away.toUpperCase(), score: as },
    odds: extra.spread !== undefined ? { homeSpread: extra.spread } : null,
  };
}

// Four teams in a clear order: a > b > c > d, each better by about 7.
function roundRobin() {
  const strength = { a: 21, b: 14, c: 7, d: 0 };
  const ids = Object.keys(strength);
  const games = [];
  for (let rep = 0; rep < 2; rep += 1) {
    ids.forEach((h) => ids.forEach((a) => {
      if (h === a) return;
      const margin = strength[h] - strength[a] + 3;
      games.push(game(h, a, 24 + Math.max(0, margin), 24 - Math.min(0, margin)));
    }));
  }
  return games;
}

test('normalCdf matches known values', () => {
  assert.ok(Math.abs(r.normalCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(r.normalCdf(1) - 0.8413) < 1e-3);
  assert.ok(Math.abs(r.normalCdf(-1.96) - 0.025) < 1e-3);
});

test('rng is deterministic for a seed', () => {
  const a = r.rng(42); const b = r.rng(42);
  assert.deepStrictEqual([a(), a(), a()], [b(), b(), b()]);
});

test('fitRatings recovers team order, spacing and home field', () => {
  const finished = r.finishedGames(roundRobin(), null, 28);
  const fit = r.fitRatings(finished, { ridge: 0.01 });
  const rating = (t) => fit.off.get(t) + fit.def.get(t);
  assert.ok(rating('a') > rating('b') && rating('b') > rating('c') && rating('c') > rating('d'));
  assert.ok(Math.abs((rating('a') - rating('b')) - 7) < 0.5, `gap ${rating('a') - rating('b')}`);
  assert.ok(Math.abs(fit.hfa - 3) < 0.5, `hfa ${fit.hfa}`);
  // Centered: the average team is 0.
  const mean = ['a', 'b', 'c', 'd'].reduce((s, t) => s + rating(t), 0) / 4;
  assert.ok(Math.abs(mean) < 1e-6);
});

test('ridge pulls a one-game team toward average', () => {
  const games = roundRobin().concat([game('a', 'z', 70, 0)]);
  const fit = r.fitRatings(r.finishedGames(games, null, 28), { ridge: 3 });
  const z = fit.off.get('z') + fit.def.get('z');
  assert.ok(z < 0 && z > -30, `z ${z}`);
});

test('finishedGames caps blowouts and buckets non-FBS teams', () => {
  const known = new Set(['a', 'b']);
  const list = r.finishedGames([game('a', 'x', 70, 0), game('a', 'b', 10, 13), game('a', 'b', null, null)], known, 28);
  assert.strictEqual(list.length, 2);
  assert.deepStrictEqual([list[0].away, list[0].homePts, list[0].awayPts], ['fcs', 28, 0]);
});

test('predict gives the better home team the edge', () => {
  const fit = r.fitRatings(r.finishedGames(roundRobin(), null, 28), { ridge: 0.01 });
  const p = r.predict(fit, 'a', 'd', { sigma: 15 });
  assert.ok(p.margin > 20 && p.homeWin > 0.9);
  const flip = r.predict(fit, 'd', 'a', { sigma: 15, neutral: true });
  assert.ok(Math.abs(flip.margin + (p.margin - fit.hfa)) < 1e-6);
});

function cfbDirectory() {
  const teams = new Map(); const conferences = new Map();
  ['a', 'b', 'c', 'd'].forEach((t) => { teams.set(t, { name: `Team ${t}` }); conferences.set(t, 'East'); });
  return { teams, conferences, divisions: new Map() };
}

test('buildRatings ranks teams and simulates the rest of the season', () => {
  const games = roundRobin().concat([
    game('d', 'a', null, null, { date: '2026-11-20T19:00Z', spread: 7 }),
    game('b', 'c', null, null, { date: '2026-11-20T19:00Z' }),
  ]);
  const out = r.buildRatings({ sport: 'cfb', season: 2026, games, directory: cfbDirectory(), model: r.MODELS.cfb, sims: 2000 });
  assert.strictEqual(out.available, true);
  assert.deepStrictEqual(out.teams.map((t) => t.id), ['a', 'b', 'c', 'd']);
  const a = out.teams[0];
  assert.deepStrictEqual(a.record, { w: 12, l: 0, t: 0 });
  assert.ok(a.projWins > 12.5 && a.projWins <= 14);
  assert.ok(a.titlePct > 50, `title ${a.titlePct}`);
  // Only four FBS teams: every one makes a 12-team field.
  assert.strictEqual(a.playoffPct, 100);
  const total = out.teams.reduce((s, t) => s + t.titlePct, 0);
  assert.ok(Math.abs(total - 100) < 0.5, `titles sum ${total}`);
  // Model vs Vegas: the model has a by about 15 on the road, the book by 7.
  const g = out.upcoming.find((x) => x.home.id === 'd');
  assert.ok(g.modelSpread > 10, `model ${g.modelSpread}`);
  assert.strictEqual(g.vegasSpread, 7);
  assert.strictEqual(g.lean, 'away');
  assert.ok(g.homeWinPct < 20);
});

test('a scheduled title game decides the conference champion', () => {
  const games = roundRobin().concat([game('c', 'd', null, null, { neutral: true, headline: 'East Championship', conf: false })]);
  const out = r.buildRatings({ sport: 'cfb', season: 2026, games, directory: cfbDirectory(), model: r.MODELS.cfb, sims: 2000 });
  const by = Object.fromEntries(out.teams.map((t) => [t.id, t]));
  assert.strictEqual(by.a.titlePct, 0);
  assert.ok(by.c.titlePct > by.d.titlePct);
  assert.ok(Math.abs(by.c.titlePct + by.d.titlePct - 100) < 0.2);
});

test('the real CFP field overrides the stand-in', () => {
  const games = roundRobin().concat([game('c', 'd', null, null, { postseason: true, headline: 'College Football Playoff First Round' })]);
  const out = r.buildRatings({ sport: 'cfb', season: 2026, games, directory: cfbDirectory(), model: r.MODELS.cfb, sims: 500 });
  const by = Object.fromEntries(out.teams.map((t) => [t.id, t]));
  assert.strictEqual(by.c.playoffPct, 100);
  assert.strictEqual(by.a.playoffPct, 0);
});

test('NFL: division winners and wild cards, playoff games left out of records', () => {
  const ids = [];
  const divisions = new Map(); const teams = new Map(); const conferences = new Map();
  ['AFC East', 'AFC North', 'AFC South', 'AFC West'].forEach((div, i) => {
    const members = [0, 1, 2, 3].map((j) => `t${i}${j}`);
    divisions.set(div, members);
    members.forEach((t) => { ids.push(t); teams.set(t, { name: t }); conferences.set(t, div); });
  });
  const games = [];
  ids.forEach((h, i) => ids.forEach((a, j) => {
    if (i < j) games.push(game(h, a, 20 + (j - i), 20));
  }));
  games.push(game(ids[0], ids[1], 30, 10, { postseason: true }));
  const out = r.buildRatings({ sport: 'nfl', season: 2026, games, directory: { teams, conferences, divisions }, model: r.MODELS.nfl, sims: 300 });
  const total = out.teams.reduce((s, t) => s + t.playoffPct, 0);
  assert.ok(Math.abs(total - 700) < 0.5, `playoff spots ${total}`);
  const titles = out.teams.reduce((s, t) => s + t.titlePct, 0);
  assert.ok(Math.abs(titles - 400) < 0.5);
  const first = out.teams.find((t) => t.id === ids[0]);
  assert.strictEqual(first.record.w, 15);
});

test('no finished games: not available', () => {
  const out = r.buildRatings({ sport: 'cfb', season: 2026, games: [game('a', 'b', null, null)], directory: cfbDirectory(), model: r.MODELS.cfb });
  assert.strictEqual(out.available, false);
});

test('seasonFor: January belongs to last season', () => {
  assert.strictEqual(r.seasonFor('cfb', new Date('2027-01-05T12:00Z')), 2026);
  assert.strictEqual(r.seasonFor('cfb', new Date('2026-11-30T12:00Z')), 2026);
});

test('placeholder (TBD) games are skipped', () => {
  const games = roundRobin().concat([game('-1', '-2', null, null)]);
  const out = r.buildRatings({ sport: 'cfb', season: 2026, games, directory: cfbDirectory(), model: r.MODELS.cfb, sims: 100 });
  assert.strictEqual(out.upcoming.length, 0);
  assert.strictEqual(out.gamesLeft, 0);
});

test('teams carry their last result and next game', () => {
  const games = roundRobin().concat([game('d', 'a', null, null, { date: '2026-11-20T19:00Z' })]);
  const out = r.buildRatings({ sport: 'cfb', season: 2026, games, directory: cfbDirectory(), model: r.MODELS.cfb, sims: 100 });
  const a = out.teams.find((t) => t.id === 'a');
  assert.strictEqual(a.lastGame.outcome, 'W');
  assert.strictEqual(a.nextGame.opponentId, 'd');
  assert.strictEqual(a.nextGame.home, false);
});
