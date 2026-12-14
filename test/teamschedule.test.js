const test = require('node:test');
const assert = require('node:assert');

// Stub node-fetch before espn.js loads it, so the team schedule can be
// driven with canned ESPN answers.
const calls = [];
let answer = () => ({});
require.cache[require.resolve('node-fetch')] = {
  id: require.resolve('node-fetch'),
  filename: require.resolve('node-fetch'),
  loaded: true,
  exports: async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => answer(new URL(url)) };
  },
};
const espn = require('../src/espn');

function event(id, date, completed) {
  return {
    id,
    date,
    competitions: [{
      status: { type: { state: completed ? 'post' : 'pre', completed } },
      competitors: [
        { id: '87', homeAway: 'home', team: { id: '87', displayName: 'Notre Dame' }, score: completed ? { value: 30 } : undefined },
        { id: String(100 + Number(id)), homeAway: 'away', team: { id: String(100 + Number(id)), displayName: 'Opp' }, score: completed ? { value: 10 } : undefined },
      ],
    }],
  };
}

test('team schedule in the postseason still includes the finished regular season', async () => {
  calls.length = 0;
  const regular = [event('1', '2026-09-05T19:30Z', true), event('2', '2026-11-28T19:30Z', true)];
  const bowl = [event('9', '2027-01-01T17:00Z', false)];
  answer = (url) => {
    const type = url.searchParams.get('seasontype');
    // ESPN's default once the playoff starts: postseason only.
    if (!type || type === '3') return { season: { year: 2026, type: 3 }, requestedSeason: { year: 2026, type: 3 }, events: bowl };
    if (type === '2') return { season: { year: 2026, type: 2 }, events: regular };
    return { events: [] };
  };
  const sched = await espn.getTeamSchedule('87', undefined, 'cfb');
  assert.deepStrictEqual(sched.games.map((g) => g.id), ['1', '2', '9']);
  assert.strictEqual(calls.length, 2, 'only the missing season type is fetched again');
  assert.ok(calls[1].includes('seasontype=2') && calls[1].includes('season=2026'));
});

test('basketball team schedules merge the postseason as well', async () => {
  calls.length = 0;
  answer = (url) => {
    const type = url.searchParams.get('seasontype');
    if (!type || type === '2') return { season: { year: 2027, type: 2 }, events: [event('3', '2026-11-10T00:00Z', true)] };
    return { events: [] };
  };
  const sched = await espn.getTeamSchedule('87', undefined, 'mcbb');
  assert.deepStrictEqual(sched.games.map((g) => g.id), ['3']);
  assert.ok(calls.some((u) => u.includes('seasontype=3')));
});

test('team statistics fall back to the regular season when the default is empty', async () => {
  calls.length = 0;
  answer = (url) => (url.searchParams.get('seasontype') === '2'
    ? { results: { stats: { categories: [{ name: 'passing', stats: [{ name: 'yards', displayValue: '3,000', value: 3000 }] }] } } }
    : { results: { stats: { categories: [] } } });
  const stats = await espn.getTeamStatistics('87', undefined, 'cfb');
  assert.strictEqual(stats.categories.length, 1);
  assert.strictEqual(stats.categories[0].stats[0].number, 3000);
});
