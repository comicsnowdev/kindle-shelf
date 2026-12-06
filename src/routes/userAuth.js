const crypto = require('crypto');
const { dbAll, dbGet, dbRun } = require('../../db');
const { loadConfig } = require('../config');
const { renderLoginView } = require('../views/userViews');
const { asString } = require('../security');
const {
  USER_SESSION_COOKIE,
  USER_LOGIN_CSRF_COOKIE,
  TOKEN_TYPES,
  getDummySecretHash,
  verifySecret,
  signToken,
  verifyToken,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  createDownloadSig,
  createRateLimiter,
  validateOriginHost,
  timingSafeEqualStr
} = require('../auth');

const SESSION_MAX_AGE_SEC = 30 * 24 * 3600;
const LOGIN_CSRF_MAX_AGE_SEC = 3600;

function createUserAuth({ cleanPrefix, libraryName, configPath, secret }) {
  const loginLimiter = createRateLimiter({ maxAttempts: 5, windowMs: 15 * 60 * 1000 });

  async function resolveUserPermissions(userId) {
    const perms = await dbAll('SELECT allowedFolder FROM user_permissions WHERE userId = ?', [userId]);
    const allowedFolders = perms.map((p) => p.allowedFolder);
    return { allowedFolders, hasFullAccess: allowedFolders.includes('') };
  }

  async function resolveSessionUser(req) {
    const cookies = parseCookies(req);
    const payload = verifyToken(cookies[USER_SESSION_COOKIE], secret, TOKEN_TYPES.USER_SESS);
    if (!payload || !payload.uid || typeof payload.ver !== 'number') return null;

    const user = await dbGet('SELECT * FROM users WHERE id = ?', [payload.uid]);
    if (!user || (user.sessionVersion || 1) !== payload.ver) return null;

    const { allowedFolders, hasFullAccess } = await resolveUserPermissions(user.id);
    return { user, allowedFolders, hasFullAccess, csrf: asString(payload.csrf) };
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

  function ensureLoginCsrf(req, res) {
    const cookies = parseCookies(req);
    const existing = verifyToken(cookies[USER_LOGIN_CSRF_COOKIE], secret, TOKEN_TYPES.LOGIN_CSRF);
    if (existing && typeof existing.nonce === 'string' && existing.nonce) {
      return existing.nonce;
    }
    const nonce = crypto.randomBytes(24).toString('hex');
    const token = signToken({
      typ: TOKEN_TYPES.LOGIN_CSRF,
      nonce,
      exp: Date.now() + LOGIN_CSRF_MAX_AGE_SEC * 1000
    }, secret);
    setSessionCookie(req, res, USER_LOGIN_CSRF_COOKIE, token, {
      maxAgeSec: LOGIN_CSRF_MAX_AGE_SEC,
      path: cleanPrefix || '/'
    });
    return nonce;
  }

  async function requireAuthHtml(req, res, next) {
    try {
      req.requireLogin = isLoginRequired();
      if (!req.requireLogin) {
        req.user = null;
        req.userCsrf = '';
        req.allowedFolders = [''];
        req.hasFullAccess = true;
        return next();
      }
      const session = await resolveSessionUser(req);
      if (!session) {
        return res.redirect(`${cleanPrefix}/login`);
      }
      req.user = session.user;
      req.userCsrf = session.csrf;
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
        const csrfToken = ensureLoginCsrf(req, res);
        res.setHeader('Content-Type', 'text/html');
        res.send(renderLoginView({ libraryName: getActiveLibraryName(), baseUrl: cleanPrefix, csrfToken }));
      } catch (err) {
        console.error('Login GET error:', err);
        res.status(500).send('Internal Server Error.');
      }
    });

    router.post('/login', async (req, res) => {
      try {
        if (!validateOriginHost(req)) {
          return res.status(403).send('Forbidden: Invalid Origin or Host header.');
        }
        const cookies = parseCookies(req);
        const loginCsrfPayload = verifyToken(cookies[USER_LOGIN_CSRF_COOKIE], secret, TOKEN_TYPES.LOGIN_CSRF);
        const bodyCsrf = asString(req.body && req.body._csrf);
        if (!loginCsrfPayload || !loginCsrfPayload.nonce || !timingSafeEqualStr(bodyCsrf, loginCsrfPayload.nonce)) {
          return res.status(403).send('Forbidden: Invalid or missing CSRF token.');
        }

        if (!isLoginRequired()) return res.redirect(`${cleanPrefix}/browse`);
        const activeName = getActiveLibraryName();
        const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
        const username = asString(req.body && req.body.username).trim();
        const pin = asString(req.body && req.body.pin);
        const rateKey = `${ip}\0${username.toLowerCase()}`;

        const limit = loginLimiter.isBlocked(rateKey);
        if (limit.blocked) {
          res.status(429).setHeader('Content-Type', 'text/html');
          return res.send(renderLoginView({
            libraryName: activeName,
            baseUrl: cleanPrefix,
            csrfToken: loginCsrfPayload.nonce,
            error: `Too many failed login attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minute(s).`
          }));
        }

        const user = username ? await dbGet('SELECT * FROM users WHERE username = ?', [username]) : null;
        let verified = false;
        if (user && user.pinHash) {
          verified = await verifySecret(pin, user.pinHash);
        } else {
          await verifySecret(pin, await getDummySecretHash());
        }

        if (!user || !verified) {
          loginLimiter.recordFailure(rateKey);
          res.status(401).setHeader('Content-Type', 'text/html');
          return res.send(renderLoginView({
            libraryName: activeName,
            baseUrl: cleanPrefix,
            csrfToken: loginCsrfPayload.nonce,
            error: 'Invalid username or PIN.',
            username
          }));
        }

        loginLimiter.reset(rateKey);
        clearSessionCookie(req, res, USER_LOGIN_CSRF_COOKIE, { path: cleanPrefix || '/' });
        const token = signToken({
          typ: TOKEN_TYPES.USER_SESS,
          uid: user.id,
          ver: user.sessionVersion || 1,
          csrf: crypto.randomBytes(24).toString('hex'),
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

    router.post('/logout', async (req, res) => {
      try {
        if (!validateOriginHost(req)) {
          return res.status(403).send('Forbidden: Invalid Origin or Host header.');
        }
        const cookies = parseCookies(req);
        const sessionPayload = verifyToken(cookies[USER_SESSION_COOKIE], secret, TOKEN_TYPES.USER_SESS);
        const bodyCsrf = asString(req.body && req.body._csrf);
        if (!sessionPayload || !sessionPayload.csrf || !timingSafeEqualStr(bodyCsrf, sessionPayload.csrf)) {
          return res.status(403).send('Forbidden: Invalid or missing CSRF token.');
        }

        if (sessionPayload.uid && typeof sessionPayload.ver === 'number') {
          await dbRun(
            'UPDATE users SET sessionVersion = COALESCE(sessionVersion, 1) + 1 WHERE id = ? AND COALESCE(sessionVersion, 1) = ?',
            [sessionPayload.uid, sessionPayload.ver]
          );
        }
        clearSessionCookie(req, res, USER_SESSION_COOKIE, { path: cleanPrefix || '/' });
        res.redirect(`${cleanPrefix}/login`);
      } catch (err) {
        console.error('Logout POST error:', err);
        res.status(500).send('Internal Server Error.');
      }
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
