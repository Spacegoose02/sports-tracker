// More of the site's own data for AI tools: the ratings model and its
// projections, the playoff hub and bowls, the conference race, award
// races, recruiting and the transfer portal, and SP+/EPA. Scrappy
// (src/scrappy.js) gets these on top of his scoreboard, team and player
// tools, and the MCP server (src/mcp.js) serves the same list to outside
// AI assistants.
//
// Every result goes through slim(), which drops logos, colours and links
// and shortens long lists, so a tool answer stays small enough for a
// prompt.

const ds = require('./datasource');
const ratings = require('./ratings');
const brackets = require('./brackets');
const race = require('./race');
const awards = require('./awards');
const teamstats = require('./teamstats');
const advanced = require('./advanced');
const recruiting = require('./recruiting');
const recruitingTracker = require('./recruiting-tracker');
const coaching = require('./coaching');
const { SPORTS } = require('./sports');
const { isSafeId } = require('./security');

const RATED = Object.keys(SPORTS).filter((k) => SPORTS[k].ratings);
const NO_CFBD = 'Recruiting, portal and advanced stats need a CollegeFootballData.com API key (CFBD_API_KEY), which this site does not have.';

// Keys that only matter to a page: pictures, colours and links.
const DROP_KEY = /^(logo|logos|logoDark|color|alternateColor|href|links?|url|image|images|headshot|flag|uid|guid|\$ref)$/i;

function slim(value, { maxArray = 40, depth = 0 } = {}) {
  if (value === null || value === undefined) return undefined;
  if (depth > 8) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, maxArray).map((v) => slim(v, { maxArray, depth: depth + 1 })).filter((v) => v !== undefined);
  }
  if (value instanceof Map) return slim(Object.fromEntries(value), { maxArray, depth });
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (DROP_KEY.test(k)) continue;
      const s = slim(v, { maxArray, depth: depth + 1 });
      if (s !== undefined) out[k] = s;
    }
    return out;
  }
  return value;
}

function contains(haystack, needle) {
  return String(haystack || '').toLowerCase().includes(String(needle || '').toLowerCase());
}

function cleanText(value, max = 80) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '';
}

function optionalYear(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 2000 && n <= new Date().getFullYear() + 2 ? n : undefined;
}

function teamMatches(t, team) {
  if (!t || !team) return false;
  return String(t.id) === String(team) || contains(t.name, team) || contains(t.shortName, team)
    || String(t.abbreviation || '').toLowerCase() === String(team).toLowerCase();
}

const TOOLS = [
  {
    name: 'get_ratings',
    description: `Stat Scraps' own power ratings and projections (${RATED.join(', ')}): each team's rating, offense and defense, strength of schedule, and odds from 10,000 season simulations (projected wins, chance to win the conference or division, make the playoff). Also the model's predicted score and win chance for upcoming games. Use for "who's the best team", "who wins X vs Y", "what are Z's playoff odds". Set team to one team's name or id for its row and its next games.`,
    input_schema: {
      type: 'object',
      properties: {
        sport: { type: 'string', enum: RATED, description: 'Default cfb.' },
        team: { type: 'string', description: 'Only this team (name, abbreviation or id).' },
      },
    },
  },
  {
    name: 'get_postseason',
    description: 'The playoff picture: for college football the College Football Playoff bracket (seeds, matchups, results, projected field before it is set) and bowl games; for college basketball the NCAA tournament bracket.',
    input_schema: {
      type: 'object',
      properties: {
        sport: { type: 'string', enum: brackets.SPORTS, description: 'Default cfb.' },
        season: { type: 'integer', description: 'Season year (the fall it started for football). Default current.' },
      },
    },
  },
  {
    name: 'get_bowl_games',
    description: 'Every college football bowl and CFP game this postseason: name, date, teams, score or status, venue and TV. Optionally only one team\'s.',
    input_schema: {
      type: 'object',
      properties: {
        team: { type: 'string', description: 'Only games with a team whose name contains this text.' },
        season: { type: 'integer' },
      },
    },
  },
  {
    name: 'get_conference_race',
    description: 'College football conference title races: each conference\'s standings with games left, magic numbers and who is still alive for the title game.',
    input_schema: {
      type: 'object',
      properties: {
        conference: { type: 'string', description: 'Only conferences whose name contains this text, e.g. "SEC", "Big Ten".' },
        division: { type: 'string', enum: ['fbs', 'fcs'], description: 'Default fbs.' },
      },
    },
  },
  {
    name: 'get_award_races',
    description: 'Award watch lists built from season stats: the Heisman and position awards for college football, MVP-style races for other leagues.',
    input_schema: {
      type: 'object',
      properties: { sport: { type: 'string', enum: Object.keys(awards.AWARDS), description: 'Default cfb.' } },
    },
  },
  {
    name: 'get_recruiting',
    description: "One college football team's recruiting: its signing class (rank, commits with stars and positions), transfer portal arrivals and departures, and recent commitments, flips and decommitments.",
    input_schema: {
      type: 'object',
      properties: {
        team: { type: 'string', description: 'School name, e.g. "Virginia Tech".' },
        year: { type: 'integer', description: 'Recruiting class year. Default the class being recruited now.' },
      },
      required: ['team'],
    },
  },
  {
    name: 'get_recruiting_moves',
    description: 'The latest college football recruiting and transfer portal moves across every school: commitments, flips, decommitments, portal entries and portal commitments, newest first.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: recruitingTracker.KINDS },
        team: { type: 'string', description: 'Only moves to or from a school whose name contains this text.' },
      },
    },
  },
  {
    name: 'get_coaching_changes',
    description: "The college football coaching carousel: every FBS head coach firing, resignation, retirement, interim and hire this cycle (the season just played and the winter after it), each with the outgoing and incoming coach, whether the job is still open, and the headlines it came from. Also the latest coaching headlines. Use for \"who did X hire\", \"is X's job open\", \"which jobs are still open\". Check this before searching the web for coaching news.",
    input_schema: {
      type: 'object',
      properties: {
        team: { type: 'string', description: 'Only schools whose name contains this text.' },
        status: { type: 'string', enum: ['open', 'filled'], description: 'open: still searching; filled: hired.' },
        conference: { type: 'string', description: 'Conference abbreviation, e.g. "SEC", "Big Ten".' },
        cycle: { type: 'integer', description: 'Cycle year (the season the changes follow). Default the current one.' },
      },
    },
  },
  {
    name: 'get_advanced_stats',
    description: "A college football team's advanced stats: SP+ rating and ranks, and EPA, success rate and explosiveness on offense and defense, ranked among FBS.",
    input_schema: {
      type: 'object',
      properties: {
        team_id: { type: 'string', description: 'ESPN team id from find_team.' },
        season: { type: 'integer' },
      },
      required: ['team_id'],
    },
  },
];

const handlers = {
  async get_ratings({ sport, team }) {
    const key = RATED.includes(sport) ? sport : 'cfb';
    const data = await ratings.getRatings({ sport: key });
    if (!data || data.available === false) return { sport: key, available: false, reason: data && data.reason };
    const want = cleanText(team);
    const strip = (g) => { const { edge, lean, ...rest } = g; return rest; };
    const teams = want ? data.teams.filter((t) => teamMatches(t, want)).slice(0, 3) : data.teams.slice(0, 25);
    const ids = new Set(teams.map((t) => String(t.id)));
    const upcoming = (want ? data.upcoming.filter((g) => ids.has(String(g.home.id)) || ids.has(String(g.away.id))) : data.upcoming)
      .slice(0, want ? 5 : 15).map(strip);
    return slim({
      sport: key,
      season: data.season,
      gamesRated: data.gamesRated,
      simulations: data.sims,
      titleLabel: data.titleLabel,
      note: want ? undefined : `Top 25 of ${data.teams.length} rated teams. Ask with team for any other.`,
      teams: teams.map((t) => ({ ...t, lastGame: undefined, nextGame: undefined })),
      upcoming,
    });
  },

  async get_postseason({ sport, season }) {
    const key = brackets.SPORTS.includes(sport) ? sport : 'cfb';
    return slim(await brackets.getPostseason({ sport: key, season: optionalYear(season) }), { maxArray: 80 });
  },

  async get_bowl_games({ team, season }) {
    let games = await teamstats.getBowlSchedule({ season: optionalYear(season) });
    const want = cleanText(team);
    if (want) games = games.filter((g) => teamMatches(g.home, want) || teamMatches(g.away, want));
    return slim({
      games: games.map((g) => ({
        id: g.id,
        name: g.name,
        date: g.date,
        status: g.status && (g.status.detail || g.status.shortDetail),
        away: g.away && { id: g.away.id, name: g.away.name, rank: g.away.curatedRank || undefined, score: g.away.score },
        home: g.home && { id: g.home.id, name: g.home.name, rank: g.home.curatedRank || undefined, score: g.home.score },
        venue: g.venue,
        tv: g.broadcast,
      })),
    }, { maxArray: 60 });
  },

  async get_conference_race({ conference, division }) {
    const data = await race.getRaces({ group: division === 'fcs' ? 81 : 80 });
    const want = cleanText(conference);
    const races = want ? (data.races || []).filter((r) => contains(r.name, want) || contains(r.abbreviation, want) || contains(r.shortName, want)) : data.races;
    return slim({ ...data, races });
  },

  async get_award_races({ sport }) {
    const key = awards.AWARDS[sport] ? sport : 'cfb';
    return slim((await awards.getAwards({ sport: key })) || { sport: key, awards: [] }, { maxArray: 10 });
  },

  async get_recruiting({ team, year }) {
    if (!recruiting.hasCfbd()) return { error: NO_CFBD };
    const name = cleanText(team);
    if (!name) return { error: 'Say which team' };
    const data = await recruitingTracker.getTeamRecruiting(name, optionalYear(year) || recruiting.defaultYear());
    return slim(data, { maxArray: 30 });
  },

  async get_recruiting_moves({ kind, team }) {
    const want = cleanText(team);
    let moves = recruitingTracker.listMoves({ kind: recruitingTracker.KINDS.includes(kind) ? kind : undefined, limit: want ? 500 : 30 });
    if (want) moves = moves.filter((m) => contains(m.toTeam, want) || contains(m.fromTeam, want)).slice(0, 30);
    return slim({ cfbd: recruiting.hasCfbd(), moves });
  },

  async get_coaching_changes({ team, status, conference, cycle }) {
    const data = await coaching.getCarousel({
      cycle: optionalYear(cycle), status: coaching.STATUSES.includes(status) ? status : undefined, team: cleanText(team), conference: cleanText(conference, 40),
    });
    return slim({
      cycle: data.cycle,
      counts: data.counts,
      note: data.tracking ? undefined : 'The tracker has not finished its first look at FBS coaches yet, so this may be incomplete.',
      changes: data.entries.map((e) => ({
        team: e.team, conference: e.conference, status: e.status, outgoing: e.outgoing, departure: e.departure, departedTo: e.departedTo,
        departedAt: e.departedAt, interim: e.interim, incoming: e.incoming, hiredAt: e.hiredAt, note: e.note,
        sources: e.links.slice(0, 2).map((l) => `${l.source || 'News'}: ${l.title}`),
      })),
      headlines: data.headlines.slice(0, 12).map((h) => ({ title: h.title, source: h.source, date: h.pubDate, kind: h.kind })),
    }, { maxArray: 60 });
  },

  async get_advanced_stats({ team_id, season }) {
    const id = String(team_id || '');
    if (!isSafeId(id)) throw new Error('invalid team_id');
    const info = await ds.getTeamInfo(id, 'cfb');
    const teamName = info && (info.location || info.shortName || info.name);
    if (!teamName) return { error: 'No college football team with that id' };
    const data = await advanced.teamAdvanced({ teamName, year: optionalYear(season) });
    if (data && data.available === false && data.reason === 'no-key') return { error: NO_CFBD };
    return slim({ team: info.name || teamName, ...data });
  },
};

module.exports = { TOOLS, handlers, slim };
