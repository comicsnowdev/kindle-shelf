const { dbAll, dbGet } = require('../../db');
const { loadConfig } = require('../config');
const { renderLoginView } = require('../views/userViews');
const {
  USER_SESSION_COOKIE,
  verifySecret,
  signToken,
  verifyToken,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  createDownloadSig,
  createRateLimiter
} = require('../auth');

const SESSION_MAX_AGE_SEC = 30 * 24 * 3600;

function createUserAuth({ cleanPrefix, libraryName, configPath, secret }) {
  const loginLimiter = createRateLimiter({ maxAttempts: 5, windowMs: 15 * 60 * 1000 });

  async function resolveUserPermissions(userId) {
    const perms = await dbAll('SELECT allowedFolder FROM user_permissions WHERE userId = ?', [userId]);
    const allowedFolders = perms.map((p) => p.allowedFolder);
    return { allowedFolders, hasFullAccess: allowedFolders.includes('') };
  }

  async function resolveSessionUser(req) {
    const cookies = parseCookies(req);
    const payload = verifyToken(cookies[USER_SESSION_COOKIE], secret);
    if (!payload || !payload.uid) return null;

    const user = await dbGet('SELECT * FROM users WHERE id = ?', [payload.uid]);
    if (!user || (user.sessionVersion || 1) !== (payload.ver || 1)) return null;

    const { allowedFolders, hasFullAccess } = await resolveUserPermissions(user.id);
    return { user, allowedFolders, hasFullAccess };
  }

  function isLoginRequired() {
    return Boolean(loadConfig(configPath).requireLogin);
  }

  function getActiveLibraryName() {
    return loadConfig(configPath).libraryName || libraryName;
  }

  function makeSignDownload(req) {
    if (!req.requireLogin || !req.user) return null;
    return (bookId) => createDownloadSig(bookId, req.user.id, req.user.sessionVersion || 1, secret);
  }

  async function requireAuthHtml(req, res, next) {
    try {
      req.requireLogin = isLoginRequired();
      if (!req.requireLogin) {
        req.user = null;
        req.allowedFolders = [''];
        req.hasFullAccess = true;
        return next();
      }
      const session = await resolveSessionUser(req);
      if (!session) {
        return res.redirect(`${cleanPrefix}/login`);
      }
      req.user = session.user;
      req.allowedFolders = session.allowedFolders;
      req.hasFullAccess = session.hasFullAccess;
      next();
    } catch (err) {
      console.error('Auth middleware error:', err);
      res.status(500).send('Authentication failed.');
    }
  }

  function registerAuthRoutes(router) {
    router.get('/login', async (req, res) => {
      try {
        if (!isLoginRequired()) return res.redirect(`${cleanPrefix}/browse`);
        const session = await resolveSessionUser(req);
        if (session) return res.redirect(`${cleanPrefix}/browse`);
        res.setHeader('Content-Type', 'text/html');
        res.send(renderLoginView({ libraryName: getActiveLibraryName(), baseUrl: cleanPrefix }));
      } catch (err) {
        console.error('Login GET error:', err);
        res.status(500).send('Internal Server Error.');
      }
    });

    router.post('/login', async (req, res) => {
      try {
        if (!isLoginRequired()) return res.redirect(`${cleanPrefix}/browse`);
        const activeName = getActiveLibraryName();
        const ip = req.ip || req.socket.remoteAddress || 'unknown';
        const limit = loginLimiter.isBlocked(ip);
        if (limit.blocked) {
          res.status(429).setHeader('Content-Type', 'text/html');
          return res.send(renderLoginView({
            libraryName: activeName,
            baseUrl: cleanPrefix,
            error: `Too many failed login attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minute(s).`
          }));
        }

        const username = String(req.body.username || '').trim();
        const pin = String(req.body.pin || '');
        const user = await dbGet('SELECT * FROM users WHERE username = ?', [username]);
        if (!user || !user.pinHash || !verifySecret(pin, user.pinHash)) {
          loginLimiter.recordFailure(ip);
          res.status(401).setHeader('Content-Type', 'text/html');
          return res.send(renderLoginView({
            libraryName: activeName,
            baseUrl: cleanPrefix,
            error: 'Invalid username or PIN.',
            username
          }));
        }

        loginLimiter.reset(ip);
        const token = signToken({
          uid: user.id,
          ver: user.sessionVersion || 1,
          exp: Date.now() + SESSION_MAX_AGE_SEC * 1000
        }, secret);
        setSessionCookie(req, res, USER_SESSION_COOKIE, token, {
          maxAgeSec: SESSION_MAX_AGE_SEC,
          path: cleanPrefix || '/'
        });
        res.redirect(`${cleanPrefix}/browse`);
      } catch (err) {
        console.error('Login POST error:', err);
        res.status(500).send('Internal Server Error.');
      }
    });

    router.post('/logout', (req, res) => {
      clearSessionCookie(req, res, USER_SESSION_COOKIE, { path: cleanPrefix || '/' });
      res.redirect(`${cleanPrefix}/login`);
    });
  }

  return {
    resolveUserPermissions,
    resolveSessionUser,
    isLoginRequired,
    getActiveLibraryName,
    makeSignDownload,
    requireAuthHtml,
    registerAuthRoutes
  };
}

module.exports = {
  createUserAuth
};
