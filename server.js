const express = require('express');
const path = require('path');
const fs = require('fs');
const { initDb, dbAll, dbGet, dbRun, DATA_DIR, THUMB_DIR } = require('./db');
const { scanLibrary, getIsScanning } = require('./scanner');
const { renderFolderView, renderSearchView, renderAdminView } = require('./templates');

// Main Admin Configuration
const ADMIN_PORT = 7979;

// State to track dynamic user port listeners
const activeListeners = {}; // mapping: port (number) -> http.Server instance
const configPath = path.join(__dirname, 'config.json');

// Scheduler state
let scanIntervalId = null;

function setupScanScheduler() {
  if (scanIntervalId) {
    clearInterval(scanIntervalId);
    scanIntervalId = null;
  }

  try {
    if (!fs.existsSync(configPath)) {
      console.log('[SCHEDULER] Config file config.json does not exist, skipping scheduler setup.');
      return;
    }
    const currentConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const value = parseInt(currentConfig.scanIntervalValue, 10);
    const unit = currentConfig.scanIntervalUnit || 'hours';

    if (isNaN(value) || value <= 0) {
      console.log('[SCHEDULER] Scheduled scanning is disabled (interval <= 0 or not configured).');
      return;
    }

    let intervalMs = 0;
    if (unit === 'hours') {
      intervalMs = value * 60 * 60 * 1000;
    } else if (unit === 'days') {
      intervalMs = value * 24 * 60 * 60 * 1000;
    } else if (unit === 'weeks') {
      intervalMs = value * 7 * 24 * 60 * 60 * 1000;
    } else {
      console.warn(`[SCHEDULER] Invalid interval unit "${unit}", defaulting to hours.`);
      intervalMs = value * 60 * 60 * 1000;
    }

    console.log(`[SCHEDULER] Scheduling background library scans every ${value} ${unit} (in ${intervalMs} ms)`);

    scanIntervalId = setInterval(() => {
      console.log('[SCHEDULER] Triggering scheduled background library scan...');
      scanLibrary().catch(err => console.error('[SCHEDULER] Scheduled scan error:', err));
    }, intervalMs);

  } catch (err) {
    console.error('[SCHEDULER] Failed to setup scan scheduler:', err);
  }
}

function loadConfig(filePath = configPath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.error(`Failed to parse config at ${filePath}:`, err.message);
    return {};
  }
}

function writeConfigAtomic(filePath, data) {
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

// Read config for port and baseUrl
const config = loadConfig(configPath);
const DEFAULT_USER_PORT = parseInt(process.env.PORT, 10) || config.port || 8080;
const LIBRARY_NAME = config.libraryName || 'Kindle Bookshelf';

// Setup clean baseUrl prefix
const configBaseUrl = (config.baseUrl || '').trim().replace(/\/+$/, '');
const prefix = configBaseUrl.startsWith('/') ? configBaseUrl : (configBaseUrl ? '/' + configBaseUrl : '');

// ==========================================================================
// 1. ADMIN SERVER APPLICATION (PORT 7979 - MODERN BROWSERS ONLY)
// ==========================================================================
const adminApp = express();
adminApp.use(express.urlencoded({ extended: true }));
adminApp.use(express.json());

// Serve static assets relative to prefix
adminApp.use(prefix || '/', express.static(path.join(__dirname, 'public')));

// Admin Router mounted on prefix
const adminRouter = express.Router();

// Admin Dashboard UI
adminRouter.get('/', async (req, res) => {
  try {
    const error = req.query.err || null;
    const success = req.query.success || null;
    
    // Fetch users and permissions
    const users = await dbAll('SELECT * FROM users ORDER BY username COLLATE NOCASE');
    const permissions = await dbAll(`
      SELECT user_permissions.id, users.username, user_permissions.allowedFolder 
      FROM user_permissions 
      JOIN users ON user_permissions.userId = users.id 
      ORDER BY users.username COLLATE NOCASE, user_permissions.allowedFolder COLLATE NOCASE
    `);
    
    // Scan distinct book folders in database for dropdown selection
    const distinctDirs = await dbAll('SELECT DISTINCT parentDir FROM books WHERE parentDir != \'\' AND parentDir IS NOT NULL ORDER BY parentDir COLLATE NOCASE');
    const availableFolders = distinctDirs.map(row => row.parentDir);
    
    // Dynamically read schedule configuration from config.json
    let scanIntervalValue = 0;
    let scanIntervalUnit = 'hours';
    try {
      if (fs.existsSync(configPath)) {
        const currentConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        scanIntervalValue = currentConfig.scanIntervalValue !== undefined ? parseInt(currentConfig.scanIntervalValue, 10) : 0;
        scanIntervalUnit = currentConfig.scanIntervalUnit || 'hours';
      }
    } catch (readErr) {
      console.error('Failed to read schedule parameters from config.json:', readErr);
    }
    
    const html = renderAdminView({
      libraryName: LIBRARY_NAME,
      users,
      permissions,
      availableFolders,
      isScanning: getIsScanning(),
      error,
      success,
      baseUrl: prefix,
      scanIntervalValue,
      scanIntervalUnit
    });
    
    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  } catch (err) {
    console.error('Admin dashboard error:', err);
    res.status(500).send('Admin Console encountered a fatal error.');
  }
});

// Trigger Library Scan
adminRouter.post('/scan', (req, res) => {
  scanLibrary().catch(err => console.error('Background manual rescan error:', err));
  res.redirect(`${prefix}/?success=Manual library rescan triggered in background!`);
});

// Update Scan Schedule
adminRouter.post('/scan/schedule', (req, res) => {
  try {
    const value = parseInt(req.body.scanIntervalValue, 10);
    const unit = (req.body.scanIntervalUnit || '').trim().toLowerCase();

    if (isNaN(value) || value < 0) {
      return res.redirect(`${prefix}/?err=Invalid interval value.`);
    }

    if (value > 0 && !['hours', 'days', 'weeks'].includes(unit)) {
      return res.redirect(`${prefix}/?err=Invalid interval unit.`);
    }

    // Read current config, modify it, and write it back atomically
    const currentConfig = loadConfig(configPath);
    currentConfig.scanIntervalValue = value;
    currentConfig.scanIntervalUnit = unit;

    writeConfigAtomic(configPath, currentConfig);

    // Update active scheduler
    setupScanScheduler();

    if (value === 0) {
      res.redirect(`${prefix}/?success=Scheduled auto-scan disabled.`);
    } else {
      res.redirect(`${prefix}/?success=Auto-scan schedule saved: Runs every ${value} ${unit}!`);
    }
  } catch (err) {
    console.error('Failed to update scan schedule:', err);
    res.redirect(`${prefix}/?err=Failed to save scan schedule.`);
  }
});

// Add New User Port
adminRouter.post('/user/add', async (req, res) => {
  try {
    const username = (req.body.username || '').trim();
    const port = parseInt(req.body.port, 10);
    
    if (!username || isNaN(port)) {
      return res.redirect(`${prefix}/?err=Invalid Username or Port Number.`);
    }
    
    if (port === ADMIN_PORT) {
      return res.redirect(`${prefix}/?err=Port ${ADMIN_PORT} is reserved for the Admin Console.`);
    }
    
    if (port < 1024 || port > 65535) {
      return res.redirect(`${prefix}/?err=Port must be between 1024 and 65535.`);
    }
    
    // Check if port or username is already taken
    const existingPort = await dbGet('SELECT id FROM users WHERE port = ?', [port]);
    if (existingPort) {
      return res.redirect(`${prefix}/?err=Port :${port} is already assigned to another user.`);
    }
    
    const existingName = await dbGet('SELECT id FROM users WHERE username = ?', [username]);
    if (existingName) {
      return res.redirect(`${prefix}/?err=Username "${username}" already exists.`);
    }
    
    // Insert into DB
    const userRes = await dbRun('INSERT INTO users (username, port) VALUES (?, ?)', [username, port]);
    
    // Dynamically start port listener
    const started = await startUserListener(port);
    if (started) {
      res.redirect(`${prefix}/?success=User "${username}" created and listener active on port :${port}!`);
    } else {
      // Rollback database insert if listener failed to open
      await dbRun('DELETE FROM users WHERE id = ?', [userRes.lastID]);
      res.redirect(`${prefix}/?err=Failed to open listener on port :${port}. The port might be in use by the OS.`);
    }
  } catch (err) {
    console.error('Add user error:', err);
    res.redirect(`${prefix}/?err=Internal Database Error adding user.`);
  }
});

// Delete User Port
adminRouter.post('/user/delete/:id', async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    
    const user = await dbGet('SELECT * FROM users WHERE id = ?', [userId]);
    if (!user) {
      return res.redirect(`${prefix}/?err=User not found.`);
    }
    
    if (user.port === DEFAULT_USER_PORT) {
      return res.redirect(`${prefix}/?err=System Default User (Port ${DEFAULT_USER_PORT}) cannot be deleted.`);
    }
    
    // Stop listener first
    stopUserListener(user.port);
    
    // Delete from DB (foreign key constraints handle cascading permission deletions)
    await dbRun('DELETE FROM users WHERE id = ?', [userId]);
    
    res.redirect(`${prefix}/?success=User "${user.username}" deleted and listener closed.`);
  } catch (err) {
    console.error('Delete user error:', err);
    res.redirect(`${prefix}/?err=Database Error deleting user.`);
  }
});

// Grant Folder Permission
adminRouter.post('/permission/add', async (req, res) => {
  try {
    const userId = parseInt(req.body.userId, 10);
    const folder = req.body.folder === '/' ? '' : req.body.folder;
    
    const user = await dbGet('SELECT username FROM users WHERE id = ?', [userId]);
    if (!user) {
      return res.redirect(`${prefix}/?err=Selected User does not exist.`);
    }
    
    // Check if duplicate permission
    const existing = await dbGet('SELECT id FROM user_permissions WHERE userId = ? AND allowedFolder = ?', [userId, folder]);
    if (existing) {
      return res.redirect(`${prefix}/?err=${user.username} already has access to this folder.`);
    }
    
    await dbRun('INSERT INTO user_permissions (userId, allowedFolder) VALUES (?, ?)', [userId, folder]);
    res.redirect(`${prefix}/?success=Access to folder granted to ${user.username}!`);
  } catch (err) {
    console.error('Add permission error:', err);
    res.redirect(`${prefix}/?err=Database Error granting folder permissions.`);
  }
});

// Revoke Folder Permission
adminRouter.post('/permission/delete/:id', async (req, res) => {
  try {
    const permId = parseInt(req.params.id, 10);
    
    const perm = await dbGet(`
      SELECT user_permissions.allowedFolder, users.username, users.port 
      FROM user_permissions 
      JOIN users ON user_permissions.userId = users.id 
      WHERE user_permissions.id = ?
    `, [permId]);
    
    if (!perm) {
      return res.redirect(`${prefix}/?err=Permission record not found.`);
    }
    
    await dbRun('DELETE FROM user_permissions WHERE id = ?', [permId]);
    res.redirect(`${prefix}/?success=Access revoked successfully.`);
  } catch (err) {
    console.error('Delete permission error:', err);
    res.redirect(`${prefix}/?err=Database Error revoking permissions.`);
  }
});

// Mount Admin Router
adminApp.use(prefix || '/', adminRouter);


// ==========================================================================
// 2. USER SERVER ENGINE & ROUTER (SHARDS ON USER PORTS e.g., 8080+)
// ==========================================================================
const userApp = express();

// Serve static assets relative to prefix
userApp.use(prefix || '/', express.static(path.join(__dirname, 'public')));

// User Router mounted on prefix
const userRouter = express.Router();

// MIME Types mapping
const MIME_TYPES = {
  '.epub': 'application/epub+zip',
  '.cbz': 'application/x-cbz',
  '.pdf': 'application/pdf',
  '.mobi': 'application/x-mobipocket-ebook',
  '.cbr': 'application/x-cbr',
  '.azw': 'application/vnd.amazon.mobi8-ebook',
  '.azw3': 'application/x-mobi-eight-ebook',
  '.prc': 'application/x-mobipocket-ebook',
  '.zip': 'application/zip'
};

// Security Helper: Checks recursively if a subdir matches an allowed folder path (case-sensitive)
function isPathAllowed(currentSubdir, allowedFolders) {
  if (allowedFolders.includes('')) return true; // root access allowed
  
  const normalizedCurrent = currentSubdir.replace(/\\/g, '/');
  for (const folder of allowedFolders) {
    const normalizedAllowed = folder.replace(/\\/g, '/');
    if (normalizedCurrent === normalizedAllowed || 
        normalizedCurrent.startsWith(normalizedAllowed + '/')) {
      return true;
    }
  }
  return false;
}

// Helper to group books by base filename
function groupBooks(books) {
  const groups = {};
  // Sort books so that EPUBs come first for better metadata picking
  const sortedBooks = [...books].sort((a, b) => {
    if (a.fileExtension.toLowerCase() === '.epub') return -1;
    if (b.fileExtension.toLowerCase() === '.epub') return 1;
    return 0;
  });

  for (const book of sortedBooks) {
    const baseName = book.fileName.replace(/\.[^/.]+$/, "");
    if (!groups[baseName]) {
      groups[baseName] = {
        title: book.title,
        author: book.author,
        coverPath: book.coverPath,
        parentDir: book.parentDir,
        formats: []
      };
    }
    groups[baseName].formats.push({
      id: book.id,
      fileExtension: book.fileExtension,
      fileSize: book.fileSize
    });
  }

  // Sort formats: azw3 > mobi > others
  const priority = { '.azw3': 1, '.mobi': 2, '.prc': 3, '.azw': 4 };
  return Object.values(groups).map(group => {
    group.formats.sort((a, b) => {
      const pa = priority[a.fileExtension.toLowerCase()] || 99;
      const pb = priority[b.fileExtension.toLowerCase()] || 99;
      return pa - pb;
    });
    return group;
  });
}

// User Context Middleware - Resolves port to User and Folder Permissions
userRouter.use(async (req, res, next) => {
  try {
    const port = req.socket.localPort;
    const user = await dbGet('SELECT * FROM users WHERE port = ?', [port]);
    if (!user) {
      return res.status(403).send('Port not configured or user account deleted.');
    }
    
    // Load this user's allowed folders
    const perms = await dbAll('SELECT allowedFolder FROM user_permissions WHERE userId = ?', [user.id]);
    const allowedFolders = perms.map(p => p.allowedFolder);
    
    req.user = user;
    req.allowedFolders = allowedFolders;
    req.hasFullAccess = allowedFolders.includes('');
    next();
  } catch (err) {
    console.error('Middleware database resolution error:', err);
    res.status(500).send('Authentication database resolution failed.');
  }
});

// Dynamic User Browsing Endpoint
userRouter.get('/browse/:subdir(*)?', async (req, res) => {
  try {
    const rawSubdir = req.params.subdir || '';
    let currentSubdir = rawSubdir ? path.normalize(rawSubdir).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^\/+/,'') : '';
    if (currentSubdir === '.') currentSubdir = '';
    
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const libraries = config.libraries || [];
    if (libraries.length === 0) {
      return res.status(500).send('Error: No libraries defined on host.');
    }
    
    const libraryRoot = libraries[0];
    
    let subdirs = [];
    let books = [];
    
    // Case 1: Restricted user at the Home Page (/) -> Render Virtual Roots
    if (!req.hasFullAccess && !currentSubdir) {
      // The allowedFolders lists represent their virtual root folders
      subdirs = req.allowedFolders.filter(Boolean).sort();
      // Render virtual root folder cards (no books at root)
      const html = renderFolderView({
        libraryName: LIBRARY_NAME,
        currentSubdir: '',
        subdirs,
        books: [],
        page: 1,
        totalPages: 1,
        isScanning: getIsScanning(),
        baseUrl: prefix
      });
      res.setHeader('Content-Type', 'text/html');
      return res.send(html);
    }
    
    // Case 2: Standard folder browsing or nested Restricted user folder
    // Security check: Verify directory path is within allowed folders
    if (!isPathAllowed(currentSubdir, req.allowedFolders)) {
      return res.status(403).send('⚠️ Permission Denied: You do not have access to this library folder.');
    }
    
    const physicalPath = path.join(libraryRoot, currentSubdir);
    if (!fs.existsSync(physicalPath)) {
      return res.status(404).send('Directory not found on disk.');
    }
    
    // Read physical folders
    try {
      const entries = fs.readdirSync(physicalPath, { withFileTypes: true });
      subdirs = entries
        .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
        .map(entry => entry.name)
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    } catch (readErr) {
      console.error(`Failed to read path ${physicalPath}:`, readErr);
    }
    
    // Query book database cache for this folder
    const rawBooks = await dbAll(
      'SELECT * FROM books WHERE parentDir = ? ORDER BY title COLLATE NOCASE',
      [currentSubdir]
    );
    
    const groupedBooks = groupBooks(rawBooks);
    
    // Pagination slicing
    const page = parseInt(req.query.p, 10) || 1;
    const limit = 12;
    const totalBooksCount = groupedBooks.length;
    const totalPages = Math.ceil(totalBooksCount / limit) || 1;
    const startIndex = (page - 1) * limit;
    const paginatedBooks = groupedBooks.slice(startIndex, startIndex + limit);
    
    const html = renderFolderView({
      libraryName: LIBRARY_NAME,
      currentSubdir,
      subdirs,
      books: paginatedBooks,
      page,
      totalPages,
      isScanning: getIsScanning(),
      baseUrl: prefix
    });
    
    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  } catch (err) {
    console.error('User browse route error:', err);
    res.status(500).send('Internal Server Error.');
  }
});

// Fallback "/" root routing for standard ports
userRouter.get('/', (req, res) => {
  const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  res.redirect(`${prefix}/browse${qs}`);
});

// Secure Search Route
userRouter.get('/search', async (req, res) => {
  try {
    const query = (req.query.q || '').trim();
    if (!query) {
      return res.redirect(`${prefix}/`);
    }
    
    // Query all books matching description
    const results = await dbAll(
      `SELECT * FROM books 
       WHERE title LIKE ? OR author LIKE ? OR fileName LIKE ? 
       ORDER BY title COLLATE NOCASE`,
      [`%${query}%`, `%${query}%`, `%${query}%`]
    );
    
    // Filter results based on User allowed folders
    const allowedResults = results.filter(book => isPathAllowed(book.parentDir, req.allowedFolders));
    const groupedResults = groupBooks(allowedResults);
    
    const page = parseInt(req.query.p, 10) || 1;
    const limit = 12;
    const totalBooksCount = groupedResults.length;
    const totalPages = Math.ceil(totalBooksCount / limit) || 1;
    const startIndex = (page - 1) * limit;
    const paginatedBooks = groupedResults.slice(startIndex, startIndex + limit);
    
    const html = renderSearchView({
      libraryName: LIBRARY_NAME,
      query,
      books: paginatedBooks,
      page,
      totalPages,
      baseUrl: prefix
    });
    
    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  } catch (err) {
    console.error('User search error:', err);
    res.status(500).send('Internal Server Error.');
  }
});

// Secure Download Route
userRouter.get('/download/:id', async (req, res) => {
  try {
    const bookId = req.params.id;
    const book = await dbGet('SELECT * FROM books WHERE id = ?', [bookId]);
    
    if (!book) {
      return res.status(404).send('Book not found in database cache.');
    }
    
    // Security check: Check folder permission
    if (!isPathAllowed(book.parentDir, req.allowedFolders)) {
      return res.status(403).send('⚠️ Permission Denied: You do not have access to this book.');
    }
    
    if (!fs.existsSync(book.filePath)) {
      return res.status(404).send('The requested book file does not exist on disk.');
    }
    
    const ext = book.fileExtension.toLowerCase();
    
    // Allow downloading any supported format rendered by the UI
    if (!MIME_TYPES[ext]) {
      return res.status(400).send('This format is not supported for download.');
    }
    
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const safeFileName = encodeURIComponent(book.fileName);
    const stat = fs.statSync(book.filePath);
    
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"; filename*=UTF-8''${safeFileName}`);
    res.setHeader('Content-Length', stat.size);
    
    const stream = fs.createReadStream(book.filePath);
    stream.on('error', (streamErr) => {
      console.error('Download stream error:', streamErr);
      if (!res.headersSent) {
        res.status(500).send('Failed to read book file from disk.');
      } else {
        res.destroy(streamErr);
      }
    });
    stream.pipe(res);
  } catch (err) {
    console.error('User download error:', err);
    res.status(500).send('Failed to serve download file.');
  }
});

// Secure Thumbnail Server
userRouter.get('/thumbnail/:id', async (req, res) => {
  try {
    const bookId = req.params.id;
    const book = await dbGet('SELECT parentDir FROM books WHERE id = ?', [bookId]);
    
    // Verify book is accessible before sending thumbnail
    if (!book || !isPathAllowed(book.parentDir, req.allowedFolders)) {
      return res.status(403).send('Access Denied');
    }
    
    const thumbPath = path.join(THUMB_DIR, `${bookId}.jpg`);

    res.sendFile(thumbPath, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'public, max-age=86400'
      }
    }, (err) => {
      if (err) {
        if (!res.headersSent) {
          res.status(404).send('Not Found');
        }
      }
    });
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).send('Server Error');
    }
  }
});

// Mount User Router on prefix
userApp.use(prefix || '/', userRouter);


// ==========================================================================
// 3. LISTENERS CONTROL - DYNAMIC SPAWNING AND SHUTTING PORTS ON THE FLY
// ==========================================================================
function startUserListener(port) {
  if (activeListeners[port]) {
    console.log(`Port listener :${port} is already running.`);
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    try {
      const server = userApp.listen(port, '0.0.0.0');
      let settled = false;

      server.once('listening', () => {
        if (!settled) {
          settled = true;
          activeListeners[port] = server;
          console.log(`[USER PORT] Server active & listening on: http://0.0.0.0:${port}${prefix}`);
          resolve(true);
        }
      });

      // Trap listener errors (EADDRINUSE) so it doesn't crash the main process!
      server.on('error', (err) => {
        console.error(`Error on dynamic port listener :${port}:`, err.message);
        if (activeListeners[port]) {
          delete activeListeners[port];
        }
        if (!settled) {
          settled = true;
          resolve(false);
        }
      });
    } catch (e) {
      console.error(`Failed to bind to port :${port}:`, e);
      resolve(false);
    }
  });
}

function stopUserListener(port) {
  const server = activeListeners[port];
  if (server) {
    try {
      server.close(() => {
        console.log(`[USER PORT] Closed listener and freed port :${port}`);
      });
    } catch (e) {
      console.error(`Error shutting down listener on port :${port}:`, e);
    }
    delete activeListeners[port];
  }
}

// App Boot Sequence
async function startServer() {
  try {
    console.log('Initializing SQLite Database schema...');
    await initDb();
    
    // Spawn Admin Server (port 7979)
    const adminServer = adminApp.listen(ADMIN_PORT, '0.0.0.0', () => {
      console.log(`====================================================`);
      console.log(` KINDLE SHELF - ADMIN CONSOLE ACTIVE `);
      console.log(` Manage everything here: http://localhost:${ADMIN_PORT}${prefix} `);
      console.log(`====================================================`);
    });
    adminServer.on('error', (err) => {
      console.error(`Admin server error on port :${ADMIN_PORT}:`, err.message);
      process.exit(1);
    });
    
    // Retrieve users from database and dynamically start port listeners
    const users = await dbAll('SELECT port FROM users');
    console.log(`Starting ${users.length} configured user port listeners...`);
    for (const u of users) {
      await startUserListener(u.port);
    }
    
    // Setup background scan scheduler
    setupScanScheduler();
    
    // Trigger boot-time background library scan
    console.log('Triggering background boot-time library scan...');
    scanLibrary().catch(err => console.error('Background boot-time scan error:', err));

    const shutdown = (signal) => {
      console.log(`Received ${signal}, shutting down gracefully...`);
      if (scanIntervalId) clearInterval(scanIntervalId);
      for (const p of Object.keys(activeListeners)) {
        stopUserListener(Number(p));
      }
      adminServer.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 5000).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('unhandledRejection', (reason) => {
      console.error('Unhandled Promise Rejection:', reason);
    });
    
  } catch (err) {
    console.error('Failed to start Kindle Shelf system:', err);
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = {
  adminApp,
  userApp,
  isPathAllowed,
  groupBooks,
  startUserListener,
  stopUserListener,
  writeConfigAtomic,
  loadConfig
};
