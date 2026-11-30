const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-stories-'));

const stories = require('../src/stories');

function team(id, name, homeAway, extra = {}) {
  return { id, name: `${name} U`, shortName: name, abbreviation: name.slice(0, 3).toUpperCase(), homeAway, record: '8-2', rank: null, ...extra };
}

function preSummary(id = '1') {
  return {
    id,
    sport: 'cfb',
    date: '2026-12-05T20:00:00Z',
    venue: 'Big Stadium',
    broadcast: 'ABC',
    status: { state: 'pre', completed: false },
    teams: [team('10', 'Texas', 'away', { rank: 4 }), team('20', 'Georgia', 'home', { rank: 2, record: '11-1' })],
    odds: { homeSpread: -3.5, overUnder: 51.5, details: 'UGA -3.5' },
    predictor: { home: 0.61, away: 0.39, source: 'ESPN Matchup Predictor' },
    recentForm: [
      { teamId: '10', games: [{ result: 'W', score: '31-10', atVs: 'vs', opponent: 'TAMU' }, { result: 'L', score: '20-24', atVs: '@', opponent: 'OU' }] },
      { teamId: '20', games: [{ result: 'W', score: '28-7', atVs: 'vs', opponent: 'GT' }] },
    ],
    injuries: [{ teamId: '20', players: [{ name: 'Joe Back', position: 'RB', status: 'Out', injury: 'Knee' }, { name: 'Fine Guy', status: 'Active' }] }],
    leaders: [{ team: 'Georgia U', categories: [{ name: 'Passing Yards', athlete: 'Q Back', value: '2,900 YDS' }] }],
    gameInfo: { weather: { temperatureF: 61, conditions: 'Clear' }, indoor: true },
  };
}

function postSummary(id = '2') {
  const s = preSummary(id);
  s.status = { state: 'post', completed: true };
  s.teams[0].score = 24; s.teams[0].linescores = [7, 7, 3, 7];
  s.teams[1].score = 27; s.teams[1].linescores = [0, 10, 7, 10];
  s.leaders = [{ team: 'Georgia U', categories: [{ name: 'Rushing Yards', athlete: 'Run Guy', value: '142 YDS, 2 TD', position: 'RB' }] }];
  s.boxscore = { teams: [{ teamId: '20', team: 'Georgia U', stats: [{ name: 'Total Yards', key: 'totalYards', value: '412' }, { name: 'Odd stat', key: 'odd', value: '1' }] }] };
  s.wpSwings = [{ text: 'Run Guy 45 yd run for a TD' }];
  return s;
}

function fakeClient(make) {
  const calls = [];
  return {
    calls,
    beta: { messages: { create: async (req) => { calls.push(req); return make(req); } } },
  };
}
const reply = (obj) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }] });

test('preview facts carry form, line, win chance and injuries', () => {
  const f = stories.gameFacts(preSummary(), 'College Football');
  assert.strictEqual(f.kind, 'preview');
  assert.deepStrictEqual(f.line, { favorite: 'Georgia', points: 3.5, overUnder: 51.5, details: 'UGA -3.5' });
  assert.strictEqual(f.winChance.Georgia, 61);
  assert.deepStrictEqual(f.recentForm.Texas, ['W 31-10 vs TAMU', 'L 20-24 @ OU']);
  assert.deepStrictEqual(f.injuries, { Georgia: ['Joe Back (RB): Out, Knee'] });
  assert.deepStrictEqual(f.seasonLeaders.Georgia, ['Passing Yards: Q Back, 2,900 YDS']);
  assert.strictEqual(f.weather, undefined, 'indoor games skip the weather');
});

test('recap facts carry the final, leaders, stats, swings and spread result', () => {
  const f = stories.gameFacts(postSummary(), 'College Football');
  assert.strictEqual(f.kind, 'recap');
  assert.deepStrictEqual(f.final, { Texas: 24, Georgia: 27 });
  assert.strictEqual(f.winner, 'Georgia');
  assert.deepStrictEqual(f.teamStats.Georgia, ['Total Yards: 412']);
  assert.deepStrictEqual(f.biggestPlays, ['Run Guy 45 yd run for a TD']);
  assert.strictEqual(f.againstTheSpread, 'Texas covered', 'Georgia won by 3 as a 3.5-point favorite');
});

test('live games get no story', () => {
  const s = preSummary();
  s.status = { state: 'in' };
  assert.strictEqual(stories.gameFacts(s), null);
});

test('plain stories read cleanly without Claude', () => {
  const pre = stories.plainGameStory(stories.gameFacts(preSummary(), 'CFB'));
  assert.match(pre.headline, /#4 Texas at #2 Georgia/);
  assert.match(pre.body, /Georgia is favored by 3.5/);
  assert.match(pre.body, /Joe Back/);
  const post = stories.plainGameStory(stories.gameFacts(postSummary(), 'CFB'));
  assert.strictEqual(post.headline, 'Georgia 27, Texas 24');
  assert.match(post.body, /Georgia beat Texas 27-24/);
});

test('a recap is written once by Scrappy and then served from storage', async () => {
  const client = fakeClient(() => reply({ headline: 'Dawgs hold on', story: 'Georgia won.\n\nRun Guy ran wild.' }));
  const svc = stories.createStories({ env: {}, client, logger: { warn() {} }, deps: { getGameSummary: async () => postSummary('77') } });
  const first = await svc.forGame('77', 'cfb');
  assert.strictEqual(first.source, 'scrappy');
  assert.strictEqual(first.kind, 'recap');
  assert.strictEqual(first.headline, 'Dawgs hold on');
  const again = await svc.forGame('77', 'cfb');
  assert.strictEqual(again.body, first.body);
  assert.strictEqual(client.calls.length, 1);
  // The prompt gets the facts and the guardrails, with JSON output.
  const req = client.calls[0];
  assert.match(req.system[0].text, /facts you are given and nothing else/);
  assert.strictEqual(req.output_config.format.type, 'json_schema');
  assert.match(req.messages[0].content, /Run Guy/);
});

test('concurrent requests share one write', async () => {
  let resolve;
  const client = fakeClient(() => new Promise((r) => { resolve = () => r(reply({ headline: 'H', story: 'S' })); }));
  const svc = stories.createStories({ env: {}, client, logger: { warn() {} }, deps: { getGameSummary: async () => postSummary('78') } });
  const a = svc.forGame('78', 'cfb');
  const b = svc.forGame('78', 'cfb');
  await new Promise((r) => setTimeout(r, 10));
  resolve();
  const [x, y] = await Promise.all([a, b]);
  assert.strictEqual(x.headline, y.headline);
  assert.strictEqual(client.calls.length, 1);
});

test('a failed or missing writer falls back to the plain story', async () => {
  const client = fakeClient(() => { throw Object.assign(new Error('overloaded'), { status: 529 }); });
  const svc = stories.createStories({ env: {}, client, logger: { warn() {} }, deps: { getGameSummary: async () => preSummary('79') } });
  const out = await svc.forGame('79', 'cfb');
  assert.strictEqual(out.source, 'basic');
  assert.match(out.headline, /Preview/);
  const noKey = stories.createStories({ env: {}, logger: { warn() {} }, deps: { getGameSummary: async () => preSummary('80') } });
  assert.strictEqual((await noKey.forGame('80', 'cfb')).source, 'basic');
});

test('previews refresh when the facts change after six hours', async () => {
  let t = Date.parse('2026-12-01T12:00:00Z');
  let summary = preSummary('81');
  const client = fakeClient(() => reply({ headline: `H${client.calls.length}`, story: 'S' }));
  const svc = stories.createStories({ env: {}, client, logger: { warn() {} }, now: () => t, deps: { getGameSummary: async () => summary } });
  await svc.forGame('81', 'cfb');
  summary = { ...preSummary('81'), odds: { homeSpread: -6.5, overUnder: 50 } };
  t += 60 * 60 * 1000;
  assert.strictEqual((await svc.forGame('81', 'cfb')).headline, 'H1', 'too soon to rewrite');
  t += 6 * 60 * 60 * 1000;
  assert.strictEqual((await svc.forGame('81', 'cfb')).headline, 'H2');
});

test('the hourly budget switches to plain stories', async () => {
  const client = fakeClient(() => reply({ headline: 'H', story: 'S' }));
  const svc = stories.createStories({ env: { STORIES_PER_HOUR: '1' }, client, logger: { warn() {} }, deps: { getGameSummary: async (id) => postSummary(id) } });
  assert.strictEqual((await svc.forGame('90', 'cfb')).source, 'scrappy');
  assert.strictEqual((await svc.forGame('91', 'cfb')).source, 'basic');
});

function ratingsData(order) {
  return {
    available: true,
    season: 2026,
    teams: order.map((id, i) => ({
      id, name: `Team ${id}`, rank: i + 1, rating: 20 - i, offenseRank: i + 1, defenseRank: i + 2, record: { w: 10 - i, l: i, t: 0 },
      lastGame: { opponent: 'Rival', score: '30-20', outcome: 'W' }, nextGame: { opponent: 'Next', home: true },
    })),
  };
}

test('power rankings: written weekly, with movement from last week', async () => {
  let t = Date.parse('2026-11-24T12:00:00Z'); // a Tuesday
  let order = ['a', 'b', 'c'];
  const client = fakeClient((req) => {
    const facts = JSON.parse(req.messages[0].content.replace(/^[^{]*/, ''));
    return reply({ headline: 'Week column', intro: 'Big week.', blurbs: facts.teams.slice(0, 2).map((x) => ({ id: x.id, blurb: `${x.name} rolls.` })) });
  });
  const svc = stories.createStories({ env: {}, client, logger: { warn() {} }, now: () => t, deps: { getRatings: async () => ratingsData(order) } });
  const w1 = await svc.powerRankings('cfb');
  assert.strictEqual(w1.week, '2026-11-23');
  assert.strictEqual(w1.headline, 'Week column');
  assert.strictEqual(w1.data.teams[0].blurb, 'Team a rolls.');
  assert.match(w1.data.teams[2].blurb, /Beat Rival 30-20/, 'a skipped team gets the plain line');
  assert.strictEqual(w1.data.teams[0].lastWeek, null);
  // Same week: served from storage.
  order = ['c', 'b', 'a'];
  assert.strictEqual((await svc.powerRankings('cfb')).data.teams[0].id, 'a');
  assert.strictEqual(client.calls.length, 1);
  // Next week: new order, with last week's ranks.
  t += 7 * 24 * 60 * 60 * 1000;
  const w2 = await svc.powerRankings('cfb');
  assert.strictEqual(w2.week, '2026-11-30');
  assert.strictEqual(w2.data.teams[0].id, 'c');
  assert.strictEqual(w2.data.teams[0].lastWeek, 3);
  await assert.rejects(svc.powerRankings('nba'), /No power rankings/);
});

test('weekKey is the Monday of the week', () => {
  assert.strictEqual(stories.weekKey(Date.parse('2026-11-30T05:00:00Z')), '2026-11-30');
  assert.strictEqual(stories.weekKey(Date.parse('2026-12-06T23:00:00Z')), '2026-11-30');
});

test('routes: story and power rankings', async () => {
  const { createApp } = require('../src/app');
  const fake = {
    forGame: async (id, sport) => ({ available: true, kind: 'preview', headline: `${sport}:${id}`, body: 'x' }),
    powerRankings: async (sport) => ({ available: true, headline: sport }),
  };
  const app = createApp({ env: { NODE_ENV: 'test' }, logger: { warn() {} }, stories: { stories: fake } });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.strictEqual((await (await fetch(`${base}/api/game/401/story?sport=nfl`)).json()).headline, 'nfl:401');
    assert.strictEqual((await fetch(`${base}/api/game/4%3C1/story`)).status, 400);
    assert.strictEqual((await (await fetch(`${base}/api/power-rankings?sport=cfb`)).json()).headline, 'cfb');
    assert.strictEqual((await fetch(`${base}/api/power-rankings?sport=nba`)).status, 404);
  } finally {
    server.close();
  }
});
