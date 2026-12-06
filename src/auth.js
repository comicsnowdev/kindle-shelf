const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../db');

const DEFAULT_SECRET_PATH = path.join(DATA_DIR, 'secret.key');
const USER_SESSION_COOKIE = 'ks_sess';
const USER_LOGIN_CSRF_COOKIE = 'ks_login_csrf';
const ADMIN_SESSION_COOKIE = 'ks_admin_sess';
const DOWNLOAD_SIG_TTL_MS = 5 * 60 * 1000;
const MIN_PIN_LENGTH = 6;
const MIN_ADMIN_PASSWORD_LENGTH = 8;
const MAX_SECRET_LENGTH = 128;

const TOKEN_TYPES = {
  USER_SESS: 'user_sess',
  ADMIN_SESS: 'admin_sess',
  DL_SIG: 'dl_sig',
  LOGIN_CSRF: 'login_csrf'
};

// Precomputed dummy hash placeholder (computed lazily if needed, or static salt:hash)
let dummyHashPromise = null;
function getDummySecretHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = hashSecret('kindle-shelf-dummy-timing-guard');
  }
  return dummyHashPromise;
}

function isValidPin(pin) {
  if (typeof pin !== 'string') return false;
  if (pin.length > MAX_SECRET_LENGTH) return false;
  return pin.trim().length >= MIN_PIN_LENGTH;
}

function isValidAdminPassword(password) {
  if (typeof password !== 'string') return false;
  if (password.length > MAX_SECRET_LENGTH) return false;
  const trimmed = password.trim();
  if (trimmed.length < MIN_ADMIN_PASSWORD_LENGTH) return false;
  if (/^(.)\1+$/.test(trimmed)) return false;
  return true;
}

function scryptAsync(secret, salt, keylen) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(String(secret), salt, 64)).toString('hex');
  return `${salt}:${derived}`;
}

async function verifySecret(secret, storedHash) {
  if (typeof secret !== 'string' || secret.length > 1024) return false;
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  try {
    const [salt, expectedHex] = parts;
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (expectedBuf.length === 0) return false;
    const actualBuf = await scryptAsync(secret, salt, expectedBuf.length);
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

function getSecretKey(secretPath = DEFAULT_SECRET_PATH) {
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) {
      return existing;
    }
  }
  const dir = path.dirname(secretPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, `${generated}\n`, { mode: 0o600 });
  fs.chmodSync(secretPath, 0o600);
  return generated;
}

function signToken(payload, secret) {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token, secret, expectedType = null) {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || typeof payload !== 'object') return null;
    if (expectedType && payload.typ !== expectedType) return null;
    if (typeof payload.exp === 'number' && Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req && req.headers ? req.headers.cookie : '';
  const cookies = {};
  if (!header || typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function isHttpsRequest(req) {
  if (!req) return false;
  if (req.secure) return true;
  const proto = req.headers && req.headers['x-forwarded-proto'];
  if (!proto) return false;
  return String(proto).split(',')[0].trim().toLowerCase() === 'https';
}

function appendSetCookie(res, cookieStr) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookieStr]);
  }
}

function setSessionCookie(req, res, name, value, { maxAgeSec = 604800, path: cookiePath = '/' } = {}) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${cookiePath || '/'}`,
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
}

function clearSessionCookie(req, res, name, { path: cookiePath = '/' } = {}) {
  const parts = [
    `${name}=`,
    `Path=${cookiePath || '/'}`,
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
}

function createDownloadSig(bookId, uid, ver, secret, ttlMs = DOWNLOAD_SIG_TTL_MS) {
  return signToken({
    typ: TOKEN_TYPES.DL_SIG,
    id: String(bookId),
    uid,
    ver: ver || 1,
    exp: Date.now() + ttlMs
  }, secret);
}

function verifyDownloadSig(sig, bookId, secret) {
  const payload = verifyToken(sig, secret, TOKEN_TYPES.DL_SIG);
  if (!payload || payload.id !== String(bookId)) return null;
  return payload;
}

function createRateLimiter({
  maxAttempts = 5,
  windowMs = 15 * 60 * 1000,
  maxKeys = 10000,
  sweepIntervalMs = 5 * 60 * 1000
} = {}) {
  const attempts = new Map();

  function prune(key, now) {
    const list = attempts.get(key);
    if (!list) return [];
    const cutoff = now - windowMs;
    const recent = list.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      attempts.delete(key);
    } else {
      attempts.set(key, recent);
    }
    return recent;
  }

  function sweep(now = Date.now()) {
    const cutoff = now - windowMs;
    for (const [key, list] of attempts.entries()) {
      const recent = list.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        attempts.delete(key);
      } else if (recent.length !== list.length) {
        attempts.set(key, recent);
      }
    }
  }

  let sweepTimer = null;
  if (sweepIntervalMs > 0) {
    sweepTimer = setInterval(() => sweep(Date.now()), sweepIntervalMs);
    sweepTimer.unref();
  }

  return {
    isBlocked(key, now = Date.now()) {
      const recent = prune(key, now);
      if (recent.length < maxAttempts) {
        return { blocked: false, retryAfterSec: 0 };
      }
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return { blocked: true, retryAfterSec };
    },
    recordFailure(key, now = Date.now()) {
      const recent = prune(key, now);
      if (!attempts.has(key) && attempts.size >= maxKeys) {
        sweep(now);
        while (attempts.size >= maxKeys) {
          const oldestKey = attempts.keys().next().value;
          attempts.delete(oldestKey);
        }
      }
      recent.push(now);
      attempts.delete(key);
      attempts.set(key, recent);
    },
    reset(key) {
      attempts.delete(key);
    },
    sweep,
    size() {
      return attempts.size;
    },
    dispose() {
      if (sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
      }
      attempts.clear();
    }
  };
}

function validateOriginHost(req) {
  const host = req && req.headers ? req.headers.host : '';
  if (!host) return false;
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const referer = req.headers.referer;
  if (referer) {
    try {
      return new URL(referer).host === host;
    } catch {
      return false;
    }
  }
  return true;
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
  USER_SESSION_COOKIE,
  USER_LOGIN_CSRF_COOKIE,
  ADMIN_SESSION_COOKIE,
  DOWNLOAD_SIG_TTL_MS,
  MIN_PIN_LENGTH,
  MIN_ADMIN_PASSWORD_LENGTH,
  TOKEN_TYPES,
  getDummySecretHash,
  isValidPin,
  isValidAdminPassword,
  hashSecret,
  verifySecret,
  getSecretKey,
  signToken,
  verifyToken,
  parseCookies,
  isHttpsRequest,
  setSessionCookie,
  clearSessionCookie,
  createDownloadSig,
  verifyDownloadSig,
  createRateLimiter,
  validateOriginHost,
  timingSafeEqualStr
};
