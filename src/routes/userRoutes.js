const express = require('express');
const fs = require('fs');
const path = require('path');
const { dbAll, dbGet, THUMB_DIR } = require('../../db');
const { loadConfig } = require('../config');
const { renderFolderView, renderSearchView } = require('../views/userViews');
const { MIME_TYPES, detectDevice } = require('../formats');
const { getSecretKey, verifyDownloadSig } = require('../auth');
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

function createUserRouter({ prefix = '', libraryName = 'Kindle Bookshelf', configPath, getIsScanning, secretKey }) {
  const router = express.Router();
  const cleanPrefix = prefix.replace(/\/+$/, '');
  const secret = secretKey || getSecretKey();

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
      const rawSubdir = req.params.subdir || '';
      let currentSubdir = rawSubdir
        ? path.normalize(rawSubdir).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^\/+/, '')
        : '';
      if (currentSubdir === '.') currentSubdir = '';

      const config = loadConfig(configPath);
      const activeName = config.libraryName || libraryName;
      const libraries = config.libraries || [];
      if (libraries.length === 0) {
        return res.status(500).send('Error: No libraries defined on host.');
      }

      const libraryRoot = libraries[0];
      const sort = normalizeSort(req.query.sort);
      const type = normalizeType(req.query.type);
      const page = normalizePage(req.query.p);
      const signDownload = makeSignDownload(req);
      const showLogout = req.requireLogin && Boolean(req.user);
      const username = req.user ? req.user.username : null;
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

      const physicalPath = path.join(libraryRoot, currentSubdir);
      if (!fs.existsSync(physicalPath)) {
        return res.status(404).send('Directory not found on disk.');
      }

      const subdirs = listSubdirs(physicalPath);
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
      const query = (req.query.q || '').trim();
      if (!query) {
        return res.redirect(`${cleanPrefix}/`);
      }

      const sort = normalizeSort(req.query.sort);
      const type = normalizeType(req.query.type);
      const page = normalizePage(req.query.p);

      const results = await dbAll(
        `SELECT * FROM books
         WHERE title LIKE ? OR author LIKE ? OR fileName LIKE ?
         ORDER BY ${getOrderByClause(sort)}`,
        [`%${query}%`, `%${query}%`, `%${query}%`]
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
      let allowedFolders = [''];
      if (isLoginRequired()) {
        const session = await resolveSessionUser(req);
        if (session) {
          allowedFolders = session.allowedFolders;
        } else if (req.query.sig) {
          const sigPayload = verifyDownloadSig(String(req.query.sig), req.params.id, secret);
          if (!sigPayload) {
            return res.status(401).send('Invalid or expired download signature.');
          }
          const sigUser = await dbGet('SELECT * FROM users WHERE id = ?', [sigPayload.uid]);
          if (!sigUser || (sigUser.sessionVersion || 1) !== (sigPayload.ver || 1)) {
            return res.status(401).send('Download signature no longer valid.');
          }
          allowedFolders = (await resolveUserPermissions(sigUser.id)).allowedFolders;
        } else {
          return res.status(401).send('Authentication required.');
        }
      }

      const book = await dbGet('SELECT * FROM books WHERE id = ?', [req.params.id]);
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
      let allowedFolders = [''];
      if (isLoginRequired()) {
        const session = await resolveSessionUser(req);
        if (!session) return res.status(401).send('Authentication required.');
        allowedFolders = session.allowedFolders;
      }

      const bookId = req.params.id;
      const book = await dbGet('SELECT parentDir FROM books WHERE id = ?', [bookId]);
      if (!book || !isPathAllowed(book.parentDir, allowedFolders)) {
        return res.status(403).send('Access Denied');
      }

      const thumbPath = path.join(THUMB_DIR, `${bookId}.jpg`);
      res.sendFile(thumbPath, {
        headers: {
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'public, max-age=86400'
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
