// Coaching carousel tracker (/coaching.html): college football head coach
// firings, resignations, retirements, interim coaches and hires, one entry
// per school per cycle.
//
// Three sources feed it:
//
//   1. ESPN rosters. Every FBS team's roster names its head coach. A
//      snapshot of those names is kept in SQLite, and when a name changes
//      between polls the school gets an entry ("ESPN now lists ..."). This
//      is the confirmation: ESPN changes it once a hire is official.
//   2. Headlines. College football news and a Google News search for
//      coaching changes, matched against a few careful patterns ("Virginia
//      Tech fires Brent Pry", "Florida hires ... as head coach"). A firing
//      or resignation opens an entry as soon as it is reported, with the
//      outgoing coach taken from the snapshot; a hire fills it. Every
//      headline used is kept on the entry as its source.
//   3. Admin. When signed in to Admin, the page can add, correct or remove
//      any entry. An entry an admin has saved is locked: the automatic
//      sources still add headlines to it but no longer change its fields.
//
// A "cycle" is named for the season it follows: firings from August 2026
// through hires in the winter belong to the 2026 cycle.
//
// Polling costs one roster call per FBS team (cached for an hour), so it
// runs every COACHING_POLL_MINUTES (default 360), and every
// COACHING_BUSY_POLL_MINUTES (default 60) from November through January,
// when most changes happen. COACHING_TRACKER=false turns it off.

const fetch = require('node-fetch');
const db = require('./db');
const cache = require('./cache');
const news = require('./news');

const conn = db.connection;

conn.exec(`
  -- The head coach ESPN last listed for each FBS team.
  CREATE TABLE IF NOT EXISTS coaching_snapshot (
    team_id TEXT PRIMARY KEY,
    team TEXT NOT NULL,
    coach TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- One school's change in one cycle. status is open (searching) or
  -- filled; departure is fired, resigned, retired, left or other.
  CREATE TABLE IF NOT EXISTS coaching_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cycle INTEGER NOT NULL,
    team_id TEXT NOT NULL,
    team TEXT NOT NULL,
    conference TEXT,
    outgoing TEXT,
    departure TEXT,
    departed_to TEXT,
    departed_at TEXT,
    interim TEXT,
    incoming TEXT,
    hired_at TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    note TEXT,
    source TEXT NOT NULL DEFAULT 'espn',
    locked INTEGER NOT NULL DEFAULT 0,
    links TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (cycle, team_id)
  );
  CREATE INDEX IF NOT EXISTS coaching_changes_cycle ON coaching_changes (cycle, updated_at);
`);

const DEPARTURES = ['fired', 'resigned', 'retired', 'left', 'other'];
const STATUSES = ['open', 'filled'];
const MAX_LINKS = 8;

// The cycle a date belongs to: August starts a new one.
function cycleFor(now = new Date()) {
  const d = new Date(now);
  return d.getUTCMonth() >= 7 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
}

function stamp(now = new Date()) {
  return new Date(now).toISOString().replace('T', ' ').slice(0, 19);
}

// "Brent Pry", "brent pry", "Brent Pry Jr." all compare equal.
function nameKey(name) {
  return String(name || '').toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, '')
    .replace(/[^a-z]+/g, ' ')
    .trim();
}

function sameName(a, b) {
  const x = nameKey(a);
  return !!x && x === nameKey(b);
}

function lastName(name) {
  const parts = nameKey(name).split(' ').filter(Boolean);
  return parts[parts.length - 1] || '';
}

// ---- Entries ---------------------------------------------------------------

function rowToEntry(r) {
  let links = [];
  try { links = JSON.parse(r.links || '[]'); } catch (err) { links = []; }
  const iso = (s) => (s ? `${String(s).replace(' ', 'T')}Z` : null);
  return {
    id: r.id,
    cycle: r.cycle,
    teamId: r.team_id,
    team: r.team,
    conference: r.conference || null,
    outgoing: r.outgoing || null,
    departure: r.departure || null,
    departedTo: r.departed_to || null,
    departedAt: iso(r.departed_at),
    interim: r.interim || null,
    incoming: r.incoming || null,
    hiredAt: iso(r.hired_at),
    status: r.status,
    note: r.note || null,
    source: r.source,
    locked: !!r.locked,
    links,
    updatedAt: iso(r.updated_at),
  };
}

function getEntry(cycle, teamId) {
  const r = conn.prepare('SELECT * FROM coaching_changes WHERE cycle = ? AND team_id = ?').get(cycle, String(teamId));
  return r ? rowToEntry(r) : null;
}

function getEntryById(id) {
  const r = conn.prepare('SELECT * FROM coaching_changes WHERE id = ?').get(Number(id));
  return r ? rowToEntry(r) : null;
}

const FIELDS = ['team', 'conference', 'outgoing', 'departure', 'departedTo', 'departedAt', 'interim', 'incoming', 'hiredAt', 'status', 'note', 'source', 'locked'];
const COLUMN = {
  departedTo: 'departed_to', departedAt: 'departed_at', hiredAt: 'hired_at',
};

// Creates or updates one school's entry. `fields` only sets what it names.
// An admin-locked entry ignores automatic updates (force skips that).
function upsertEntry(cycle, teamId, fields, { now = new Date(), force = false, link } = {}) {
  const existing = getEntry(cycle, teamId);
  const t = stamp(now);
  if (!existing) {
    if (!fields.team) return null;
    conn.prepare('INSERT INTO coaching_changes (cycle, team_id, team, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(cycle, String(teamId), fields.team, t, t);
  }
  const current = existing || getEntry(cycle, teamId);
  const sets = [];
  const args = [];
  if (!current.locked || force) {
    FIELDS.forEach((f) => {
      if (!(f in fields)) return;
      let v = fields[f];
      if (f === 'locked') v = v ? 1 : 0;
      else if ((f === 'departedAt' || f === 'hiredAt') && v) v = stamp(v);
      else if (v === undefined || v === '') v = null;
      sets.push(`${COLUMN[f] || f} = ?`);
      args.push(v);
    });
  }
  if (link && link.url) {
    const links = current.links.filter((l) => l.url !== link.url);
    links.unshift({ title: link.title || null, url: link.url, source: link.source || null, date: link.date || null });
    sets.push('links = ?');
    args.push(JSON.stringify(links.slice(0, MAX_LINKS)));
  }
  if (!sets.length) return current;
  sets.push('updated_at = ?');
  args.push(t);
  conn.prepare(`UPDATE coaching_changes SET ${sets.join(', ')} WHERE id = ?`).run(...args, current.id);
  return getEntryById(current.id);
}

function deleteEntry(id) {
  return conn.prepare('DELETE FROM coaching_changes WHERE id = ?').run(Number(id)).changes === 1;
}

// Newest first. status narrows to open or filled; team to schools whose
// name contains it; conference to one conference.
function listEntries({ cycle = cycleFor(), status, team, conference } = {}) {
  let rows = conn.prepare('SELECT * FROM coaching_changes WHERE cycle = ? ORDER BY updated_at DESC, id DESC').all(cycle).map(rowToEntry);
  if (STATUSES.includes(status)) rows = rows.filter((e) => e.status === status);
  const want = String(team || '').trim().toLowerCase();
  if (want) rows = rows.filter((e) => e.team.toLowerCase().includes(want) || e.teamId === want);
  const conf = String(conference || '').trim().toLowerCase();
  if (conf) rows = rows.filter((e) => String(e.conference || '').toLowerCase() === conf);
  return rows;
}

function listCycles() {
  const have = conn.prepare('SELECT DISTINCT cycle FROM coaching_changes ORDER BY cycle DESC').all().map((r) => r.cycle);
  const now = cycleFor();
  return [...new Set([now, ...have])].sort((a, b) => b - a);
}

// ---- Snapshot (ESPN) -------------------------------------------------------

function loadSnapshot() {
  const rows = conn.prepare('SELECT team_id, team, coach FROM coaching_snapshot').all();
  return new Map(rows.map((r) => [r.team_id, { team: r.team, coach: r.coach }]));
}

function snapshotCoach(teamId) {
  const r = conn.prepare('SELECT coach FROM coaching_snapshot WHERE team_id = ?').get(String(teamId));
  return r ? r.coach || null : null;
}

function snapshotTeam(teamId) {
  const r = conn.prepare('SELECT team FROM coaching_snapshot WHERE team_id = ?').get(String(teamId));
  return r ? r.team : null;
}

// teams: [{ id, name, conference, coach }]. The first look only takes the
// snapshot. After that, a different name for a team is a change: the
// entry gets the new coach (or, if it is the interim already on file,
// stays open; before November 20 it is taken to be an interim). A missing name is an ESPN gap, not a departure, and is
// skipped. Returns the entries that changed.
function recordCoaches(teams, { now = new Date() } = {}) {
  if (!Array.isArray(teams) || !teams.length) return [];
  const previous = loadSnapshot();
  const firstLook = previous.size === 0;
  const cycle = cycleFor(now);
  const changed = [];
  const save = conn.prepare(`
    INSERT INTO coaching_snapshot (team_id, team, coach, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(team_id) DO UPDATE SET team = excluded.team, coach = excluded.coach, updated_at = excluded.updated_at
  `);
  const t = stamp(now);
  conn.transaction(() => {
    teams.forEach((team) => {
      const coach = String(team.coach || '').trim();
      if (!team.id || !coach) return;
      const before = previous.get(String(team.id));
      save.run(String(team.id), team.name, coach, t);
      if (firstLook || !before || !before.coach || sameName(before.coach, coach)) return;
      const entry = getEntry(cycle, team.id);
      const base = { team: team.name, conference: team.conference || null };
      if (entry && sameName(entry.interim, coach)) return;
      if (entry && sameName(entry.incoming, coach) && entry.status === 'filled') return;
      // During the season a new name is almost always an interim; hires
      // come once the regular season is over.
      const inSeason = now < new Date(Date.UTC(cycle, 10, 20));
      const fields = inSeason && !(entry && entry.status === 'filled')
        ? { ...base, interim: coach, status: 'open' }
        : { ...base, incoming: coach, hiredAt: now, status: 'filled' };
      if (!entry || !entry.outgoing) fields.outgoing = before.coach;
      if (!entry) fields.source = 'espn';
      const saved = upsertEntry(cycle, team.id, fields, { now });
      if (saved) changed.push(saved);
    });
  })();
  return changed;
}

// ---- Headlines -------------------------------------------------------------

// A headline about an assistant or another sport, not a football head coach.
const ASSISTANT = /\b(OC|DC|STC|NFL)\b|\b(coordinator|assistant|position coach|line coach|backs coach|receivers coach|ends coach|safeties coach|cornerbacks coach|linebackers coach|strength coach|analyst|basketball|baseball|softball|volleyball|hockey|soccer|athletic director|AD search)\b/i;
const OUT = [
  { kind: 'fired', re: /\b(fires|fired|firing|dismiss(?:es|ed)|part(?:s|ed|ing)? ways with|out as head coach|relieved of (?:his )?duties)\b/i },
  { kind: 'resigned', re: /\b(resigns|resigned|steps down|stepping down|stepped down)\b/i },
  { kind: 'retired', re: /\b(retires|retiring|retired|announces retirement|to retire)\b/i },
];
const HIRE = /\b(hires|hiring|names|tabs|lands|is finalizing (?:a )?deal with|finalizing (?:a )?deal with|agrees? to (?:a )?deal with|reach(?:es)? (?:a )?deal with|introduces)\b/i;
const PASSIVE_HIRE = /\b(named|hired as|tapped as|to be (?:the )?next)\b/i;
const INTERIM = /\binterim\b/i;
const SEARCH = /\b(coaching search|candidates|hot seat|top targets?|coaching carousel|head coach openings?|job openings?)\b/i;

// What a headline reports: { kind, verbAt, verbLen, passive } with kind
// fired, resigned, retired, hire, interim or search, or null when it isn't
// about a head coaching change. A departure headline without the word
// "coach" counts only if it names the school's coach (see applyHeadlines).
function classifyHeadline(title) {
  const text = String(title || '');
  if (ASSISTANT.test(text)) return null;
  const coachWord = /\bcoach/i.test(text);
  const hit = (kind, m, extra = {}) => ({ kind, verbAt: m.index, verbLen: m[0].length, coachWord, ...extra });
  const interim = text.match(INTERIM);
  if (interim && coachWord) return hit('interim', interim);
  for (const o of OUT) {
    const m = text.match(o.re);
    if (m) return hit(o.kind, m);
  }
  const hire = text.match(HIRE);
  if (hire && coachWord) return hit('hire', hire);
  const passive = text.match(PASSIVE_HIRE);
  if (passive && coachWord) return hit('hire', passive, { passive: true });
  const search = text.match(SEARCH);
  if (search && coachWord) return hit('search', search);
  return null;
}

const NAME_WORD = "[A-Z][A-Za-z.'-]+";
const NOT_NAME = /^(as|to|for|from|after|the|new|head|coach|of|and|with|report|reports|sources|source|per)$/i;

function cleanName(words) {
  let w = words;
  // "Alabama's Tommy Rees": drop the school.
  const owner = w.findIndex((x) => /'s?$/.test(x));
  if (owner >= 0) w = w.slice(owner + 1);
  w = w.filter((x) => !NOT_NAME.test(x.replace(/[.,:]$/, '')));
  if (w.length < 2 || w.length > 3) return null;
  return w.join(' ').replace(/[.,:]$/, '');
}

// A person's name right after the verb ("hires Brent Pry", "names
// Alabama's Tommy Rees as head coach"), or right before a passive one
// ("Matt Campbell named Penn State coach"). Null if none.
function nameAfterVerb(title, verbAt, verbLen) {
  const text = String(title || '');
  const len = verbLen || (text.slice(verbAt).match(/^\S+/) || [''])[0].length;
  const rest = text.slice(verbAt + len).replace(/^\s+(?:with\s+)?/i, '').replace(/^(?:head coach|coach)\s+/i, '');
  const m = rest.match(new RegExp(`^(${NAME_WORD}(?:\\s+${NAME_WORD}){1,3})`));
  return m ? cleanName(m[1].split(/\s+/)) : null;
}

function nameBeforeVerb(title, verbAt) {
  const before = String(title || '').slice(0, verbAt).replace(/^.*:\s*/, '').trim();
  const m = before.match(new RegExp(`(${NAME_WORD}(?:\\s+${NAME_WORD}){1,2})$`));
  return m ? cleanName(m[1].split(/\s+/)) : null;
}

// The team a headline is about: the FBS team named earliest before the
// verb (or, with after set, earliest after it). The longest name wins a
// tie, so "Michigan State" beats "Michigan". teams: [{ id, name,
// shortName, location, nickname }].
function subjectTeam(title, verbAt, teams, { after = false } = {}) {
  let best = null;
  const text = String(title || '');
  teams.forEach((t) => {
    news.teamTerms(t).forEach((term) => {
      const re = new RegExp(`(^|[^A-Za-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[^A-Za-z0-9]|$)`, 'gi');
      let m;
      while ((m = re.exec(text))) {
        const at = m.index + m[1].length;
        const ok = verbAt === undefined || (after ? at > verbAt : at < verbAt);
        if (ok && (!best || at < best.at || (at === best.at && term.length > best.len))) best = { team: t, at, len: term.length };
      }
    });
  });
  return best ? best.team : null;
}

// Does the headline name this coach (by last name)?
function mentionsCoach(title, coach) {
  const last = lastName(coach);
  return last.length >= 3 && new RegExp(`\\b${last}\\b`, 'i').test(String(title || ''));
}

// Runs headlines through the patterns and updates entries. teams carries
// each FBS team's id, names and conference. Returns the entries changed.
function applyHeadlines(items, teams, { now = new Date() } = {}) {
  const cycle = cycleFor(now);
  const changed = new Map();
  const keep = (e) => { if (e) changed.set(e.id, e); };
  const sorted = [...(items || [])].sort((a, b) => Date.parse(a.pubDate || 0) - Date.parse(b.pubDate || 0));
  sorted.forEach((item) => {
    const published = item.pubDate && Number.isFinite(Date.parse(item.pubDate)) ? new Date(item.pubDate) : now;
    if (cycleFor(published) !== cycle) return;
    const c = classifyHeadline(item.title);
    if (!c || c.kind === 'search') return;
    const team = c.passive
      ? subjectTeam(item.title, c.verbAt, teams, { after: true })
      : subjectTeam(item.title, c.verbAt, teams);
    if (!team) return;
    const link = { title: item.title, url: item.link, source: item.source, date: item.pubDate || null };
    const entry = getEntry(cycle, team.id);
    const current = snapshotCoach(team.id);
    const base = { team: team.name, conference: team.conference || null };

    if (c.kind === 'fired' || c.kind === 'resigned' || c.kind === 'retired') {
      // "Texas fires back" isn't a firing: without the word coach, the
      // headline has to name the school's coach.
      if (!c.coachWord && !mentionsCoach(item.title, current)) return;
      // A coach who already left (or the new hire) isn't news for this entry.
      if (entry && entry.status === 'filled' && entry.incoming && mentionsCoach(item.title, entry.incoming)) return;
      const fields = { ...base };
      if (!entry) Object.assign(fields, { outgoing: current, departure: c.kind, departedAt: published, status: 'open', source: 'headlines' });
      else if (!entry.departure) Object.assign(fields, { departure: c.kind, departedAt: published });
      keep(upsertEntry(cycle, team.id, fields, { now, link }));
      return;
    }

    if (c.kind === 'interim') {
      const name = nameAfterVerb(item.title, c.verbAt, c.verbLen) || nameBeforeVerb(item.title, c.verbAt);
      const fields = { ...base };
      if (!entry) Object.assign(fields, { outgoing: current, status: 'open', source: 'headlines' });
      if (name && !sameName(name, current) && (!entry || !entry.interim)) fields.interim = name;
      keep(upsertEntry(cycle, team.id, fields, { now, link }));
      return;
    }

    // A hire.
    const name = c.passive ? nameBeforeVerb(item.title, c.verbAt) : nameAfterVerb(item.title, c.verbAt, c.verbLen);
    if (!name) return;
    // The school's own coach in a hire headline is an extension or a
    // reunion story, not a change.
    if (sameName(current, name) && !entry) return;
    const fields = { ...base, incoming: name, hiredAt: published, status: 'filled' };
    if (!entry) Object.assign(fields, { outgoing: current, source: 'headlines' });
    keep(upsertEntry(cycle, team.id, fields, { now, link }));
    // A sitting FBS head coach leaving opens his old job.
    const from = [...loadSnapshot()].find(([id, snap]) => id !== String(team.id) && sameName(snap.coach, name));
    if (from) {
      const [fromId, snap] = from;
      const fromTeam = teams.find((t) => String(t.id) === fromId) || { name: snap.team };
      const old = getEntry(cycle, fromId);
      const fromFields = { team: fromTeam.name, conference: fromTeam.conference || null };
      if (!old) Object.assign(fromFields, { outgoing: name, departure: 'left', departedTo: team.name, departedAt: published, status: 'open', source: 'headlines' });
      else if (!old.departure) Object.assign(fromFields, { departure: 'left', departedTo: team.name, departedAt: published });
      keep(upsertEntry(cycle, fromId, fromFields, { now, link }));
    }
  });
  return [...changed.values()];
}

// Coaching headlines: the college football feeds plus a Google News search
// for head coach changes, newest first, each with `kind`.
const SEARCH_QUERY = 'college football "head coach" (fired OR fires OR hires OR hired OR "parts ways" OR resigns OR retires OR interim OR "coaching search")';

async function fetchSearch() {
  const url = news.googleNewsUrl(`${SEARCH_QUERY} when:7d`);
  const res = await fetch(url, { timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CFBTrackerBot/1.0)' } });
  if (!res.ok) throw new Error(`${res.status}`);
  return news.parseRss(await res.text(), 'News');
}

async function getHeadlines({ loadNews = news.getNews, search = fetchSearch } = {}) {
  return cache.getOrFetch('coaching:headlines', async () => {
    const [feeds, found] = await Promise.all([
      Promise.resolve().then(loadNews).catch(() => []),
      Promise.resolve().then(search).catch((err) => {
        console.warn('[coaching] headline search failed:', err.message);
        return [];
      }),
    ]);
    const merged = news.mergeItems([...(feeds || []), ...(found || [])], 200);
    return merged
      .map((item) => ({ ...item, kind: (classifyHeadline(item.title) || {}).kind }))
      .filter((item) => item.kind)
      .slice(0, 60);
  }, 15 * 60 * 1000);
}

// ---- FBS teams and their coaches --------------------------------------------

// Every FBS team with its conference, from the standings.
async function fbsTeams(ds = require('./datasource')) {
  const now = new Date();
  const year = now.getUTCMonth() < 7 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
  const [standings, all] = await Promise.all([
    ds.getStandings({ sport: 'cfb', group: 80, year }),
    ds.getTeams({ sport: 'cfb' }).catch(() => []),
  ]);
  const byId = new Map((all || []).map((t) => [String(t.id), t]));
  const out = [];
  (standings.conferences || []).forEach((conf) => {
    const confName = conf.abbreviation || String(conf.name || '').replace(/\s+Conference$/i, '');
    (conf.entries || []).forEach((e) => {
      if (!e.team || !e.team.id || out.some((t) => t.id === String(e.team.id))) return;
      const full = byId.get(String(e.team.id)) || {};
      out.push({
        id: String(e.team.id),
        name: full.name || e.team.name,
        shortName: full.shortName || e.team.shortName || null,
        location: full.location || null,
        nickname: full.nickname || null,
        abbreviation: full.abbreviation || e.team.abbreviation || null,
        logo: full.logo || e.team.logo || null,
        conference: confName || null,
      });
    });
  });
  return out;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const n = i++;
      out[n] = await fn(items[n]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---- Poller ----------------------------------------------------------------

async function pollOnce({ now = new Date(), deps = {} } = {}) {
  const teamsFn = deps.fbsTeams || fbsTeams;
  const rosterFn = deps.getTeamRoster || ((id) => require('./players').getTeamRoster(id, 'cfb'));
  const headlinesFn = deps.getHeadlines || getHeadlines;
  let teams = [];
  try {
    teams = await teamsFn();
  } catch (err) {
    console.warn('[coaching] FBS team list failed:', err.message);
    return [];
  }
  const changed = new Map();
  try {
    const withCoach = await mapLimit(teams, 6, async (t) => {
      try {
        const roster = await rosterFn(t.id);
        return { ...t, coach: roster && roster.coach };
      } catch (err) {
        return { ...t, coach: null };
      }
    });
    recordCoaches(withCoach, { now }).forEach((e) => changed.set(e.id, e));
  } catch (err) {
    console.warn('[coaching] roster poll failed:', err.message);
  }
  try {
    applyHeadlines(await headlinesFn(), teams, { now }).forEach((e) => changed.set(e.id, e));
  } catch (err) {
    console.warn('[coaching] headline poll failed:', err.message);
  }
  lastPoll = now.toISOString();
  return [...changed.values()];
}

let lastPoll = null;

function pollMinutes(now = new Date(), env = process.env) {
  const busy = [10, 11, 0].includes(new Date(now).getUTCMonth());
  const value = Number(busy ? env.COACHING_BUSY_POLL_MINUTES : env.COACHING_POLL_MINUTES);
  return Number.isFinite(value) && value >= 10 ? value : (busy ? 60 : 360);
}

function start({ logger = console } = {}) {
  let timer = null;
  let stopped = false;
  const tick = async () => {
    try {
      await pollOnce();
    } catch (err) {
      logger.warn('[coaching] poll failed:', err.message);
    }
    if (!stopped) {
      timer = setTimeout(tick, pollMinutes() * 60 * 1000);
      timer.unref();
    }
  };
  timer = setTimeout(tick, 45 * 1000);
  timer.unref();
  return () => { stopped = true; clearTimeout(timer); };
}

// ---- What the page and tools read --------------------------------------------

async function getCarousel({ cycle, status, team, conference } = {}, { headlines = getHeadlines } = {}) {
  const c = Number.isInteger(cycle) ? cycle : cycleFor();
  const entries = listEntries({ cycle: c, status, team, conference });
  const all = status || team || conference ? listEntries({ cycle: c }) : entries;
  let items = [];
  if (c === cycleFor()) {
    try {
      items = await headlines();
    } catch (err) {
      items = [];
    }
    const want = String(team || '').trim().toLowerCase();
    if (want) items = items.filter((i) => String(i.title || '').toLowerCase().includes(want));
  }
  return {
    cycle: c,
    cycles: listCycles(),
    counts: {
      total: all.length,
      open: all.filter((e) => e.status === 'open').length,
      filled: all.filter((e) => e.status === 'filled').length,
    },
    conferences: [...new Set(all.map((e) => e.conference).filter(Boolean))].sort(),
    entries,
    headlines: items.slice(0, 40),
    lastPoll,
    tracking: conn.prepare('SELECT COUNT(*) AS n FROM coaching_snapshot').get().n,
  };
}

// FBS teams with the head coach ESPN lists, for the admin form.
async function teamsWithCoaches(loadTeams = fbsTeams) {
  const snap = loadSnapshot();
  return (await loadTeams()).map((t) => ({
    id: t.id, name: t.name, conference: t.conference, coach: (snap.get(t.id) || {}).coach || null,
  })).sort((a, b) => a.name.localeCompare(b.name));
}

// Validates the admin form. Returns { error } or { fields }.
function readAdminForm(body) {
  const b = body || {};
  const text = (v, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const date = (v) => {
    if (!v) return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t) : undefined;
  };
  const fields = {
    outgoing: text(b.outgoing),
    departure: b.departure ? String(b.departure) : null,
    departedTo: text(b.departedTo),
    interim: text(b.interim),
    incoming: text(b.incoming),
    note: text(b.note, 300),
    status: String(b.status || ''),
  };
  if (fields.departure && !DEPARTURES.includes(fields.departure)) return { error: 'Unknown departure' };
  if (!STATUSES.includes(fields.status)) fields.status = fields.incoming ? 'filled' : 'open';
  const departedAt = date(b.departedAt);
  const hiredAt = date(b.hiredAt);
  if (departedAt === undefined || hiredAt === undefined) return { error: 'Dates must look like 2026-12-01' };
  fields.departedAt = departedAt;
  fields.hiredAt = hiredAt;
  return { fields };
}

module.exports = {
  DEPARTURES,
  STATUSES,
  cycleFor,
  classifyHeadline,
  nameAfterVerb,
  subjectTeam,
  applyHeadlines,
  recordCoaches,
  upsertEntry,
  deleteEntry,
  getEntry,
  getEntryById,
  listEntries,
  getCarousel,
  getHeadlines,
  fbsTeams,
  pollOnce,
  pollMinutes,
  readAdminForm,
  teamsWithCoaches,
  snapshotTeam,
  start,
};
