// Live contract checks: call the real ESPN (and CollegeFootballData.com,
// when CFBD_API_KEY is set) through the app's own parsers and check that
// the fields the pages depend on are still there. The regular tests run on
// saved samples, so an ESPN change would otherwise only show up when
// someone opens a page.
//
// Not part of `npm test` (it needs the internet). Run it with
//   npm run test:live
// GitHub Actions runs it every Monday and on demand (.github/workflows/live-contract.yml).
//
// Dates are fixed to finished seasons so the answers don't depend on what's
// on this week.

const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = process.env.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-live-'));
process.env.UPSTREAM_CACHE_DISK = 'false';

const test = require('node:test');
const assert = require('node:assert');
const espn = require('../src/espn');

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;

function checkTeam(side, where) {
  assert.ok(side, `${where}: missing team`);
  assert.ok(isStr(String(side.id || '')), `${where}: team.id`);
  assert.ok(isStr(side.name), `${where}: team.name`);
  assert.ok(isStr(side.abbreviation), `${where}: team.abbreviation`);
  assert.ok(isStr(side.logo), `${where}: team.logo`);
}

function checkFinishedGame(g, where) {
  assert.ok(isStr(String(g.id)), `${where}: game.id`);
  assert.ok(isStr(g.date), `${where}: game.date`);
  assert.strictEqual(g.status.state, 'post', `${where}: status.state`);
  checkTeam(g.home, `${where} home`);
  checkTeam(g.away, `${where} away`);
  assert.ok(isNum(g.home.score) && isNum(g.away.score), `${where}: scores`);
}

// One finished slate per team sport.
const SLATES = [
  { sport: 'cfb', opts: { year: 2025, week: 5, seasontype: 2 } },
  { sport: 'nfl', opts: { year: 2025, week: 5, seasontype: 2 } },
  { sport: 'mcbb', opts: { dates: '20250215' } },
  { sport: 'nba', opts: { dates: '20250215' } },
  { sport: 'mlb', opts: { dates: '20250704' } },
  { sport: 'nhl', opts: { dates: '20250215' } },
  { sport: 'wnba', opts: { dates: '20250704' } },
  { sport: 'epl', opts: { dates: '20250215' } },
  { sport: 'cbase', opts: { dates: '20250315' } },
];

const finished = {};

for (const { sport, opts } of SLATES) {
  test(`${sport} scoreboard`, async () => {
    const sb = await espn.getScoreboard({ sport, ...opts });
    assert.ok(Array.isArray(sb.games) && sb.games.length > 0, 'no games');
    const done = sb.games.filter((g) => g.status && g.status.state === 'post');
    assert.ok(done.length > 0, 'no finished games');
    done.slice(0, 5).forEach((g, i) => checkFinishedGame(g, `${sport} game ${i}`));
    finished[sport] = done[0].id;
  });
}

for (const sport of ['cfb', 'nfl', 'nba', 'mlb']) {
  test(`${sport} game summary`, async () => {
    const slate = SLATES.find((s) => s.sport === sport);
    const id = finished[sport] || (await espn.getScoreboard({ sport, ...slate.opts })).games.find((g) => g.status.state === 'post').id;
    const s = await espn.getGameSummary(id, sport);
    assert.ok(s && s.status, 'summary.status');
    assert.ok(Array.isArray(s.teams) && s.teams.length === 2, 'summary.teams');
    s.teams.forEach((t) => assert.ok(isStr(t.name) && isNum(t.score), 'summary team name and score'));
    assert.ok(s.boxscore, 'summary.boxscore');
    assert.ok(Array.isArray(s.leaders), 'summary.leaders');
    assert.ok(Array.isArray(s.playerStats) && s.playerStats.length > 0, 'summary.playerStats');
    if (sport === 'cfb' || sport === 'nfl') {
      assert.ok(Array.isArray(s.drives) || Array.isArray(s.playByPlay), 'football drives or play-by-play');
    }
  });
}

test('cfb rankings', async () => {
  const r = await espn.getRankings({ sport: 'cfb', year: 2025, week: 8 });
  assert.ok(r.polls.length > 0, 'no polls');
  const ap = r.polls.find((p) => /AP/i.test(p.name || p.shortName || '')) || r.polls[0];
  assert.ok(ap.ranks.length >= 25, 'AP poll under 25 teams');
  ap.ranks.slice(0, 25).forEach((row) => {
    assert.ok(isNum(row.rank), 'rank');
    assert.ok(row.team && isStr(row.team.name), 'ranked team name');
  });
});

test('mcbb rankings', async () => {
  const r = await espn.getRankings({ sport: 'mcbb' });
  assert.ok(r.polls.length > 0, 'no polls');
});

for (const sport of ['cfb', 'nfl', 'nba']) {
  test(`${sport} standings`, async () => {
    const st = await espn.getStandings({ sport, year: sport === 'cfb' ? 2025 : undefined });
    assert.ok(st.conferences.length > 0, 'no conferences');
    const entries = st.conferences.flatMap((c) => c.entries);
    assert.ok(entries.length >= 10, 'too few teams');
    entries.slice(0, 10).forEach((e) => {
      assert.ok(e.team && isStr(e.team.name), 'standings team name');
    });
  });
}

test('cfb team info and schedule (Virginia Tech)', async () => {
  const info = await espn.getTeamInfo('259', 'cfb');
  assert.ok(isStr(info.name) && isStr(info.logo) && isStr(info.color), 'team info');
  const sched = await espn.getTeamSchedule('259', 2025, 'cfb');
  assert.ok(sched.games.length >= 10, 'schedule length');
  checkFinishedGame(sched.games.find((g) => g.status.state === 'post'), 'team schedule');
});

test('cfb team season statistics', async () => {
  const stats = await espn.getTeamStatistics('259', 2025, 'cfb');
  assert.ok(stats, 'no stats');
});

test('news headlines', async () => {
  for (const sport of ['cfb', 'nfl']) {
    const items = await espn.getNews({ sport });
    assert.ok(items.length > 0, `${sport} news empty`);
    assert.ok(isStr(items[0].title) && isStr(items[0].link), `${sport} news fields`);
  }
});

test('team lists', async () => {
  const teams = await espn.getTeams({ sport: 'cfb' });
  assert.ok(teams.length > 100, 'cfb team list');
});

test('CollegeFootballData.com', { skip: !process.env.CFBD_API_KEY && 'CFBD_API_KEY not set' }, async () => {
  const { cfbd } = require('../src/recruiting');
  const sp = await cfbd('/ratings/sp?year=2025');
  assert.ok(Array.isArray(sp) && sp.length > 100, 'SP+ ratings');
  assert.ok(sp.some((r) => r.team && isNum(r.rating)), 'SP+ fields');
  const adv = await cfbd('/stats/season/advanced?year=2025&excludeGarbageTime=true');
  assert.ok(adv.some((r) => r.team && r.offense && isNum(r.offense.ppa)), 'advanced season stats');
});
