const express = require('express');
const path = require('path');
const { initDb, closeDb } = require('./db');
const { scanLibrary, getIsScanning } = require('./scanner');
const { getRuntimeConfig, loadConfig, writeConfigAtomic } = require('./src/config');
const { applySecurityHeaders, isLoopbackHost } = require('./src/security');
const { createListenerManager } = require('./src/services/listenerManager');
const { createScanScheduler } = require('./src/services/scanScheduler');
const { isPathAllowed, groupBooks } = require('./src/services/libraryService');
const { createAdminRouter } = require('./src/routes/adminRoutes');
const { createUserRouter } = require('./src/routes/userRoutes');

const {
  configPath,
  adminPort,
  adminHost,
  defaultUserPort,
  libraryName,
  prefix,
  trustProxy
} = getRuntimeConfig();

const publicDir = path.join(__dirname, 'public');

// 1. User Server Application (single-port e.g. 8080, opt-in trust proxy)
const userApp = express();
userApp.disable('x-powered-by');
if (trustProxy) userApp.set('trust proxy', trustProxy);
userApp.use(applySecurityHeaders);
userApp.use(prefix || '/', express.static(publicDir));
userApp.use(prefix || '/', createUserRouter({
  prefix,
  libraryName,
  configPath,
  getIsScanning
}));

// 2. Listener Manager & Scan Scheduler
const {
  startUserListener,
  stopUserListener,
  stopAllListeners
} = createListenerManager({ userApp, prefix });

const {
  setupScanScheduler,
  stopScanScheduler
} = createScanScheduler({ configPath, scanLibrary });

// 3. Admin Server Application (port 7979, bound to adminHost e.g. 127.0.0.1)
const adminApp = express();
adminApp.disable('x-powered-by');
if (trustProxy) adminApp.set('trust proxy', trustProxy);
adminApp.use(applySecurityHeaders);
adminApp.use(express.urlencoded({ extended: true }));
adminApp.use(express.json());
adminApp.use(prefix || '/', express.static(publicDir));
adminApp.use(prefix || '/', createAdminRouter({
  prefix,
  libraryName,
  configPath,
  adminPort,
  defaultUserPort,
  scanLibrary,
  getIsScanning,
  setupScanScheduler
}));

function validateAdminBindSecurity(targetHost, targetConfigPath) {
  if (isLoopbackHost(targetHost)) return;
  const cfg = loadConfig(targetConfigPath);
  const hasAuth = Boolean(process.env.ADMIN_PASSWORD || cfg.adminPasswordHash);
  if (!hasAuth) {
    throw new Error(
      `Refusing to bind Admin Console to non-loopback host "${targetHost}" without ADMIN_PASSWORD or adminPasswordHash configured.`
    );
  }
}

function resolveSafeAdminHost(targetHost, targetConfigPath) {
  if (isLoopbackHost(targetHost)) return targetHost;
  const cfg = loadConfig(targetConfigPath);
  const hasAuth = Boolean(process.env.ADMIN_PASSWORD || cfg.adminPasswordHash);
  if (!hasAuth) {
    console.warn(
      `[security] No ADMIN_PASSWORD or adminPasswordHash configured; binding Admin Console to 127.0.0.1 instead of "${targetHost}".`
    );
    return '127.0.0.1';
  }
  return targetHost;
}

// 4. App Boot Sequence
async function startServer() {
  try {
    console.log('Initializing SQLite Database schema...');
    await initDb();

    const adminServer = adminApp.listen(adminPort, adminHost, () => {
      console.log('====================================================');
      console.log(' KINDLE SHELF - ADMIN CONSOLE ACTIVE ');
      console.log(` Manage everything here: http://${adminHost}:${adminPort}${prefix} `);
      console.log('====================================================');
    });
    adminServer.on('error', (err) => {
      console.error(`Admin server error on ${adminHost}:${adminPort}:`, err.message);
      closeDb();
      process.exit(1);
    });

    console.log(`Starting single-port user portal on :${defaultUserPort}...`);
    await startUserListener(defaultUserPort);

    setupScanScheduler();

    console.log('Triggering background boot-time library scan...');
    scanLibrary().catch((err) => console.error('Background boot-time scan error:', err));

    const shutdown = (signal) => {
      console.log(`Received ${signal}, shutting down gracefully...`);
      stopScanScheduler();
      stopAllListeners();
      adminServer.close(() => {
        closeDb();
        process.exit(0);
      });
      setTimeout(() => {
        closeDb();
        process.exit(0);
      }, 5000).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('unhandledRejection', (reason) => {
      console.error('Unhandled Promise Rejection:', reason);
    });
  } catch (err) {
    console.error('Failed to start Kindle Shelf system:', err);
    closeDb();
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = {
  adminApp,
  userApp,
  validateAdminBindSecurity,
  isPathAllowed,
  groupBooks,
  startUserListener,
  stopUserListener,
  writeConfigAtomic,
  loadConfig
};
