// Last-good copies of upstream data (ESPN, CFBD, news feeds) in SQLite, so
// the stale-on-error cache in src/cache.js still has something to show
// after a restart during an outage. Each cache key keeps one row; rows
// older than STALE_KEEP_HOURS are pruned every hour.

const { db } = require('./db');

db.exec(`
  CREATE TABLE IF NOT EXISTS upstream_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS upstream_cache_age ON upstream_cache (fetched_at);
`);

// Very large values (a full play-by-play summary can be 1 MB+) aren't worth
// the disk churn; they're still kept in memory.
const MAX_BYTES = 2 * 1024 * 1024;

const upsert = db.prepare(`INSERT INTO upstream_cache (key, value, fetched_at) VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at`);
const select = db.prepare('SELECT value, fetched_at FROM upstream_cache WHERE key = ?');
const prune = db.prepare('DELETE FROM upstream_cache WHERE fetched_at < ?');

function keepMs() {
  const hours = Number(process.env.STALE_KEEP_HOURS);
  return (Number.isFinite(hours) && hours >= 0 ? hours : 24) * 60 * 60 * 1000;
}

function save(key, value, fetchedAt = Date.now()) {
  if (value === undefined) return;
  const json = JSON.stringify(value);
  if (json === undefined || json.length > MAX_BYTES) return;
  upsert.run(String(key), json, fetchedAt);
}

function load(key) {
  const row = select.get(String(key));
  if (!row) return undefined;
  return { value: JSON.parse(row.value), fetchedAt: row.fetched_at };
}

function pruneOld(now = Date.now()) {
  return prune.run(now - keepMs()).changes;
}

function count() {
  return db.prepare('SELECT COUNT(*) AS n FROM upstream_cache').get().n;
}

let timer = null;
function start() {
  if (timer) return;
  try { pruneOld(); } catch (e) { /* ignore */ }
  timer = setInterval(() => { try { pruneOld(); } catch (e) { /* ignore */ } }, 60 * 60 * 1000);
  timer.unref();
}

module.exports = { save, load, pruneOld, count, start };
