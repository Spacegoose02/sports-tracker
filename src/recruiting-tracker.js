// Commitment tracker for recruiting and the transfer portal. CFBD lists
// who is committed where and who is in the portal, but not when anything
// changed, so this keeps a snapshot of each player's team in SQLite and
// records every change it sees between polls as a "move": a commitment,
// a flip, a decommitment, a player entering the portal, or a portal
// player picking a new school. The Tracker tab, recruit profiles and
// recruiting alerts read those moves.
//
// The first poll of a class or portal year only takes the snapshot, so a
// new install doesn't announce thousands of old commitments.
//
// Polling costs CFBD calls (two per poll), so it runs every
// RECRUITING_POLL_MINUTES (default 240) and every
// RECRUITING_LIVE_POLL_MINUTES (default 30) during signing periods and the
// portal window. RECRUITING_TRACKER=false turns it off.

const fetch = require('node-fetch');
const db = require('./db');
const cache = require('./cache');
const news = require('./news');
const recruiting = require('./recruiting');
const { matchesSchool } = require('./schools');

const conn = db.connection;

conn.exec(`
  -- The last team seen for each recruit (their commitment) and portal
  -- player (their new school). dataset is "recruits:2027" or "portal:2027".
  CREATE TABLE IF NOT EXISTS recruiting_snapshot (
    player_key TEXT PRIMARY KEY,
    dataset TEXT NOT NULL,
    team TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS recruiting_snapshot_dataset ON recruiting_snapshot (dataset);

  -- Each change seen. to_team is '' for a decommitment or a portal entry.
  CREATE TABLE IF NOT EXISTS recruiting_moves (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    year INTEGER NOT NULL,
    player_key TEXT NOT NULL,
    name TEXT NOT NULL,
    position TEXT,
    stars INTEGER,
    rating REAL,
    rank INTEGER,
    school TEXT,
    hometown TEXT,
    from_team TEXT NOT NULL DEFAULT '',
    to_team TEXT NOT NULL DEFAULT '',
    detected_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (player_key, kind, to_team)
  );
  CREATE INDEX IF NOT EXISTS recruiting_moves_time ON recruiting_moves (detected_at);
`);

const KINDS = ['commit', 'flip', 'decommit', 'portal_entry', 'portal_commit'];

// ---- Signing periods and the portal window -------------------------------

// The first given weekday (0 = Sunday) of a month, as a UTC date.
function firstWeekday(year, month, weekday) {
  const d = new Date(Date.UTC(year, month, 1));
  d.setUTCDate(1 + ((weekday - d.getUTCDay() + 7) % 7));
  return d;
}

// Midnight Eastern (UTC-5 all winter, when every window falls) on a date.
function easternMidnight(year, month, day) {
  return new Date(Date.UTC(year, month, day, 5));
}

// The football windows for the cycle that starts in the fall of `year`:
// the early signing period (first Wednesday of December, three days), the
// FBS transfer portal window (January 2 to 16) and National Signing Day
// (first Wednesday of February). RECRUITING_WINDOWS_JSON replaces them
// with a JSON array of { "kind", "label", "start", "end" } (ISO dates).
function windowsForCycle(year) {
  const early = firstWeekday(year, 11, 3);
  const nsd = firstWeekday(year + 1, 1, 3);
  const at = (d, days) => ({
    start: easternMidnight(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).toISOString(),
    end: easternMidnight(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days).toISOString(),
  });
  return [
    { kind: 'signing', label: 'Early signing period', ...at(early, 3) },
    {
      kind: 'portal',
      label: 'Transfer portal window',
      start: easternMidnight(year + 1, 0, 2).toISOString(),
      end: easternMidnight(year + 1, 0, 17).toISOString(),
    },
    { kind: 'signing', label: 'National Signing Day', ...at(nsd, 1) },
  ];
}

function allWindows(now = new Date(), env = process.env) {
  if (env.RECRUITING_WINDOWS_JSON) {
    try {
      const parsed = JSON.parse(env.RECRUITING_WINDOWS_JSON);
      if (Array.isArray(parsed)) {
        return parsed.filter((w) => w && Date.parse(w.start) && Date.parse(w.end))
          .map((w) => ({ kind: w.kind === 'portal' ? 'portal' : 'signing', label: String(w.label || 'Live window'), start: w.start, end: w.end }));
      }
    } catch (err) {
      console.error('[recruiting] RECRUITING_WINDOWS_JSON is not valid JSON, using the default windows:', err.message);
    }
  }
  const y = now.getUTCFullYear();
  return [...windowsForCycle(y - 1), ...windowsForCycle(y)];
}

// { live, next }: the window open right now (or null) and the next one
// opening within 60 days (or null).
function windowStatus(now = new Date(), env = process.env) {
  const t = now.getTime();
  const windows = allWindows(now, env).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const live = windows.find((w) => Date.parse(w.start) <= t && t < Date.parse(w.end)) || null;
  const next = windows.find((w) => Date.parse(w.start) > t && Date.parse(w.start) - t < 60 * 24 * 60 * 60 * 1000) || null;
  return { live, next };
}

// ---- Snapshots and moves ----------------------------------------------------

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function recruitKey(year, r) {
  return `r:${year}:${r.id ? r.id : slug(`${r.name}|${r.school}`)}`;
}

function portalKey(year, p) {
  return `p:${year}:${slug(`${p.name}|${p.origin}`)}`;
}

function hometown(r) {
  return [r.city, r.state].filter(Boolean).join(', ') || null;
}

// Compares a class with the last snapshot. `previous` maps player_key to
// the team last seen ('' for uncommitted); null means there is no snapshot
// yet, so nothing counts as a move. Returns { moves, snapshot }.
function diffRecruits(year, rows, previous) {
  const moves = [];
  const snapshot = new Map();
  rows.forEach((r) => {
    const key = recruitKey(year, r);
    const team = r.committedTo || '';
    snapshot.set(key, team);
    if (!previous || !previous.has(key)) return;
    const before = previous.get(key);
    if (before === team) return;
    let kind;
    if (!before) kind = 'commit';
    else if (!team) kind = 'decommit';
    else kind = 'flip';
    moves.push({
      kind, year, playerKey: key, name: r.name, position: r.position, stars: r.stars, rating: r.rating,
      rank: r.rank, school: r.school, hometown: hometown(r), fromTeam: before || null, toTeam: team || null,
    });
  });
  return { moves, snapshot };
}

function diffPortal(year, rows, previous) {
  const moves = [];
  const snapshot = new Map();
  rows.forEach((p) => {
    const key = portalKey(year, p);
    const team = p.destination || '';
    snapshot.set(key, team);
    if (!previous) return;
    const base = {
      year, playerKey: key, name: p.name, position: p.position, stars: p.stars, rating: p.rating,
      rank: null, school: null, hometown: null, fromTeam: p.origin || null,
    };
    if (!previous.has(key)) {
      moves.push({ ...base, kind: 'portal_entry', toTeam: null });
      if (team) moves.push({ ...base, kind: 'portal_commit', toTeam: team });
      return;
    }
    const before = previous.get(key);
    if (team && team !== before) moves.push({ ...base, kind: 'portal_commit', toTeam: team });
  });
  return { moves, snapshot };
}

function loadSnapshot(dataset) {
  const rows = conn.prepare('SELECT player_key, team FROM recruiting_snapshot WHERE dataset = ?').all(dataset);
  if (!rows.length) return null;
  return new Map(rows.map((r) => [r.player_key, r.team]));
}

const insertMove = conn.prepare(`
  INSERT OR IGNORE INTO recruiting_moves
    (kind, year, player_key, name, position, stars, rating, rank, school, hometown, from_team, to_team, detected_at)
  VALUES (@kind, @year, @playerKey, @name, @position, @stars, @rating, @rank, @school, @hometown, @fromTeam, @toTeam, @detectedAt)
`);
const upsertSnapshot = conn.prepare(`
  INSERT INTO recruiting_snapshot (player_key, dataset, team, updated_at) VALUES (?, ?, ?, datetime('now'))
  ON CONFLICT(player_key) DO UPDATE SET team = excluded.team, dataset = excluded.dataset, updated_at = excluded.updated_at
`);

// Saves the snapshot and the moves; returns only the moves that are new
// (a player who flips back and forth is recorded once per school).
const saveDiff = conn.transaction((dataset, { moves, snapshot }, detectedAt) => {
  snapshot.forEach((team, key) => upsertSnapshot.run(key, dataset, team));
  return moves.filter((m) => insertMove.run({
    ...m,
    fromTeam: m.fromTeam || '',
    toTeam: m.toTeam || '',
    stars: m.stars === undefined ? null : m.stars,
    rating: m.rating === undefined ? null : m.rating,
    rank: m.rank === undefined ? null : m.rank,
    position: m.position || null,
    school: m.school || null,
    hometown: m.hometown || null,
    detectedAt,
  }).changes === 1);
});

// Runs one dataset through the diff. An empty list (CFBD hiccup, or a
// year with nothing yet) is skipped so it can't wipe the snapshot.
function record(dataset, diffFn, year, rows, now = new Date()) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const result = diffFn(year, rows, loadSnapshot(dataset));
  const stamp = now.toISOString().replace('T', ' ').slice(0, 19);
  return saveDiff(dataset, result, stamp);
}

function rowToMove(r) {
  return {
    id: r.id,
    kind: r.kind,
    year: r.year,
    name: r.name,
    position: r.position,
    stars: r.stars,
    rating: r.rating,
    rank: r.rank,
    school: r.school,
    hometown: r.hometown,
    fromTeam: r.from_team || null,
    toTeam: r.to_team || null,
    profile: r.player_key.startsWith('r:') ? 'recruit' : 'portal',
    detectedAt: `${r.detected_at.replace(' ', 'T')}Z`,
  };
}

// Newest first. kind narrows to one kind of move; name to one player.
function listMoves({ kind, name, limit = 200 } = {}) {
  const where = [];
  const args = [];
  if (kind && KINDS.includes(kind)) { where.push('kind = ?'); args.push(kind); }
  if (name) { where.push('name = ? COLLATE NOCASE'); args.push(String(name)); }
  const n = Math.max(1, Math.min(500, Number(limit) || 200));
  return conn.prepare(`
    SELECT * FROM recruiting_moves ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY detected_at DESC, id DESC LIMIT ${n}
  `).all(...args).map(rowToMove);
}

// ---- Poller ----------------------------------------------------------------

async function pollOnce({ now = new Date(), onMoves } = {}) {
  if (!recruiting.hasCfbd()) return [];
  const year = recruiting.defaultYear(now);
  const found = [];
  const steps = [
    [`recruits:${year}`, diffRecruits, () => recruiting.getAllRecruits(year)],
    [`portal:${year}`, diffPortal, () => recruiting.getPortal(year)],
  ];
  for (const [dataset, diffFn, load] of steps) {
    try {
      found.push(...record(dataset, diffFn, year, await load(), now));
    } catch (err) {
      console.warn(`[recruiting] ${dataset} poll failed:`, err.message);
    }
  }
  if (found.length && onMoves) {
    try {
      await onMoves(found);
    } catch (err) {
      console.warn('[recruiting] move alerts failed:', err.message);
    }
  }
  return found;
}

function pollMinutes(now = new Date(), env = process.env) {
  const live = windowStatus(now, env).live;
  const value = Number(live ? env.RECRUITING_LIVE_POLL_MINUTES : env.RECRUITING_POLL_MINUTES);
  return Number.isFinite(value) && value >= 5 ? value : (live ? 30 : 240);
}

function start({ onMoves } = {}) {
  let timer = null;
  let stopped = false;
  const tick = async () => {
    await pollOnce({ onMoves });
    if (!stopped) {
      timer = setTimeout(tick, pollMinutes() * 60 * 1000);
      timer.unref();
    }
  };
  timer = setTimeout(tick, 20 * 1000);
  timer.unref();
  return () => { stopped = true; clearTimeout(timer); };
}

// ---- Profiles ----------------------------------------------------------------

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// Headlines that mention the player, from a Google News search.
async function playerNews(name) {
  if (!name) return [];
  const last = name.trim().split(/\s+/).pop().toLowerCase();
  return cache.getOrFetch(`recruiting:player-news:${name.toLowerCase()}`, async () => {
    const q = encodeURIComponent(`"${name}" football when:90d`);
    try {
      const res = await fetch(`https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`, {
        timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CFBTrackerBot/1.0)' },
      });
      if (!res.ok) throw new Error(`${res.status}`);
      return news.parseRss(await res.text(), 'News')
        .filter((i) => String(i.title || '').toLowerCase().includes(last))
        .slice(0, 8);
    } catch (err) {
      console.warn('[recruiting] player news failed:', err.message);
      return [];
    }
  }, 30 * 60 * 1000);
}

// Where to look for what CFBD doesn't have (NIL values, predictions).
function outsideLinks(name) {
  const q = (site) => `https://www.google.com/search?q=${encodeURIComponent(`${name} site:${site}`)}`;
  return [
    { label: 'On3 (NIL and predictions)', url: q('on3.com') },
    { label: '247Sports (Crystal Ball)', url: q('247sports.com') },
    { label: 'Rivals', url: q('rivals.com') },
  ];
}

// A recruit (kind "recruit", by CFBD id or name) or portal player (kind
// "portal", by name and optionally the school they left). A portal
// player's high school recruiting profile is looked up in the five
// classes before their portal year. Returns null when nobody matches.
async function getProfile({ kind, year, id, name, from }, deps = recruiting) {
  let recruit = null;
  let portal = null;
  if (kind === 'portal') {
    const rows = await deps.getPortal(year);
    portal = rows.find((p) => sameName(p.name, name) && (!from || sameName(p.origin, from)))
      || rows.find((p) => sameName(p.name, name)) || null;
    if (!portal) return null;
    for (let y = year - 1; y >= year - 5 && !recruit; y--) {
      try {
        const matches = (await deps.getAllRecruits(y)).filter((r) => sameName(r.name, portal.name));
        recruit = matches.find((r) => sameName(r.committedTo, portal.origin)) || (matches.length === 1 ? matches[0] : null);
      } catch (err) {
        if (err.code === 'NO_KEY') throw err;
      }
    }
  } else {
    const rows = await deps.getAllRecruits(year);
    recruit = (id && rows.find((r) => r.id === String(id))) || (name && rows.find((r) => sameName(r.name, name))) || null;
    if (!recruit) return null;
    try {
      const nextPortal = await deps.getPortal(recruiting.defaultYear());
      portal = nextPortal.find((p) => sameName(p.name, recruit.name) && sameName(p.origin, recruit.committedTo)) || null;
    } catch (err) {
      portal = null;
    }
  }
  const playerName = (portal && portal.name) || recruit.name;
  const headlines = await (deps.playerNews || playerNews)(playerName);
  return {
    name: playerName,
    position: (portal && portal.position) || (recruit && recruit.position) || null,
    recruit,
    portal,
    moves: listMoves({ name: playerName, limit: 20 }),
    news: headlines,
    links: outsideLinks(playerName),
  };
}

// ---- One team -----------------------------------------------------------------

// A team's class, portal arrivals and departures, and recent moves.
async function getTeamRecruiting(team, year, deps = recruiting) {
  const isTeam = (school) => !!school && (school.toLowerCase() === team.toLowerCase() || matchesSchool(school, team));
  const [recruits, portal, ranks] = await Promise.all([
    deps.getAllRecruits(year),
    deps.getPortal(year),
    deps.getClassRankings(year).catch(() => []),
  ]);
  const classRow = ranks.find((t) => isTeam(t.team)) || null;
  const commits = recruits.filter((r) => isTeam(r.committedTo));
  const avg = (rows, key) => {
    const vals = rows.map((r) => Number(r[key])).filter((v) => Number.isFinite(v) && v > 0);
    return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10000) / 10000 : null;
  };
  return {
    team: classRow ? classRow.team : team,
    year,
    classRank: classRow ? classRow.rank : null,
    classPoints: classRow ? classRow.points : null,
    commits,
    averageRating: avg(commits, 'rating'),
    averageStars: avg(commits, 'stars'),
    portalIn: portal.filter((p) => isTeam(p.destination)),
    portalOut: portal.filter((p) => isTeam(p.origin)),
    moves: listMoves({ limit: 500 }).filter((m) => isTeam(m.toTeam) || isTeam(m.fromTeam)).slice(0, 30),
  };
}

module.exports = {
  KINDS,
  getTeamRecruiting,
  windowsForCycle,
  windowStatus,
  diffRecruits,
  diffPortal,
  record,
  listMoves,
  pollOnce,
  pollMinutes,
  start,
  getProfile,
};
