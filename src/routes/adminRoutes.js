const express = require('express');
const { dbAll, dbGet, dbRun } = require('../../db');
const { renderAdminView } = require('../views/adminView');
const { loadConfig, writeConfigAtomic, normalizeBaseUrl, ADMIN_PORT, ADMIN_HOST } = require('../config');
const { MIN_PIN_LENGTH, isValidPin, getSecretKey, hashSecret } = require('../auth');
const { createAdminAuth } = require('./adminAuth');

function parseHostHeader(rawHost) {
  const host = String(rawHost || '').trim();
  if (!host) return { hostname: 'localhost', hasPort: true };
  if (host.startsWith('[')) {
    const match = host.match(/^(\[[^\]]+\])(?::(\d+))?$/);
    if (match) return { hostname: match[1], hasPort: Boolean(match[2]) };
  }
  const match = host.match(/^([^:]+)(?::(\d+))?$/);
  if (match) return { hostname: match[1], hasPort: Boolean(match[2]) };
  return { hostname: host, hasPort: false };
}

function buildUserPortalUrl(req, userPort, basePath = '') {
  const protocol = req.protocol || 'http';
  const { hostname, hasPort } = parseHostHeader(req.get('host'));
  const normalizedBase = normalizeBaseUrl(basePath);
  const portSuffix = hasPort ? `:${userPort}` : '';
  return `${protocol}://${hostname}${portSuffix}${normalizedBase}/browse`;
}

function createAdminRouter({
  prefix = '',
  libraryName = 'Kindle Bookshelf',
  configPath,
  adminPort = ADMIN_PORT,
  defaultUserPort = 8080,
  scanLibrary,
  getIsScanning,
  setupScanScheduler,
  secretKey
}) {
  const router = express.Router();
  const cleanPrefix = prefix.replace(/\/+$/, '');
  const secret = secretKey || getSecretKey();

  const {
    issueAdminSession,
    isAdminAuthEnabled,
    requireCsrf,
    requireAdminAuth,
    registerAdminAuthRoutes
  } = createAdminAuth({ cleanPrefix, libraryName, configPath, secret });

  registerAdminAuthRoutes(router);

  // Admin Dashboard UI
  router.get('/', requireAdminAuth, async (req, res) => {
    try {
      const session = req.adminSession || issueAdminSession(req, res, { admin: !isAdminAuthEnabled() });
      const error = req.query.err || null;
      const success = req.query.success || null;

      const users = await dbAll('SELECT * FROM users ORDER BY username COLLATE NOCASE');
      const permissions = await dbAll(`
        SELECT user_permissions.id, users.username, user_permissions.allowedFolder
        FROM user_permissions
        JOIN users ON user_permissions.userId = users.id
        ORDER BY users.username COLLATE NOCASE, user_permissions.allowedFolder COLLATE NOCASE
      `);
      const distinctDirs = await dbAll(
        "SELECT DISTINCT parentDir FROM books WHERE parentDir != '' AND parentDir IS NOT NULL ORDER BY parentDir COLLATE NOCASE"
      );
      const availableFolders = distinctDirs.map((row) => row.parentDir);

      const currentConfig = loadConfig(configPath);
      const scanIntervalValue = currentConfig.scanIntervalValue !== undefined
        ? parseInt(currentConfig.scanIntervalValue, 10) || 0
        : 0;
      const scanIntervalUnit = currentConfig.scanIntervalUnit || 'hours';
      const activeName = currentConfig.libraryName || libraryName;
      const userPort = parseInt(currentConfig.port, 10) || defaultUserPort;
      const effectiveBasePath = normalizeBaseUrl(
        currentConfig.basePath !== undefined
          ? currentConfig.basePath
          : (currentConfig.baseUrl !== undefined ? currentConfig.baseUrl : cleanPrefix)
      );
      const userPortalUrl = buildUserPortalUrl(req, userPort, effectiveBasePath);

      const html = renderAdminView({
        libraryName: activeName,
        users,
        permissions,
        availableFolders,
        isScanning: getIsScanning(),
        error,
        success,
        baseUrl: cleanPrefix,
        userPortalUrl,
        scanIntervalValue,
        scanIntervalUnit,
        csrfToken: session.csrf,
        adminAuthEnabled: isAdminAuthEnabled(),
        settings: {
          libraryName: activeName,
          port: userPort,
          adminPort: parseInt(currentConfig.adminPort, 10) || adminPort,
          adminHost: currentConfig.adminHost || ADMIN_HOST,
          basePath: currentConfig.basePath !== undefined ? currentConfig.basePath : (currentConfig.baseUrl || ''),
          libraries: currentConfig.libraries || [],
          requireLogin: Boolean(currentConfig.requireLogin)
        }
      });

      res.setHeader('Content-Type', 'text/html');
      res.send(html);
    } catch (err) {
      console.error('Admin dashboard error:', err);
      res.status(500).send('Admin Console encountered a fatal error.');
    }
  });

  // Trigger Library Scan
  router.post('/scan', requireAdminAuth, requireCsrf, (req, res) => {
    scanLibrary().catch((err) => console.error('Background manual rescan error:', err));
    res.redirect(`${cleanPrefix}/?success=Manual library rescan triggered in background!`);
  });

  // Update Scan Schedule
  router.post('/scan/schedule', requireAdminAuth, requireCsrf, (req, res) => {
    try {
      const value = parseInt(req.body.scanIntervalValue, 10);
      const unit = (req.body.scanIntervalUnit || '').trim().toLowerCase();

      if (isNaN(value) || value < 0) {
        return res.redirect(`${cleanPrefix}/?err=Invalid interval value.`);
      }
      if (value > 0 && !['hours', 'days', 'weeks'].includes(unit)) {
        return res.redirect(`${cleanPrefix}/?err=Invalid interval unit.`);
      }

      const currentConfig = loadConfig(configPath);
      currentConfig.scanIntervalValue = value;
      currentConfig.scanIntervalUnit = unit;
      writeConfigAtomic(configPath, currentConfig);
      setupScanScheduler();

      const msg = value === 0
        ? 'Scheduled auto-scan disabled.'
        : `Auto-scan schedule saved: Runs every ${value} ${unit}!`;
      res.redirect(`${cleanPrefix}/?success=${encodeURIComponent(msg)}`);
    } catch (err) {
      console.error('Failed to update scan schedule:', err);
      res.redirect(`${cleanPrefix}/?err=Failed to save scan schedule.`);
    }
  });

  // Save Full Server & Library Settings
  router.post('/settings', requireAdminAuth, requireCsrf, (req, res) => {
    try {
      const nextName = String(req.body.libraryName || '').trim();
      const nextPort = parseInt(req.body.port, 10);
      const nextAdminPort = parseInt(req.body.adminPort, 10);
      const nextAdminHost = String(req.body.adminHost || '').trim() || ADMIN_HOST;
      const nextBasePath = normalizeBaseUrl(req.body.basePath || '');
      const nextScanVal = parseInt(req.body.scanIntervalValue, 10);
      const nextScanUnit = String(req.body.scanIntervalUnit || 'hours').trim().toLowerCase();
      const nextRequireLogin = req.body.requireLogin === '1' || req.body.requireLogin === 'true';
      const nextAllowPdfDownloads = req.body.allowPdfDownloads === '1' || req.body.allowPdfDownloads === 'true';
      const nextLibraries = String(req.body.libraries || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      if (!nextName) return res.redirect(`${cleanPrefix}/?err=Library Name is required.`);
      if (isNaN(nextPort) || nextPort < 1024 || nextPort > 65535) {
        return res.redirect(`${cleanPrefix}/?err=User port must be between 1024 and 65535.`);
      }
      if (isNaN(nextAdminPort) || nextAdminPort < 1024 || nextAdminPort > 65535) {
        return res.redirect(`${cleanPrefix}/?err=Admin port must be between 1024 and 65535.`);
      }
      if (nextPort === nextAdminPort) {
        return res.redirect(`${cleanPrefix}/?err=User port and Admin port cannot be the same.`);
      }
      if (isNaN(nextScanVal) || nextScanVal < 0 || !['hours', 'days', 'weeks'].includes(nextScanUnit)) {
        return res.redirect(`${cleanPrefix}/?err=Invalid scan interval settings.`);
      }
      if (nextLibraries.length === 0) {
        return res.redirect(`${cleanPrefix}/?err=At least one library directory is required.`);
      }

      const currentConfig = loadConfig(configPath);
      const updatedConfig = {
        ...currentConfig,
        libraryName: nextName,
        port: nextPort,
        adminPort: nextAdminPort,
        adminHost: nextAdminHost,
        basePath: nextBasePath,
        scanIntervalValue: nextScanVal,
        scanIntervalUnit: nextScanUnit,
        libraries: nextLibraries,
        requireLogin: nextRequireLogin,
        allowPdfDownloads: nextAllowPdfDownloads
      };
      delete updatedConfig.baseUrl;

      const newAdminPassword = String(req.body.adminPassword || '');
      if (newAdminPassword) {
        updatedConfig.adminPasswordHash = hashSecret(newAdminPassword);
      }

      writeConfigAtomic(configPath, updatedConfig);
      setupScanScheduler();
      res.redirect(`${cleanPrefix}/?success=${encodeURIComponent('Settings saved successfully!')}`);
    } catch (err) {
      console.error('Failed to save settings:', err);
      res.redirect(`${cleanPrefix}/?err=Failed to save settings.`);
    }
  });

  // Add User (Single-port with PIN)
  router.post('/user/add', requireAdminAuth, requireCsrf, async (req, res) => {
    try {
      const username = (req.body.username || '').trim();
      const pin = String(req.body.pin || '');
      const portRaw = req.body.port;
      const port = portRaw !== undefined && String(portRaw).trim() !== '' ? parseInt(portRaw, 10) : null;

      if (!username || !isValidPin(pin)) {
        return res.redirect(`${cleanPrefix}/?err=${encodeURIComponent(`Username and a PIN of at least ${MIN_PIN_LENGTH} characters are required.`)}`);
      }
      if (port !== null && (isNaN(port) || port < 1024 || port > 65535 || port === adminPort)) {
        return res.redirect(`${cleanPrefix}/?err=Invalid port number.`);
      }

      const existingName = await dbGet('SELECT id FROM users WHERE username = ?', [username]);
      if (existingName) {
        return res.redirect(`${cleanPrefix}/?err=Username "${username}" already exists.`);
      }

      const pinHash = hashSecret(pin);
      await dbRun(
        'INSERT INTO users (username, port, pinHash, sessionVersion) VALUES (?, ?, ?, 1)',
        [username, port, pinHash]
      );
      res.redirect(`${cleanPrefix}/?success=${encodeURIComponent(`User "${username}" created!`)}`);
    } catch (err) {
      console.error('Add user error:', err);
      res.redirect(`${cleanPrefix}/?err=Internal Database Error adding user.`);
    }
  });

  // Update User PIN (increments sessionVersion to invalidate old sessions)
  router.post('/user/pin/:id', requireAdminAuth, requireCsrf, async (req, res) => {
    try {
      const userId = parseInt(req.params.id, 10);
      const pin = String(req.body.pin || '');
      if (!isValidPin(pin)) {
        return res.redirect(`${cleanPrefix}/?err=${encodeURIComponent(`PIN must be at least ${MIN_PIN_LENGTH} characters.`)}`);
      }

      const user = await dbGet('SELECT * FROM users WHERE id = ?', [userId]);
      if (!user) return res.redirect(`${cleanPrefix}/?err=User not found.`);

      const pinHash = hashSecret(pin);
      await dbRun(
        'UPDATE users SET pinHash = ?, sessionVersion = COALESCE(sessionVersion, 1) + 1 WHERE id = ?',
        [pinHash, userId]
      );
      res.redirect(`${cleanPrefix}/?success=${encodeURIComponent(`PIN updated for "${user.username}".`)}`);
    } catch (err) {
      console.error('Update PIN error:', err);
      res.redirect(`${cleanPrefix}/?err=Database Error updating user PIN.`);
    }
  });

  // Delete User
  router.post('/user/delete/:id', requireAdminAuth, requireCsrf, async (req, res) => {
    try {
      const userId = parseInt(req.params.id, 10);
      const user = await dbGet('SELECT * FROM users WHERE id = ?', [userId]);
      if (!user) {
        return res.redirect(`${cleanPrefix}/?err=User not found.`);
      }
      await dbRun('DELETE FROM users WHERE id = ?', [userId]);
      res.redirect(`${cleanPrefix}/?success=${encodeURIComponent(`User "${user.username}" deleted.`)}`);
    } catch (err) {
      console.error('Delete user error:', err);
      res.redirect(`${cleanPrefix}/?err=Database Error deleting user.`);
    }
  });

  // Grant Folder Permission
  router.post('/permission/add', requireAdminAuth, requireCsrf, async (req, res) => {
    try {
      const userId = parseInt(req.body.userId, 10);
      const folder = req.body.folder === '/' ? '' : req.body.folder;

      const user = await dbGet('SELECT username FROM users WHERE id = ?', [userId]);
      if (!user) {
        return res.redirect(`${cleanPrefix}/?err=Selected User does not exist.`);
      }

      const existing = await dbGet(
        'SELECT id FROM user_permissions WHERE userId = ? AND allowedFolder = ?',
        [userId, folder]
      );
      if (existing) {
        return res.redirect(`${cleanPrefix}/?err=${encodeURIComponent(`${user.username} already has access to this folder.`)}`);
      }

      await dbRun('INSERT INTO user_permissions (userId, allowedFolder) VALUES (?, ?)', [userId, folder]);
      res.redirect(`${cleanPrefix}/?success=${encodeURIComponent(`Access granted to ${user.username}!`)}`);
    } catch (err) {
      console.error('Add permission error:', err);
      res.redirect(`${cleanPrefix}/?err=Database Error granting folder permissions.`);
    }
  });

  // Revoke Folder Permission
  router.post('/permission/delete/:id', requireAdminAuth, requireCsrf, async (req, res) => {
    try {
      const permId = parseInt(req.params.id, 10);
      const perm = await dbGet('SELECT id FROM user_permissions WHERE id = ?', [permId]);
      if (!perm) {
        return res.redirect(`${cleanPrefix}/?err=Permission record not found.`);
      }
      await dbRun('DELETE FROM user_permissions WHERE id = ?', [permId]);
      res.redirect(`${cleanPrefix}/?success=Access revoked successfully.`);
    } catch (err) {
      console.error('Delete permission error:', err);
      res.redirect(`${cleanPrefix}/?err=Database Error revoking permissions.`);
    }
  });

  return router;
}

module.exports = {
  createAdminRouter
};
