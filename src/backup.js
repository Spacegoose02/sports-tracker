// Nightly copies of the SQLite file (accounts, follows, leagues, picks,
// radio/TV fixes, sign-in providers) into DATA_DIR/backups, so a bad disk,
// a bad update or a slip in Admin isn't the end of everyone's data.
//
// Uses SQLite's online backup (better-sqlite3 db.backup), which is safe
// while the app is running. One file per day, cfb-tracker-YYYY-MM-DD.db;
// files older than BACKUP_KEEP_DAYS (default 14) are removed.
//
// Restore: stop the container, copy a backup over data/cfb-tracker.db (and
// delete cfb-tracker.db-wal and -shm if they're there), start it again.

const fs = require('fs');
const path = require('path');

const PREFIX = 'cfb-tracker-';
const NAME_RE = /^cfb-tracker-(\d{4}-\d{2}-\d{2})(?:-(\d{6}))?\.db$/;

function backupDir(env = process.env) {
  const dataDir = env.DATA_DIR || path.join(__dirname, '..', 'data');
  return env.BACKUP_DIR || path.join(dataDir, 'backups');
}

function keepDays(env = process.env) {
  const n = Number(env.BACKUP_KEEP_DAYS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 14;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function dayStamp(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// The nightly backup is one file per day; a "Back up now" from Admin adds
// the time so it never overwrites that day's nightly copy.
function fileName(d, manual) {
  return `${PREFIX}${dayStamp(d)}${manual ? `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}` : ''}.db`;
}

function list(env = process.env) {
  const dir = backupDir(env);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => NAME_RE.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, bytes: st.size, createdAt: st.mtime.toISOString() };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function prune(env = process.env, now = new Date()) {
  const dir = backupDir(env);
  if (!fs.existsSync(dir)) return 0;
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - keepDays(env));
  const cutoffDay = dayStamp(cutoff);
  let removed = 0;
  fs.readdirSync(dir).forEach((f) => {
    const m = NAME_RE.exec(f);
    if (m && m[1] < cutoffDay) {
      fs.unlinkSync(path.join(dir, f));
      removed += 1;
    }
  });
  return removed;
}

async function runBackup({ env = process.env, db = require('./db').db, now = new Date(), manual = false } = {}) {
  const dir = backupDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const name = fileName(now, manual);
  const dest = path.join(dir, name);
  const tmp = `${dest}.partial`;
  await db.backup(tmp);
  fs.renameSync(tmp, dest);
  const removed = prune(env, now);
  return { name, bytes: fs.statSync(dest).size, removed };
}

// Checks every 15 minutes: once it's past BACKUP_HOUR (local time, default
// 4 AM) and today's nightly copy is missing, it makes one. A container that
// was off at 4 AM catches up when it starts.
function start({ env = process.env, logger = console } = {}) {
  if (env.BACKUPS === 'false') return null;
  const h = Number(env.BACKUP_HOUR);
  const hour = env.BACKUP_HOUR !== undefined && Number.isFinite(h) ? h : 4;
  let running = false;
  const tick = async () => {
    const now = new Date();
    if (running || now.getHours() < hour) return;
    if (fs.existsSync(path.join(backupDir(env), fileName(now, false)))) return;
    running = true;
    try {
      const r = await runBackup({ env, now });
      logger.log(`[backup] Saved ${r.name} (${Math.round(r.bytes / 1024)} KB)${r.removed ? `, removed ${r.removed} old` : ''}`);
    } catch (err) {
      logger.error(`[backup] Backup failed: ${err.message}`);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 60 * 1000);
  first.unref();
  const timer = setInterval(tick, 15 * 60 * 1000);
  timer.unref();
  return { stop: () => { clearTimeout(first); clearInterval(timer); } };
}

module.exports = { runBackup, list, prune, start, backupDir, fileName, NAME_RE };
