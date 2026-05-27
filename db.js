const sqlite3 = require('sqlite3').verbose();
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

const db = new sqlite3.Database(DB_FILE);

function initDb() {
  return new Promise((resolve, reject) => {
    db.run(`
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
      )
    `, (err) => {
      if (err) {
        console.error('Failed to initialize books schema:', err);
        return reject(err);
      }
      
      db.run(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT UNIQUE,
          port INTEGER UNIQUE
        )
      `, (err) => {
        if (err) {
          console.error('Failed to initialize users schema:', err);
          return reject(err);
        }
        
        db.run(`
          CREATE TABLE IF NOT EXISTS user_permissions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            userId INTEGER,
            allowedFolder TEXT,
            FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
          )
        `, (err) => {
          if (err) {
            console.error('Failed to initialize user_permissions schema:', err);
            return reject(err);
          }
          
          // Create indices for speed
          db.run('CREATE INDEX IF NOT EXISTS idx_parent_dir ON books (parentDir)', (err) => {
            if (err) console.error('Failed to create index parentDir:', err);
            db.run('CREATE INDEX IF NOT EXISTS idx_file_path ON books (filePath)', async (err) => {
              if (err) console.error('Failed to create index filePath:', err);
              
              // Seed default User 1 if database is empty
              try {
                const userCount = await dbGet('SELECT COUNT(*) as count FROM users');
                if (userCount.count === 0) {
                  console.log('Seeding default User 1 on port 8080...');
                  const userRes = await dbRun('INSERT INTO users (username, port) VALUES (?, ?)', ['User 1', 8080]);
                  await dbRun('INSERT INTO user_permissions (userId, allowedFolder) VALUES (?, ?)', [userRes.lastID, '']);
                }
                resolve();
              } catch (seedErr) {
                console.error('Failed to seed default User 1:', seedErr);
                reject(seedErr);
              }
            });
          });
        });
      });
    });
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function(err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

module.exports = {
  db,
  initDb,
  dbGet,
  dbAll,
  dbRun,
  DATA_DIR,
  THUMB_DIR,
  DB_FILE
};
