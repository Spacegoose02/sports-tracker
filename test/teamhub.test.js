require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const hub = require('../src/teamhub');

// Trimmed from ESPN's real NFL depth chart (Chiefs, Nov 2026).
const DEPTH = {
  depthchart: [
    { name: 'Base 4-3 D', positions: { lde: { athletes: [{ id: '1', displayName: 'George Karlaftis', injuries: [] }], position: { abbreviation: 'LDE', displayName: 'Left Defensive End' } } } },
    { name: 'Special Teams', positions: { pk: { athletes: [{ id: '2', displayName: 'Harrison Butker', injuries: [] }], position: { abbreviation: 'PK', displayName: 'Place Kicker' } } } },
    { name: '3WR 1TE', positions: {
      qb: { athletes: [{ id: '3', displayName: 'Patrick Mahomes', injuries: [] }, { id: '4', displayName: 'Justin Fields', injuries: [] }], position: { abbreviation: 'QB', displayName: 'Quarterback' } },
      rb: { athletes: [{ id: '5', displayName: 'Kenneth Walker III', injuries: [{ status: 'Out', type: { description: 'out' } }] }], position: { abbreviation: 'RB', displayName: 'Running Back' } },
      lt: { athletes: [], position: { abbreviation: 'LT', displayName: 'Left Tackle  ' } },
    } },
  ],
};

test('depth chart: offense first, injuries shown, empty spots dropped', () => {
  const charts = hub.parseDepthChart(DEPTH);
  assert.deepStrictEqual(charts.map((c) => c.name), ['3WR 1TE', 'Base 4-3 D', 'Special Teams']);
  const off = charts[0];
  assert.deepStrictEqual(off.positions.map((p) => p.abbreviation), ['QB', 'RB']);
  assert.strictEqual(off.positions[1].athletes[0].injury, 'Out');
  assert.strictEqual(off.positions[0].athletes[1].name, 'Justin Fields');
  assert.deepStrictEqual(hub.parseDepthChart({}), []);
});

test('poll ranks per week, charted polls in CFP, AP, coaches order', () => {
  const r = { polls: [
    { shortName: 'AFCA Coaches Poll', ranks: [{ rank: 9, team: { id: '259' } }] },
    { shortName: 'AP Poll', ranks: [{ rank: 11, team: { id: '259' } }] },
    { shortName: 'FCS Coaches Poll', ranks: [] },
  ] };
  const ranks = hub.ranksIn(r, '259');
  assert.deepStrictEqual(ranks, { 'AFCA Coaches Poll': 9, 'AP Poll': 11, 'FCS Coaches Poll': null });
  assert.deepStrictEqual(hub.chartPolls([{ ranks }, { ranks: { 'CFP Rankings': 12 } }]), ['CFP Rankings', 'AP Poll', 'AFCA Coaches Poll']);
});

function game({ id = '1', homeId = '259', awayId = '258', hs, as, completed = true, conf = false, headline = null }) {
  return {
    id,
    date: '2026-11-28T17:00Z',
    headline,
    conferenceCompetition: conf,
    status: { completed, state: completed ? 'post' : 'pre' },
    home: { id: homeId, name: 'Home', shortName: 'Home', score: hs, winner: hs > as },
    away: { id: awayId, name: 'Away', shortName: 'Away', score: as, winner: as > hs },
  };
}

test('grades a game against the line from this team\'s side', () => {
  // VT at home, favored by 17.5, wins by 21: covers; 55 points, under 57.5.
  const g = game({ hs: 38, as: 17 });
  const odds = { homeSpread: -17.5, overUnder: 57.5, favorite: 'home' };
  const home = hub.gradeForTeam(g, odds, '259');
  assert.deepStrictEqual(home, { spread: -17.5, ats: 'cover', overUnder: 57.5, total: 'under', points: 55 });
  const away = hub.gradeForTeam(g, odds, '258');
  assert.strictEqual(away.spread, 17.5);
  assert.strictEqual(away.ats, 'miss');
  assert.strictEqual(hub.gradeForTeam(game({ hs: 20, as: 10, completed: false }), odds, '259'), null);
});

test('season summary: record, conference record, points and bowls', () => {
  const sched = { games: [
    game({ id: 'a', hs: 30, as: 10, conf: true }),
    game({ id: 'b', homeId: '52', awayId: '259', hs: 24, as: 21, conf: true }),
    game({ id: 'c', hs: 14, as: 7 }),
    game({ id: 'd', homeId: '135', awayId: '259', hs: 10, as: 41, headline: "Duke's Mayo Bowl" }),
    game({ id: 'e', hs: 0, as: 0, completed: false }),
  ] };
  const s = hub.seasonSummary('259', sched);
  assert.strictEqual(s.games, 4);
  assert.strictEqual(`${s.wins}-${s.losses}`, '3-1');
  assert.strictEqual(`${s.confWins}-${s.confLosses}`, '1-1');
  assert.strictEqual(s.pointsFor, 30 + 21 + 14 + 41);
  assert.deepStrictEqual(s.postseason.map((p) => [p.name, p.result, p.score]), [["Duke's Mayo Bowl", 'W', '41-10']]);
});

test('mapLimit keeps order and limits concurrency', async () => {
  let running = 0;
  let peak = 0;
  const out = await hub.mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
    running += 1; peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, n));
    running -= 1;
    return n * 2;
  });
  assert.deepStrictEqual(out, [10, 2, 8, 4, 6]);
  assert.ok(peak <= 2);
});

test('CFBD lines become home-side odds, preferring the consensus line', async () => {
  const recruiting = require('../src/recruiting');
  const orig = { has: recruiting.hasCfbd, cfbd: recruiting.cfbd };
  recruiting.hasCfbd = () => true;
  recruiting.cfbd = async () => [{ id: 401, lines: [{ provider: 'Bovada', spread: -3, overUnder: 50 }, { provider: 'consensus', spread: -3.5, overUnder: 51.5 }] }];
  try {
    const m = await hub.cfbdLines('Virginia Tech', 2024);
    assert.deepStrictEqual(m.get('401'), { provider: 'consensus', homeSpread: -3.5, spread: -3.5, favorite: 'home', overUnder: 51.5 });
  } finally {
    recruiting.hasCfbd = orig.has;
    recruiting.cfbd = orig.cfbd;
  }
});
