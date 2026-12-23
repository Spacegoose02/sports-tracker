// Coaching carousel: reading coaching headlines, spotting new head coaches
// on ESPN, admin corrections, the API and Scrappy's tool.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-coaching-'));
const coaching = require('../src/coaching');
const cache = require('../src/cache');
const db = require('../src/db');
const sitetools = require('../src/sitetools');
const { startApp } = require('./helpers');

const NOW = new Date('2026-12-10T18:00:00Z');
const CYCLE = 2026;

const TEAMS = [
  { id: '259', name: 'Virginia Tech Hokies', shortName: 'Virginia Tech', location: 'Virginia Tech', nickname: 'Hokies', conference: 'ACC' },
  { id: '57', name: 'Florida Gators', shortName: 'Florida', location: 'Florida', nickname: 'Gators', conference: 'SEC' },
  { id: '52', name: 'Florida State Seminoles', shortName: 'Florida St', location: 'Florida State', nickname: 'Seminoles', conference: 'ACC' },
  { id: '145', name: 'Ole Miss Rebels', shortName: 'Ole Miss', location: 'Ole Miss', nickname: 'Rebels', conference: 'SEC' },
  { id: '99', name: 'LSU Tigers', shortName: 'LSU', location: 'LSU', nickname: 'Tigers', conference: 'SEC' },
  { id: '130', name: 'Michigan Wolverines', shortName: 'Michigan', location: 'Michigan', nickname: 'Wolverines', conference: 'Big Ten' },
  { id: '127', name: 'Michigan State Spartans', shortName: 'Michigan St', location: 'Michigan State', nickname: 'Spartans', conference: 'Big Ten' },
];
const COACHES = { 259: 'Brent Pry', 57: 'Billy Napier', 52: 'Mike Norvell', 145: 'Lane Kiffin', 99: 'Brian Kelly', 130: 'Sherrone Moore', 127: 'Jonathan Smith' };
const roster = (overrides = {}) => TEAMS.map((t) => ({ ...t, coach: overrides[t.id] !== undefined ? overrides[t.id] : COACHES[t.id] }));
const item = (title, date = '2026-12-01T15:00:00Z', source = 'ESPN') => ({ title, link: `https://example.com/${encodeURIComponent(title)}`, source, pubDate: date });

function reset() {
  db.connection.exec('DELETE FROM coaching_changes; DELETE FROM coaching_snapshot;');
}

test('cycles start in August', () => {
  assert.strictEqual(coaching.cycleFor(new Date('2026-08-01T12:00:00Z')), 2026);
  assert.strictEqual(coaching.cycleFor(new Date('2027-01-20T12:00:00Z')), 2026);
  assert.strictEqual(coaching.cycleFor(new Date('2026-07-15T12:00:00Z')), 2025);
});

test('headlines about head coaching changes are recognised, others are not', () => {
  const kind = (t) => (coaching.classifyHeadline(t) || {}).kind || null;
  assert.strictEqual(kind('Virginia Tech fires Brent Pry after 0-3 start'), 'fired');
  assert.strictEqual(kind('Florida parts ways with coach Billy Napier'), 'fired');
  assert.strictEqual(kind('Mike Norvell resigns as Florida State coach'), 'resigned');
  assert.strictEqual(kind('Legendary coach to retire after 30 seasons'), 'retired');
  assert.strictEqual(kind('Report: LSU finalizing deal with Lane Kiffin to become head coach'), 'hire');
  assert.strictEqual(kind('Matt Campbell named Penn State head coach'), 'hire');
  assert.strictEqual(kind('Virginia Tech names Philip Montgomery interim head coach'), 'interim');
  assert.strictEqual(kind('Ranking the top candidates for the Florida coaching search'), 'search');
  assert.strictEqual(kind('Florida State fires offensive coordinator after loss'), null, 'assistant');
  assert.strictEqual(kind('Oregon names Will Stein offensive coordinator'), null);
  assert.strictEqual(kind('Michigan basketball coach Dusty May agrees to extension'), null, 'another sport');
  assert.strictEqual(kind('Texas beats Texas A&M in rivalry game'), null);
});

test('names come out of hire headlines', () => {
  const name = (t) => {
    const c = coaching.classifyHeadline(t);
    return coaching.nameAfterVerb(t, c.verbAt, c.verbLen);
  };
  assert.strictEqual(name('Florida hires Alabama\'s Tommy Rees as head coach'), 'Tommy Rees');
  assert.strictEqual(name('LSU finalizing deal with Lane Kiffin to become head coach'), 'Lane Kiffin');
  assert.strictEqual(name('Auburn agrees to deal with Alex Golesh as next head coach'), 'Alex Golesh');
  assert.strictEqual(name('Virginia Tech hires a new head coach'), null, 'no name, no guess');
});

test('the team a headline is about is the one named before the verb, longest name first', () => {
  const subject = (t) => {
    const c = coaching.classifyHeadline(t);
    const team = coaching.subjectTeam(t, c.verbAt, TEAMS, { after: !!c.passive });
    return team && team.id;
  };
  assert.strictEqual(subject('Florida hires Ole Miss coach Lane Kiffin'), '57');
  assert.strictEqual(subject('Florida State fires Mike Norvell'), '52');
  assert.strictEqual(subject('Michigan State fires Jonathan Smith'), '127');
  assert.strictEqual(subject('Sherrone Moore named Michigan head coach again'), '130');
});

test('the first look at ESPN only takes a snapshot; a new name later is a hire', () => {
  reset();
  assert.deepStrictEqual(coaching.recordCoaches(roster(), { now: NOW }), []);
  // A missing name is an ESPN gap, not a departure.
  assert.deepStrictEqual(coaching.recordCoaches(roster({ 259: '' }), { now: NOW }), []);
  const changed = coaching.recordCoaches(roster({ 259: 'James Franklin' }), { now: NOW });
  assert.strictEqual(changed.length, 1);
  const e = changed[0];
  assert.deepStrictEqual([e.team, e.outgoing, e.incoming, e.status, e.source], ['Virginia Tech Hokies', 'Brent Pry', 'James Franklin', 'filled', 'espn']);
  // Same name again (any case): nothing new.
  assert.deepStrictEqual(coaching.recordCoaches(roster({ 259: 'james franklin' }), { now: NOW }), []);
  // In October a new name is the interim, and the job stays open.
  const [mid] = coaching.recordCoaches(roster({ 259: 'james franklin', 57: 'Billy Gonzales' }), { now: new Date('2026-10-21T12:00:00Z') });
  assert.deepStrictEqual([mid.team, mid.outgoing, mid.interim, mid.incoming, mid.status], ['Florida Gators', 'Billy Napier', 'Billy Gonzales', null, 'open']);
});

test('headlines open a job, name the interim and fill it; a sitting coach leaving opens his old job', () => {
  reset();
  coaching.recordCoaches(roster(), { now: NOW });
  const changed = coaching.applyHeadlines([
    item('Florida fires Billy Napier after loss to Kentucky', '2026-10-20T15:00:00Z'),
    item('Florida names Billy Gonzales interim head coach', '2026-10-20T18:00:00Z'),
    item('Texas fires back at critics', '2026-10-21T15:00:00Z'),
    item('Florida hires Ole Miss\' Lane Kiffin as head coach', '2026-11-30T15:00:00Z'),
    item('Last season story: Michigan State fires Mel Tucker', '2025-09-30T15:00:00Z'),
  ], TEAMS, { now: NOW });
  const fl = coaching.getEntry(CYCLE, '57');
  assert.strictEqual(fl.outgoing, 'Billy Napier', 'outgoing coach from the snapshot');
  assert.strictEqual(fl.departure, 'fired');
  assert.strictEqual(fl.interim, 'Billy Gonzales');
  assert.strictEqual(fl.incoming, 'Lane Kiffin');
  assert.strictEqual(fl.status, 'filled');
  assert.strictEqual(fl.links.length, 3, 'each headline used is kept as a source');
  assert.match(fl.links[0].title, /hires/);

  const om = coaching.getEntry(CYCLE, '145');
  assert.ok(om, 'Ole Miss opening');
  assert.deepStrictEqual([om.outgoing, om.departure, om.departedTo, om.status], ['Lane Kiffin', 'left', 'Florida Gators', 'open']);
  assert.strictEqual(coaching.getEntry(CYCLE, '127'), null, 'last cycle\'s story is skipped');
  assert.ok(!coaching.listEntries({ cycle: CYCLE }).some((e) => /Texas/.test(e.team)));
  assert.strictEqual(changed.length, 2);

  // ESPN listing the interim doesn't count as the hire.
  db.connection.exec("DELETE FROM coaching_changes WHERE team_id = '52'");
  coaching.applyHeadlines([
    item('Florida State fires Mike Norvell', '2026-11-02T15:00:00Z'),
    item('Florida State names Tony Tokarz interim head coach', '2026-11-02T16:00:00Z'),
  ], TEAMS, { now: NOW });
  coaching.recordCoaches(roster({ 52: 'Tony Tokarz' }), { now: NOW });
  assert.strictEqual(coaching.getEntry(CYCLE, '52').status, 'open');
});

test('an admin-saved entry keeps its fields; headlines still add sources', () => {
  reset();
  coaching.recordCoaches(roster(), { now: NOW });
  coaching.applyHeadlines([item('Virginia Tech fires Brent Pry', '2026-09-14T15:00:00Z')], TEAMS, { now: NOW });
  const before = coaching.getEntry(CYCLE, '259');
  coaching.upsertEntry(CYCLE, '259', { incoming: 'James Franklin', status: 'filled', note: 'Six years', locked: true }, { force: true });
  coaching.applyHeadlines([item('Virginia Tech hires Somebody Else as head coach', '2026-12-02T15:00:00Z')], TEAMS, { now: NOW });
  coaching.recordCoaches(roster({ 259: 'Another Name' }), { now: NOW });
  const after = coaching.getEntry(CYCLE, '259');
  assert.strictEqual(after.incoming, 'James Franklin');
  assert.strictEqual(after.note, 'Six years');
  assert.strictEqual(after.links.length, before.links.length + 1);
});

test('the API lists the carousel and admin can correct it', async () => {
  reset();
  coaching.recordCoaches(roster(), { now: new Date() });
  cache.set('coaching:headlines', [{ ...item('Florida fires Billy Napier', new Date().toISOString()), kind: 'fired' }], 60 * 60 * 1000);
  coaching.applyHeadlines([item('Florida fires Billy Napier', new Date().toISOString())], TEAMS);
  const app = await startApp({ ADMIN_PASSWORD: 'a-real-password', SESSION_SECRET: 'x'.repeat(40) });
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(`${app.url}${url}`, {
      method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    return { status: res.status, body: await res.json() };
  };
  try {
    const list = await call('GET', '/api/coaching');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.counts.open, 1);
    assert.strictEqual(list.body.entries[0].team, 'Florida Gators');
    assert.strictEqual(list.body.headlines.length, 1);
    assert.strictEqual((await call('GET', '/api/coaching?status=filled')).body.entries.length, 0);
    assert.strictEqual((await call('GET', '/api/coaching?cycle=1800')).status, 400);

    assert.strictEqual((await call('POST', '/api/admin/coaching', { teamId: '259', status: 'open' })).status, 401);
    await call('POST', '/api/admin/login', { password: 'a-real-password' });
    assert.strictEqual((await call('POST', '/api/admin/coaching', { teamId: '../x' })).status, 400);
    assert.strictEqual((await call('POST', '/api/admin/coaching', { teamId: '259', departure: 'vanished' })).status, 400);
    assert.strictEqual((await call('POST', '/api/admin/coaching', { teamId: '259', departedAt: 'soon' })).status, 400);
    const saved = await call('POST', '/api/admin/coaching', {
      teamId: '259', outgoing: 'Brent Pry', departure: 'fired', departedAt: '2026-09-14', incoming: 'James Franklin', hiredAt: '2026-11-25', conference: 'ACC',
    });
    assert.strictEqual(saved.status, 200);
    assert.deepStrictEqual([saved.body.team, saved.body.status, saved.body.source, saved.body.locked], ['Virginia Tech Hokies', 'filled', 'admin', true]);
    assert.strictEqual(saved.body.hiredAt, '2026-11-25T00:00:00Z');
    assert.strictEqual((await call('DELETE', `/api/admin/coaching/${saved.body.id}`)).status, 200);
    assert.strictEqual((await call('DELETE', `/api/admin/coaching/${saved.body.id}`)).status, 404);
  } finally {
    await app.close();
  }
});

test('Scrappy and the MCP server get the carousel as a tool', async () => {
  assert.ok(sitetools.TOOLS.some((t) => t.name === 'get_coaching_changes'));
  const out = await sitetools.handlers.get_coaching_changes({ status: 'open' });
  assert.ok(out.changes.every((c) => c.status === 'open'));
  assert.ok(out.changes.some((c) => c.team === 'Florida Gators' && c.outgoing === 'Billy Napier'));
  assert.ok(!('links' in out.changes[0]), 'no links in the tool answer');
});

test('polling is hourly from November through January', () => {
  assert.strictEqual(coaching.pollMinutes(new Date('2026-12-10T00:00:00Z'), {}), 60);
  assert.strictEqual(coaching.pollMinutes(new Date('2026-09-10T00:00:00Z'), {}), 360);
  assert.strictEqual(coaching.pollMinutes(new Date('2026-09-10T00:00:00Z'), { COACHING_POLL_MINUTES: '120' }), 120);
});

test('one poll reads every roster and the headlines', async () => {
  reset();
  const calls = [];
  const deps = {
    fbsTeams: async () => TEAMS,
    getTeamRoster: async (id) => { calls.push(id); return { coach: COACHES[id] }; },
    getHeadlines: async () => [],
  };
  assert.deepStrictEqual(await coaching.pollOnce({ now: NOW, deps }), []);
  assert.strictEqual(calls.length, TEAMS.length);
  deps.getTeamRoster = async (id) => (id === '99' ? { coach: 'Lane Kiffin' } : id === '130' ? Promise.reject(new Error('down')) : { coach: COACHES[id] });
  const changed = await coaching.pollOnce({ now: NOW, deps });
  assert.deepStrictEqual(changed.map((e) => [e.team, e.incoming]), [['LSU Tigers', 'Lane Kiffin']]);
});
