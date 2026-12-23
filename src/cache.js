// Tiny in-memory TTL cache so we don't hammer ESPN/ncaa-api on every
// browser poll. Keyed by an arbitrary string, values expire after
// CACHE_TTL_SECONDS (default 20s), which keeps "live" data fresh while
// still saving a request every time two browser tabs happen to poll
// at once.
//
// Stale on error: an expired value isn't thrown away right away. If the
// next fetch for that key fails (ESPN down, a timeout, a 500), the last
// good value is served instead of an error, for up to STALE_KEEP_HOURS
// (default 24). The request that got it is marked stale (see staleness()
// below), so the API can tell the page "showing data from 6 minutes ago".
//
// Last-good copies can also be saved outside memory (src/upstreamstore.js
// saves them in SQLite) so a restart during an ESPN outage still has
// something to show. That's wired in with setPersistence().

const { AsyncLocalStorage } = require('async_hooks');

const store = new Map();
const MAX_ENTRIES = 5000;

function ttlMs() {
  const secs = Number(process.env.CACHE_TTL_SECONDS || 20);
  return secs * 1000;
}

function staleKeepMs() {
  const hours = Number(process.env.STALE_KEEP_HOURS);
  return (Number.isFinite(hours) && hours >= 0 ? hours : 24) * 60 * 60 * 1000;
}

function get(key) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expires) return undefined;
  return entry.value;
}

function has(key) {
  return get(key) !== undefined;
}

// Drops entries past their stale window once the map gets big, so a long
// running container doesn't keep every game summary it ever fetched.
function sweep(now = Date.now()) {
  for (const [key, entry] of store) {
    if (now > entry.staleUntil) store.delete(key);
  }
  if (store.size > MAX_ENTRIES) {
    // Still too many: drop the oldest first (Map keeps insertion order).
    const extra = store.size - MAX_ENTRIES;
    let i = 0;
    for (const key of store.keys()) {
      if (i++ >= extra) break;
      store.delete(key);
    }
  }
}

function set(key, value, ttlOverrideMs) {
  const now = Date.now();
  const expires = now + (ttlOverrideMs || ttlMs());
  store.delete(key); // re-insert so the newest entries sit at the end
  store.set(key, { value, fetchedAt: now, expires, staleUntil: Math.max(expires, now + staleKeepMs()) });
  if (store.size > MAX_ENTRIES) sweep(now);
}

function clear() {
  store.clear();
}

// Marks a cached value as due for a refresh when it was fetched more than
// olderThanMs ago (0: whatever its age). The copy is kept as the
// stale-on-error fallback, so the next getOrFetch() asks the upstream again
// but still has it if that fails. The live score stream (src/scorestream.js)
// uses this to fetch a live board more often than CACHE_TTL_SECONDS, and to
// drop a game's summary the moment its score changes.
function expire(key, olderThanMs = 0) {
  const entry = store.get(key);
  if (!entry || Date.now() > entry.expires) return false;
  if (Date.now() - entry.fetchedAt < olderThanMs) return false;
  entry.expires = 0;
  return true;
}

// ---- Persistence (optional) ---------------------------------------------
// { load(key) -> { value, fetchedAt } | undefined, save(key, value, fetchedAt) }
let persistence = null;
const lastSaved = new Map();
const SAVE_EVERY_MS = 60 * 1000;

function setPersistence(p) {
  persistence = p || null;
  lastSaved.clear();
}

function persist(key, value, now) {
  if (!persistence) return;
  // Live keys refresh every 20 seconds; saving once a minute is plenty.
  if (now - (lastSaved.get(key) || 0) < SAVE_EVERY_MS) return;
  lastSaved.set(key, now);
  try { persistence.save(key, value, now); } catch (e) { /* best effort */ }
}

function loadPersisted(key) {
  if (!persistence) return undefined;
  try {
    const hit = persistence.load(key);
    if (!hit || Date.now() - hit.fetchedAt > staleKeepMs()) return undefined;
    return hit;
  } catch (e) {
    return undefined;
  }
}

// ---- Staleness for the current request -----------------------------------
// app.js runs each request inside requestContext.run({}); when any value
// it reads comes from a stale copy, the oldest fetch time is kept here.
const requestContext = new AsyncLocalStorage();

function markStale(fetchedAt) {
  const ctx = requestContext.getStore();
  if (!ctx) return;
  if (!ctx.staleSince || fetchedAt < ctx.staleSince) ctx.staleSince = fetchedAt;
}

// When the current request was served stale data: the oldest fetch time
// (ms since epoch) of anything stale it used, or null.
function staleness() {
  const ctx = requestContext.getStore();
  return (ctx && ctx.staleSince) || null;
}

// Express middleware: runs each request in its own context, and when any
// data it used was an old copy, JSON answers carry X-Data-Stale-Since.
function staleMiddleware(req, res, next) {
  requestContext.run({}, () => {
    const json = res.json.bind(res);
    res.json = (body) => {
      const since = staleness();
      if (since && !res.headersSent) {
        res.set('X-Data-Stale-Since', new Date(since).toISOString());
        res.set('Cache-Control', 'no-store');
      }
      return json(body);
    };
    next();
  });
}

// ---- Upstream health -----------------------------------------------------
// Counts for the admin status page, overall and per source. The source is
// the cache key's first part ("espn:cfb:scoreboard:..." -> "espn").
const stats = { fetches: 0, failures: 0, staleServed: 0, lastFailure: null };
const sources = new Map();

function sourceOf(key) {
  const k = String(key);
  const i = k.search(/[:|]/);
  return i > 0 ? k.slice(0, i) : k;
}

function sourceStats(key) {
  const name = sourceOf(key);
  if (!sources.has(name)) sources.set(name, { name, fetches: 0, failures: 0, staleServed: 0, lastOk: null, lastFailure: null, lastError: null });
  return sources.get(name);
}

function recordSuccess(key) {
  const s = sourceStats(key);
  s.fetches += 1;
  s.lastOk = new Date().toISOString();
}

function recordFailure(key, err) {
  const message = String((err && err.message) || err).slice(0, 300);
  const at = new Date().toISOString();
  stats.failures += 1;
  stats.lastFailure = { key, message, at };
  const s = sourceStats(key);
  s.fetches += 1;
  s.failures += 1;
  s.lastFailure = at;
  s.lastError = message;
}

function recordStale(key) {
  stats.staleServed += 1;
  sourceStats(key).staleServed += 1;
}

function getStats() {
  return {
    ...stats,
    entries: store.size,
    sources: [...sources.values()].map((s) => ({ ...s })).sort((a, b) => b.fetches - a.fetches),
  };
}

// Requests for a key that's already being fetched share that one fetch
// (the game page asks for the same ESPN summary from two routes at once).
const inFlight = new Map();

// ttlOverrideMs may be a number, or a function of the fetched value that
// returns one, so finished games can be kept far longer than live ones.
async function getOrFetch(key, fetcher, ttlOverrideMs) {
  const cached = get(key);
  if (cached !== undefined) return cached;
  let pending = inFlight.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        stats.fetches += 1;
        const value = await fetcher();
        const ttl = typeof ttlOverrideMs === 'function' ? ttlOverrideMs(value) : ttlOverrideMs;
        set(key, value, ttl);
        recordSuccess(key);
        persist(key, value, Date.now());
        return { value };
      } catch (err) {
        recordFailure(key, err);
        const old = store.get(key);
        if (old && Date.now() <= old.staleUntil) {
          recordStale(key);
          return { value: old.value, staleSince: old.fetchedAt };
        }
        const saved = loadPersisted(key);
        if (saved) {
          recordStale(key);
          // Keep it in memory, already expired, so the next request tries
          // the upstream again but still has this copy to fall back on.
          store.set(key, { value: saved.value, fetchedAt: saved.fetchedAt, expires: 0, staleUntil: saved.fetchedAt + staleKeepMs() });
          return { value: saved.value, staleSince: saved.fetchedAt };
        }
        throw err;
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, pending);
  }
  const result = await pending;
  if (result.staleSince) markStale(result.staleSince);
  return result.value;
}

module.exports = {
  get,
  set,
  has,
  clear,
  expire,
  sweep,
  getOrFetch,
  setPersistence,
  requestContext,
  staleness,
  staleMiddleware,
  getStats,
};
