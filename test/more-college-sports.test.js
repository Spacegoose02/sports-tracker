// Women's college basketball, college softball, women's college volleyball
// and men's/women's college hockey.
const test = require('node:test');
const assert = require('node:assert');
const { getSport, publicSportList } = require('../src/sports');
const drama = require('../src/drama');
const KidsCore = require('../public/js/kids-core.js');
const GamedayCore = require('../public/js/gameday-core.js');

test('the new college sports are configured for what ESPN publishes', () => {
  const wcbb = getSport('wcbb');
  assert.strictEqual(wcbb.kind, 'basketball');
  assert.strictEqual(wcbb.periodPrefix, 'Q'); // four quarters, not halves
  assert.strictEqual(wcbb.rankings, true);
  assert.strictEqual(wcbb.leaders, true);
  assert.deepStrictEqual(wcbb.groups.map((g) => g.value), [50]);

  const csoft = getSport('csoft');
  assert.strictEqual(csoft.kind, 'baseball');
  assert.strictEqual(csoft.innings, 7);
  assert.strictEqual(getSport('cbase').innings, 9);
  assert.strictEqual(getSport('mlb').innings, 9);

  const wvb = getSport('wvb');
  assert.strictEqual(wvb.kind, 'volleyball');
  assert.strictEqual(wvb.periodPrefix, 'Set ');

  for (const key of ['mchky', 'wchky']) {
    const s = getSport(key);
    assert.strictEqual(s.kind, 'hockey');
    assert.strictEqual(s.periodPrefix, 'P');
    assert.strictEqual(s.standings, true);
  }
  for (const key of ['csoft', 'wvb', 'mchky', 'wchky']) {
    assert.strictEqual(getSport(key).rankings, false, key);
    assert.strictEqual(getSport(key).leaders, false, key);
    assert.strictEqual(getSport(key).group, 'college', key);
  }
  const labels = publicSportList().map((s) => s.shortLabel);
  assert.strictEqual(new Set(labels).size, labels.length, 'short labels are unique');
});

test('drama knows quarters, seven innings, sets and periods', () => {
  const live = (sport, period, h, a) => drama.liveFacts({
    status: { state: 'in', period }, home: { score: String(h) }, away: { score: String(a) },
  }, sport);
  assert.strictEqual(live('wcbb', 4, 60, 58).final, true);
  assert.strictEqual(live('wcbb', 2, 30, 28).final, false);
  const soft = live('csoft', 5, 3, 2);
  assert.strictEqual(soft.regulation, 7);
  assert.strictEqual(soft.final, true); // softball is late from the 5th
  assert.strictEqual(live('csoft', 8, 3, 3).overtime, true);
  assert.strictEqual(live('cbase', 5, 3, 2).final, false);
  const vb = live('wvb', 5, 2, 2);
  assert.strictEqual(vb.final, true);
  assert.ok(vb.close);
  assert.strictEqual(live('mchky', 3, 2, 1).final, true);
  assert.strictEqual(live('wchky', 4, 2, 2).overtime, true);
});

test('kid mode and game day treat the new leagues as their sport', () => {
  assert.strictEqual(KidsCore.family('wcbb'), 'basketball');
  assert.strictEqual(KidsCore.family('csoft'), 'baseball');
  assert.strictEqual(KidsCore.family('mchky'), 'hockey');
  assert.strictEqual(KidsCore.celebrationLabel('wchky', 1), 'GOAL!');
  assert.strictEqual(GamedayCore.family('wcbb'), 'basketball');
  assert.strictEqual(GamedayCore.family('csoft'), 'baseball');
  assert.strictEqual(GamedayCore.family('wchky'), 'hockey');
});
