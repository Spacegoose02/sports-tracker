require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const { buildWidget, parseOptions, choosePoll, startText } = require('../src/procyon');

const NOW = Date.parse('2026-12-07T21:30:00Z');
const team = (abbreviation, score, extra = {}) => ({ id: abbreviation, abbreviation, name: abbreviation, logo: `https://a.espncdn.com/${abbreviation}.png`, score, ...extra });

function game(id, state, date, home, away, status = {}) {
  return { id, date, status: { state, shortDetail: status.shortDetail, detail: status.detail }, home, away, broadcast: status.broadcast };
}

function fakeDs(boards = {}, rankings = { polls: [] }) {
  return {
    async getScoreboard({ sport }) {
      if (boards[sport] instanceof Error) throw boards[sport];
      return boards[sport] || { games: [], events: [] };
    },
    async getRankings() { return rankings; },
    async getNews() { return []; },
  };
}

const opts = (query, env = { TZ: 'America/New_York' }) => {
  const o = parseOptions(query, env);
  assert.ok(!o.error, o.error);
  return o;
};

test('a league scoreboard: live first, then upcoming, then finals, in Procyon format', async () => {
  const ds = fakeDs({
    nfl: {
      games: [
        game('1', 'post', '2026-12-07T18:00:00Z', team('NE', 17), team('MIA', 20), { detail: 'Final/OT' }),
        game('2', 'pre', '2026-12-08T01:20:00Z', team('SF', 0), team('SEA', 0), { broadcast: 'NBC' }),
        game('3', 'in', '2026-12-07T21:25:00Z', team('KC', 24, { curatedRank: null }), team('BUF', 21), { shortDetail: '2:13 - 4th' }),
        game('4', 'pre', '2026-12-20T18:00:00Z', team('DAL', 0), team('NYG', 0)),
      ],
    },
  });
  const w = await buildWidget(opts({ league: 'nfl' }), { ds, now: NOW });
  assert.strictEqual(w.version, 1);
  assert.strictEqual(w.type, 'scoreboard');
  assert.strictEqual(w.title, 'NFL');
  assert.strictEqual(w.link, '/scores?sport=nfl');
  assert.strictEqual(w.refresh, 30);
  assert.deepStrictEqual(w.items.map((i) => i.status), ['live', 'info', 'ok']);
  const [live, next, final] = w.items;
  assert.deepStrictEqual(live.home, { name: 'KC', score: 24, logo: 'https://a.espncdn.com/KC.png' });
  assert.strictEqual(live.away.score, 21);
  assert.strictEqual(live.sub, '2:13 - 4th');
  assert.strictEqual(live.link, '/game.html?id=3&source=espn&sport=nfl');
  // No 0-0 before kickoff; start time in the server's time zone.
  assert.strictEqual(next.home.score, undefined);
  assert.strictEqual(next.sub, 'Mon 8:20 PM · NBC');
  assert.strictEqual(final.sub, 'Final/OT');
  // The game two weeks out isn't "today".
  assert.strictEqual(w.items.length, 3);
});

test('college football is the default league, ranks show and links have no sport', async () => {
  const ds = fakeDs({ cfb: { games: [game('9', 'in', '2026-12-07T20:00:00Z', team('UGA', 14, { curatedRank: 3 }), team('BAMA', 10, { curatedRank: 9 }), { shortDetail: 'Q3 5:00' })] } });
  const w = await buildWidget(opts({}), { ds, now: NOW });
  assert.strictEqual(w.title, 'CFB');
  assert.strictEqual(w.items[0].home.name, '#3 UGA');
  assert.strictEqual(w.items[0].link, '/game.html?id=9&source=espn');
});

test('league=all mixes leagues with a league tag and skips a failing one', async () => {
  const ds = fakeDs({
    nba: { games: [game('a', 'in', '2026-12-07T21:00:00Z', team('BOS', 50), team('NYK', 48), { shortDetail: 'Q3 1:00' })] },
    nhl: new Error('down'),
  });
  const w = await buildWidget(opts({ league: 'all' }), { ds, now: NOW });
  assert.strictEqual(w.title, 'Live scores');
  assert.strictEqual(w.items.length, 1);
  assert.strictEqual(w.items[0].sub, 'NBA · Q3 1:00');
});

test('a quiet day says so instead of an empty tile', async () => {
  const w = await buildWidget(opts({ league: 'nba' }), { ds: fakeDs(), now: NOW });
  assert.deepStrictEqual(w.items, [{ label: 'No games today', status: 'info' }]);
  assert.strictEqual(w.refresh, 120);
});

test('followed teams: live game, else the last day\'s final, else the next game', async () => {
  const summarizeTeams = async (follows) => {
    assert.deepStrictEqual(follows, [{ sport: 'cfb', id: '259' }, { sport: 'nba', id: '2' }]);
    return [
      { sport: 'cfb', id: '259', name: 'Virginia Tech', lastGame: game('5', 'post', '2026-11-29T20:00:00Z', team('VT', 30), team('UVA', 20)),
        nextGame: game('6', 'pre', '2026-12-27T20:00:00Z', team('VT', 0), team('ND', 0)) },
      { sport: 'nba', id: '2', name: 'Celtics', liveGame: game('7', 'in', '2026-12-07T21:00:00Z', team('BOS', 60), team('MIA', 55), { shortDetail: 'Q3' }) },
    ];
  };
  const w = await buildWidget(opts({ teams: 'cfb:259,nba:2' }), { summarizeTeams, now: NOW });
  assert.strictEqual(w.title, 'My teams');
  assert.strictEqual(w.items[0].status, 'info');
  assert.match(w.items[0].sub, /^CFB · Dec 27, /);
  assert.strictEqual(w.items[1].status, 'live');
  assert.strictEqual(w.items[1].link, '/game.html?id=7&source=espn&sport=nba');
});

test('?team= uses the league given', () => {
  assert.deepStrictEqual(opts({ league: 'nfl', team: '12,8' }).follows, [{ sport: 'nfl', id: '12' }, { sport: 'nfl', id: '8' }]);
  assert.match(parseOptions({ teams: 'zzz:1' }).error, /No valid teams/);
  assert.match(parseOptions({ league: 'curling' }).error, /Unknown league/);
  assert.match(parseOptions({ view: 'weather' }).error, /view must be/);
});

test('rankings: a list with logos, records and movement', async () => {
  const rankings = { polls: [
    { shortName: 'CFP Rankings', type: 'cfp', ranks: [] },
    { shortName: 'AP Poll', type: 'ap', ranks: [
      { rank: 1, movement: 0, recordSummary: '13-0', firstPlaceVotes: 60, team: { id: '61', name: 'Georgia', logo: 'https://x/uga.png' } },
      { rank: 2, movement: 2, recordSummary: '12-1', team: { id: '333', name: 'Alabama' } },
      { rank: 3, movement: -1, team: { id: '194', name: 'Ohio State' } },
    ] },
  ] };
  const w = await buildWidget(opts({ view: 'rankings' }), { ds: fakeDs({}, rankings), now: NOW });
  assert.strictEqual(w.type, 'list');
  assert.strictEqual(w.title, 'CFB · AP Poll');
  assert.deepStrictEqual(w.items[0], { label: '1. Georgia', value: '13-0', sub: '60 first-place', icon: 'https://x/uga.png', link: '/team.html?id=61&source=espn' });
  assert.strictEqual(w.items[1].sub, '▲ 2');
  assert.strictEqual(w.items[1].status, 'ok');
  assert.strictEqual(w.items[2].status, 'warn');
  assert.strictEqual(choosePoll(rankings.polls, 'ap').shortName, 'AP Poll');
});

test('news: headlines with source and age, only http(s) links', async () => {
  const news = {
    async getNews() {
      return [
        { title: 'Big win', link: 'https://espn.com/1', source: 'ESPN', pubDate: '2026-12-07T19:30:00Z' },
        { title: 'Bad link', link: 'javascript:alert(1)' },
      ];
    },
    async getSportNews(key, loader) { return this.getNews(); },
  };
  const w = await buildWidget(opts({ view: 'news' }), { ds: fakeDs(), news, now: NOW });
  assert.deepStrictEqual(w.items, [{ label: 'Big win', sub: 'ESPN · 2h ago', link: 'https://espn.com/1' }]);
  assert.strictEqual(w.link, '/news');
});

test('links=public makes links absolute under PUBLIC_URL; title and limit apply', async () => {
  const ds = fakeDs({ nfl: { games: [1, 2, 3].map((n) => game(String(n), 'pre', '2026-12-08T01:00:00Z', team('A', 0), team('B', 0))) } });
  const w = await buildWidget(opts({ league: 'nfl', links: 'public', title: 'Sunday', limit: '2' }, { PUBLIC_URL: 'https://sports.example.com/' }), { ds, now: NOW });
  assert.strictEqual(w.title, 'Sunday');
  assert.strictEqual(w.items.length, 2);
  assert.strictEqual(w.link, 'https://sports.example.com/scores?sport=nfl');
  assert.strictEqual(w.items[0].link, 'https://sports.example.com/game.html?id=1&source=espn&sport=nfl');
});

test('start times: TBA and far-off dates', () => {
  assert.strictEqual(startText({ date: '2026-12-08T01:20:00Z', timeValid: false }, 'America/New_York', NOW), 'Mon TBA');
  assert.strictEqual(startText({ date: '2027-01-01T01:00:00Z' }, 'America/Chicago', NOW), 'Dec 31, 7:00 PM');
});

test('GET /procyon-widget.json answers without a login, and bad input is a 400 error tile', async () => {
  const { startApp } = require('./helpers');
  const app = await startApp({ SESSION_SECRET: 'x'.repeat(32), UPSTREAM_CACHE_DISK: 'false', ASSET_BUNDLE: 'false' });
  try {
    const bad = await fetch(`${app.url}/procyon-widget.json?league=curling`);
    assert.strictEqual(bad.status, 400);
    const body = await bad.json();
    assert.strictEqual(body.version, 1);
    assert.strictEqual(body.items[0].status, 'error');
  } finally {
    await app.close();
  }
});
