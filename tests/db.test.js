const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { db, initDb, migrateUsersTable } = require('../db');

test('db enables foreign_keys pragma', async () => {
  await initDb();
  const fk = db.pragma('foreign_keys', { simple: true });
  assert.strictEqual(fk, 1);
});

test('db cascades delete on user_permissions when user is deleted', async () => {
  await initDb();
  const info = db.prepare('INSERT INTO users (username, port) VALUES (?, ?)').run('__test_fk_user__', 19999);
  const userId = info.lastInsertRowid;
  db.prepare('INSERT INTO user_permissions (userId, allowedFolder) VALUES (?, ?)').run(userId, '/tmp/test');

  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  const perms = db.prepare('SELECT * FROM user_permissions WHERE userId = ?').all(userId);
  assert.strictEqual(perms.length, 0);
});

test('db users table has pinHash and sessionVersion and migrates existing DBs safely', async () => {
  await initDb();
  const cols = db.pragma('table_info(users)').map((c) => c.name);
  assert.ok(cols.includes('pinHash'));
  assert.ok(cols.includes('sessionVersion'));

  // Simulate legacy DB without pinHash / sessionVersion
  const legacyDb = new Database(':memory:');
  legacyDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE,
      port INTEGER UNIQUE
    );
    INSERT INTO users (username, port) VALUES ('legacyUser', 8080);
  `);
  migrateUsersTable(legacyDb);
  const migratedCols = legacyDb.pragma('table_info(users)').map((c) => c.name);
  assert.ok(migratedCols.includes('pinHash'));
  assert.ok(migratedCols.includes('sessionVersion'));
  const row = legacyDb.prepare('SELECT pinHash, sessionVersion FROM users WHERE username = ?').get('legacyUser');
  assert.strictEqual(row.pinHash, null);
  assert.strictEqual(row.sessionVersion, 1);
  legacyDb.close();
});
