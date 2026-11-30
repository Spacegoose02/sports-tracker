// Stat Explorer: every player or every team in a league, with every stat
// in one category as sortable columns.
//
// Data comes from the endpoints behind espn.com's stats tables
// (undocumented, read defensively):
//
//   .../apis/common/v3/sports/{path}/statistics/byathlete
//   .../apis/common/v3/sports/{path}/statistics/byteam
//
// Both return the category definitions (stat names, short labels, long
// names and descriptions) and, per row, each category's values in the same
// order. byteam returns each category twice for most leagues: splitId "0"
// is the team's own numbers and "900" its opponents'.
//
// Conferences (or divisions) come from the league's standings, so tables
// can be filtered to one.

const fetch = require('node-fetch');
const cache = require('./cache');
const espn = require('./espn');
const { resolveSport } = require('./sports');

const ROOT = 'https://site.web.api.espn.com/apis/common/v3/sports';
const HOUR = 60 * 60 * 1000;
const WEEK = 7 * 24 * HOUR;
const MAX_ROWS = 500;

// Player tables per kind of sport. `category` narrows ESPN's list to the
// players who have that kind of stat; `sort` is ESPN's own ordering, used
// to keep the top 500 when a league has more.
const PLAYER_GROUPS = {
  football: [
    { key: 'passing', label: 'Passing', category: 'offense:passing', sort: 'passing.passingYards:desc', cat: 'passing' },
    { key: 'rushing', label: 'Rushing', category: 'offense:rushing', sort: 'rushing.rushingYards:desc', cat: 'rushing' },
    { key: 'receiving', label: 'Receiving', category: 'offense:receiving', sort: 'receiving.receivingYards:desc', cat: 'receiving' },
    { key: 'defense', label: 'Defense', category: 'defense', sort: 'defensive.totalTackles:desc', cat: 'defensive' },
    { key: 'interceptions', label: 'Interceptions', category: 'defense', sort: 'defensive.totalTackles:desc', cat: 'defensiveinterceptions' },
  ],
  basketball: [
    { key: 'offensive', label: 'Offense', sort: 'offensive.avgPoints:desc', cat: 'offensive' },
    { key: 'defensive', label: 'Defense', sort: 'offensive.avgPoints:desc', cat: 'defensive' },
    { key: 'general', label: 'General', sort: 'offensive.avgPoints:desc', cat: 'general' },
  ],
  baseball: [
    { key: 'batting', label: 'Batting', category: 'batting', cat: 'batting' },
    { key: 'pitching', label: 'Pitching', category: 'pitching', cat: 'pitching' },
  ],
  hockey: [
    { key: 'offensive', label: 'Scoring', sort: 'offensive.points:desc', cat: 'offensive' },
    { key: 'defensive', label: 'Defense', sort: 'offensive.points:desc', cat: 'defensive' },
    { key: 'penalties', label: 'Penalties', sort: 'offensive.points:desc', cat: 'penalties' },
  ],
};
// NFL kickers are their own list; ESPN refuses the same for college.
const NFL_EXTRA = [
  { key: 'kicking', label: 'Kicking', category: 'specialTeams:kicking', cat: 'kicking' },
];

function playerGroups(sport) {
  const list = PLAYER_GROUPS[sport.kind] || [];
  return sport.key === 'nfl' ? list.concat(NFL_EXTRA) : list;
}

async function fetchJson(url) {
  const res = await fetch(url, { timeout: 15000 });
  if (!res.ok) throw new Error(`ESPN request failed: ${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// Column definitions for one category from ESPN's `categories` list.
function columnsFor(categories, catName) {
  const def = (categories || []).find((c) => c.name === catName && Array.isArray(c.names) && c.names.length);
  if (!def) return [];
  // Some categories list a stat twice (team passing has passingYards and
  // passingYardsPerGame twice); keep the first.
  const seen = new Set();
  return def.names.map((name, i) => ({
    key: name,
    label: (def.labels && def.labels[i]) || name,
    name: (def.displayNames && def.displayNames[i]) || name,
    description: (def.descriptions && def.descriptions[i]) || '',
    index: i,
  })).filter((c) => (seen.has(c.key) ? false : seen.add(c.key)));
}

function logoOf(t) {
  const logos = (t && (t.logos || t.teamLogos)) || [];
  const l = logos.find((x) => x && x.href);
  return l ? l.href : null;
}

// ---- Conferences --------------------------------------------------------------

async function conferenceMap(sport, season) {
  if (sport.standings === false) return new Map();
  const st = await espn.getStandings({ sport: sport.key, year: sport.key === 'cfb' ? season : undefined }).catch(() => null);
  const map = new Map();
  ((st && st.conferences) || []).forEach((c) => {
    (c.entries || []).forEach((e) => {
      if (e.team && e.team.id) map.set(String(e.team.id), c.abbreviation || c.name);
    });
  });
  return map;
}

// ---- Players ------------------------------------------------------------------

function parsePlayers(json, group, conferences) {
  const columns = columnsFor(json.categories, group.cat);
  if (!columns.length) return { columns: [], rows: [] };
  const gpDef = columnsFor(json.categories, 'general').find((c) => c.key === 'gamesPlayed');
  const rows = (json.athletes || []).map((row) => {
    const a = row.athlete || {};
    const cats = row.categories || [];
    const cat = cats.find((c) => c.name === group.cat);
    if (!cat || !Array.isArray(cat.values)) return null;
    const values = columns.map((c) => num(cat.values[c.index]));
    if (values.every((v) => v === null || v === 0)) return null;
    const general = cats.find((c) => c.name === 'general');
    const team = (a.teams && a.teams[0]) || {};
    const teamId = String(a.teamId || team.id || '');
    return {
      id: a.id ? String(a.id) : null,
      name: a.displayName || [a.firstName, a.lastName].filter(Boolean).join(' '),
      position: (a.position && a.position.abbreviation) || null,
      team: { id: teamId || null, abbreviation: a.teamShortName || team.abbreviation || null, name: team.displayName || a.teamName || null, logo: logoOf(team) || logoOf(a) },
      conference: conferences.get(teamId) || null,
      games: gpDef && general ? num(general.values[gpDef.index]) : null,
      values,
      display: columns.map((c) => (cat.totals && cat.totals[c.index] !== undefined ? String(cat.totals[c.index]) : null)),
    };
  }).filter(Boolean);
  return { columns: columns.map(({ index, ...c }) => c), rows };
}

async function getPlayers(sport, groupKey, season) {
  const groups = playerGroups(sport);
  const group = groups.find((g) => g.key === groupKey) || groups[0];
  if (!group) return { groups: [], columns: [], rows: [] };
  const params = new URLSearchParams({ region: 'us', lang: 'en', contentorigin: 'espn', isqualified: 'false', page: '1', limit: String(MAX_ROWS) });
  if (group.category) params.set('category', group.category);
  if (group.sort) params.set('sort', group.sort);
  if (season) {
    params.set('season', season);
    params.set('seasontype', '2');
  }
  const key = `espn:${sport.key}:explorer:players:${group.key}:${season || 'current'}`;
  return cache.getOrFetch(key, async () => {
    const json = await fetchJson(`${ROOT}/${sport.path}/statistics/byathlete?${params}`);
    const year = (json.requestedSeason && json.requestedSeason.year) || season || null;
    const conferences = await conferenceMap(sport, year);
    return {
      view: 'players',
      group: group.key,
      groups: groups.map(({ key, label }) => ({ key, label })),
      season: year,
      ...parsePlayers(json, group, conferences),
    };
  }, season ? WEEK : HOUR);
}

// ---- Teams --------------------------------------------------------------------

// Team groups are the categories ESPN sent, own first, then opponents'.
function teamGroups(json) {
  const out = [];
  const seen = new Set();
  const sample = (json.teams || [])[0];
  const hasOpp = !!(sample && (sample.categories || []).some((c) => String(c.splitId) === '900'));
  (json.categories || []).forEach((c) => {
    if (!c.name || !Array.isArray(c.names) || !c.names.length || seen.has(c.name)) return;
    seen.add(c.name);
    out.push({ key: c.name, label: titleCase(c.name), cat: c.name, split: '0' });
  });
  if (hasOpp) {
    out.slice().forEach((g) => {
      if (g.key === 'general' || g.key === 'differential') return;
      out.push({ key: `${g.key}-opp`, label: `Opponent ${g.label.toLowerCase()}`, cat: g.cat, split: '900' });
    });
  }
  return out;
}

function titleCase(name) {
  const words = { defensiveinterceptions: 'Interceptions', miscellaneous: 'Situational', offensive: 'Offense', defensive: 'Defense' };
  return words[name] || name.charAt(0).toUpperCase() + name.slice(1);
}

function parseTeams(json, group, conferences) {
  const columns = columnsFor(json.categories, group.cat);
  const rows = (json.teams || []).map((row) => {
    const t = row.team || {};
    const cat = (row.categories || []).find((c) => c.name === group.cat && (group.split === '0' ? (c.splitId === undefined || String(c.splitId) === '0' || c.splitId === '') : String(c.splitId) === group.split));
    if (!cat || !Array.isArray(cat.values)) return null;
    return {
      id: t.id ? String(t.id) : null,
      name: t.displayName || t.name,
      abbreviation: t.abbreviation || null,
      logo: logoOf(t),
      conference: conferences.get(String(t.id)) || null,
      values: columns.map((c) => num(cat.values[c.index])),
      display: columns.map((c) => (cat.totals && cat.totals[c.index] !== undefined ? String(cat.totals[c.index]) : null)),
    };
  }).filter(Boolean);
  return { columns: columns.map(({ index, ...c }) => c), rows };
}

async function getTeams(sport, groupKey, season) {
  const params = new URLSearchParams({ region: 'us', lang: 'en', contentorigin: 'espn', limit: '500', page: '1' });
  if (season) {
    params.set('season', season);
    params.set('seasontype', '2');
  }
  const raw = await cache.getOrFetch(`espn:${sport.key}:explorer:teams:${season || 'current'}`, () => fetchJson(`${ROOT}/${sport.path}/statistics/byteam?${params}`), season ? WEEK : HOUR);
  const groups = teamGroups(raw);
  const group = groups.find((g) => g.key === groupKey) || groups.find((g) => g.key !== 'general') || groups[0];
  if (!group) return { view: 'teams', groups: [], columns: [], rows: [] };
  const year = (raw.requestedSeason && raw.requestedSeason.year) || season || null;
  const conferences = await conferenceMap(sport, year);
  return {
    view: 'teams',
    group: group.key,
    groups: groups.map(({ key, label }) => ({ key, label })),
    season: year,
    ...parseTeams(raw, group, conferences),
  };
}

async function getExplorer({ sport: sportKey, view, group, season } = {}) {
  const sport = resolveSport(sportKey);
  if (!sport || !sport.explorer) throw Object.assign(new Error('No stat explorer for this sport'), { status: 404 });
  return view === 'teams' ? getTeams(sport, group, season) : getPlayers(sport, group, season);
}

module.exports = {
  getExplorer,
  // Exported for tests.
  columnsFor,
  parsePlayers,
  parseTeams,
  teamGroups,
  playerGroups,
};
