// Dashboard tiles in the Procyon widget format (version 1). Procyon fetches
// a small JSON document from the server side, cleans it up and shows it as
// a live tile; see docs/dashboards.md for the URLs and options.
//
//   view=scores (default)  type "scoreboard": live games first, then the
//                          next games and the latest finals.
//   view=news              type "list": top headlines.
//   view=rankings          type "list": the league's top 25 poll.
//
// Procyon waits at most 8 seconds and sends no credentials, so every route
// here is public (the data already is, on the site), answers from a short
// cache, and returns a one-row error tile rather than hanging when ESPN is
// slow. Links are relative ("/game.html?id=..."): Procyon resolves them
// against the host and port it reached the app on, so they open in the
// browser and not just on the server. ?links=public uses PUBLIC_URL instead.

const realDs = require('./datasource');
const realNews = require('./news');
const cache = require('./cache');
const { SPORTS, DEFAULT_SPORT, getSport } = require('./sports');
const { gameScore, parseTeams, allHeadlines } = require('./home');
const { myTeamsSummary } = require('./calendar');

const MAX_ITEMS = 50;
const DEFAULT_LIMIT = { scores: 8, news: 8, rankings: 10 };
const CACHE_MS = 15 * 1000;
// Procyon gives up after 8 seconds; answer before that.
const BUDGET_MS = 7000;
const HOUR = 60 * 60 * 1000;
// A league's games worth showing: anything live, and games from 18 hours
// ago to 36 hours ahead ("today" for a dashboard, with some slack around
// midnight and time zones).
const BACK_MS = 18 * HOUR;
const AHEAD_MS = 36 * HOUR;
// A followed team's last result stays on its tile for a day.
const SHOW_FINAL_MS = 24 * HOUR;

const VIEWS = ['scores', 'news', 'rankings'];

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch (err) {
    return false;
  }
}

function clip(text, n = 200) {
  const s = String(text == null ? '' : text).trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function hasScore(t) {
  return !!t && t.score !== null && t.score !== undefined && t.score !== '' && !Number.isNaN(Number(t.score));
}

// "Links carry ?sport= only when it isn't college football", like the pages.
function withSport(url, sportKey) {
  if (!sportKey || sportKey === DEFAULT_SPORT) return url;
  return `${url}${url.includes('?') ? '&' : '?'}sport=${encodeURIComponent(sportKey)}`;
}
const gameUrl = (id, sport) => withSport(`/game.html?id=${encodeURIComponent(id)}&source=espn`, sport);
const teamUrl = (id, sport) => withSport(`/team.html?id=${encodeURIComponent(id)}&source=espn`, sport);
const scoresUrl = (sport) => `/scores?sport=${encodeURIComponent(sport)}`;

// "Sat 7:30 PM", or "Dec 20, 7:30 PM" when it's more than a week away.
function startText(game, tz, now) {
  const t = Date.parse(game.date);
  if (Number.isNaN(t)) return (game.status && game.status.shortDetail) || '';
  const far = Math.abs(t - now) > 6 * 24 * HOUR;
  const day = new Intl.DateTimeFormat('en-US', far
    ? { timeZone: tz, month: 'short', day: 'numeric' }
    : { timeZone: tz, weekday: 'short' }).format(t);
  if (game.timeValid === false) return `${day} TBA`;
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(t);
  return `${day}${far ? ',' : ''} ${time}`;
}

function finalText(status) {
  const d = status && status.detail;
  // ESPN: "Final", "Final/OT", "Final/2OT".
  return d && /^final/i.test(d) ? d : 'Final';
}

function side(t) {
  if (!t) return { name: 'TBD' };
  const rank = t.curatedRank || t.rank;
  const short = t.abbreviation || t.shortName || t.name || 'TBD';
  const out = { name: clip(rank && rank < 99 ? `#${rank} ${short}` : short, 40) };
  if (hasScore(t)) out.score = Number(t.score);
  if (t.logo) out.logo = t.logo;
  return out;
}

// One scoreboard item. `prefix` names the league when a tile mixes several.
function gameItem(game, sportKey, { tz, now, prefix = '' }) {
  const state = game.status && game.status.state;
  const item = { away: side(game.away), home: side(game.home), link: gameUrl(game.id, sportKey) };
  let sub;
  if (state === 'in') {
    sub = (game.status && game.status.shortDetail) || 'Live';
    item.status = 'live';
  } else if (state === 'post') {
    sub = finalText(game.status);
    item.status = 'ok';
  } else {
    sub = startText(game, tz, now);
    if (game.broadcast) sub += ` · ${game.broadcast}`;
    item.status = 'info';
    // No 0-0 before kickoff.
    delete item.away.score;
    delete item.home.score;
  }
  item.sub = clip(prefix ? `${prefix} · ${sub}` : sub);
  return item;
}

// UFC cards and races: a list row.
function eventItem(event, sportKey, { tz, now, prefix = '' }) {
  const state = event.status && event.status.state;
  let value;
  let status;
  if (state === 'in') { value = (event.status && event.status.shortDetail) || 'Live'; status = 'live'; }
  else if (state === 'post') { value = 'Final'; status = 'ok'; }
  else { value = startText(event, tz, now); status = 'info'; }
  const lead = event.race && event.race[0] && event.race[0].name;
  const sub = state !== 'pre' && lead ? `${state === 'post' ? 'Winner' : 'Leader'}: ${lead}` : (event.venue || event.broadcast || '');
  const name = event.name || event.shortName || 'Event';
  return {
    label: clip(prefix ? `${prefix} · ${name}` : name),
    value: clip(value, 60),
    ...(sub ? { sub: clip(sub) } : {}),
    status,
    link: scoresUrl(sportKey),
  };
}

function byState(list) {
  const state = (g) => g.status && g.status.state;
  return {
    live: list.filter((g) => state(g) === 'in'),
    next: list.filter((g) => state(g) === 'pre').sort((a, b) => Date.parse(a.date) - Date.parse(b.date)),
    done: list.filter((g) => state(g) === 'post').sort((a, b) => Date.parse(b.date) - Date.parse(a.date)),
  };
}

function nearNow(g, now) {
  if (g.status && g.status.state === 'in') return true;
  const t = Date.parse(g.date);
  return !Number.isNaN(t) && t >= now - BACK_MS && t <= now + AHEAD_MS;
}

// One league's games: live (most interesting first), then upcoming by start
// time, then the latest finals. On a quiet day the rest of the board (the
// coming week for football) stands in.
function pickLeagueGames(games, sportKey, now, limit) {
  const all = (games || []).filter((g) => g && g.date);
  const near = all.filter((g) => nearNow(g, now));
  const { live, next, done } = byState(near.length ? near : all);
  live.sort((a, b) => gameScore(b, sportKey, now) - gameScore(a, sportKey, now));
  return [...live, ...next, ...done].slice(0, limit);
}

function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what} took too long`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function anyLive(items) {
  return items.some((i) => i.status === 'live');
}

// ---- views -----------------------------------------------------------------

async function leagueScores(sport, { ds, tz, now, limit }) {
  const board = await ds.getScoreboard({ sport: sport.key });
  if (sport.format === 'card' || sport.format === 'race') {
    const events = (board.events || []).filter((e) => e && e.date);
    const near = events.filter((e) => nearNow(e, now));
    const { live, next, done } = byState(near.length ? near : events);
    return [...live, ...next, ...done].slice(0, limit).map((e) => eventItem(e, sport.key, { tz, now }));
  }
  return pickLeagueGames(board.games, sport.key, now, limit).map((g) => gameItem(g, sport.key, { tz, now }));
}

// Every team-sport league at once: live games across all of them (most
// interesting first), then what starts soonest. Leagues that fail or are
// slow are skipped.
async function allScores({ ds, tz, now, limit }) {
  const leagues = Object.values(SPORTS).filter((s) => s.format === 'game');
  const boards = await Promise.all(leagues.map((s) => withTimeout(ds.getScoreboard({ sport: s.key }), BUDGET_MS - 1000, s.key)
    .then((b) => ({ sport: s, games: (b.games || []).filter((g) => g && g.date && nearNow(g, now)) }))
    .catch(() => null)));
  if (!boards.some(Boolean)) throw new Error('No league loaded');
  const rows = boards.filter(Boolean).flatMap(({ sport, games }) => games.map((g) => ({ g, sport })));
  const state = (r) => r.g.status && r.g.status.state;
  const live = rows.filter((r) => state(r) === 'in')
    .sort((a, b) => gameScore(b.g, b.sport.key, now) - gameScore(a.g, a.sport.key, now));
  const next = rows.filter((r) => state(r) === 'pre' && Date.parse(r.g.date) >= now - HOUR)
    .sort((a, b) => Date.parse(a.g.date) - Date.parse(b.g.date));
  const done = rows.filter((r) => state(r) === 'post')
    .sort((a, b) => Date.parse(b.g.date) - Date.parse(a.g.date));
  return [...live, ...next, ...done].slice(0, limit)
    .map((r) => gameItem(r.g, r.sport.key, { tz, now, prefix: r.sport.shortLabel }));
}

// Followed teams: each team's live game, else its result from the last day,
// else its next game.
async function teamScores(follows, { summarizeTeams, tz, now, limit }) {
  const teams = await summarizeTeams(follows, { now });
  const mixed = new Set(follows.map((f) => f.sport)).size > 1;
  return teams.map((t) => {
    const recent = t.lastGame && now - Date.parse(t.lastGame.date) < SHOW_FINAL_MS ? t.lastGame : null;
    const game = t.liveGame || recent || t.nextGame;
    const sport = getSport(t.sport);
    const prefix = mixed && sport ? sport.shortLabel : '';
    if (!game) {
      return {
        label: clip(t.name || t.abbreviation || 'Team'),
        value: 'No games scheduled',
        ...(prefix ? { sub: prefix } : {}),
        ...(t.logo ? { icon: t.logo } : {}),
        link: teamUrl(t.id, t.sport),
      };
    }
    return gameItem(game, t.sport, { tz, now, prefix });
  }).slice(0, limit);
}

async function newsItems(sport, { ds, news, now, limit }) {
  const items = sport
    ? await news.getSportNews(sport.key, () => ds.getNews({ sport: sport.key }))
    : await allHeadlines({ now, ds, news });
  return (items || []).filter((i) => i && i.title && /^https?:\/\//i.test(String(i.link || ''))).slice(0, limit).map((i) => {
    const when = agoText(i.pubDate, now);
    const leagueTag = !sport && i.sport && SPORTS[i.sport] ? SPORTS[i.sport].shortLabel : '';
    const sub = [leagueTag, i.source, when].filter(Boolean).join(' · ');
    return { label: clip(i.title), ...(sub ? { sub: clip(sub) } : {}), link: i.link };
  });
}

function agoText(iso, now) {
  const t = Date.parse(iso);
  if (!iso || Number.isNaN(t)) return '';
  const mins = Math.max(0, Math.round((now - t) / 60000));
  if (mins < 60) return `${mins || 1}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

// ?poll= matches a poll's short name, name or type ("ap", "coaches",
// "cfp"); the default is the first poll ESPN lists (the CFP rankings while
// they're out, else the AP poll).
function choosePoll(polls, want) {
  const list = (polls || []).filter((p) => p && (p.ranks || []).length);
  if (!want) return list[0] || null;
  const w = String(want).toLowerCase();
  const fields = (p) => [p.shortName, p.name, p.type].filter(Boolean).map((s) => String(s).toLowerCase());
  return list.find((p) => fields(p).some((f) => f === w))
    || list.find((p) => fields(p).some((f) => f.includes(w)))
    || list[0] || null;
}

async function rankingItems(sport, { ds, poll: want, limit }) {
  const data = await ds.getRankings({ sport: sport.key });
  const poll = choosePoll(data && data.polls, want);
  if (!poll) return { poll: null, items: [] };
  const items = poll.ranks.slice(0, limit).map((r) => {
    const team = r.team || {};
    let sub = '';
    if (r.isNew) sub = 'New';
    else if (r.movement > 0) sub = `▲ ${r.movement}`;
    else if (r.movement < 0) sub = `▼ ${-r.movement}`;
    if (r.firstPlaceVotes) sub = [sub, `${r.firstPlaceVotes} first-place`].filter(Boolean).join(' · ');
    return {
      label: clip(`${r.rank}. ${team.name || team.shortName || 'Team'}`),
      ...(r.recordSummary ? { value: r.recordSummary } : {}),
      ...(sub ? { sub } : {}),
      ...(team.logo ? { icon: team.logo } : {}),
      ...(r.movement > 0 || r.isNew ? { status: 'ok' } : r.movement < 0 ? { status: 'warn' } : {}),
      ...(team.id ? { link: teamUrl(team.id, sport.key) } : {}),
    };
  });
  return { poll, items };
}

// ---- options -----------------------------------------------------------------

// Reads and checks the query string. Returns { error } for bad input.
function parseOptions(query = {}, env = process.env) {
  const q = (k) => (typeof query[k] === 'string' ? query[k].trim() : '');
  const view = (q('view') || 'scores').toLowerCase();
  if (!VIEWS.includes(view)) return { error: `view must be one of ${VIEWS.join(', ')}` };

  const leagueRaw = (q('league') || q('sport')).toLowerCase();
  let sport = null;
  if (leagueRaw && leagueRaw !== 'all') {
    sport = getSport(leagueRaw);
    if (!sport) return { error: `Unknown league: ${leagueRaw}` };
  } else if (!leagueRaw && !q('teams') && !q('team')) {
    sport = getSport(DEFAULT_SPORT);
  }
  // ?team=259 (with ?league=, default college football) or
  // ?teams=cfb:259,nba:25.
  let follows = [];
  if (q('teams')) follows = parseTeams(q('teams'));
  else if (q('team')) follows = parseTeams(q('team').split(',').map((id) => `${(sport || getSport(DEFAULT_SPORT)).key}:${id.trim()}`).join(','));
  if ((q('teams') || q('team')) && !follows.length) return { error: 'No valid teams. Use ?teams=cfb:259,nba:25' };

  const limitRaw = Number(q('limit'));
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, MAX_ITEMS) : DEFAULT_LIMIT[view];
  const tz = isValidTimeZone(q('tz')) ? q('tz') : (isValidTimeZone(env.TZ) ? env.TZ : 'America/New_York');
  const title = clip(q('title'), 60);
  const poll = clip(q('poll'), 40);
  const publicBase = q('links') === 'public' && env.PUBLIC_URL ? String(env.PUBLIC_URL).replace(/\/+$/, '') : '';
  return { view, sport, follows, limit, tz, title, poll, publicBase };
}

function cacheKey(opts) {
  return ['procyon', opts.view, opts.sport ? opts.sport.key : 'all', opts.follows.map((f) => `${f.sport}:${f.id}`).join(','),
    opts.limit, opts.tz, opts.poll, opts.title, opts.publicBase].join('|');
}

// Relative links become absolute under PUBLIC_URL when ?links=public.
function absolutize(widget, base) {
  if (!base) return widget;
  const fix = (u) => (typeof u === 'string' && u.startsWith('/') ? `${base}${u}` : u);
  return { ...widget, link: fix(widget.link), items: widget.items.map((i) => ({ ...i, link: fix(i.link) })) };
}

// ---- build -------------------------------------------------------------------

async function buildWidget(opts, { ds = realDs, news = realNews, summarizeTeams = myTeamsSummary, now = Date.now() } = {}) {
  const { view, sport, follows, limit, tz, poll } = opts;
  const base = { version: 1, updated: new Date(now).toISOString() };
  let widget;
  if (view === 'news') {
    const items = await newsItems(sport, { ds, news, now, limit });
    widget = { ...base, type: 'list', title: sport ? `${sport.shortLabel} headlines` : 'Headlines', link: withSport('/news', sport && sport.key), refresh: 600, items };
  } else if (view === 'rankings') {
    const s = sport || getSport(DEFAULT_SPORT);
    if (!s.rankings) {
      widget = { ...base, type: 'list', title: `${s.shortLabel} rankings`, refresh: 3600, items: [{ label: `${s.label} has no polls`, status: 'info' }] };
    } else {
      const { poll: p, items } = await rankingItems(s, { ds, poll, limit });
      widget = {
        ...base,
        type: 'list',
        title: p ? `${s.shortLabel} · ${p.shortName || p.name}` : `${s.shortLabel} rankings`,
        link: withSport('/rankings.html', s.key),
        refresh: 3600,
        items: items.length ? items : [{ label: 'No poll released yet', status: 'info' }],
      };
    }
  } else if (follows.length) {
    const items = await teamScores(follows, { summarizeTeams, tz, now, limit });
    widget = { ...base, type: 'scoreboard', title: 'My teams', link: '/', refresh: anyLive(items) ? 30 : 120, items };
  } else {
    const items = sport ? await leagueScores(sport, { ds, tz, now, limit }) : await allScores({ ds, tz, now, limit });
    widget = {
      ...base,
      type: sport && sport.format !== 'game' ? 'list' : 'scoreboard',
      title: sport ? sport.shortLabel : 'Live scores',
      link: sport ? scoresUrl(sport.key) : '/',
      refresh: anyLive(items) ? 30 : 120,
      items: items.length ? items : [{ label: 'No games today', status: 'info' }],
    };
  }
  if (opts.title) widget.title = opts.title;
  if (!widget.items.length) widget.items = [{ label: 'Nothing to show', status: 'info' }];
  widget.items = widget.items.slice(0, MAX_ITEMS);
  return absolutize(widget, opts.publicBase);
}

function errorWidget(message, now = Date.now()) {
  return {
    version: 1,
    type: 'list',
    title: 'Stat Scraps',
    refresh: 60,
    updated: new Date(now).toISOString(),
    items: [{ label: clip(message), status: 'error' }],
  };
}

// Express handler. Answers from a 15 second cache, and within 7 seconds
// even when ESPN is slow (the fetch keeps going and fills the cache for
// the next call).
function createHandler({ env = process.env, deps = {} } = {}) {
  return async (req, res) => {
    res.set('Cache-Control', 'public, max-age=15');
    const opts = parseOptions(req.query, env);
    if (opts.error) return res.status(400).json(errorWidget(opts.error));
    try {
      const widget = await withTimeout(
        cache.getOrFetch(cacheKey(opts), () => buildWidget(opts, deps), CACHE_MS),
        BUDGET_MS,
        'Loading',
      );
      return res.json(widget);
    } catch (err) {
      res.set('Cache-Control', 'no-cache');
      return res.json(errorWidget(/too long/.test(err.message) ? 'Stat Scraps is slow to load this. Trying again shortly.' : 'Could not load this right now.'));
    }
  };
}

module.exports = { createHandler, buildWidget, parseOptions, pickLeagueGames, choosePoll, gameItem, errorWidget, startText };
