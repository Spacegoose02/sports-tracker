const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-season-dates-'));
const espn = require('../src/espn');
const family = require('../src/family');

test('college football standings ask for last fall\'s season in January and February', () => {
  assert.strictEqual(espn.cfbSeason(new Date(2027, 0, 19)), 2026); // CFP title game
  assert.strictEqual(espn.cfbSeason(new Date(2027, 1, 28)), 2026);
  assert.strictEqual(espn.cfbSeason(new Date(2027, 2, 1)), 2027);
  assert.strictEqual(espn.cfbSeason(new Date(2026, 11, 23)), 2026);
});

test('family leagues read tomorrow\'s games across a month or year end', () => {
  assert.strictEqual(family.throughTomorrow(new Date('2026-11-30T15:00:00Z')), 20261201);
  assert.strictEqual(family.throughTomorrow(new Date('2026-12-31T15:00:00Z')), 20270101);
  assert.strictEqual(family.throughTomorrow(new Date('2026-12-22T15:00:00Z')), 20261223);
});
