// The admin "System status" panel: is ESPN answering, which optional
// features are set up, and how big the database is. Read-only; nothing
// here calls out to the internet.

const fs = require('fs');
const path = require('path');
const cache = require('./cache');
const { db } = require('./db');
const pkg = require('../package.json');

const STARTED_AT = new Date();

const SOURCE_LABELS = {
  espn: 'ESPN',
  cfbd: 'CollegeFootballData.com',
  recruiting: 'Recruiting (CFBD and Google News)',
  news: 'News feeds',
  ogimage: 'News images',
  videos: 'YouTube videos',
  ncaa: 'ncaa-api fallback',
  matchup: 'Head-to-head and weather',
  teamstats: 'Team stats (ESPN)',
  radio: 'Radio',
  search: 'Search (ESPN)',
  brackets: 'Brackets (ESPN)',
  f1: 'Formula 1 (ESPN)',
};

function count(sql) {
  try { return db.prepare(sql).get().n; } catch (e) { return null; }
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch (e) { return null; }
}

// A source is "failing" when its most recent fetch failed.
function sourceState(s) {
  if (!s.lastFailure) return 'ok';
  if (!s.lastOk || s.lastFailure > s.lastOk) return 'failing';
  return 'recovered';
}

function backups(env) {
  try {
    const backup = require('./backup');
    const list = backup.list(env);
    return { enabled: env.BACKUPS !== 'false', count: list.length, latest: list[0] || null };
  } catch (e) {
    return null;
  }
}

function build({ env = process.env, now = new Date() } = {}) {
  const stats = cache.getStats();
  const sources = stats.sources.map((s) => ({
    ...s,
    label: SOURCE_LABELS[s.name] || s.name,
    state: sourceState(s),
  }));
  const dataDir = env.DATA_DIR || path.join(__dirname, '..', 'data');
  const dbFile = db.name || path.join(dataDir, 'cfb-tracker.db');
  const mem = process.memoryUsage();

  const features = [
    { name: 'CollegeFootballData.com (recruiting, advanced stats)', on: !!env.CFBD_API_KEY, how: 'Set CFBD_API_KEY' },
    { name: 'Scrappy chat', on: !!(env.ANTHROPIC_API_KEY || env.OLLAMA_URL), how: 'Set ANTHROPIC_API_KEY or OLLAMA_URL' },
    { name: 'Scrappy web search', on: !!(env.OLLAMA_API_KEY || env.SEARXNG_URL), how: 'Set OLLAMA_API_KEY or SEARXNG_URL' },
    { name: 'ncaa-api fallback for CFB scores', on: !!env.NCAA_API_BASE, how: 'Set NCAA_API_BASE' },
    { name: 'Game alerts', on: env.GAME_ALERTS !== 'false', how: 'GAME_ALERTS is false' },
    { name: 'Morning recaps', on: env.DAILY_RECAP !== 'false', how: 'DAILY_RECAP is false' },
    { name: 'Morning recaps by email', on: !!(env.SMTP_HOST || env.SMTP_URL), how: 'Set SMTP_HOST (see docs/configuration.md#email)' },
    { name: 'Watch on BingeBandit', on: !!env.BINGEBANDIT_URL, how: 'Set BINGEBANDIT_URL' },
    { name: 'ESPN relay for other apps', on: !!env.RELAY_API_KEY, how: 'Set RELAY_API_KEY' },
    { name: 'Public address (PUBLIC_URL)', on: !!env.PUBLIC_URL, how: 'Set PUBLIC_URL when behind a reverse proxy' },
  ];

  const warnings = [];
  sources.filter((s) => s.state === 'failing').forEach((s) => {
    warnings.push(`${s.label} is failing: ${s.lastError || 'unknown error'}. Pages are showing the last good copy where there is one.`);
  });
  const b = backups(env);
  if (b && b.enabled && b.latest && now - new Date(b.latest.createdAt) > 2 * 24 * 60 * 60 * 1000) {
    warnings.push(`The newest database backup is from ${new Date(b.latest.createdAt).toLocaleDateString()}. Check the server log for backup errors.`);
  }

  return {
    version: pkg.version,
    node: process.version,
    startedAt: STARTED_AT.toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    memoryMb: Math.round(mem.rss / 1024 / 1024),
    warnings,
    upstream: {
      fetches: stats.fetches,
      failures: stats.failures,
      staleServed: stats.staleServed,
      cachedItems: stats.entries,
      lastFailure: stats.lastFailure,
      sources,
    },
    database: {
      bytes: fileSize(dbFile),
      walBytes: fileSize(`${dbFile}-wal`),
      users: count('SELECT COUNT(*) AS n FROM users'),
      follows: count('SELECT COUNT(*) AS n FROM user_follows'),
      pushDevices: count('SELECT COUNT(*) AS n FROM push_subscriptions'),
      savedCopies: count('SELECT COUNT(*) AS n FROM upstream_cache'),
    },
    backups: b,
    features,
  };
}

module.exports = { build, sourceState, SOURCE_LABELS };
