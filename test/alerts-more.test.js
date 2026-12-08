// More opt-in alerts: top 10 upsets, line moves, new polls, and
// commitments and portal moves for followed college football teams.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-more-alerts-'));
const db = require('../src/db');
const alerts = require('../src/alerts');
const { matchesSchool } = require('../src/schools');

const sub = (n) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: 'p', auth: 'a' } });

function person(name, follows, prefs) {
  const user = db.createUser({ email: `${name}${Math.random()}@example.com` });
  follows.forEach((f) => db.addFollow(user.id, f));
  db.updateUser(user.id, prefs);
  db.savePushSubscription(user.id, sub(`${name}-${user.id}`));
  return user;
}

const collect = () => {
  const sent = [];
  return { sent, send: async (to, payload) => { sent.push({ to: to.map((r) => r.endpoint), payload }); } };
};

test('a top 10 team losing a final alerts people who asked, once', async () => {
  const fan = person('upset', [{ sport: 'nfl', id: '1' }, { sport: 'cfb', id: '999' }], { alertUpset10: true });
  person('quiet', [{ sport: 'cfb', id: '998' }], {});
  const { sent, send } = collect();
  const now = Date.parse('2026-11-28T23:30:00Z');
  const final = (id, homeRank, awayRank, home, away) => ({
    id, date: '2026-11-28T20:00:00Z', status: { state: 'post', completed: true },
    home: { id: '10', shortName: 'Tigers', score: home, curatedRank: homeRank },
    away: { id: '11', shortName: 'Blue Devils', score: away, curatedRank: awayRank },
  });
  await alerts.checkGames('cfb', [
    final('u1', 4, null, 20, 27), // unranked beats No. 4
    final('u2', 4, 7, 20, 27), // No. 7 over No. 4: not an upset
    final('u3', 14, null, 20, 27), // No. 14 is not top 10
  ], new Set(), { now, send });
  await alerts.checkGames('cfb', [final('u1', 4, null, 20, 27)], new Set(), { now, send });
  assert.deepStrictEqual(sent.map((s) => s.payload.title), ['Upset! Unranked Blue Devils beats No. 4 Tigers']);
  assert.deepStrictEqual(sent[0].to, [`https://fcm.googleapis.com/fcm/send/upset-${fan.id}`]);

  // Yesterday's final after a restart stays quiet.
  await alerts.checkGames('cfb', [final('u4', 2, null, 3, 10)], new Set(), { now: now + 24 * 3600e3, send });
  assert.strictEqual(sent.length, 1);
});

test('a followed team\'s line moving 3 points alerts once', async () => {
  const fan = person('line', [{ sport: 'cfb', id: '259' }], { alertLine: true });
  const { sent, send } = collect();
  const now = Date.parse('2026-11-26T12:00:00Z');
  const pre = (spread, open) => ({
    id: 'l1', date: '2026-11-28T20:00:00Z', status: { state: 'pre' },
    home: { id: '259', shortName: 'Hokies' }, away: { id: '258', shortName: 'Cavaliers' },
    odds: { homeSpread: spread, open: open === undefined ? null : { homeSpread: open } },
  });
  const followed = new Set(['259']);
  await alerts.checkGames('cfb', [pre(-3)], followed, { now, send });
  await alerts.checkGames('cfb', [pre(-4.5)], followed, { now, send });
  assert.strictEqual(sent.length, 0, 'under 3 points from the first line seen');
  await alerts.checkGames('cfb', [pre(-6.5)], followed, { now, send });
  await alerts.checkGames('cfb', [pre(-8)], followed, { now, send });
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].payload.body, 'Now Hokies -6.5, opened Hokies -3');
  assert.deepStrictEqual(sent[0].to, [`https://fcm.googleapis.com/fcm/send/line-${fan.id}`]);

  // ESPN's opening line wins over the first one seen.
  const other = { ...pre(2, -1.5), id: 'l2' };
  await alerts.checkGames('cfb', [other], followed, { now, send });
  assert.strictEqual(sent[1].payload.body, "Now Cavaliers -2, opened Hokies -1.5");
});

test('new polls alert with where each person\'s teams landed; the first poll seen is quiet', async () => {
  const fan = person('poll', [{ sport: 'mcbb', id: '259' }], { alertRankings: true });
  const other = person('poll2', [{ sport: 'mcbb', id: '77' }], { alertRankings: true });
  const { sent, send } = collect();
  const team = (id, shortName) => ({ id, shortName, name: shortName });
  const rankings = (week) => ({
    season: 2026, week,
    polls: [
      { id: '1', name: 'AP Top 25', shortName: 'AP Top 25', ranks: [
        { rank: 1, team: team('5', 'Duke'), movement: 0 },
        { rank: 2, team: team('6', 'UConn'), movement: 1 },
        { rank: 3, team: team('7', 'Kansas'), movement: -1 },
        { rank: 12, team: team('259', 'Hokies'), movement: 3 },
      ] },
      { id: '2', name: 'Coaches Poll', shortName: 'Coaches', ranks: [{ rank: 1, team: team('5', 'Duke') }] },
    ],
  });
  await alerts.checkRankings('mcbb', rankings(3), { send });
  assert.strictEqual(sent.length, 0, 'first poll after install is only recorded');
  await alerts.checkRankings('mcbb', rankings(4), { send });
  await alerts.checkRankings('mcbb', rankings(4), { send });
  assert.strictEqual(sent.length, 2, 'one per person, AP only, once');
  const mine = sent.find((s) => s.to[0].includes(`poll-${fan.id}`));
  const theirs = sent.find((s) => s.to[0].includes(`poll2-${other.id}`));
  assert.strictEqual(mine.payload.title, 'AP Top 25 is out · Week 4');
  assert.strictEqual(mine.payload.body, 'No. 12 Hokies (up 3)');
  assert.strictEqual(theirs.payload.body, 'No. 1 Duke, No. 2 UConn, No. 3 Kansas');
});

test('school names match followed teams without false matches', () => {
  assert.ok(matchesSchool('Virginia Tech', 'Virginia Tech Hokies'));
  assert.ok(matchesSchool('Texas', 'Texas Longhorns'));
  assert.ok(!matchesSchool('Texas', 'Texas State Bobcats'));
  assert.ok(!matchesSchool('Texas', 'Texas A&M Aggies'));
  assert.ok(!matchesSchool('Virginia', 'Virginia Tech Hokies'));
  assert.ok(!matchesSchool(null, 'Virginia Tech Hokies'));
});

test('commitments and portal moves alert followers of either school', async () => {
  const fan = person('recruit', [{ sport: 'cfb', id: '259', name: 'Virginia Tech Hokies' }], { alertRecruiting: true });
  person('recruitoff', [{ sport: 'cfb', id: '259', name: 'Virginia Tech Hokies' }], {});
  const { sent, send } = collect();
  const move = (kind, extra) => ({ kind, year: 2027, name: 'Jo Smith', position: 'QB', stars: 4, rank: 88, school: 'Central HS', hometown: 'Richmond, VA', ...extra });
  await alerts.recruitingAlerts([
    move('commit', { toTeam: 'Virginia Tech' }),
    move('portal_entry', { fromTeam: 'Virginia Tech', toTeam: null, name: 'Al Brown' }),
    move('commit', { toTeam: 'Virginia' }),
  ], { send });
  const mine = sent.filter((s) => s.to[0].includes(`recruit-${fan.id}`));
  assert.deepStrictEqual(mine.map((s) => s.payload.title), [
    'Commitment: 4-star QB Jo Smith to Virginia Tech',
    'Portal: Virginia Tech 4-star QB Al Brown entered the transfer portal',
  ]);
  assert.strictEqual(mine[0].payload.body, 'No. 88 in the class of 2027 · Central HS · Richmond, VA');
  assert.match(mine[0].payload.url, /^\/recruit\.html\?kind=recruit&year=2027&name=Jo\+Smith$/);
  assert.strictEqual(sent.length, 2, 'nobody else opted in');

  // A burst becomes one summary.
  const { sent: burst, send: send2 } = collect();
  await alerts.recruitingAlerts([1, 2, 3, 4].map((i) => move('commit', { toTeam: 'Virginia Tech', name: `P${i}` })), { send: send2 });
  assert.strictEqual(burst.length, 1);
  assert.strictEqual(burst[0].payload.title, '4 recruiting moves for your teams');
});

test('account settings save the new alert choices', () => {
  const u = db.createUser({ email: `prefs${Math.random()}@example.com` });
  const after = db.updateUser(u.id, { alertRankings: true, alertLine: true, alertRecruiting: true, alertUpset10: true });
  assert.deepStrictEqual([after.alert_rankings, after.alert_line, after.alert_recruiting, after.alert_upset10], [1, 1, 1, 1]);
});
