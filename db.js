const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, 'data');
const THUMB_DIR = path.join(DATA_DIR, 'thumbnails');
const DB_FILE = path.join(DATA_DIR, 'kindle-shelf.db');

// Ensure directories exist
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(THUMB_DIR)) {
  fs.mkdirSync(THUMB_DIR, { recursive: true });
}

const db = new Database(DB_FILE);

function chmodPrivate(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.chmodSync(filePath, 0o600);
  } catch (_) {}
}

chmodPrivate(DB_FILE);
chmodPrivate(`${DB_FILE}-wal`);
chmodPrivate(`${DB_FILE}-shm`);

// Set pragmas for better performance, concurrency, and referential integrity
db.pragma('busy_timeout = 5000');
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

async function initDb() {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS books (
        id TEXT PRIMARY KEY,
        filePath TEXT UNIQUE,
        fileName TEXT,
        fileSize INTEGER,
        fileExtension TEXT,
        parentDir TEXT,
        title TEXT,
        author TEXT,
        coverPath TEXT,
        mtime INTEGER,
        scannedAt INTEGER
      );

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE,
        port INTEGER UNIQUE,
        pinHash TEXT,
        sessionVersion INTEGER DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS user_permissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        userId INTEGER,
        allowedFolder TEXT,
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_parent_dir ON books (parentDir);
      CREATE INDEX IF NOT EXISTS idx_file_path ON books (filePath);
      CREATE INDEX IF NOT EXISTS idx_file_extension ON books (fileExtension);
    `);

    // Migrate existing users table if columns are missing
    migrateUsersTable(db);

    // Clean up any orphaned permissions from before foreign_keys was enforced
    db.prepare('DELETE FROM user_permissions WHERE userId NOT IN (SELECT id FROM users)').run();

    // Seed default User 1 if database is empty
    const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get();
    if (userCount.count === 0) {
      console.log('Seeding default User 1 on port 8080...');
      db.prepare('INSERT INTO users (username, port) VALUES (?, ?)').run('User 1', 8080);
    }
    chmodPrivate(DB_FILE);
    chmodPrivate(`${DB_FILE}-wal`);
    chmodPrivate(`${DB_FILE}-shm`);
  } catch (err) {
    console.error('Failed to initialize database schema:', err);
    throw err;
  }
}

function closeDb() {
  try {
    if (db.open) {
      db.close();
    }
  } catch (err) {
    console.error('Error closing database:', err);
  }
}

async function dbGet(sql, params = []) {
  return db.prepare(sql).get(params);
}

async function dbAll(sql, params = []) {
  return db.prepare(sql).all(params);
}

async function dbRun(sql, params = []) {
  const info = db.prepare(sql).run(params);
  return {
    lastID: info.lastInsertRowid,
    changes: info.changes
  };
}

function migrateUsersTable(targetDb = db) {
  const cols = new Set(targetDb.pragma('table_info(users)').map((c) => c.name));
  if (!cols.has('pinHash')) {
    targetDb.exec('ALTER TABLE users ADD COLUMN pinHash TEXT');
  }
  if (!cols.has('sessionVersion')) {
    targetDb.exec('ALTER TABLE users ADD COLUMN sessionVersion INTEGER DEFAULT 1');
  }
}

module.exports = {
  db,
  initDb,
  closeDb,
  migrateUsersTable,
  dbGet,
  dbAll,
  dbRun,
  DATA_DIR,
  THUMB_DIR,
  DB_FILE
};
