const express = require('express');
const fs = require('fs');
const path = require('path');
const { dbAll, dbGet, THUMB_DIR } = require('../../db');
const { loadConfig } = require('../config');
const { renderFolderView, renderSearchView } = require('../views/userViews');
const { MIME_TYPES, detectDevice } = require('../formats');
const { getSecretKey, verifyDownloadSig } = require('../auth');
const { applySecurityHeaders, asString } = require('../security');
const { createUserAuth } = require('./userAuth');
const {
  isPathAllowed,
  groupBooks,
  paginateItems,
  listSubdirs
} = require('../services/libraryService');
const {
  normalizeSort,
  normalizeType,
  normalizePage,
  getOrderByClause,
  filterBooksByType,
  extractAvailableTypes,
  sortBookGroups
} = require('../../browseHelpers');

function collectSubdirsAcrossLibraries(libraries, currentSubdir) {
  const merged = new Set();
  let foundValidDir = false;
  let escapedContainment = false;

  for (const rawLib of libraries) {
    if (typeof rawLib !== 'string' || !rawLib.trim()) continue;
    let realLib;
    try {
      realLib = fs.realpathSync(path.resolve(rawLib.trim()));
    } catch {
      continue;
    }

    const candidatePath = path.join(realLib, currentSubdir);
    if (!fs.existsSync(candidatePath)) continue;

    let realTarget;
    try {
      realTarget = fs.realpathSync(candidatePath);
    } catch {
      continue;
    }

    if (realTarget !== realLib && !realTarget.startsWith(realLib + path.sep)) {
      escapedContainment = true;
      continue;
    }

    try {
      if (!fs.statSync(realTarget).isDirectory()) continue;
    } catch {
      continue;
    }

    foundValidDir = true;
    for (const dirName of listSubdirs(realTarget)) {
      merged.add(dirName);
    }
  }

  return {
    foundValidDir,
    escapedContainment,
    subdirs: Array.from(merged).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  };
}

function createUserRouter({ prefix = '', libraryName = 'Kindle Bookshelf', configPath, getIsScanning, secretKey }) {
  const router = express.Router();
  const cleanPrefix = prefix.replace(/\/+$/, '');
  const secret = secretKey || getSecretKey();

  router.use(applySecurityHeaders);
  router.use(express.urlencoded({ extended: false }));

  const {
    resolveUserPermissions,
    resolveSessionUser,
    isLoginRequired,
    getActiveLibraryName,
    makeSignDownload,
    requireAuthHtml,
    registerAuthRoutes
  } = createUserAuth({ cleanPrefix, libraryName, configPath, secret });

  registerAuthRoutes(router);

  // Root redirect
  router.get('/', requireAuthHtml, (req, res) => {
    const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    res.redirect(`${cleanPrefix}/browse${qs}`);
  });

  // Dynamic User Browsing Endpoint
  router.get('/browse/:subdir(*)?', requireAuthHtml, async (req, res) => {
    try {
      const rawSubdir = asString(req.params.subdir);
      let currentSubdir = rawSubdir
        ? path.posix.normalize(rawSubdir.replace(/\\/g, '/')).replace(/^(\.\.(\/|$))+/, '').replace(/^\/+|\/+$/g, '')
        : '';
      if (currentSubdir === '.') currentSubdir = '';

      const config = loadConfig(configPath);
      const activeName = config.libraryName || libraryName;
      const libraries = Array.isArray(config.libraries) ? config.libraries : [];
      if (libraries.length === 0) {
        return res.status(500).send('Error: No libraries defined on host.');
      }

      const sort = normalizeSort(req.query.sort);
      const type = normalizeType(req.query.type);
      const page = normalizePage(req.query.p);
      const signDownload = makeSignDownload(req);
      const showLogout = req.requireLogin && Boolean(req.user);
      const username = req.user ? req.user.username : null;
      const csrfToken = req.userCsrf || '';
      const device = detectDevice(req.get('user-agent'));
      const allowPdfDownloads = config.allowPdfDownloads !== false;

      if (!req.hasFullAccess && !currentSubdir) {
        const subdirs = req.allowedFolders.filter(Boolean).sort();
        const html = renderFolderView({
          libraryName: activeName,
          currentSubdir: '',
          subdirs,
          books: [],
          page: 1,
          totalPages: 1,
          isScanning: getIsScanning(),
          baseUrl: cleanPrefix,
          sort,
          type,
          availableTypes: [],
          username,
          showLogout,
          csrfToken,
          signDownload,
          device,
          allowPdfDownloads
        });
        res.setHeader('Content-Type', 'text/html');
        return res.send(html);
      }

      if (!isPathAllowed(currentSubdir, req.allowedFolders)) {
        return res.status(403).send('⚠️ Permission Denied: You do not have access to this library folder.');
      }

      const { foundValidDir, escapedContainment, subdirs } = collectSubdirsAcrossLibraries(libraries, currentSubdir);
      if (!foundValidDir) {
        if (escapedContainment) {
          return res.status(403).send('⚠️ Permission Denied: Path outside library directory.');
        }
        return res.status(404).send('Directory not found on disk.');
      }

      const rawBooks = await dbAll(
        `SELECT * FROM books WHERE parentDir = ? ORDER BY ${getOrderByClause(sort)}`,
        [currentSubdir]
      );

      const availableTypes = extractAvailableTypes(rawBooks);
      const filteredBooks = filterBooksByType(rawBooks, type);
      const groupedBooks = sortBookGroups(groupBooks(filteredBooks), sort);
      const paged = paginateItems(groupedBooks, page, 12);

      const html = renderFolderView({
        libraryName: activeName,
        currentSubdir,
        subdirs,
        books: paged.items,
        page: paged.page,
        totalPages: paged.totalPages,
        isScanning: getIsScanning(),
        baseUrl: cleanPrefix,
        sort,
        type,
        availableTypes,
        username,
        showLogout,
        csrfToken,
        signDownload,
        device,
        allowPdfDownloads
      });

      res.setHeader('Content-Type', 'text/html');
      res.send(html);
    } catch (err) {
      console.error('User browse route error:', err);
      res.status(500).send('Internal Server Error.');
    }
  });

  // Secure Search Route
  router.get('/search', requireAuthHtml, async (req, res) => {
    try {
      const query = asString(req.query.q).trim();
      if (!query) {
        return res.redirect(`${cleanPrefix}/`);
      }

      const sort = normalizeSort(req.query.sort);
      const type = normalizeType(req.query.type);
      const page = normalizePage(req.query.p);

      const escapedQuery = query.replace(/[\\%_]/g, '\\$&');
      const likePattern = `%${escapedQuery}%`;
      const results = await dbAll(
        `SELECT * FROM books
         WHERE title LIKE ? ESCAPE '\\' OR author LIKE ? ESCAPE '\\' OR fileName LIKE ? ESCAPE '\\'
         ORDER BY ${getOrderByClause(sort)}`,
        [likePattern, likePattern, likePattern]
      );

      const allowedResults = results.filter((book) => isPathAllowed(book.parentDir, req.allowedFolders));
      const availableTypes = extractAvailableTypes(allowedResults);
      const filteredResults = filterBooksByType(allowedResults, type);
      const groupedResults = sortBookGroups(groupBooks(filteredResults), sort);
      const paged = paginateItems(groupedResults, page, 12);

      const config = loadConfig(configPath);
      const device = detectDevice(req.get('user-agent'));
      const allowPdfDownloads = config.allowPdfDownloads !== false;

      const html = renderSearchView({
        libraryName: getActiveLibraryName(),
        query,
        books: paged.items,
        page: paged.page,
        totalPages: paged.totalPages,
        baseUrl: cleanPrefix,
        sort,
        type,
        availableTypes,
        username: req.user ? req.user.username : null,
        showLogout: req.requireLogin && Boolean(req.user),
        csrfToken: req.userCsrf || '',
        signDownload: makeSignDownload(req),
        device,
        allowPdfDownloads
      });

      res.setHeader('Content-Type', 'text/html');
      res.send(html);
    } catch (err) {
      console.error('User search error:', err);
      res.status(500).send('Internal Server Error.');
    }
  });

  // Secure Download Route (ks_sess OR 5-min HMAC ?sig= when requireLogin is true)
  router.get('/download/:id', async (req, res) => {
    try {
      const bookId = asString(req.params.id);
      if (!bookId) return res.status(400).send('Invalid book id.');

      let allowedFolders = [''];
      if (isLoginRequired()) {
        const session = await resolveSessionUser(req);
        const sigParam = asString(req.query.sig);
        if (session) {
          allowedFolders = session.allowedFolders;
        } else if (sigParam) {
          const sigPayload = verifyDownloadSig(sigParam, bookId, secret);
          if (!sigPayload) {
            return res.status(401).send('Invalid or expired download signature.');
          }
          const sigUser = await dbGet('SELECT * FROM users WHERE id = ?', [sigPayload.uid]);
          if (!sigUser || (sigUser.sessionVersion || 1) !== sigPayload.ver) {
            return res.status(401).send('Download signature no longer valid.');
          }
          allowedFolders = (await resolveUserPermissions(sigUser.id)).allowedFolders;
        } else {
          return res.status(401).send('Authentication required.');
        }
      }

      const book = await dbGet('SELECT * FROM books WHERE id = ?', [bookId]);
      if (!book) return res.status(404).send('Book not found in database cache.');
      if (!isPathAllowed(book.parentDir, allowedFolders)) {
        return res.status(403).send('⚠️ Permission Denied: You do not have access to this book.');
      }
      if (!fs.existsSync(book.filePath)) {
        return res.status(404).send('The requested book file does not exist on disk.');
      }

      const ext = book.fileExtension.toLowerCase();
      if (!MIME_TYPES[ext]) {
        return res.status(400).send('This format is not supported for download.');
      }

      const config = loadConfig(configPath);
      const allowPdfDownloads = config.allowPdfDownloads !== false;
      const device = detectDevice(req.get('user-agent'));
      if (ext === '.pdf' && !allowPdfDownloads && (device === 'kindle' || device === 'kobo')) {
        return res.status(403).send('PDF downloads are disabled on e-ink devices.');
      }

      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const safeFileName = encodeURIComponent(book.fileName);
      const stat = fs.statSync(book.filePath);

      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"; filename*=UTF-8''${safeFileName}`);
      res.setHeader('Content-Length', stat.size);

      const stream = fs.createReadStream(book.filePath);
      res.on('close', () => {
        if (!stream.destroyed) {
          stream.destroy();
        }
      });
      stream.on('error', (streamErr) => {
        console.error('Download stream error:', streamErr);
        if (!res.headersSent) res.status(500).send('Failed to read book file from disk.');
        else res.destroy(streamErr);
      });
      stream.pipe(res);
    } catch (err) {
      console.error('User download error:', err);
      res.status(500).send('Failed to serve download file.');
    }
  });

  // Secure Thumbnail Server
  router.get('/thumbnail/:id', async (req, res) => {
    try {
      const loginRequired = isLoginRequired();
      let allowedFolders = [''];
      if (loginRequired) {
        const session = await resolveSessionUser(req);
        if (!session) return res.status(401).send('Authentication required.');
        allowedFolders = session.allowedFolders;
      }

      const bookId = asString(req.params.id);
      if (!bookId || bookId.includes('/') || bookId.includes('\\') || bookId.includes('..')) {
        return res.status(400).send('Invalid book id');
      }

      const book = await dbGet('SELECT parentDir FROM books WHERE id = ?', [bookId]);
      if (!book || !isPathAllowed(book.parentDir, allowedFolders)) {
        return res.status(403).send('Access Denied');
      }

      const resolvedThumbDir = path.resolve(THUMB_DIR);
      const thumbPath = path.resolve(resolvedThumbDir, `${bookId}.jpg`);
      if (!thumbPath.startsWith(resolvedThumbDir + path.sep)) {
        return res.status(403).send('Access Denied');
      }

      const cacheControl = loginRequired ? 'private, max-age=86400' : 'public, max-age=86400';
      res.sendFile(thumbPath, {
        headers: {
          'Content-Type': 'image/jpeg',
          'Cache-Control': cacheControl
        }
      }, (err) => {
        if (err && !res.headersSent) res.status(404).send('Not Found');
      });
    } catch (err) {
      if (!res.headersSent) res.status(500).send('Server Error');
    }
  });

  return router;
}

module.exports = {
  createUserRouter
};
