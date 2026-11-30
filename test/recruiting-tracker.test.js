// Commitment tracker: signing and portal windows, spotting commitments,
// flips and portal moves between polls, and recruit profiles.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-recruiting-'));
const tracker = require('../src/recruiting-tracker');
const { startApp } = require('./helpers');

test('signing periods and the portal window fall on the right days', () => {
  const [early, portal, nsd] = tracker.windowsForCycle(2026);
  assert.strictEqual(early.start, '2026-12-02T05:00:00.000Z', 'first Wednesday of December');
  assert.strictEqual(early.end, '2026-12-05T05:00:00.000Z', 'three days');
  assert.strictEqual(portal.start, '2027-01-02T05:00:00.000Z');
  assert.strictEqual(portal.end, '2027-01-17T05:00:00.000Z', 'through January 16');
  assert.strictEqual(nsd.start, '2027-02-03T05:00:00.000Z', 'first Wednesday of February');

  const before = tracker.windowStatus(new Date('2026-11-30T18:00:00Z'), {});
  assert.strictEqual(before.live, null);
  assert.strictEqual(before.next.label, 'Early signing period');
  const during = tracker.windowStatus(new Date('2027-01-10T18:00:00Z'), {});
  assert.strictEqual(during.live.kind, 'portal');
  assert.strictEqual(tracker.pollMinutes(new Date('2027-01-10T18:00:00Z'), {}), 30);
  assert.strictEqual(tracker.pollMinutes(new Date('2027-03-10T18:00:00Z'), {}), 240);
  assert.strictEqual(tracker.pollMinutes(new Date('2027-03-10T18:00:00Z'), { RECRUITING_POLL_MINUTES: '90' }), 90);
});

test('windows can be replaced from the environment', () => {
  const env = { RECRUITING_WINDOWS_JSON: JSON.stringify([{ kind: 'portal', label: 'Spring window', start: '2027-04-16T00:00:00Z', end: '2027-04-26T00:00:00Z' }]) };
  assert.strictEqual(tracker.windowStatus(new Date('2027-04-20T00:00:00Z'), env).live.label, 'Spring window');
  assert.strictEqual(tracker.windowStatus(new Date('2026-12-03T00:00:00Z'), env).live, null);
});

const recruit = (id, committedTo, extra = {}) => ({ id, name: `Player ${id}`, school: 'Central HS', position: 'QB', stars: 4, rating: 0.95, rank: Number(id), committedTo, ...extra });

test('the first look only takes a snapshot; later changes become moves', () => {
  const year = 2031;
  const first = tracker.record(`recruits:${year}`, tracker.diffRecruits, year, [recruit('1', null), recruit('2', 'Texas'), recruit('3', 'Ohio State')]);
  assert.deepStrictEqual(first, [], 'no flood of old commitments on a new install');

  const moves = tracker.record(`recruits:${year}`, tracker.diffRecruits, year, [
    recruit('1', 'Virginia Tech'), recruit('2', 'Oregon'), recruit('3', null), recruit('4', 'Georgia'),
  ]);
  assert.deepStrictEqual(moves.map((m) => [m.kind, m.name, m.fromTeam, m.toTeam]), [
    ['commit', 'Player 1', null, 'Virginia Tech'],
    ['flip', 'Player 2', 'Texas', 'Oregon'],
    ['decommit', 'Player 3', 'Ohio State', null],
  ], 'a player new to the list is not a commitment');

  // The same scoreboard again: nothing new.
  assert.deepStrictEqual(tracker.record(`recruits:${year}`, tracker.diffRecruits, year, [recruit('1', 'Virginia Tech')]), []);
  // An empty fetch can't wipe the snapshot.
  assert.deepStrictEqual(tracker.record(`recruits:${year}`, tracker.diffRecruits, year, []), []);

  const listed = tracker.listMoves({ name: 'player 2' });
  assert.strictEqual(listed.length, 1);
  assert.strictEqual(listed[0].profile, 'recruit');
  assert.ok(listed[0].detectedAt.endsWith('Z'));
});

test('portal entries and portal commitments are spotted', () => {
  const year = 2031;
  const p = (name, origin, destination) => ({ name, origin, destination, position: 'WR', stars: 3, rating: 0.86 });
  tracker.record(`portal:${year}`, tracker.diffPortal, year, [p('Ann Lee', 'Duke', null)]);
  const moves = tracker.record(`portal:${year}`, tracker.diffPortal, year, [
    p('Ann Lee', 'Duke', 'Clemson'),
    p('Bo Ray', 'Iowa', null),
    p('Cy Fox', 'Utah', 'BYU'),
  ]);
  assert.deepStrictEqual(moves.map((m) => [m.kind, m.name, m.fromTeam, m.toTeam]), [
    ['portal_commit', 'Ann Lee', 'Duke', 'Clemson'],
    ['portal_entry', 'Bo Ray', 'Iowa', null],
    ['portal_entry', 'Cy Fox', 'Utah', null],
    ['portal_commit', 'Cy Fox', 'Utah', 'BYU'],
  ]);
  assert.deepStrictEqual(tracker.listMoves({ kind: 'portal_entry' }).map((m) => m.name).sort(), ['Bo Ray', 'Cy Fox']);
});

test('a portal profile finds the player\'s high school ranking', async () => {
  const deps = {
    getPortal: async () => [{ name: 'Sam Hill', origin: 'Alabama', destination: null, position: 'CB', stars: 4 }],
    getAllRecruits: async (y) => (y === 2027 ? [
      { id: '9', name: 'Sam Hill', committedTo: 'Auburn', rank: 300, year: 2027 },
      { id: '10', name: 'Sam Hill', committedTo: 'Alabama', rank: 40, year: 2027 },
    ] : []),
    playerNews: async () => [{ title: 'Sam Hill enters portal', link: 'https://example.com' }],
  };
  const profile = await tracker.getProfile({ kind: 'portal', year: 2029, name: 'sam hill', from: 'Alabama' }, deps);
  assert.strictEqual(profile.portal.origin, 'Alabama');
  assert.strictEqual(profile.recruit.id, '10', 'picks the one who signed with the school he left');
  assert.strictEqual(profile.news.length, 1);
  assert.ok(profile.links.some((l) => l.url.includes('on3.com')));
  assert.strictEqual(await tracker.getProfile({ kind: 'portal', year: 2029, name: 'Nobody' }, deps), null);
});

test('moves and profile routes', async () => {
  const saved = process.env.CFBD_API_KEY;
  delete process.env.CFBD_API_KEY;
  const app = await startApp({});
  try {
    const moves = await (await fetch(`${app.url}/api/recruiting/moves?kind=flip`)).json();
    assert.ok(Array.isArray(moves.moves));
    assert.ok(moves.moves.every((m) => m.kind === 'flip'));
    const status = await (await fetch(`${app.url}/api/recruiting/status`)).json();
    assert.ok('live' in status && 'next' in status);
    const res = await fetch(`${app.url}/api/recruiting/profile?name=X`);
    assert.strictEqual(res.status, 503);
    process.env.CFBD_API_KEY = 'test-key';
    assert.strictEqual((await fetch(`${app.url}/api/recruiting/profile`)).status, 400);
    assert.strictEqual((await fetch(`${app.url}/api/recruiting/profile?name=X&year=nope`)).status, 400);
  } finally {
    if (saved === undefined) delete process.env.CFBD_API_KEY; else process.env.CFBD_API_KEY = saved;
    await app.close();
  }
});

test('one team\'s recruiting: class, portal in and out, by school or ESPN name', async () => {
  const deps = {
    getAllRecruits: async () => [
      { name: 'A', committedTo: 'Virginia Tech', stars: 4, rating: 0.9 },
      { name: 'B', committedTo: 'Virginia', stars: 3, rating: 0.85 },
      { name: 'C', committedTo: 'Virginia Tech', stars: 3, rating: 0.86 },
    ],
    getPortal: async () => [
      { name: 'D', origin: 'Duke', destination: 'Virginia Tech' },
      { name: 'E', origin: 'Virginia Tech', destination: null },
      { name: 'F', origin: 'Virginia', destination: 'Texas' },
    ],
    getClassRankings: async () => [{ rank: 30, team: 'Virginia Tech', points: 220.5 }],
  };
  const out = await tracker.getTeamRecruiting('Virginia Tech Hokies', 2031, deps);
  assert.strictEqual(out.team, 'Virginia Tech');
  assert.strictEqual(out.classRank, 30);
  assert.deepStrictEqual(out.commits.map((r) => r.name), ['A', 'C']);
  assert.strictEqual(out.averageStars, 3.5);
  assert.deepStrictEqual(out.portalIn.map((p) => p.name), ['D']);
  assert.deepStrictEqual(out.portalOut.map((p) => p.name), ['E']);
});
