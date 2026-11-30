// Conference hubs (/conference.html): one page per conference with its
// standings, this week's games involving its teams, the title race
// (college football) and conference news.
//
// Everything is built from feeds the app already loads: the league's
// standings name the conferences and their teams, and the scoreboard is
// filtered down to games with a member team. That keeps it working for
// every sport with standings, without a table of ESPN conference ids.

const realDs = require('./datasource');
const race = require('./race');

const DAY = 24 * 60 * 60 * 1000;
// Day sports: yesterday's results through the next few days.
const DAYS_BACK = 1;
const DAYS_AHEAD = 3;

// The URL key for a conference: its abbreviation ("SEC"), else its name.
function slugOf(conf) {
  return String((conf && (conf.abbreviation || conf.name)) || '').trim();
}

// Accepts the abbreviation or full name, any case (the same matching the
// news filter uses, so /api/news?conference= takes the same key).
function matches(conf, want) {
  const w = String(want || '').trim().toLowerCase();
  if (!w) return false;
  return [conf.abbreviation, conf.name].some((n) => n && String(n).toLowerCase() === w);
}

// "Southeastern Conference" -> "Southeastern"; keeps "Big Ten" as is.
function shortName(conf) {
  return String((conf && conf.name) || '').replace(/\s+Conference$/i, '') || slugOf(conf);
}

// What fans call it: the abbreviation ESPN uses ("SEC", "Big Ten", "ACC")
// when it has one, else the short name.
function displayName(conf) {
  const abbr = String((conf && conf.abbreviation) || '').trim();
  return abbr && abbr.length <= 14 ? abbr : shortName(conf);
}

function isIndependent(conf) {
  return /independent/i.test(String((conf && conf.name) || ''));
}

// YYYYMMDD in US Eastern time, the calendar ESPN's scoreboard uses.
function etDate(ms) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  return parts.replace(/-/g, '');
}

function seasonYear(sportCfg, now) {
  // College football standings need an explicit season: the fall it started.
  const d = new Date(now);
  return sportCfg.key === 'cfb' && d.getUTCMonth() < 7 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
}

async function loadStandings(sportCfg, { group, year }, ds) {
  const opts = { sport: sportCfg.key };
  if (group) opts.group = group;
  if (sportCfg.key === 'cfb') opts.year = year;
  const data = await ds.getStandings(opts);
  return (data.conferences || []).filter((c) => c.entries && c.entries.length);
}

// Every conference of a sport (one division), for the hub's directory.
async function listConferences(sportCfg, { group, now = Date.now() } = {}, ds = realDs) {
  const confs = await loadStandings(sportCfg, { group, year: seasonYear(sportCfg, now) }, ds);
  return confs.map((c) => ({
    slug: slugOf(c),
    name: c.name,
    shortName: shortName(c),
    displayName: displayName(c),
    abbreviation: c.abbreviation || null,
    independent: isIndependent(c),
    teams: c.entries.length,
    logos: c.entries.slice(0, 6).map((e) => e.team && e.team.logo).filter(Boolean),
    leader: c.entries[0] && c.entries[0].team ? { id: c.entries[0].team.id, name: c.entries[0].team.shortName || c.entries[0].team.name } : null,
  }));
}

// Games where at least one team is a member; `conference` is true when
// both are (a league game rather than a non-conference one).
function memberGames(games, ids) {
  return (games || [])
    .filter((g) => g && g.home && g.away && (ids.has(String(g.home.id)) || ids.has(String(g.away.id))))
    .map((g) => ({ ...g, conferenceGame: ids.has(String(g.home.id)) && ids.has(String(g.away.id)) }));
}

async function loadGames(sportCfg, { group, now }, ds) {
  if (sportCfg.schedule === 'week') {
    const sb = await ds.getScoreboard({ sport: sportCfg.key, groups: group || undefined });
    return { games: sb.games || [], week: sb.week || null, seasonType: sb.seasonType || null, season: sb.season || null };
  }
  const days = [];
  for (let i = -DAYS_BACK; i <= DAYS_AHEAD; i++) days.push(etDate(now + i * DAY));
  const boards = await Promise.all(days.map((d) => ds.getScoreboard({ sport: sportCfg.key, dates: d, groups: group || undefined }).catch(() => ({ games: [] }))));
  const seen = new Set();
  const games = boards.flatMap((b) => b.games || []).filter((g) => (seen.has(g.id) ? false : seen.add(g.id)));
  return { games, week: null, seasonType: null, season: null, from: days[0], to: days[days.length - 1] };
}

// The whole hub for one conference, or null when the sport has no
// conference by that name.
async function getConference(sportCfg, { conf: want, group, now = Date.now() } = {}, deps = {}) {
  const ds = deps.ds || realDs;
  const getRaces = deps.getRaces || race.getRaces;
  const year = seasonYear(sportCfg, now);
  const confs = await loadStandings(sportCfg, { group, year }, ds);
  const conf = confs.find((c) => matches(c, want));
  if (!conf) return null;
  const ids = new Set(conf.entries.map((e) => e.team && String(e.team.id)).filter(Boolean));

  const [sched, races] = await Promise.all([
    loadGames(sportCfg, { group, now }, ds).catch(() => ({ games: [] })),
    sportCfg.key === 'cfb' && !isIndependent(conf)
      ? getRaces({ year, group: group || 80 }).catch(() => null)
      : null,
  ]);
  const games = memberGames(sched.games, ids)
    .sort((a, b) => Date.parse(a.date || 0) - Date.parse(b.date || 0));
  // A conference split into divisions shows up as several standings
  // groups; its race is whichever race shares the conference's teams.
  const raceFor = races && (races.races || []).find((r) => (r.teams || []).some((t) => ids.has(String(t.team && t.team.id))));

  return {
    sport: sportCfg.key,
    slug: slugOf(conf),
    name: conf.name,
    shortName: shortName(conf),
    displayName: displayName(conf),
    abbreviation: conf.abbreviation || null,
    independent: isIndependent(conf),
    standings: conf.entries,
    games,
    week: sched.week || null,
    seasonType: sched.seasonType || null,
    window: sched.from ? { from: sched.from, to: sched.to } : null,
    race: raceFor || null,
    // Other conferences in the same division, for the hub's switcher.
    others: confs.filter((c) => c !== conf).map((c) => ({ slug: slugOf(c), shortName: shortName(c), displayName: displayName(c) })),
  };
}

module.exports = { listConferences, getConference, memberGames, matches, slugOf, shortName, displayName, etDate };
