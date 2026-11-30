require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const backup = require('../src/backup');

function tmpEnv() {
  return { BACKUP_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-backup-')), BACKUP_KEEP_DAYS: '14' };
}

test('makes a readable copy of the database', async () => {
  const env = tmpEnv();
  const db = require('../src/db').db;
  db.exec('CREATE TABLE IF NOT EXISTS backup_probe (v TEXT)');
  db.prepare('INSERT INTO backup_probe (v) VALUES (?)').run('hello');
  const r = await backup.runBackup({ env, db, now: new Date(2026, 10, 30, 4, 0, 0) });
  assert.strictEqual(r.name, 'cfb-tracker-2026-11-30.db');
  const copy = new Database(path.join(env.BACKUP_DIR, r.name), { readonly: true });
  assert.strictEqual(copy.prepare('SELECT v FROM backup_probe').get().v, 'hello');
  copy.close();
  assert.strictEqual(backup.list(env).length, 1);
});

test('a manual backup gets the time so it does not replace the nightly one', async () => {
  const env = tmpEnv();
  const db = require('../src/db').db;
  const now = new Date(2026, 10, 30, 13, 5, 9);
  await backup.runBackup({ env, db, now });
  const r = await backup.runBackup({ env, db, now, manual: true });
  assert.strictEqual(r.name, 'cfb-tracker-2026-11-30-130509.db');
  assert.strictEqual(backup.list(env).length, 2);
});

test('removes backups older than the keep window', () => {
  const env = tmpEnv();
  ['2026-11-01', '2026-11-15', '2026-11-16', '2026-11-29'].forEach((d) => fs.writeFileSync(path.join(env.BACKUP_DIR, `cfb-tracker-${d}.db`), 'x'));
  fs.writeFileSync(path.join(env.BACKUP_DIR, 'notes.txt'), 'keep me');
  const removed = backup.prune(env, new Date(2026, 10, 30, 4));
  assert.strictEqual(removed, 2);
  const left = fs.readdirSync(env.BACKUP_DIR).sort();
  assert.deepStrictEqual(left, ['cfb-tracker-2026-11-16.db', 'cfb-tracker-2026-11-29.db', 'notes.txt']);
});
