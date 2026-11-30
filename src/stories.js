// Scrappy the writer: a preview on every game page before kickoff, a recap
// once it's final, and a weekly power rankings column (college football
// and the NFL, from the ratings in src/ratings.js).
//
// Same rules as the morning recap (src/recap.js): Scrappy (Claude) writes
// from the facts handed to it and nothing else, and when there's no
// ANTHROPIC_API_KEY, the call fails, or the hourly budget is spent, a plain
// version is built from the same facts so the feature always works.
//
// Stories are saved in SQLite so each is written once:
//   - a preview is rewritten when its facts change (line, injuries), at
//     most every PREVIEW_REFRESH_MS;
//   - a recap is written once the game is final and then kept;
//   - a column is written once per sport per week (weeks start Monday);
//   - a plain fallback is retried with Scrappy after PLAIN_RETRY_MS.

const crypto = require('crypto');
const { db } = require('./db');
const ds = require('./datasource');
const ratings = require('./ratings');
const { resolveSport } = require('./sports');

const DEFAULT_MODEL = 'claude-opus-5-5';
const PREVIEW_REFRESH_MS = 6 * 60 * 60 * 1000;
const PLAIN_RETRY_MS = 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

db.exec(`
  CREATE TABLE IF NOT EXISTS stories (
    key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    headline TEXT,
    body TEXT NOT NULL,
    data TEXT,
    source TEXT NOT NULL,
    facts_hash TEXT,
    created_at INTEGER NOT NULL
  );
`);
const getRow = db.prepare('SELECT * FROM stories WHERE key = ?');
const putRow = db.prepare(`INSERT INTO stories (key, kind, headline, body, data, source, facts_hash, created_at)
  VALUES (@key, @kind, @headline, @body, @data, @source, @facts_hash, @created_at)
  ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, headline = excluded.headline, body = excluded.body,
    data = excluded.data, source = excluded.source, facts_hash = excluded.facts_hash, created_at = excluded.created_at`);
const lastColumn = db.prepare("SELECT * FROM stories WHERE kind = 'power' AND key LIKE ? AND key < ? ORDER BY key DESC LIMIT 1");

function rowOut(row) {
  if (!row) return null;
  let data = null;
  try { data = row.data ? JSON.parse(row.data) : null; } catch (err) { data = null; }
  return { kind: row.kind, headline: row.headline, body: row.body, data, source: row.source, written: new Date(row.created_at).toISOString() };
}

const hashOf = (facts) => crypto.createHash('sha1').update(JSON.stringify(facts)).digest('hex');
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// ---- Game facts -----------------------------------------------------------------

const STAT_KEYS = [
  // football
  'totalYards', 'netPassingYards', 'rushingYards', 'firstDowns', 'turnovers', 'thirdDownEff', 'possessionTime', 'totalPenaltiesYards', 'sacksYardsLost',
  // basketball
  'fieldGoalPct', 'threePointFieldGoalPct', 'totalRebounds', 'assists', 'pointsInPaint', 'fastBreakPoints',
  // hockey and baseball
  'shotsTotal', 'powerPlayGoals', 'hits', 'errors',
];

function sideFacts(t) {
  if (!t) return null;
  return {
    name: t.shortName || t.name || t.abbreviation,
    fullName: t.name || null,
    rank: t.rank || null,
    record: t.record || null,
  };
}

function formLine(form) {
  return (form && form.games ? form.games : []).slice(0, 5)
    .map((g) => [g.result, g.score, g.atVs, g.opponent].filter(Boolean).join(' '));
}

function leaderLines(group) {
  return ((group && group.categories) || []).filter((c) => c.athlete && c.value)
    .slice(0, 4).map((c) => `${c.name}: ${c.athlete}${c.position ? ` (${c.position})` : ''}, ${c.value}`);
}

// The facts a preview or recap is written from, or null while a game is
// live (or has no teams yet). Exposed for tests.
function gameFacts(summary, sportLabel) {
  if (!summary || !summary.status) return null;
  const state = summary.status.state;
  const kind = state === 'pre' ? 'preview' : state === 'post' && summary.status.completed ? 'recap' : null;
  if (!kind) return null;
  const teams = summary.teams || [];
  const home = teams.find((t) => t.homeAway === 'home');
  const away = teams.find((t) => t.homeAway === 'away');
  if (!home || !away || !home.id || !away.id) return null;
  const byTeam = (list, t) => (list || []).find((x) => String(x.teamId) === String(t.id)
    || x.team === t.name || x.team === t.abbreviation || x.team === t.shortName);
  const leadersOf = (t) => leaderLines((summary.leaders || []).find((l) => l.team === t.name));
  const gi = summary.gameInfo || {};
  const facts = {
    kind,
    sport: sportLabel || summary.sport,
    date: summary.date || null,
    venue: summary.venue || gi.venue || null,
    city: [gi.city, gi.state].filter(Boolean).join(', ') || null,
    tv: summary.broadcast || null,
    away: sideFacts(away),
    home: sideFacts(home),
  };
  if (kind === 'preview') {
    const odds = summary.odds;
    if (odds && (odds.homeSpread !== null || odds.overUnder !== null)) {
      const spread = num(odds.homeSpread);
      facts.line = {
        favorite: spread === null || spread === 0 ? null : spread < 0 ? facts.home.name : facts.away.name,
        points: spread === null ? null : Math.abs(spread),
        overUnder: num(odds.overUnder),
        details: odds.details || null,
      };
    }
    if (summary.predictor) {
      facts.winChance = {
        [facts.home.name]: Math.round(summary.predictor.home * 100),
        [facts.away.name]: Math.round(summary.predictor.away * 100),
        source: summary.predictor.source,
      };
    }
    facts.recentForm = {
      [facts.away.name]: formLine(byTeam(summary.recentForm, away)),
      [facts.home.name]: formLine(byTeam(summary.recentForm, home)),
    };
    facts.injuries = {};
    [away, home].forEach((t) => {
      const list = (byTeam(summary.injuries, t) || {}).players || [];
      const notable = list.filter((p) => /out|doubtful|questionable/i.test(p.status || '')).slice(0, 5)
        .map((p) => `${p.name}${p.position ? ` (${p.position})` : ''}: ${p.status}${p.injury ? `, ${p.injury}` : ''}`);
      if (notable.length) facts.injuries[sideFacts(t).name] = notable;
    });
    facts.seasonLeaders = { [facts.away.name]: leadersOf(away), [facts.home.name]: leadersOf(home) };
    const w = gi.weather;
    if (w && !gi.indoor) facts.weather = [w.temperatureF !== null ? `${w.temperatureF}°F` : null, w.conditions, w.precipitationChance ? `${w.precipitationChance}% chance of rain` : null].filter(Boolean).join(', ');
    if (summary.seasonSeries && summary.seasonSeries.summary) facts.seasonSeries = summary.seasonSeries.summary;
  } else {
    const hs = num(home.score); const as = num(away.score);
    facts.final = { [facts.away.name]: as, [facts.home.name]: hs };
    facts.winner = hs > as ? facts.home.name : as > hs ? facts.away.name : null;
    facts.byPeriod = { [facts.away.name]: away.linescores || [], [facts.home.name]: home.linescores || [] };
    facts.gameLeaders = { [facts.away.name]: leadersOf(away), [facts.home.name]: leadersOf(home) };
    const box = (summary.boxscore && summary.boxscore.teams) || [];
    facts.teamStats = {};
    [away, home].forEach((t) => {
      const row = box.find((b) => String(b.teamId) === String(t.id) || b.team === t.name);
      if (!row) return;
      const picked = row.stats.filter((s) => STAT_KEYS.includes(s.key));
      facts.teamStats[sideFacts(t).name] = (picked.length ? picked : row.stats.slice(0, 8)).map((s) => `${s.name}: ${s.value}`);
    });
    facts.biggestPlays = (summary.wpSwings || []).slice(0, 3).map((s) => s.text).filter(Boolean);
    const odds = summary.odds;
    if (odds && num(odds.homeSpread) !== null && hs !== null && as !== null) {
      const cover = (hs - as) + num(odds.homeSpread);
      facts.againstTheSpread = cover === 0 ? 'push' : `${cover > 0 ? facts.home.name : facts.away.name} covered`;
    }
  }
  return facts;
}

// ---- Plain versions (no Claude) ---------------------------------------------------

const rankName = (t) => `${t.rank ? `#${t.rank} ` : ''}${t.name}`;
const withRecord = (t) => `${rankName(t)}${t.record ? ` (${t.record})` : ''}`;

function plainGameStory(f) {
  const paras = [];
  if (f.kind === 'preview') {
    const where = f.venue ? ` at ${f.venue}` : '';
    paras.push(`${withRecord(f.away)} visits ${withRecord(f.home)}${where}${f.tv ? `, on ${f.tv}` : ''}.`);
    const bits = [];
    if (f.line && f.line.favorite && f.line.points) bits.push(`${f.line.favorite} is favored by ${f.line.points}`);
    if (f.line && f.line.overUnder) bits.push(`the total is ${f.line.overUnder}`);
    if (f.winChance) {
      const fav = f.winChance[f.home.name] >= f.winChance[f.away.name] ? f.home.name : f.away.name;
      bits.push(`${f.winChance.source || 'ESPN'} gives ${fav} a ${f.winChance[fav]}% chance`);
    }
    if (bits.length) paras.push(`${bits.join(', ')}.`.replace(/^./, (c) => c.toUpperCase()));
    const form = [f.away.name, f.home.name].map((n) => {
      const list = (f.recentForm || {})[n] || [];
      const wins = list.filter((x) => /^W/.test(x)).length;
      return list.length ? `${n} is ${wins}-${list.length - wins} in its last ${list.length}` : null;
    }).filter(Boolean);
    if (form.length) paras.push(`${form.join('; ')}.`);
    const hurt = Object.entries(f.injuries || {}).map(([team, list]) => `${team}: ${list.slice(0, 3).join('; ')}`);
    if (hurt.length) paras.push(`Injury report. ${hurt.join('. ')}.`);
    return { headline: `Preview: ${rankName(f.away)} at ${rankName(f.home)}`, body: paras.join('\n\n') };
  }
  const a = f.final[f.away.name]; const h = f.final[f.home.name];
  const winner = f.winner;
  const loser = winner === f.home.name ? f.away.name : f.home.name;
  const high = Math.max(a, h); const low = Math.min(a, h);
  paras.push(winner ? `${winner} beat ${loser} ${high}-${low}${f.venue ? ` at ${f.venue}` : ''}.` : `${f.away.name} and ${f.home.name} finished tied at ${a}.`);
  const leaders = Object.entries(f.gameLeaders || {}).map(([team, list]) => (list.length ? `${team}: ${list.slice(0, 2).join('; ')}` : null)).filter(Boolean);
  if (leaders.length) paras.push(`Leaders. ${leaders.join('. ')}.`);
  if (f.biggestPlays && f.biggestPlays.length) paras.push(`Biggest swing: ${f.biggestPlays[0]}`);
  if (f.againstTheSpread) paras.push(`Against the spread: ${f.againstTheSpread}.`);
  return { headline: winner ? `${winner} ${high}, ${loser} ${low}` : `${f.away.name} ${a}, ${f.home.name} ${h}`, body: paras.join('\n\n') };
}

function plainBlurb(t) {
  const bits = [];
  if (t.lastGame) bits.push(`${t.lastGame.outcome === 'W' ? 'Beat' : t.lastGame.outcome === 'L' ? 'Lost to' : 'Tied'} ${t.lastGame.opponent} ${t.lastGame.score}`);
  if (t.nextGame) bits.push(`next: ${t.nextGame.neutral ? 'vs' : t.nextGame.home ? 'vs' : 'at'} ${t.nextGame.opponent}`);
  bits.push(`rated ${t.rating > 0 ? '+' : ''}${t.rating} (offense #${t.offenseRank}, defense #${t.defenseRank})`);
  return `${bits.join('; ')}.`.replace(/^./, (c) => c.toUpperCase());
}

// ---- Prompts ------------------------------------------------------------------------

const GUARDRAILS = `Write from the facts you are given and nothing else. Never add scores, players, injuries, quotes, history or storylines that aren't in the facts: the season is in progress and memory goes stale. If a fact isn't there, leave it out rather than guess. Don't state kickoff times (the page shows them in the reader's time zone). No markdown, bullets, headings or links: plain paragraphs separated by a blank line.`;

const GAME_PROMPT = `You are Scrappy, the raccoon mascot and staff writer of Stat Scraps, a free sports site. You write the short preview that sits on a game's page before kickoff, and the recap that replaces it once the game is final.

${GUARDRAILS}

- headline: at most 70 characters. A recap headline leads with the result; a preview headline with what's at stake.
- story: 120 to 200 words in 2 to 4 short paragraphs.
- A preview covers both teams' form, the matchup the facts point to (leaders, injuries), and the line or win chance if given. End with one line on what to watch.
- A recap leads with the result and how it happened (by period, the biggest plays given), then the standout performers and a stat or two that explains it. Mention the spread result only if given, in one short clause.
- Upbeat and a little scrappy, fair to both teams, never mean.`;

const POWER_PROMPT = `You are Scrappy, the raccoon mascot and staff writer of Stat Scraps, a free sports site. Every week you write a power rankings column. The order is already set by the site's ratings model; you write the words, you don't change the order.

${GUARDRAILS}

- headline: at most 70 characters.
- intro: 2 or 3 sentences on the week's biggest moves, from the facts (rank changes, results).
- blurbs: one per team, in the order given, keyed by the team's id. Each 1 or 2 sentences (at most 40 words): last result, what the ratings say, what's next. Mention a rank change when it's 3 spots or more.
- Upbeat and a little scrappy, never mean about any team.`;

const GAME_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string', description: 'At most 70 characters.' },
    story: { type: 'string', description: 'Plain paragraphs separated by a blank line, 120 to 200 words.' },
  },
  required: ['headline', 'story'],
  additionalProperties: false,
};

const POWER_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    intro: { type: 'string' },
    blurbs: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, blurb: { type: 'string' } },
        required: ['id', 'blurb'],
        additionalProperties: false,
      },
    },
  },
  required: ['headline', 'intro', 'blurbs'],
  additionalProperties: false,
};

// ---- Writer -----------------------------------------------------------------------

function createWriter({ env = process.env, client = null, logger = console, now = Date.now } = {}) {
  const enabled = Boolean(client || env.ANTHROPIC_API_KEY);
  const model = env.SCRAPPY_MODEL || DEFAULT_MODEL;
  // Crawlers can open hundreds of old game pages; past this many stories
  // an hour, pages get the plain version (retried later).
  const perHour = Number(env.STORIES_PER_HOUR) > 0 ? Number(env.STORIES_PER_HOUR) : 60;
  const recent = [];
  let anthropic = client;
  function getClient() {
    if (!anthropic) {
      const Anthropic = require('@anthropic-ai/sdk');
      anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 90 * 1000, maxRetries: 2 });
    }
    return anthropic;
  }
  function budgetLeft() {
    const t = now();
    while (recent.length && t - recent[0] > HOUR) recent.shift();
    return recent.length < perHour;
  }

  async function ask(system, facts, schema, maxTokens) {
    recent.push(now());
    const response = await getClient().beta.messages.create({
      model,
      max_tokens: maxTokens,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: `Facts, as JSON:\n${JSON.stringify(facts)}` }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    if (response.stop_reason !== 'end_turn') throw new Error(`stop_reason ${response.stop_reason}`);
    return JSON.parse(response.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
  }

  async function gameStory(facts) {
    const plain = { ...plainGameStory(facts), source: 'basic' };
    if (!enabled || !budgetLeft()) return plain;
    try {
      const out = await ask(GAME_PROMPT, facts, GAME_SCHEMA, 4000);
      const headline = String(out.headline || '').trim().slice(0, 120);
      const body = String(out.story || '').trim().slice(0, 3000);
      if (!headline || !body) throw new Error('empty story');
      return { headline, body, source: 'scrappy' };
    } catch (err) {
      logger.warn(`[stories] Scrappy couldn't write the ${facts.kind}, using the plain one: ${err.status || ''} ${err.message}`);
      return plain;
    }
  }

  async function powerColumn(facts) {
    const plain = {
      headline: `${facts.league} power rankings`,
      intro: `The top ${facts.teams.length} by the Stat Scraps ratings, with what each team did last and what's next.`,
      blurbs: Object.fromEntries(facts.teams.map((t) => [t.id, plainBlurb(t)])),
      source: 'basic',
    };
    if (!enabled || !budgetLeft()) return plain;
    try {
      const out = await ask(POWER_PROMPT, facts, POWER_SCHEMA, 12000);
      const blurbs = {};
      (out.blurbs || []).forEach((b) => { if (b && b.id && b.blurb) blurbs[String(b.id)] = String(b.blurb).trim().slice(0, 400); });
      // Any team Scrappy skipped gets the plain line.
      facts.teams.forEach((t) => { if (!blurbs[t.id]) blurbs[t.id] = plain.blurbs[t.id]; });
      const headline = String(out.headline || '').trim().slice(0, 120) || plain.headline;
      const intro = String(out.intro || '').trim().slice(0, 1200) || plain.intro;
      return { headline, intro, blurbs, source: 'scrappy' };
    } catch (err) {
      logger.warn(`[stories] Scrappy couldn't write the power rankings, using the plain ones: ${err.status || ''} ${err.message}`);
      return plain;
    }
  }

  return { enabled, model, gameStory, powerColumn };
}

// ---- Stories -------------------------------------------------------------------------

// Monday (UTC) of the week a time falls in, as "YYYY-MM-DD".
function weekKey(t = Date.now()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

function createStories({ env = process.env, client = null, logger = console, now = Date.now, deps = {} } = {}) {
  const writer = createWriter({ env, client, logger, now });
  const getSummary = deps.getGameSummary || ((id, sport) => ds.getGameSummary(id, 'espn', sport));
  const getRatings = deps.getRatings || ratings.getRatings;
  const inflight = new Map();

  function once(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = fn().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  // Whether a saved story can be served as it is.
  function fresh(row, factsHash, kind) {
    if (!row) return false;
    const age = now() - row.created_at;
    if (row.source === 'basic' && writer.enabled && age > PLAIN_RETRY_MS) return false;
    if (kind === 'recap') return row.kind === 'recap';
    if (kind === 'preview') return row.kind === 'preview' && (row.facts_hash === factsHash || age < PREVIEW_REFRESH_MS);
    return true;
  }

  async function forGame(eventId, sportKey) {
    const sport = resolveSport(sportKey);
    const summary = await getSummary(eventId, sport.key);
    const facts = gameFacts(summary, sport.label);
    if (!facts) return { available: false, reason: 'live-or-missing' };
    const key = `game:${sport.key}:${eventId}`;
    const hash = hashOf(facts);
    const row = getRow.get(key);
    if (fresh(row, hash, facts.kind)) return { available: true, ...rowOut(row) };
    return once(key, async () => {
      const written = await writer.gameStory(facts);
      putRow.run({ key, kind: facts.kind, headline: written.headline, body: written.body, data: null, source: written.source, facts_hash: hash, created_at: now() });
      return { available: true, ...rowOut(getRow.get(key)) };
    });
  }

  async function powerRankings(sportKey) {
    const sport = resolveSport(sportKey);
    if (!sport || !sport.ratings) throw Object.assign(new Error('No power rankings for this sport'), { status: 404 });
    const week = weekKey(now());
    const key = `power:${sport.key}:${week}`;
    const row = getRow.get(key);
    if (fresh(row, null, 'power')) return { available: true, week, ...rowOut(row) };
    return once(key, async () => {
      const data = await getRatings({ sport: sport.key });
      if (!data || !data.available) return { available: false, reason: 'no-games' };
      const size = sport.key === 'nfl' ? 32 : 25;
      const prev = rowOut(lastColumn.get(`power:${sport.key}:%`, key));
      const prevRank = new Map(((prev && prev.data && prev.data.season === data.season && prev.data.teams) || []).map((t) => [t.id, t.rank]));
      const teams = data.teams.slice(0, size).map((t) => ({
        id: t.id,
        rank: t.rank,
        lastWeek: prevRank.get(t.id) || null,
        name: t.name,
        abbreviation: t.abbreviation,
        logo: t.logo,
        conference: t.conference,
        record: t.record ? `${t.record.w}-${t.record.l}${t.record.t ? `-${t.record.t}` : ''}` : null,
        rating: t.rating,
        offenseRank: t.offenseRank,
        defenseRank: t.defenseRank,
        playoffPct: t.playoffPct,
        lastGame: t.lastGame,
        nextGame: t.nextGame,
      }));
      const facts = {
        league: sport.label,
        season: data.season,
        week,
        teams: teams.map(({ logo, abbreviation, ...t }) => t),
        droppedOut: [...prevRank.keys()].filter((id) => !teams.some((t) => t.id === id))
          .map((id) => (data.teams.find((t) => t.id === id) || {}).name).filter(Boolean),
      };
      const written = await writer.powerColumn(facts);
      const stored = { season: data.season, teams: teams.map((t) => ({ ...t, blurb: written.blurbs[t.id] })) };
      putRow.run({ key, kind: 'power', headline: written.headline, body: written.intro, data: JSON.stringify(stored), source: written.source, facts_hash: null, created_at: now() });
      return { available: true, week, ...rowOut(getRow.get(key)) };
    });
  }

  return { enabled: writer.enabled, forGame, powerRankings };
}

// A game's saved preview or recap, without writing one (server-rendered
// game pages show it when there is one).
function savedGameStory(eventId, sportKey) {
  const sport = resolveSport(sportKey);
  return sport ? rowOut(getRow.get(`game:${sport.key}:${eventId}`)) : null;
}

module.exports = {
  createStories,
  savedGameStory,
  createWriter,
  gameFacts,
  plainGameStory,
  plainBlurb,
  weekKey,
  GAME_SCHEMA,
  POWER_SCHEMA,
};
