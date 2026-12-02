const express = require('express');
const path = require('path');
const { initDb } = require('./db');
const { scanLibrary, getIsScanning } = require('./scanner');
const { getRuntimeConfig, loadConfig, writeConfigAtomic } = require('./src/config');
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
  prefix
} = getRuntimeConfig();

const publicDir = path.join(__dirname, 'public');

// 1. User Server Application (single-port e.g. 8080, with trust proxy = 1)
const userApp = express();
userApp.set('trust proxy', 1);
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
adminApp.set('trust proxy', 1);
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
