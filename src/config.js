const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'config.json');
const ADMIN_PORT = 7979;
const ADMIN_HOST = '127.0.0.1';
const BASE_PATH_REGEX = /^(\/[a-zA-Z0-9._~-]+)*$/;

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
  const suffix = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${filePath}.tmp.${process.pid}.${suffix}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, filePath);
  fs.chmodSync(filePath, 0o600);
}

function cleanBaseUrlCandidate(rawBaseUrl = '') {
  if (typeof rawBaseUrl !== 'string') return '';
  const cleaned = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

function isValidBasePath(rawBaseUrl = '') {
  if (typeof rawBaseUrl !== 'string') return false;
  const candidate = cleanBaseUrlCandidate(rawBaseUrl);
  return BASE_PATH_REGEX.test(candidate);
}

function normalizeBaseUrl(rawBaseUrl = '') {
  const candidate = cleanBaseUrlCandidate(rawBaseUrl);
  return BASE_PATH_REGEX.test(candidate) ? candidate : '';
}

function parseTrustProxyValue(rawValue) {
  if (rawValue === undefined || rawValue === null || rawValue === false) return false;
  if (rawValue === true) return 1;
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) && rawValue > 0 ? rawValue : false;
  }
  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') return false;
    if (lower === 'true' || lower === 'on' || lower === 'yes') return 1;
    if (/^\d+$/.test(trimmed)) {
      const n = parseInt(trimmed, 10);
      return n > 0 ? n : false;
    }
    return trimmed;
  }
  return false;
}

function getRuntimeConfig(filePath = CONFIG_PATH) {
  if (fs.existsSync(filePath)) {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch (_) {}
  }
  const config = loadConfig(filePath);
  const defaultUserPort = parseInt(process.env.PORT, 10) || parseInt(config.port, 10) || 8080;
  const adminPort = parseInt(process.env.ADMIN_PORT, 10) || parseInt(config.adminPort, 10) || ADMIN_PORT;
  const adminHost = String(process.env.ADMIN_HOST || config.adminHost || ADMIN_HOST).trim() || ADMIN_HOST;
  const libraryName = config.libraryName || 'Kindle Bookshelf';
  const rawBasePath = config.basePath !== undefined ? config.basePath : config.baseUrl;
  const prefix = normalizeBaseUrl(rawBasePath);
  const requireLogin = Boolean(config.requireLogin);
  const allowPdfDownloads = config.allowPdfDownloads !== false;
  const trustProxy = process.env.TRUST_PROXY !== undefined
    ? parseTrustProxyValue(process.env.TRUST_PROXY)
    : parseTrustProxyValue(config.trustProxy);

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
    allowPdfDownloads,
    trustProxy
  };
}

module.exports = {
  CONFIG_PATH,
  ADMIN_PORT,
  ADMIN_HOST,
  BASE_PATH_REGEX,
  loadConfig,
  writeConfigAtomic,
  isValidBasePath,
  normalizeBaseUrl,
  parseTrustProxyValue,
  getRuntimeConfig
};
