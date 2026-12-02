const test = require('node:test');
const assert = require('node:assert');
const { db, initDb } = require('../db');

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
