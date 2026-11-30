// Conference hubs: the directory and one conference's standings, games,
// title race and switcher (src/conferences.js, /api/conference).
const test = require('node:test');
const assert = require('node:assert');
require('./helpers');
const conferences = require('../src/conferences');
const { getSport } = require('../src/sports');
const seo = require('../src/seo');

const team = (id, name) => ({ id: String(id), name, shortName: name, abbreviation: name.slice(0, 4).toUpperCase(), logo: `https://a.espncdn.com/${id}.png` });
const entry = (t, conf, overall) => ({ team: t, conference: conf, overall });
const UGA = team(61, 'Georgia');
const BAMA = team(333, 'Alabama');
const OSU = team(194, 'Ohio State');
const MICH = team(130, 'Michigan');
const ND = team(87, 'Notre Dame');

const STANDINGS = {
  conferences: [
    { name: 'Southeastern Conference', abbreviation: 'SEC', entries: [entry(UGA, '7-1', '10-2'), entry(BAMA, '6-2', '9-3')] },
    { name: 'Big Ten Conference', abbreviation: 'Big Ten', entries: [entry(OSU, '8-0', '12-0'), entry(MICH, '6-2', '9-3')] },
    { name: 'FBS Independents', abbreviation: 'IND', entries: [entry(ND, '', '10-2')] },
    { name: 'Empty', abbreviation: 'E', entries: [] },
  ],
};
const game = (id, away, home, date) => ({ id, date, away, home, status: { state: 'pre' } });

function fakeDs(calls) {
  return {
    async getStandings(opts) { calls.push(['standings', opts]); return STANDINGS; },
    async getScoreboard(opts) {
      calls.push(['scoreboard', opts]);
      if (opts.sport === 'cfb') {
        return { week: 14, seasonType: 2, season: 2026, games: [
          game('1', BAMA, UGA, '2026-11-28T20:00Z'), // conference game
          game('2', ND, MICH, '2026-11-28T17:00Z'), // non-conference for the Big Ten
          game('3', OSU, ND, '2026-11-28T16:00Z'),
          game('4', team(9, 'Nobody'), team(10, 'Else'), '2026-11-28T16:00Z'),
        ] };
      }
      // Day sports: the same game comes back on two days and is kept once.
      return { games: [game('d1', UGA, OSU, '2026-11-30T23:00Z')] };
    },
  };
}

test('matches conferences by abbreviation or full name, any case', () => {
  const sec = STANDINGS.conferences[0];
  assert.ok(conferences.matches(sec, 'sec'));
  assert.ok(conferences.matches(sec, 'Southeastern Conference'));
  assert.ok(!conferences.matches(sec, 'Big Ten'));
  assert.ok(!conferences.matches(sec, ''));
  assert.strictEqual(conferences.shortName(sec), 'Southeastern');
  assert.strictEqual(conferences.slugOf(sec), 'SEC');
  assert.strictEqual(conferences.displayName(sec), 'SEC');
  assert.strictEqual(conferences.displayName({ name: 'Mid-American Conference' }), 'Mid-American');
});

test('directory lists each conference with teams, logos and leader', async () => {
  const calls = [];
  const list = await conferences.listConferences(getSport('cfb'), { now: Date.parse('2026-11-30T12:00Z') }, fakeDs(calls));
  assert.deepStrictEqual(list.map((c) => c.slug), ['SEC', 'Big Ten', 'IND']);
  assert.strictEqual(list[0].teams, 2);
  assert.strictEqual(list[0].leader.name, 'Georgia');
  assert.strictEqual(list[2].independent, true);
  // College football asks for the season that started in the fall.
  assert.strictEqual(calls[0][1].year, 2026);
});

test('a hub keeps only games with a member team and tags conference games', async () => {
  const calls = [];
  const races = { races: [{ name: 'Southeastern Conference', spots: 2, teams: [{ team: UGA, status: 'control' }] }] };
  const data = await conferences.getConference(getSport('cfb'), { conf: 'sec', now: Date.parse('2026-11-30T12:00Z') }, { ds: fakeDs(calls), getRaces: async () => races });
  assert.strictEqual(data.slug, 'SEC');
  assert.strictEqual(data.shortName, 'Southeastern');
  assert.strictEqual(data.week, 14);
  assert.deepStrictEqual(data.games.map((g) => [g.id, g.conferenceGame]), [['1', true]]);
  assert.strictEqual(data.race.name, 'Southeastern Conference');
  assert.deepStrictEqual(data.others.map((o) => o.slug), ['Big Ten', 'IND']);

  const b1g = await conferences.getConference(getSport('cfb'), { conf: 'big ten', now: Date.parse('2026-11-30T12:00Z') }, { ds: fakeDs([]), getRaces: async () => races });
  assert.deepStrictEqual(b1g.games.map((g) => [g.id, g.conferenceGame]), [['3', false], ['2', false]]);
  assert.strictEqual(b1g.race, null); // no race shares its teams

  assert.strictEqual(await conferences.getConference(getSport('cfb'), { conf: 'Pac-2' }, { ds: fakeDs([]), getRaces: async () => null }), null);
});

test('day sports look from yesterday to three days out, without duplicates', async () => {
  const calls = [];
  const data = await conferences.getConference(getSport('mcbb'), { conf: 'SEC', now: Date.parse('2026-11-30T17:00Z') }, { ds: fakeDs(calls), getRaces: async () => { throw new Error('cfb only'); } });
  const dates = calls.filter((c) => c[0] === 'scoreboard').map((c) => c[1].dates);
  assert.deepStrictEqual(dates, ['20261129', '20261130', '20261201', '20261202', '20261203']);
  assert.deepStrictEqual(data.games.map((g) => g.id), ['d1']);
  assert.deepStrictEqual(data.window, { from: '20261129', to: '20261203' });
  assert.strictEqual(data.race, null);
  assert.strictEqual(data.week, null);
});

test('API: conference needs a name and a sport with conferences', async () => {
  const { startApp } = require('./helpers');
  const app = await startApp({});
  try {
    assert.strictEqual((await fetch(`${app.url}/api/conference?sport=cfb`)).status, 400);
    assert.strictEqual((await fetch(`${app.url}/api/conference?sport=ufc&conf=SEC`)).status, 404);
    const res = await fetch(`${app.url}/api/conferences?sport=msoc`);
    assert.deepStrictEqual(await res.json(), { sport: 'msoc', conferences: [] });
  } finally {
    await app.close();
  }
});

test('sitemap lists conference hubs for college sports with standings', () => {
  const urls = seo.sitemapUrls('https://x');
  assert.ok(urls.includes('https://x/conference.html?sport=cfb'));
  assert.ok(urls.includes('https://x/conference.html?sport=wcbb'));
  assert.ok(!urls.includes('https://x/conference.html?sport=nfl'));
  assert.ok(!urls.includes('https://x/conference.html?sport=msoc')); // no standings
});
