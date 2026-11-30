require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const ex = require('../src/explorer');

// Trimmed from ESPN's byathlete / byteam answers (college football, 2026).
const CATS = [
  { name: 'general', labels: ['GP', 'FF'], names: ['gamesPlayed', 'fumblesForced'], displayNames: ['Games Played', 'Forced Fumbles'], descriptions: ['Games Played', 'x'] },
  { name: 'passing', labels: ['CMP', 'ATT', 'YDS', 'TD', 'INT'], names: ['completions', 'passingAttempts', 'passingYards', 'passingTouchdowns', 'interceptions'], displayNames: ['Completions', 'Passing Attempts', 'Passing Yards', 'Passing Touchdowns', 'Interceptions'], descriptions: ['a', 'b', 'The total passing yards.', 'd', 'e'] },
];
const athlete = (id, name, team, values, totals) => ({
  athlete: { id, displayName: name, position: { abbreviation: 'QB' }, teamId: team.id, teamShortName: team.abbreviation, teams: [{ id: team.id, abbreviation: team.abbreviation, displayName: team.name, logos: [{ href: `https://a.espncdn.com/${team.id}.png` }] }] },
  categories: [
    { name: 'general', values: [12, null], totals: ['12', '-'] },
    { name: 'passing', values, totals },
  ],
});
const PLAYERS = {
  requestedSeason: { year: 2026 },
  categories: CATS,
  athletes: [
    athlete('5219834', 'Drew Mestemaker', { id: '197', abbreviation: 'OKST', name: 'Oklahoma State Cowboys' }, [286, 435, 3926, 34, 11], ['286', '435', '3,926', '34', '11']),
    athlete('5121169', 'Darian Mensah', { id: '2390', abbreviation: 'MIA', name: 'Miami Hurricanes' }, [296, 394, 3748, 34, 4], ['296', '394', '3,748', '34', '4']),
    athlete('9', 'No Passes', { id: '259', abbreviation: 'VT', name: 'Virginia Tech Hokies' }, [null, null, null, null, null], ['-', '-', '-', '-', '-']),
  ],
};

test('player rows: columns from ESPN definitions, values in order, empty rows dropped', () => {
  const group = ex.playerGroups({ kind: 'football', key: 'cfb' }).find((g) => g.key === 'passing');
  const out = ex.parsePlayers(PLAYERS, group, new Map([['2390', 'ACC']]));
  assert.deepStrictEqual(out.columns.map((c) => c.label), ['CMP', 'ATT', 'YDS', 'TD', 'INT']);
  assert.strictEqual(out.columns[2].description, 'The total passing yards.');
  assert.strictEqual(out.rows.length, 2);
  const mensah = out.rows[1];
  assert.strictEqual(mensah.name, 'Darian Mensah');
  assert.strictEqual(mensah.team.abbreviation, 'MIA');
  assert.strictEqual(mensah.conference, 'ACC');
  assert.strictEqual(mensah.games, 12);
  assert.deepStrictEqual(mensah.values, [296, 394, 3748, 34, 4]);
  assert.strictEqual(mensah.display[2], '3,748');
});

test('team groups: own categories, then opponents', () => {
  const json = {
    categories: [
      { name: 'general', names: ['gamesPlayed'] },
      { name: 'passing', labels: ['YDS', 'YDS', 'TD'], names: ['passingYards', 'passingYards', 'passingTouchdowns'], displayNames: ['Passing Yards', 'Passing Yards', 'TDs'] },
    ],
    teams: [{
      team: { id: '2', displayName: 'Auburn Tigers', abbreviation: 'AUB', logos: [{ href: 'x' }] },
      categories: [
        { name: 'passing', splitId: '0', values: [2749, 2749, 23], totals: ['2,749', '2,749', '23'] },
        { name: 'passing', splitId: '900', values: [2875, 2875, 16], totals: ['2,875', '2,875', '16'] },
      ],
    }],
  };
  const groups = ex.teamGroups(json);
  assert.deepStrictEqual(groups.map((g) => g.key), ['general', 'passing', 'passing-opp']);
  const own = ex.parseTeams(json, groups[1], new Map([['2', 'SEC']]));
  // The duplicate passingYards column is dropped.
  assert.deepStrictEqual(own.columns.map((c) => c.key), ['passingYards', 'passingTouchdowns']);
  assert.deepStrictEqual(own.rows[0].values, [2749, 23]);
  assert.strictEqual(own.rows[0].conference, 'SEC');
  const opp = ex.parseTeams(json, groups[2], new Map());
  assert.deepStrictEqual(opp.rows[0].values, [2875, 16]);
});

test('player groups per sport', () => {
  assert.ok(ex.playerGroups({ kind: 'football', key: 'nfl' }).some((g) => g.key === 'kicking'));
  assert.ok(!ex.playerGroups({ kind: 'football', key: 'cfb' }).some((g) => g.key === 'kicking'));
  assert.deepStrictEqual(ex.playerGroups({ kind: 'baseball', key: 'mlb' }).map((g) => g.key), ['batting', 'pitching']);
  assert.deepStrictEqual(ex.playerGroups({ kind: 'soccer', key: 'epl' }), []);
});
