// The deeper tabs of a team's page:
//
//   depth chart  ESPN's depth chart (pro leagues; ESPN has none for college)
//                with each player's injury status.
//   trends       week-by-week poll rank (leagues with polls), and how the
//                team did against the spread and the total, game by game,
//                from each game's closing line.
//   history      the last ten seasons: record, conference record, points,
//                head coach, bowls / playoff games.
//
// Everything is read through the cache: finished seasons for a week,
// the current one for an hour.

const cache = require('./cache');
const espn = require('./espn');
const { gradeGame } = require('./lines');
const recruiting = require('./recruiting');

const HOUR = 60 * 60 * 1000;
const WEEK = 7 * 24 * HOUR;
const HISTORY_SEASONS = 10;

// Runs fn over items, at most `limit` at a time, keeping order.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function sideOf(game, teamId) {
  if (game.home && String(game.home.id) === String(teamId)) return { us: game.home, them: game.away, where: 'home' };
  if (game.away && String(game.away.id) === String(teamId)) return { us: game.away, them: game.home, where: 'away' };
  return null;
}

// ---- Depth chart -----------------------------------------------------------

function injuryLabel(injuries) {
  const i = Array.isArray(injuries) && injuries[0];
  if (!i) return null;
  return i.status || (i.type && i.type.description) || i.shortComment || null;
}

// Offense first, then defense, then special teams.
function unitOrder(name) {
  if (/special/i.test(name)) return 2;
  if (/\b(d|def|defense)\b|4-3|3-4|nickel|dime/i.test(name)) return 1;
  return 0;
}

function parseDepthChart(json) {
  const charts = ((json && json.depthchart) || []).map((chart) => ({
    name: chart.name || 'Depth chart',
    positions: Object.entries(chart.positions || {}).map(([key, p]) => ({
      key,
      abbreviation: String((p.position && p.position.abbreviation) || key).trim().toUpperCase(),
      name: String((p.position && (p.position.displayName || p.position.name)) || key).trim(),
      athletes: (p.athletes || []).map((a) => ({
        id: a.id ? String(a.id) : null,
        name: a.displayName || a.shortName || null,
        injury: injuryLabel(a.injuries),
      })).filter((a) => a.name),
    })).filter((p) => p.athletes.length),
  })).filter((c) => c.positions.length);
  return charts.map((c, i) => ({ c, i })).sort((a, b) => unitOrder(a.c.name) - unitOrder(b.c.name) || a.i - b.i).map((x) => x.c);
}

async function getDepthChart(teamId, sport) {
  return cache.getOrFetch(`espn:${sport}:depth:${teamId}`, async () => {
    const json = await espn.fetchJson(`${espn.baseFor(sport)}/teams/${encodeURIComponent(teamId)}/depthcharts`);
    const charts = parseDepthChart(json);
    return { available: charts.length > 0, charts };
  }, HOUR);
}

// ---- Trends: poll rank and results against the line -------------------------

// The team's rank in each poll of one week's rankings, by poll short name.
function ranksIn(rankings, teamId) {
  const out = {};
  ((rankings && rankings.polls) || []).forEach((poll) => {
    const row = (poll.ranks || []).find((r) => r.team && String(r.team.id) === String(teamId));
    const label = poll.shortName || poll.name;
    if (label) out[label] = row ? row.rank : null;
  });
  return out;
}

// Polls worth charting, in order: the CFP rankings, AP and the coaches.
const POLL_ORDER = [/cfp|playoff/i, /^ap|associated/i, /coach|usa today|afca/i];
function chartPolls(weeks) {
  const names = new Set();
  weeks.forEach((w) => Object.keys(w.ranks).forEach((n) => names.add(n)));
  return POLL_ORDER.map((re) => [...names].find((n) => re.test(n) && !/fcs|division ii|d-?ii/i.test(n))).filter(Boolean);
}

async function rankHistory(teamId, sport, season) {
  const latest = await espn.getRankings({ sport, year: season }).catch(() => null);
  const last = latest && (latest.latestWeek || latest.week);
  if (!last) return { polls: [], weeks: [] };
  const weekNums = Array.from({ length: Math.min(Number(last), 25) }, (_, i) => i + 1);
  const weeks = await mapLimit(weekNums, 4, async (week) => {
    const r = await espn.getRankings({ sport, year: season, week }).catch(() => null);
    return { week, ranks: ranksIn(r, teamId) };
  });
  const polls = chartPolls(weeks);
  return {
    polls,
    weeks: weeks.map((w) => ({ week: w.week, ranks: Object.fromEntries(polls.map((p) => [p, w.ranks[p] === undefined ? null : w.ranks[p]])) })),
  };
}

// One finished game against its closing line, from this team's side.
function gradeForTeam(game, odds, teamId) {
  const s = sideOf(game, teamId);
  if (!s || !odds) return null;
  const graded = gradeGame({ ...game, odds });
  if (!graded) return null;
  const spread = odds.homeSpread === null || odds.homeSpread === undefined ? null : (s.where === 'home' ? odds.homeSpread : -odds.homeSpread);
  let ats = null;
  if (graded.ats) ats = graded.ats.push ? 'push' : graded.ats.winner === s.where ? 'cover' : 'miss';
  return {
    spread, // this team's line: -7 = favored by 7
    ats,
    overUnder: odds.overUnder,
    total: graded.total ? graded.total.result : null,
    points: graded.total ? graded.total.points : null,
  };
}

function tally(rows, key, a, b) {
  const t = { [a]: 0, [b]: 0, push: 0 };
  rows.forEach((r) => { if (r[key] && t[r[key]] !== undefined) t[r[key]] += 1; });
  return t;
}

// CollegeFootballData.com keeps closing lines for past seasons, which ESPN
// drops after the season. Keyed by ESPN game id (CFBD uses the same ids).
// Spreads are from the home side, like ours.
const LINE_PROVIDERS = ['consensus', 'DraftKings', 'ESPN Bet', 'Bovada', 'William Hill (New Jersey)'];
async function cfbdLines(teamName, year) {
  if (!teamName || !recruiting.hasCfbd()) return new Map();
  const rows = await cache.getOrFetch(`cfbd:lines:${year}:${teamName}`, () => recruiting.cfbd(`/lines?year=${year}&team=${encodeURIComponent(teamName)}`), WEEK).catch(() => []);
  const out = new Map();
  (Array.isArray(rows) ? rows : []).forEach((g) => {
    const lines = (g.lines || []).filter((l) => l && (l.spread !== null && l.spread !== undefined));
    lines.sort((a, b) => {
      const ia = LINE_PROVIDERS.indexOf(a.provider);
      const ib = LINE_PROVIDERS.indexOf(b.provider);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    const l = lines[0];
    if (!l) return;
    const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const homeSpread = num(l.spread);
    out.set(String(g.id), {
      provider: l.provider || null,
      homeSpread,
      spread: homeSpread,
      favorite: homeSpread === null || homeSpread === 0 ? null : homeSpread < 0 ? 'home' : 'away',
      overUnder: num(l.overUnder),
    });
  });
  return out;
}

async function lineResults(teamId, sport, games, { teamName, year } = {}) {
  const done = games.filter((g) => g.status && g.status.completed && sideOf(g, teamId));
  const fromCfbd = sport === 'cfb' ? await cfbdLines(teamName, year) : new Map();
  const rows = await mapLimit(done, 4, async (g) => {
    let odds = g.odds || (await espn.getGameSummary(g.id, sport).then((s) => s.odds).catch(() => null));
    if ((!odds || (odds.homeSpread === null && odds.overUnder === null)) && fromCfbd.has(String(g.id))) odds = fromCfbd.get(String(g.id));
    const grade = gradeForTeam(g, odds, teamId);
    const s = sideOf(g, teamId);
    return {
      id: g.id,
      date: g.date,
      week: g.week || null,
      opponent: s.them ? { id: s.them.id, name: s.them.shortName || s.them.name, abbreviation: s.them.abbreviation, logo: s.them.logo } : null,
      where: g.neutralSite ? 'neutral' : s.where,
      score: `${s.us.score}-${s.them.score}`,
      result: s.us.winner ? 'W' : s.them.winner ? 'L' : 'T',
      ...(grade || { spread: null, ats: null, overUnder: null, total: null, points: null }),
    };
  });
  return {
    games: rows,
    ats: tally(rows, 'ats', 'cover', 'miss'),
    totals: tally(rows, 'total', 'over', 'under'),
    favorite: tally(rows.filter((r) => r.spread !== null && r.spread < 0), 'ats', 'cover', 'miss'),
    underdog: tally(rows.filter((r) => r.spread !== null && r.spread > 0), 'ats', 'cover', 'miss'),
  };
}

async function getTrends(teamId, sport, sportCfg, season) {
  const schedule = await espn.getTeamSchedule(teamId, season, sport);
  const year = season || schedule.season;
  const current = !season || Number(season) >= new Date().getFullYear() - (new Date().getMonth() < 2 ? 1 : 0);
  return cache.getOrFetch(`teamhub:trends:${sport}:${teamId}:${year}`, async () => {
    const info = sport === 'cfb' ? await espn.getTeamInfo(teamId, sport).catch(() => null) : null;
    const [ranks, lines] = await Promise.all([
      sportCfg.rankings ? rankHistory(teamId, sport, year) : Promise.resolve({ polls: [], weeks: [] }),
      lineResults(teamId, sport, schedule.games || [], { teamName: info && info.location, year }),
    ]);
    return { season: year, ranks, lines };
  }, current ? HOUR : WEEK);
}

// ---- History -----------------------------------------------------------------

async function headCoach(teamId, sport, season) {
  return cache.getOrFetch(`espn:${sport}:coach:${teamId}:${season}`, async () => {
    const list = await espn.fetchJson(`${espn.coreBaseFor(sport)}/seasons/${season}/teams/${encodeURIComponent(teamId)}/coaches`);
    const ref = list && list.items && list.items[0] && list.items[0].$ref;
    if (!ref) return null;
    const c = await espn.fetchJson(String(ref).replace(/^http:/, 'https:'));
    const name = [c.firstName, c.lastName].filter(Boolean).join(' ');
    return name || null;
  }, WEEK).catch(() => null);
}

function seasonSummary(teamId, sched) {
  const games = (sched && sched.games) || [];
  const done = games.filter((g) => g.status && g.status.completed).map((g) => ({ g, s: sideOf(g, teamId) })).filter((x) => x.s && x.s.us && x.s.them);
  const count = (list, fn) => list.filter(fn).length;
  const wins = count(done, (x) => x.s.us.winner);
  const losses = count(done, (x) => x.s.them.winner);
  const conf = done.filter((x) => x.g.conferenceCompetition);
  const post = done.filter((x) => x.g.headline || x.g.seasonType === 3).filter((x) => x.g.headline);
  const pf = done.reduce((a, x) => a + (Number(x.s.us.score) || 0), 0);
  const pa = done.reduce((a, x) => a + (Number(x.s.them.score) || 0), 0);
  // The team's poll rank going into its last game, the closest thing to a
  // final ranking a team schedule carries.
  const last = done[done.length - 1];
  return {
    games: done.length,
    wins,
    losses,
    ties: done.length - wins - losses,
    confWins: count(conf, (x) => x.s.us.winner),
    confLosses: count(conf, (x) => x.s.them.winner),
    pointsFor: pf,
    pointsAgainst: pa,
    lastRank: last && last.s.us.rank ? last.s.us.rank : null,
    postseason: post.map((x) => ({
      id: x.g.id,
      name: x.g.headline,
      date: x.g.date,
      opponent: x.s.them.shortName || x.s.them.name,
      result: x.s.us.winner ? 'W' : x.s.them.winner ? 'L' : 'T',
      score: `${x.s.us.score}-${x.s.them.score}`,
    })),
  };
}

async function getHistory(teamId, sport, sportCfg) {
  const now = await espn.getTeamSchedule(teamId, undefined, sport);
  const thisSeason = Number(now.season) || new Date().getFullYear();
  return cache.getOrFetch(`teamhub:history:${sport}:${teamId}:${thisSeason}`, async () => {
    const years = Array.from({ length: HISTORY_SEASONS }, (_, i) => thisSeason - i);
    const seasons = await mapLimit(years, 3, async (year) => {
      const sched = year === thisSeason ? now : await espn.getTeamSchedule(teamId, year, sport).catch(() => null);
      if (!sched || !(sched.games || []).length) return null;
      const summary = seasonSummary(teamId, sched);
      if (!summary.games && year !== thisSeason) return null;
      return { season: year, coach: await headCoach(teamId, sport, year), ...summary };
    });
    const list = seasons.filter(Boolean);
    const sum = (k) => list.reduce((a, s) => a + s[k], 0);
    const post = list.flatMap((s) => s.postseason);
    return {
      seasons: list,
      totals: {
        seasons: list.length,
        wins: sum('wins'),
        losses: sum('losses'),
        ties: sum('ties'),
        postseasonWins: post.filter((p) => p.result === 'W').length,
        postseasonLosses: post.filter((p) => p.result === 'L').length,
        winningSeasons: list.filter((s) => s.wins > s.losses).length,
      },
      conferenceRecords: !!sportCfg.groups,
    };
  }, HOUR);
}

module.exports = {
  getDepthChart,
  getTrends,
  getHistory,
  // Exported for tests.
  parseDepthChart,
  ranksIn,
  chartPolls,
  gradeForTeam,
  seasonSummary,
  mapLimit,
  cfbdLines,
  unitOrder,
};
