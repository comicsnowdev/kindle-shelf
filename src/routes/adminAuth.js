const crypto = require('crypto');
const fs = require('fs');
const { loadConfig, writeConfigAtomic } = require('../config');
const { renderAdminLoginView } = require('../views/adminPartials');
const { asString } = require('../security');
const {
  ADMIN_SESSION_COOKIE,
  TOKEN_TYPES,
  verifySecret,
  signToken,
  verifyToken,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  createRateLimiter,
  validateOriginHost,
  timingSafeEqualStr
} = require('../auth');

const ADMIN_SESSION_MAX_AGE_SEC = 7 * 24 * 3600;

function createAdminAuth({ cleanPrefix, libraryName, configPath, secret }) {
  const loginLimiter = createRateLimiter({ maxAttempts: 5, windowMs: 15 * 60 * 1000 });
  let memSessionVersion = 1;

  function getAdminSessionVersion() {
    const cfg = loadConfig(configPath);
    const cfgVer = typeof cfg.adminSessionVersion === 'number' ? cfg.adminSessionVersion : 1;
    if (cfgVer > memSessionVersion) {
      memSessionVersion = cfgVer;
    }
    return memSessionVersion;
  }

  function bumpAdminSessionVersion() {
    const nextVer = getAdminSessionVersion() + 1;
    memSessionVersion = nextVer;
    if (configPath && fs.existsSync(configPath)) {
      try {
        const cfg = loadConfig(configPath);
        cfg.adminSessionVersion = nextVer;
        writeConfigAtomic(configPath, cfg);
      } catch (err) {
        console.error('Failed to persist adminSessionVersion:', err.message);
      }
    }
    return nextVer;
  }

  function getAdminSession(req) {
    const cookies = parseCookies(req);
    const payload = verifyToken(cookies[ADMIN_SESSION_COOKIE], secret, TOKEN_TYPES.ADMIN_SESS);
    if (!payload) return null;
    if (payload.ver !== getAdminSessionVersion()) return null;
    return payload;
  }

  function issueAdminSession(req, res, { admin = false, csrf = crypto.randomBytes(24).toString('hex') } = {}) {
    const payload = {
      typ: TOKEN_TYPES.ADMIN_SESS,
      admin,
      ver: getAdminSessionVersion(),
      csrf,
      exp: Date.now() + ADMIN_SESSION_MAX_AGE_SEC * 1000
    };
    const token = signToken(payload, secret);
    setSessionCookie(req, res, ADMIN_SESSION_COOKIE, token, {
      maxAgeSec: ADMIN_SESSION_MAX_AGE_SEC,
      path: cleanPrefix || '/'
    });
    return payload;
  }

  function isAdminAuthEnabled() {
    if (process.env.ADMIN_PASSWORD) return true;
    return Boolean(loadConfig(configPath).adminPasswordHash);
  }

  async function verifyAdminPassword(password) {
    if (typeof password !== 'string') return false;
    if (process.env.ADMIN_PASSWORD) {
      return timingSafeEqualStr(password, String(process.env.ADMIN_PASSWORD));
    }
    const cfg = loadConfig(configPath);
    return cfg.adminPasswordHash ? await verifySecret(password, cfg.adminPasswordHash) : false;
  }

  function requireCsrf(req, res, next) {
    if (!validateOriginHost(req)) {
      return res.status(403).send('Forbidden: Invalid Origin or Host header.');
    }
    const session = getAdminSession(req);
    const bodyCsrf = asString(req.body && req.body._csrf);
    if (!session || !session.csrf || !timingSafeEqualStr(bodyCsrf, session.csrf)) {
      return res.status(403).send('Forbidden: Invalid or missing CSRF token.');
    }
    req.adminSession = session;
    next();
  }

  function requireAdminAuth(req, res, next) {
    const authEnabled = isAdminAuthEnabled();
    const session = getAdminSession(req);
    if (authEnabled && (!session || !session.admin)) {
      if (req.method === 'GET') {
        return res.redirect(`${cleanPrefix}/login`);
      }
      return res.status(403).send('Forbidden: Admin authentication required.');
    }
    req.adminSession = session;
    next();
  }

  function registerAdminAuthRoutes(router) {
    router.get('/login', (req, res) => {
      const activeName = loadConfig(configPath).libraryName || libraryName;
      if (!isAdminAuthEnabled()) return res.redirect(`${cleanPrefix}/`);
      let session = getAdminSession(req);
      if (session && session.admin) return res.redirect(`${cleanPrefix}/`);
      if (!session || !session.csrf) {
        session = issueAdminSession(req, res, { admin: false });
      }
      res.setHeader('Content-Type', 'text/html');
      res.send(renderAdminLoginView({ libraryName: activeName, baseUrl: cleanPrefix, csrfToken: session.csrf }));
    });

    router.post('/login', requireCsrf, async (req, res) => {
      try {
        const activeName = loadConfig(configPath).libraryName || libraryName;
        if (!isAdminAuthEnabled()) return res.redirect(`${cleanPrefix}/`);
        const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
        const limit = loginLimiter.isBlocked(ip);
        if (limit.blocked) {
          res.status(429).setHeader('Content-Type', 'text/html');
          return res.send(renderAdminLoginView({
            libraryName: activeName,
            baseUrl: cleanPrefix,
            csrfToken: req.adminSession.csrf,
            error: `Too many failed attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minute(s).`
          }));
        }

        const password = asString(req.body && req.body.password);
        if (!(await verifyAdminPassword(password))) {
          loginLimiter.recordFailure(ip);
          res.status(401).setHeader('Content-Type', 'text/html');
          return res.send(renderAdminLoginView({
            libraryName: activeName,
            baseUrl: cleanPrefix,
            csrfToken: req.adminSession.csrf,
            error: 'Invalid administrator password.'
          }));
        }

        loginLimiter.reset(ip);
        issueAdminSession(req, res, { admin: true });
        res.redirect(`${cleanPrefix}/`);
      } catch (err) {
        console.error('Admin login error:', err);
        res.status(500).send('Internal Server Error.');
      }
    });

    router.post('/logout', requireCsrf, (req, res) => {
      if (req.adminSession && req.adminSession.admin) {
        bumpAdminSessionVersion();
      }
      clearSessionCookie(req, res, ADMIN_SESSION_COOKIE, { path: cleanPrefix || '/' });
      res.redirect(`${cleanPrefix}/login`);
    });
  }

  return {
    issueAdminSession,
    isAdminAuthEnabled,
    bumpAdminSessionVersion,
    requireCsrf,
    requireAdminAuth,
    registerAdminAuthRoutes
  };
}

module.exports = {
  createAdminAuth
};
