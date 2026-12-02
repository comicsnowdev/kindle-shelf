const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'config.json');
const ADMIN_PORT = 7979;
const ADMIN_HOST = '127.0.0.1';

function loadConfig(filePath = CONFIG_PATH) {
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

function normalizeBaseUrl(rawBaseUrl = '') {
  const cleaned = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

function getRuntimeConfig(filePath = CONFIG_PATH) {
  const config = loadConfig(filePath);
  const defaultUserPort = parseInt(process.env.PORT, 10) || parseInt(config.port, 10) || 8080;
  const adminPort = parseInt(process.env.ADMIN_PORT, 10) || parseInt(config.adminPort, 10) || ADMIN_PORT;
  const adminHost = String(process.env.ADMIN_HOST || config.adminHost || ADMIN_HOST).trim() || ADMIN_HOST;
  const libraryName = config.libraryName || 'Kindle Bookshelf';
  const rawBasePath = config.basePath !== undefined ? config.basePath : config.baseUrl;
  const prefix = normalizeBaseUrl(rawBasePath);
  const requireLogin = Boolean(config.requireLogin);
  const allowPdfDownloads = config.allowPdfDownloads !== false;
  return {
    config,
    configPath: filePath,
    adminPort,
    adminHost,
    defaultUserPort,
    libraryName,
    prefix,
    basePath: prefix,
    requireLogin,
    allowPdfDownloads
  };
}

module.exports = {
  CONFIG_PATH,
  ADMIN_PORT,
  ADMIN_HOST,
  loadConfig,
  writeConfigAtomic,
  normalizeBaseUrl,
  getRuntimeConfig
};
