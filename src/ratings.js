// Power ratings and projections for college football and the NFL.
//
// The model, in four steps:
//
//   1. Ratings. Every finished game this season is two equations, one per
//      side: points scored = league average + the side's offense - the
//      other side's defense (+/- half of home field, unless the site is
//      neutral). Offense, defense, the league average and home field are
//      fitted by ridge-regularized least squares, which pulls teams with
//      few games toward average. Blowouts are capped (28 points for
//      college, 21 for the NFL) so running up the score doesn't pay.
//      A team's rating is offense + defense: how many points better than
//      an average team it is on a neutral field. College teams outside
//      FBS share one "FCS" rating, since each plays too few FBS games to
//      rate on its own.
//   2. Game predictions. Predicted margin = rating difference + home field;
//      win chance = normal CDF of margin / sigma (about 15 points for
//      college, 13 for the NFL, which is how far real results land from
//      a good prediction).
//   3. Simulation. Every remaining game is played 10,000 times, with each
//      team's rating nudged by a random amount once per run (ratings are
//      estimates, not truth). That gives projected wins, the chance to win
//      out, conference title (college) or division (NFL) odds, and playoff
//      odds.
//   4. Model vs. Vegas. Upcoming games with a line show the model's spread
//      next to the book's, and which side the model leans to.
//
// Playoff odds follow the real formats, with one stand-in: the college
// committee's ranking is approximated by rating minus a penalty per loss,
// with a bonus for conference champions. The five best-placed champions
// get in, then the next seven. NFL: four division winners and three wild
// cards per conference, ties broken by the simulated team's strength.
// Once ESPN lists College Football Playoff games, the field is the field.
//
// ESPN's own FPI (from the endpoint behind espn.com/college-football/fpi)
// is shown beside ours when it's available.

const cache = require('./cache');
const espn = require('./espn');
const { resolveSport } = require('./sports');

const MODELS = {
  cfb: {
    weeks: 16,
    post: [1, 999],
    sigma: 15,
    cap: 28,
    ridge: 3,
    noise: 2.5,
    fbsOnly: true,
    lossPenalty: 6.5,
    champBonus: 4,
  },
  nfl: {
    weeks: 18,
    post: [1, 2, 3, 4, 5],
    sigma: 13,
    cap: 21,
    ridge: 4,
    noise: 2,
  },
};
const SIMS = 10000;
const FCS = 'fcs';
const FIT_ITERATIONS = 150;

// ---- Small math helpers -------------------------------------------------------

// Abramowitz-Stegun 7.1.26: good to about 1e-7, plenty for win chances.
function normalCdf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

// Seeded generator (mulberry32), so the odds don't wobble between page
// loads when nothing changed.
function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// ESPN lists unannounced bowl and playoff slots with placeholder teams
// ("TBD", negative or missing ids).
const realTeam = (c) => !!(c && c.id && !/^-|^0$/.test(String(c.id)) && !/^tbd$/i.test(String(c.abbreviation || c.name || '')));

const round1 = (n) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 10) / 10);
const pct = (n) => Math.round(n * 1000) / 10;

// ---- Step 1: ratings --------------------------------------------------------------

// The id a team is rated under: its own, or the shared FCS bucket.
function ratedId(team, known) {
  const id = team && team.id ? String(team.id) : null;
  if (!id) return null;
  return !known || known.has(id) ? id : FCS;
}

// Finished games as { home, away, homePts, awayPts, neutral }, with
// lopsided scores capped at `cap`.
function finishedGames(games, known, cap) {
  const out = [];
  games.forEach((g) => {
    if (!g || !g.status || !g.status.completed || !g.home || !g.away) return;
    const hp = Number(g.home.score); const ap = Number(g.away.score);
    if (g.home.score === null || g.away.score === null || !Number.isFinite(hp) || !Number.isFinite(ap)) return;
    const home = ratedId(g.home, known); const away = ratedId(g.away, known);
    if (!home || !away || home === away) return;
    let homePts = hp; let awayPts = ap;
    const margin = hp - ap;
    if (margin > cap) homePts = ap + cap;
    else if (-margin > cap) awayPts = hp + cap;
    out.push({ id: g.id, home, away, homePts, awayPts, neutral: !!g.neutralSite });
  });
  return out;
}

// Offense/defense ridge regression by coordinate descent. Returns
// { mu, hfa, off: Map, def: Map, games: Map(team -> count) }.
function fitRatings(finished, { ridge = 3, average = null } = {}) {
  const teams = new Set();
  finished.forEach((g) => { teams.add(g.home); teams.add(g.away); });
  const off = new Map(); const def = new Map(); const count = new Map();
  teams.forEach((t) => { off.set(t, 0); def.set(t, 0); count.set(t, 0); });
  // Each game as two "scorer vs. defender" rows. side: +0.5 home, -0.5 away, 0 neutral.
  const rows = [];
  finished.forEach((g) => {
    const side = g.neutral ? 0 : 0.5;
    rows.push({ s: g.home, d: g.away, pts: g.homePts, x: side });
    rows.push({ s: g.away, d: g.home, pts: g.awayPts, x: -side });
    count.set(g.home, count.get(g.home) + 1);
    count.set(g.away, count.get(g.away) + 1);
  });
  if (!rows.length) return { mu: 0, hfa: 0, off, def, games: count };
  let mu = rows.reduce((a, r) => a + r.pts, 0) / rows.length;
  let hfa = 0;
  const byScorer = new Map(); const byDefender = new Map();
  rows.forEach((r) => {
    if (!byScorer.has(r.s)) byScorer.set(r.s, []);
    if (!byDefender.has(r.d)) byDefender.set(r.d, []);
    byScorer.get(r.s).push(r);
    byDefender.get(r.d).push(r);
  });
  // Which teams define "average" (FBS in college, everyone in the NFL).
  const avgSet = average ? [...teams].filter((t) => average.has(t)) : [...teams];
  for (let it = 0; it < FIT_ITERATIONS; it += 1) {
    let sx = 0; let sxx = 0;
    rows.forEach((r) => {
      const resid = r.pts - mu - off.get(r.s) + def.get(r.d);
      sx += r.x * resid; sxx += r.x * r.x;
    });
    hfa = sxx ? sx / sxx : 0;
    teams.forEach((t) => {
      const list = byScorer.get(t) || [];
      let sum = 0;
      list.forEach((r) => { sum += r.pts - mu + def.get(r.d) - hfa * r.x; });
      off.set(t, sum / (list.length + ridge));
    });
    teams.forEach((t) => {
      const list = byDefender.get(t) || [];
      let sum = 0;
      list.forEach((r) => { sum += mu + off.get(r.s) + hfa * r.x - r.pts; });
      def.set(t, sum / (list.length + ridge));
    });
    // Re-center so an average team is 0 on both sides; the league
    // average absorbs the shift.
    if (avgSet.length) {
      const mo = avgSet.reduce((a, t) => a + off.get(t), 0) / avgSet.length;
      const md = avgSet.reduce((a, t) => a + def.get(t), 0) / avgSet.length;
      teams.forEach((t) => { off.set(t, off.get(t) - mo); def.set(t, def.get(t) - md); });
      mu += mo - md;
    }
    let total = 0;
    rows.forEach((r) => { total += r.pts - off.get(r.s) + def.get(r.d) - hfa * r.x; });
    mu = total / rows.length;
  }
  return { mu, hfa, off, def, games: count };
}

const ratingOf = (fit, t) => (fit.off.get(t) || 0) + (fit.def.get(t) || 0);

// ---- Step 2: predictions ----------------------------------------------------------

function predict(fit, home, away, { neutral = false, sigma = 15, boost = null } = {}) {
  const o = (t) => fit.off.get(t) || 0;
  const d = (t) => fit.def.get(t) || 0;
  const h = neutral ? 0 : fit.hfa;
  const homePts = fit.mu + o(home) - d(away) + h / 2;
  const awayPts = fit.mu + o(away) - d(home) - h / 2;
  let margin = homePts - awayPts;
  if (boost) margin += (boost.get(home) || 0) - (boost.get(away) || 0);
  return { margin, homePts, awayPts, homeWin: normalCdf(margin / sigma) };
}

// ---- Step 3: simulation -----------------------------------------------------------

const winPct = (r) => {
  const gp = r.w + r.l + r.t;
  return gp ? (r.w + r.t / 2) / gp : 0;
};

const CHAMPIONSHIP = /championship/i;
const CFP = /college football playoff|cfp/i;

function simulate({ games, fit, model, teams, conferences, divisions, seed, sims = SIMS }) {
  const rand = rng(seed);
  const ids = [...teams.keys()];
  const sigma = model.sigma;
  // Records so far.
  const base = new Map(ids.map((t) => [t, { w: 0, l: 0, t: 0, cw: 0, cl: 0 }]));
  const remaining = [];
  const titleGames = new Map(); // conference -> game (finished or not)
  let cfpField = null;
  games.forEach((g) => {
    if (!realTeam(g.home) || !realTeam(g.away)) return;
    // NFL playoff games aren't part of a team's record.
    if (!model.fbsOnly && g.postseason) return;
    const h = String(g.home.id); const a = String(g.away.id);
    const isTitle = model.fbsOnly && CHAMPIONSHIP.test(g.headline || '') && conferences.get(h) && conferences.get(h) === conferences.get(a);
    if (model.fbsOnly && g.postseason && CFP.test(g.headline || '')) {
      cfpField = cfpField || new Set();
      if (teams.has(h)) cfpField.add(h);
      if (teams.has(a)) cfpField.add(a);
    }
    if (isTitle) titleGames.set(conferences.get(h), g);
    if (g.status && g.status.completed) {
      const hs = Number(g.home.score); const as = Number(g.away.score);
      if (!Number.isFinite(hs) || !Number.isFinite(as)) return;
      const res = hs > as ? 'h' : hs < as ? 'a' : 't';
      [[h, 'h'], [a, 'a']].forEach(([t, side]) => {
        const r = base.get(t);
        if (!r) return;
        if (res === 't') r.t += 1; else if (res === side) r.w += 1; else r.l += 1;
        if (g.conferenceCompetition && !isTitle) {
          if (res === side) r.cw += 1; else if (res !== 't') r.cl += 1;
        }
      });
    } else {
      remaining.push({ g, h, a, isTitle, neutral: !!g.neutralSite, conf: !!g.conferenceCompetition && !isTitle });
    }
  });
  remaining.sort((x, y) => Date.parse(x.g.date || 0) - Date.parse(y.g.date || 0));

  const tally = new Map(ids.map((t) => [t, { wins: 0, losses: 0, winOut: 0, title: 0, playoff: 0 }]));
  const known = (t) => (teams.has(t) ? t : FCS);

  for (let s = 0; s < sims; s += 1) {
    // One random nudge per team per run: ratings are estimates.
    const boost = new Map();
    ids.forEach((t) => boost.set(t, gaussian(rand) * model.noise));
    boost.set(FCS, gaussian(rand) * model.noise);
    const strength = (t) => ratingOf(fit, t) + (boost.get(t) || 0);
    const rec = new Map();
    base.forEach((r, t) => rec.set(t, { ...r }));
    const lostAfter = new Set();
    const playGame = (h, a, neutral) => {
      const p = predict(fit, known(h), known(a), { neutral, sigma, boost });
      return rand() < p.homeWin ? h : a;
    };
    const record = (winner, loser, conf) => {
      const rw = rec.get(winner); const rl = rec.get(loser);
      if (rw) { rw.w += 1; if (conf) rw.cw += 1; }
      if (rl) { rl.l += 1; if (conf) rl.cl += 1; lostAfter.add(loser); }
    };
    remaining.forEach((m) => {
      if (m.isTitle) return; // played after the regular season below
      const w = playGame(m.h, m.a, m.neutral);
      record(w, w === m.h ? m.a : m.h, m.conf);
    });

    // College: conference champions. A scheduled (or played) title game
    // decides it; otherwise the top two by conference record meet.
    const champs = new Set();
    if (model.fbsOnly) {
      const byConf = new Map();
      teams.forEach((info, t) => {
        const c = conferences.get(t);
        if (!c || /indep/i.test(c)) return;
        if (!byConf.has(c)) byConf.set(c, []);
        byConf.get(c).push(t);
      });
      byConf.forEach((members, c) => {
        const tg = titleGames.get(c);
        let champ = null;
        if (tg) {
          const h = String(tg.home.id); const a = String(tg.away.id);
          if (tg.status && tg.status.completed) {
            champ = Number(tg.home.score) > Number(tg.away.score) ? h : a;
          } else {
            champ = playGame(h, a, !!tg.neutralSite);
            record(champ, champ === h ? a : h, false);
          }
        } else {
          const order = members.map((t) => {
            const r = rec.get(t);
            const gp = r.cw + r.cl;
            return { t, key: (gp ? r.cw / gp : 0) + r.cw * 1e-3 + strength(t) * 1e-6 };
          }).sort((x, y) => y.key - x.key);
          if (order.length >= 2) {
            champ = playGame(order[0].t, order[1].t, true);
            record(champ, champ === order[0].t ? order[1].t : order[0].t, false);
          } else if (order.length) champ = order[0].t;
        }
        if (champ) champs.add(champ);
      });

      // Playoff: the real field once it exists, else the committee stand-in.
      let field;
      if (cfpField && cfpField.size) field = cfpField;
      else {
        const score = (t) => strength(t) - model.lossPenalty * rec.get(t).l + (champs.has(t) ? model.champBonus : 0);
        const ranked = [...teams.keys()].map((t) => ({ t, s: score(t) })).sort((x, y) => y.s - x.s);
        field = new Set();
        ranked.filter((x) => champs.has(x.t)).slice(0, 5).forEach((x) => field.add(x.t));
        for (const x of ranked) { if (field.size >= 12) break; field.add(x.t); }
      }
      field.forEach((t) => { const c = tally.get(t); if (c) c.playoff += 1; });
    } else {
      // NFL: division winners, then three wild cards per conference.
      const divWinners = new Set();
      const key = (t) => winPct(rec.get(t)) + strength(t) * 1e-4;
      const confOf = new Map();
      divisions.forEach((members, div) => {
        const conf = div.split(' ')[0];
        members.forEach((t) => confOf.set(t, conf));
        const live = members.filter((t) => rec.has(t));
        if (!live.length) return;
        const best = live.reduce((x, y) => (key(y) > key(x) ? y : x));
        divWinners.add(best);
      });
      divWinners.forEach((t) => champs.add(t));
      const byConf = new Map();
      confOf.forEach((conf, t) => {
        if (!byConf.has(conf)) byConf.set(conf, []);
        byConf.get(conf).push(t);
      });
      byConf.forEach((members) => {
        const winners = members.filter((t) => divWinners.has(t));
        const wild = members.filter((t) => !divWinners.has(t) && rec.has(t)).sort((x, y) => key(y) - key(x)).slice(0, 3);
        winners.concat(wild).forEach((t) => { tally.get(t).playoff += 1; });
      });
    }

    rec.forEach((r, t) => {
      const c = tally.get(t);
      if (!c) return;
      c.wins += r.w + r.t / 2;
      c.losses += r.l + r.t / 2;
      if (!lostAfter.has(t)) c.winOut += 1;
      if (champs.has(t)) c.title += 1;
    });
  }

  const out = new Map();
  tally.forEach((c, t) => {
    const r = base.get(t);
    out.set(t, {
      record: { w: r.w, l: r.l, t: r.t },
      projWins: round1(c.wins / sims),
      projLosses: round1(c.losses / sims),
      winOutPct: pct(c.winOut / sims),
      titlePct: pct(c.title / sims),
      playoffPct: pct(c.playoff / sims),
      remaining: remaining.filter((m) => m.h === t || m.a === t).length,
    });
  });
  return { teams: out, remaining: remaining.length };
}

// ---- Data -----------------------------------------------------------------------------

function seasonFor(sportKey, now = new Date()) {
  // Football seasons are named for the fall they start in. January bowls
  // and the NFL's January/February playoffs belong to the year before.
  return now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear();
}

// A finished week never changes; cache those for six hours.
async function weekGames(sport, season, seasontype, week) {
  const key = `ratings:${sport}:${season}:${seasontype}:${week}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const sb = await espn.getScoreboard({ sport, year: season, week, seasontype });
  const games = ((sb && sb.games) || []).map((g) => ({ ...g, postseason: seasontype === 3 }));
  const settled = games.length && games.every((g) => g.status && g.status.completed);
  cache.set(key, games, settled ? 6 * 60 * 60 * 1000 : 5 * 60 * 1000);
  return games;
}

async function seasonGames(sport, season, model) {
  const jobs = [];
  for (let w = 1; w <= model.weeks; w += 1) jobs.push([2, w]);
  model.post.forEach((w) => jobs.push([3, w]));
  const results = [];
  // Four at a time to be polite to ESPN.
  for (let i = 0; i < jobs.length; i += 4) {
    const batch = await Promise.all(jobs.slice(i, i + 4).map(([st, w]) => weekGames(sport, season, st, w)));
    results.push(...batch);
  }
  const seen = new Set();
  return results.flat().filter((g) => g && g.id && !seen.has(g.id) && seen.add(g.id));
}

// Team id -> { name, abbreviation, logo } from standings, plus each team's
// conference (college: the top-level group, so the Sun Belt's East and
// West count as one conference) or division (NFL: "AFC East").
async function teamDirectory(sport, season) {
  const teams = new Map(); const conferences = new Map(); const divisions = new Map();
  const url = sport === 'nfl'
    ? `https://site.api.espn.com/apis/v2/sports/football/nfl/standings?level=3${season ? `&season=${season}` : ''}`
    : `https://site.api.espn.com/apis/v2/sports/football/college-football/standings?season=${season}&group=80`;
  const json = await espn.fetchJson(url);
  const walk = (node, top) => {
    const group = sport === 'nfl' ? (node.name || node.abbreviation) : (top && (top.shortName || top.name || top.abbreviation));
    if (node.standings && Array.isArray(node.standings.entries) && node.standings.entries.length) {
      node.standings.entries.forEach((e) => {
        const t = e.team || {};
        if (!t.id || !group) return;
        const id = String(t.id);
        teams.set(id, { name: t.displayName || t.name, abbreviation: t.abbreviation || null, logo: (t.logos && t.logos[0] && t.logos[0].href) || null });
        conferences.set(id, group);
        if (!divisions.has(group)) divisions.set(group, []);
        divisions.get(group).push(id);
      });
    }
    (node.children || []).forEach((child) => walk(child, top || child));
  };
  walk(json, null);
  return { teams, conferences, divisions: sport === 'nfl' ? divisions : new Map() };
}

// ESPN FPI by team id, or an empty map.
async function espnFpi(sport, season) {
  const cfg = resolveSport(sport);
  try {
    const json = await espn.fetchJson(`https://site.web.api.espn.com/apis/fitt/v3/sports/${cfg.path}/powerindex?region=us&lang=en&season=${season}&limit=500`);
    const def = (json.categories || []).find((c) => c.name === 'fpi');
    const names = (def && def.names) || [];
    const at = (n) => names.indexOf(n);
    const map = new Map();
    (json.teams || []).forEach((row) => {
      const t = row.team || {};
      const cat = (row.categories || []).find((c) => c.name === 'fpi');
      if (!t.id || !cat || !Array.isArray(cat.values)) return;
      const v = (n) => (at(n) >= 0 && Number.isFinite(Number(cat.values[at(n)])) ? Number(cat.values[at(n)]) : null);
      map.set(String(t.id), { rating: round1(v('fpi')), rank: v('fpirank'), playoffPct: v('probmakeplayoffs') });
    });
    return map;
  } catch (err) {
    return new Map();
  }
}

// ---- Putting it together -------------------------------------------------------

function buildRatings({ sport, season, games, directory, fpi = new Map(), model, sims = SIMS, now = Date.now() }) {
  const known = model.fbsOnly ? new Set(directory.teams.keys()) : null;
  const finished = finishedGames(games, known, model.cap);
  if (!finished.length) {
    return { available: false, reason: 'no-games', sport, season };
  }
  const fit = fitRatings(finished, { ridge: model.ridge, average: known });
  const rated = [...directory.teams.keys()].filter((t) => fit.off.has(t));
  const ratingList = rated.map((t) => ratingOf(fit, t)).sort((a, b) => b - a);
  const rankOf = (v, list) => 1 + list.filter((x) => x > v + 1e-9).length;
  const offList = rated.map((t) => fit.off.get(t)).sort((a, b) => b - a);
  const defList = rated.map((t) => fit.def.get(t)).sort((a, b) => b - a);

  // Strength of schedule: average rating of opponents so far.
  const opps = new Map();
  finished.forEach((g) => {
    [[g.home, g.away], [g.away, g.home]].forEach(([t, o]) => {
      if (!opps.has(t)) opps.set(t, []);
      opps.get(t).push(ratingOf(fit, o));
    });
  });

  // Each team's latest result and next game, for Scrappy's power rankings.
  const lastGame = new Map(); const nextGame = new Map();
  const ordered = games.filter((g) => realTeam(g.home) && realTeam(g.away))
    .sort((a, b) => Date.parse(a.date || 0) - Date.parse(b.date || 0));
  ordered.forEach((g) => {
    [[g.home, g.away, true], [g.away, g.home, false]].forEach(([us, them, home]) => {
      const id = String(us.id);
      const brief = {
        id: g.id,
        date: g.date || null,
        opponent: them.shortName || them.name || them.abbreviation || null,
        opponentId: String(them.id),
        opponentRank: them.curatedRank || null,
        home,
        neutral: !!g.neutralSite,
        headline: g.headline || null,
      };
      if (g.status && g.status.completed) {
        const ours = Number(us.score); const theirs = Number(them.score);
        lastGame.set(id, { ...brief, score: `${ours}-${theirs}`, outcome: ours > theirs ? 'W' : ours < theirs ? 'L' : 'T' });
      } else if (!nextGame.has(id) && g.status && g.status.state === 'pre') {
        nextGame.set(id, brief);
      }
    });
  });

  const teamsForSim = new Map(rated.map((t) => [t, directory.teams.get(t)]));
  const sim = simulate({
    games, fit, model, teams: teamsForSim, conferences: directory.conferences, divisions: directory.divisions, seed: hashString(`${sport}:${season}:${finished.length}`), sims,
  });

  const teams = rated.map((t) => {
    const info = directory.teams.get(t) || {};
    const r = ratingOf(fit, t);
    const s = sim.teams.get(t) || {};
    const o = opps.get(t) || [];
    return {
      id: t,
      name: info.name,
      abbreviation: info.abbreviation,
      logo: info.logo,
      conference: directory.conferences.get(t) || null,
      rating: round1(r),
      rank: rankOf(r, ratingList),
      offense: round1(fit.off.get(t)),
      offenseRank: rankOf(fit.off.get(t), offList),
      defense: round1(fit.def.get(t)),
      defenseRank: rankOf(fit.def.get(t), defList),
      sos: o.length ? round1(o.reduce((a, b) => a + b, 0) / o.length) : null,
      ...s,
      lastGame: lastGame.get(t) || null,
      nextGame: nextGame.get(t) || null,
      fpi: fpi.get(t) || null,
    };
  }).sort((a, b) => a.rank - b.rank);
  // Strength-of-schedule rank, hardest first.
  const sosList = teams.map((t) => t.sos).filter((v) => v !== null).sort((a, b) => b - a);
  teams.forEach((t) => { t.sosRank = t.sos === null ? null : rankOf(t.sos, sosList); });

  // Upcoming games with the model's line, and the book's when there is one.
  const known2 = (t) => (fit.off.has(t) ? t : (model.fbsOnly ? FCS : t));
  const upcoming = games.filter((g) => realTeam(g.home) && realTeam(g.away) && g.status && g.status.state === 'pre')
    .sort((a, b) => Date.parse(a.date || 0) - Date.parse(b.date || 0))
    .slice(0, 150)
    .map((g) => {
      const h = String(g.home.id); const a = String(g.away.id);
      if (!fit.off.has(known2(h)) || !fit.off.has(known2(a))) return null;
      const p = predict(fit, known2(h), known2(a), { neutral: !!g.neutralSite, sigma: model.sigma });
      const vegas = g.odds && Number.isFinite(g.odds.homeSpread) ? g.odds.homeSpread : null;
      // edge > 0: the model thinks the home side beats the book's number.
      const edge = vegas === null ? null : round1(p.margin + vegas);
      const side = (c) => ({ id: c.id, name: c.name, shortName: c.shortName, abbreviation: c.abbreviation, logo: c.logo, rank: c.curatedRank || null });
      return {
        id: g.id,
        date: g.date,
        headline: g.headline || null,
        neutral: !!g.neutralSite,
        home: side(g.home),
        away: side(g.away),
        homeWinPct: pct(p.homeWin),
        modelSpread: round1(-p.margin),
        modelScore: { home: Math.max(0, Math.round(p.homePts)), away: Math.max(0, Math.round(p.awayPts)) },
        vegasSpread: vegas,
        edge,
        lean: edge === null || Math.abs(edge) < 1 ? null : edge > 0 ? 'home' : 'away',
      };
    }).filter(Boolean);

  return {
    available: true,
    sport,
    season,
    updated: new Date(now).toISOString(),
    gamesRated: finished.length,
    gamesLeft: sim.remaining,
    homeField: round1(fit.hfa),
    leagueAverage: round1(fit.mu),
    sigma: model.sigma,
    sims,
    hasFpi: fpi.size > 0,
    titleLabel: model.fbsOnly ? 'Win conference' : 'Win division',
    teams,
    upcoming,
  };
}

async function getRatings({ sport: sportKey = 'cfb', season } = {}) {
  const sport = resolveSport(sportKey);
  const model = sport && MODELS[sport.key];
  if (!model) throw Object.assign(new Error('No ratings for this sport'), { status: 404 });
  const year = season || seasonFor(sport.key);
  return cache.getOrFetch(`ratings:${sport.key}:${year}`, async () => {
    const [games, directory, fpi] = await Promise.all([
      seasonGames(sport.key, year, model),
      teamDirectory(sport.key, year),
      espnFpi(sport.key, year),
    ]);
    return buildRatings({ sport: sport.key, season: year, games, directory, fpi, model });
  }, 15 * 60 * 1000);
}

module.exports = {
  getRatings,
  MODELS,
  // Exported for tests.
  buildRatings,
  fitRatings,
  finishedGames,
  predict,
  simulate,
  normalCdf,
  rng,
  seasonFor,
};
