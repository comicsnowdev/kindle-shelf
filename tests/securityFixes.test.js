const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { db, initDb, DB_FILE } = require('../db');
const auth = require('../src/auth');
const config = require('../src/config');
const { formatBytes } = require('../src/htmlUtils');
const { normalizeSort, normalizeType, normalizePage, buildBrowseUrl } = require('../browseHelpers');
const { groupBooks } = require('../src/services/libraryService');
const { createScanScheduler } = require('../src/services/scanScheduler');
const { generateFallbackCover } = require('../src/scanner/coverGenerator');
const extractors = require('../src/scanner/extractors');
const { renderBookCard } = require('../src/views/partials');
const { createUserRouter } = require('../src/routes/userRoutes');
const { createAdminRouter, buildUserPortalUrl } = require('../src/routes/adminRoutes');

function request(port, method, urlPath, body = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...extraHeaders };
    let payload = null;
    if (body !== null) {
      payload = typeof body === 'string' ? body : new URLSearchParams(body).toString();
      if (!headers['Content-Type']) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function extractCookiePair(setCookieHeader, name) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader].filter(Boolean);
  for (const item of list) {
    const first = item.split(';')[0];
    if (first.startsWith(`${name}=`)) return first;
  }
  return '';
}

function extractCsrf(html) {
  const match = html.match(/name="_csrf"\s+value="([^"]+)"/);
  return match ? match[1] : '';
}

test('auth: typ claim prevents token cross-replay and scrypt is async', async () => {
  const secret = 'test-typ-secret';
  assert.ok(auth.TOKEN_TYPES && auth.TOKEN_TYPES.USER_SESS && auth.TOKEN_TYPES.ADMIN_SESS && auth.TOKEN_TYPES.DL_SIG);

  const dlSig = auth.createDownloadSig('b1', 1, 1, secret, 60000);
  assert.ok(auth.verifyDownloadSig(dlSig, 'b1', secret));
  assert.strictEqual(auth.verifyToken(dlSig, secret, auth.TOKEN_TYPES.USER_SESS), null);
  assert.strictEqual(auth.verifyToken(dlSig, secret, auth.TOKEN_TYPES.ADMIN_SESS), null);

  const userTok = auth.signToken({ typ: auth.TOKEN_TYPES.USER_SESS, uid: 1, ver: 1, exp: Date.now() + 60000 }, secret);
  assert.strictEqual(auth.verifyToken(userTok, secret, auth.TOKEN_TYPES.ADMIN_SESS), null);
  assert.strictEqual(auth.verifyDownloadSig(userTok, 'b1', secret), null);

  // Raw token without typ must fail strict typ verification
  const rawTok = auth.signToken({ uid: 1, ver: 1, exp: Date.now() + 60000 }, secret);
  assert.strictEqual(auth.verifyToken(rawTok, secret, auth.TOKEN_TYPES.USER_SESS), null);

  // Async scrypt
  const hashPromise = auth.hashSecret('secret-123');
  assert.ok(hashPromise instanceof Promise, 'hashSecret must return a Promise');
  const hash = await hashPromise;
  const verifyPromise = auth.verifySecret('secret-123', hash);
  assert.ok(verifyPromise instanceof Promise, 'verifySecret must return a Promise');
  assert.strictEqual(await verifyPromise, true);
  assert.strictEqual(await auth.verifySecret('wrong', hash), false);

  // Password policy
  assert.strictEqual(auth.isValidAdminPassword('short'), false);
  assert.strictEqual(auth.isValidAdminPassword('        '), false);
  assert.strictEqual(auth.isValidAdminPassword('aaaaaaaa'), false);
  assert.strictEqual(auth.isValidAdminPassword('valid-pass-1'), true);
});

test('auth: rate limiter caps maxKeys and sweeps expired entries', () => {
  const limiter = auth.createRateLimiter({ maxAttempts: 5, windowMs: 1000, maxKeys: 3 });
  try {
    limiter.recordFailure('k1', 100);
    limiter.recordFailure('k2', 200);
    limiter.recordFailure('k3', 300);
    limiter.recordFailure('k4', 400);
    assert.ok(limiter.size() <= 3, `Expected size <= 3, got ${limiter.size()}`);

    limiter.sweep(5000);
    assert.strictEqual(limiter.size(), 0);
  } finally {
    limiter.dispose();
  }
});

test('config & db: trustProxy opt-in, basePath regex, 0600 perms, and busy_timeout', async () => {
  await initDb();
  assert.strictEqual(db.pragma('busy_timeout', { simple: true }), 5000);
  assert.strictEqual(fs.statSync(DB_FILE).mode & 0o777, 0o600);

  assert.strictEqual(config.normalizeBaseUrl('/books'), '/books');
  assert.strictEqual(config.normalizeBaseUrl('/books" onclick="x'), '');
  assert.strictEqual(config.isValidBasePath('/my-books_1.0~a'), true);
  assert.strictEqual(config.isValidBasePath('/bad path'), false);
  assert.strictEqual(config.isValidBasePath('/bad"quote'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-cfg-sec-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const prevTrust = process.env.TRUST_PROXY;
  try {
    delete process.env.TRUST_PROXY;
    config.writeConfigAtomic(cfgPath, { port: 8080 });
    assert.strictEqual(fs.statSync(cfgPath).mode & 0o777, 0o600);
    assert.strictEqual(config.getRuntimeConfig(cfgPath).trustProxy, false);

    config.writeConfigAtomic(cfgPath, { port: 8080, trustProxy: 1 });
    assert.strictEqual(config.getRuntimeConfig(cfgPath).trustProxy, 1);

    process.env.TRUST_PROXY = 'true';
    assert.strictEqual(config.getRuntimeConfig(cfgPath).trustProxy, 1);
  } finally {
    if (prevTrust === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrust;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanner & htmlUtils & browseHelpers & libraryService: ReDoS-safe coverId, XML-safe SVG, NaN/TB formatBytes, Map groupBooks, per-segment URLs', async () => {
  // 1. coverId with regex metacharacters + reversed attribute order
  assert.strictEqual(typeof extractors.findCoverHref, 'function');
  const opf = '<manifest><item href="Images/cover.jpg" id="cover[0]+(a+)+$"/></manifest><metadata><meta name="cover" content="cover[0]+(a+)+$"/></metadata>';
  assert.strictEqual(extractors.findCoverHref(opf), 'Images/cover.jpg');

  // 2. coverGenerator uppercases before escapeHtml
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-cov-sec-'));
  try {
    const outPath = path.join(tmpDir, 'cover.jpg');
    await generateFallbackCover('Title & <More>', "O'Reilly & <Sons>", 'epub', outPath);
    assert.ok(fs.existsSync(outPath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. formatBytes NaN / negative / TB
  assert.strictEqual(formatBytes(NaN), '0 B');
  assert.strictEqual(formatBytes(null), '0 B');
  assert.strictEqual(formatBytes(-10), '0 B');
  assert.strictEqual(formatBytes(2 * 1024 ** 4), '2 TB');

  // 4. per-segment encoding & non-string query guards
  assert.strictEqual(buildBrowseUrl({ baseUrl: '/books', subdir: 'Sci Fi/Sub Folder' }), '/books/browse/Sci%20Fi/Sub%20Folder');
  assert.strictEqual(normalizeSort(['date']), 'name');
  assert.strictEqual(normalizeType(['epub']), 'all');
  assert.strictEqual(normalizePage(['3']), 1);

  // 5. groupBooks uses Map keyed by parentDir\0baseName
  const grouped = groupBooks([
    { id: '1', fileName: 'constructor.epub', fileExtension: '.epub', fileSize: 100, title: 'C1', author: 'A', coverPath: '', parentDir: 'DirA', scannedAt: 1 },
    { id: '2', fileName: 'constructor.epub', fileExtension: '.epub', fileSize: 100, title: 'C2', author: 'A', coverPath: '', parentDir: 'DirB', scannedAt: 2 }
  ]);
  assert.strictEqual(grouped.length, 2);

  // 6. escapeHtml on URL attributes
  const card = renderBookCard({
    title: 'T',
    author: 'A',
    coverPath: '/thumbnail/1" onerror="x',
    parentDir: '',
    formats: [{ id: '1" onclick="y', fileExtension: '.epub', fileSize: 10 }]
  }, '/books');
  assert.ok(!card.includes('onerror="x"'));
  assert.ok(!card.includes('onclick="y"'));
});

test('scanScheduler: handles > 24.85 day intervals without TimeoutOverflowWarning', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-sched-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ scanIntervalValue: 4, scanIntervalUnit: 'weeks' }));

  const warnings = [];
  const onWarning = (w) => warnings.push(w);
  process.on('warning', onWarning);
  const scheduler = createScanScheduler({ configPath: cfgPath, scanLibrary: async () => {} });
  try {
    scheduler.setupScanScheduler();
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(warnings.filter((w) => w.name === 'TimeoutOverflowWarning').length, 0);
  } finally {
    scheduler.stopScanScheduler();
    process.removeListener('warning', onWarning);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('server: validateAdminBindSecurity blocks non-loopback adminHost without auth', () => {
  const { validateAdminBindSecurity } = require('../server');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-bind-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const prevAdminPw = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  try {
    fs.writeFileSync(cfgPath, JSON.stringify({ adminHost: '0.0.0.0' }));
    assert.throws(() => validateAdminBindSecurity('0.0.0.0', cfgPath));
    assert.doesNotThrow(() => validateAdminBindSecurity('127.0.0.1', cfgPath));

    fs.writeFileSync(cfgPath, JSON.stringify({ adminHost: '0.0.0.0', adminPasswordHash: 'salt:hash' }));
    assert.doesNotThrow(() => validateAdminBindSecurity('0.0.0.0', cfgPath));
  } finally {
    if (prevAdminPw !== undefined) process.env.ADMIN_PASSWORD = prevAdminPw;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('adminRoutes: buildUserPortalUrl allowlists protocol & validates hostname', () => {
  const fakeReq = (proto, host) => ({ protocol: proto, get: (h) => (h.toLowerCase() === 'host' ? host : '') });
  assert.strictEqual(buildUserPortalUrl(fakeReq('javascript', 'evil.com:7979'), 8080, ''), 'http://evil.com:8080/browse');
  assert.strictEqual(buildUserPortalUrl(fakeReq('javascript', 'evil.com'), 8080, ''), 'http://evil.com/browse');
  assert.strictEqual(buildUserPortalUrl(fakeReq('http', 'user@evil.com/foo'), 8080, ''), 'http://localhost:8080/browse');
  assert.strictEqual(buildUserPortalUrl(fakeReq('https', 'shelf.example.com'), 8080, '/books'), 'https://shelf.example.com/books/browse');
});

test('userRoutes & userAuth: security headers, multi-library browse, realpath containment, LIKE escape, CSRF & sessionVersion revocation, per-(ip,user) limiter', async () => {
  await initDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-user-sec-'));
  const lib1 = path.join(tmpDir, 'lib1');
  const lib2 = path.join(tmpDir, 'lib2');
  const outside = path.join(tmpDir, 'outside');
  fs.mkdirSync(path.join(lib1, 'Folder1'), { recursive: true });
  fs.mkdirSync(path.join(lib2, 'Folder2'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.symlinkSync(outside, path.join(lib1, 'EscapeLink'));

  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ libraries: [lib1, lib2], requireLogin: true }));

  const app = express();
  app.set('trust proxy', 1);
  app.use('/books', createUserRouter({
    prefix: '/books',
    libraryName: 'Sec Test',
    configPath: cfgPath,
    getIsScanning: () => false,
    secretKey: 'user-sec-test-key'
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  const u1 = `__sec_u1_${port}__`;
  const u2 = `__sec_u2_${port}__`;
  const bookIds = [`__sec_b1_${port}__`, `__sec_b2_${port}__`];
  let uid1 = null;
  let uid2 = null;

  try {
    const pinHash = await auth.hashSecret('123456');
    uid1 = db.prepare('INSERT INTO users (username, pinHash, sessionVersion) VALUES (?, ?, 1)').run(u1, pinHash).lastInsertRowid;
    uid2 = db.prepare('INSERT INTO users (username, pinHash, sessionVersion) VALUES (?, ?, 1)').run(u2, pinHash).lastInsertRowid;
    db.prepare('INSERT INTO user_permissions (userId, allowedFolder) VALUES (?, ?)').run(uid1, '');
    db.prepare('INSERT INTO user_permissions (userId, allowedFolder) VALUES (?, ?)').run(uid2, '');

    const dummyFile = path.join(lib2, 'Folder2', '100% Real.epub');
    fs.writeFileSync(dummyFile, 'epub');
    db.prepare('INSERT INTO books (id, filePath, fileName, fileSize, fileExtension, parentDir, title, author, coverPath, scannedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(bookIds[0], dummyFile, '100% Real.epub', 4, '.epub', 'Folder2', '100% Real', 'Auth', `/thumbnail/${bookIds[0]}`, 100);
    db.prepare('INSERT INTO books (id, filePath, fileName, fileExtension, fileSize, parentDir, title, author, coverPath, scannedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(bookIds[1], path.join(lib1, 'Folder1', 'Normal.epub'), 'Normal.epub', 4, '.epub', 'Folder1', 'Normal Book', 'Auth', '', 200);

    // 1. Security headers on GET /books/login
    const loginGet = await request(port, 'GET', '/books/login');
    assert.strictEqual(loginGet.status, 200);
    assert.strictEqual(loginGet.headers['x-powered-by'], undefined);
    assert.strictEqual(loginGet.headers['x-frame-options'], 'DENY');
    assert.strictEqual(loginGet.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(loginGet.headers['referrer-policy'], 'no-referrer');
    assert.strictEqual(
      loginGet.headers['content-security-policy'],
      "default-src 'self'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"
    );

    const loginCsrf = extractCsrf(loginGet.body);
    const loginCsrfCookie = extractCookiePair(loginGet.headers['set-cookie'], 'ks_login_csrf');
    assert.ok(loginCsrf && loginCsrfCookie);

    // 2. Login CSRF & Origin enforcement
    const noCsrfLogin = await request(port, 'POST', '/books/login', { username: u1, pin: '123456' });
    assert.strictEqual(noCsrfLogin.status, 403);

    const badOriginLogin = await request(port, 'POST', '/books/login', { username: u1, pin: '123456', _csrf: loginCsrf }, {
      Cookie: loginCsrfCookie,
      Origin: 'http://evil.example'
    });
    assert.strictEqual(badOriginLogin.status, 403);

    // 3. Per-(ip, username) rate limiting: 5 failures on u1 do NOT block u2 from same IP
    for (let i = 0; i < 5; i++) {
      const fail = await request(port, 'POST', '/books/login', { username: u1, pin: '000000', _csrf: loginCsrf }, {
        Cookie: loginCsrfCookie,
        'X-Forwarded-For': '203.0.113.5'
      });
      assert.strictEqual(fail.status, 401);
    }
    const u1Blocked = await request(port, 'POST', '/books/login', { username: u1, pin: '123456', _csrf: loginCsrf }, {
      Cookie: loginCsrfCookie,
      'X-Forwarded-For': '203.0.113.5'
    });
    assert.strictEqual(u1Blocked.status, 429);

    const u2Ok = await request(port, 'POST', '/books/login', { username: u2, pin: '123456', _csrf: loginCsrf }, {
      Cookie: loginCsrfCookie,
      'X-Forwarded-For': '203.0.113.5'
    });
    assert.strictEqual(u2Ok.status, 302);
    const sessCookie = extractCookiePair(u2Ok.headers['set-cookie'], 'ks_sess');

    // 4. Non-string body params do not throw 500
    const arrayBody = await request(port, 'POST', '/books/login', 'username[]=a&pin[]=b&_csrf=' + encodeURIComponent(loginCsrf), {
      Cookie: loginCsrfCookie,
      'X-Forwarded-For': '203.0.113.6'
    });
    assert.strictEqual(arrayBody.status, 401);

    // 5. Multi-library browse + trailing slash stripping + realpath containment
    const lib2Browse = await request(port, 'GET', '/books/browse/Folder2/', null, { Cookie: sessCookie });
    assert.strictEqual(lib2Browse.status, 200);
    assert.ok(lib2Browse.body.includes('100% Real'));

    const symlinkEscape = await request(port, 'GET', '/books/browse/EscapeLink', null, { Cookie: sessCookie });
    assert.ok(symlinkEscape.status === 403 || symlinkEscape.status === 404);

    // 6. ?sig= token cannot be replayed as ks_sess
    const sigMatch = lib2Browse.body.match(/\?sig=([^"&]+)/);
    assert.ok(sigMatch);
    const replayAsSess = await request(port, 'GET', '/books/browse', null, {
      Cookie: `ks_sess=${decodeURIComponent(sigMatch[1])}`
    });
    assert.strictEqual(replayAsSess.status, 302);
    assert.strictEqual(replayAsSess.headers.location, '/books/login');

    // 7. LIKE escaping: searching '%' does not match Normal Book
    const pctSearch = await request(port, 'GET', '/books/search?q=%25', null, { Cookie: sessCookie });
    assert.strictEqual(pctSearch.status, 200);
    assert.ok(pctSearch.body.includes('100% Real'));
    assert.ok(!pctSearch.body.includes('Normal Book'));

    // 8. Thumbnail Cache-Control: private when requireLogin=true
    const thumbPath = path.join(require('../db').THUMB_DIR, `${bookIds[0]}.jpg`);
    fs.writeFileSync(thumbPath, 'fakejpg');
    try {
      const thumbRes = await request(port, 'GET', `/books/thumbnail/${bookIds[0]}`, null, { Cookie: sessCookie });
      assert.strictEqual(thumbRes.status, 200);
      assert.strictEqual(thumbRes.headers['cache-control'], 'private, max-age=86400');
    } finally {
      if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath);
    }

    // 9. Logout requires CSRF + Origin and revokes sessionVersion
    const noCsrfLogout = await request(port, 'POST', '/books/logout', {}, { Cookie: sessCookie });
    assert.strictEqual(noCsrfLogout.status, 403);

    const logoutCsrf = extractCsrf(lib2Browse.body);
    assert.ok(logoutCsrf);
    const okLogout = await request(port, 'POST', '/books/logout', { _csrf: logoutCsrf }, { Cookie: sessCookie });
    assert.strictEqual(okLogout.status, 302);

    // Replaying old sessCookie after logout fails
    const afterLogout = await request(port, 'GET', '/books/browse', null, { Cookie: sessCookie });
    assert.strictEqual(afterLogout.status, 302);
    assert.strictEqual(afterLogout.headers.location, '/books/login');
  } finally {
    for (const id of bookIds) db.prepare('DELETE FROM books WHERE id = ?').run(id);
    if (uid1) db.prepare('DELETE FROM users WHERE id = ?').run(uid1);
    if (uid2) db.prepare('DELETE FROM users WHERE id = ?').run(uid2);
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('adminRoutes & adminAuth: non-loopback adminHost guard, admin sessionVersion revocation, password policy, allowPdfDownloads view, rel=noopener', async () => {
  await initDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-admin-sec-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    port: 8080,
    libraries: ['/tmp/books'],
    allowPdfDownloads: false
  }));

  const prevAdminPw = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_PASSWORD = 'initial-admin-password';

  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use('/', createAdminRouter({
    prefix: '',
    libraryName: 'Admin Sec Shelf',
    configPath: cfgPath,
    adminPort: 7979,
    defaultUserPort: 8080,
    scanLibrary: async () => {},
    getIsScanning: () => false,
    setupScanScheduler: () => {},
    secretKey: 'admin-sec-test-key'
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  try {
    const loginPage = await request(port, 'GET', '/login');
    const loginCsrf = extractCsrf(loginPage.body);
    const preCookie = extractCookiePair(loginPage.headers['set-cookie'], 'ks_admin_sess');

    const loginRes = await request(port, 'POST', '/login', {
      _csrf: loginCsrf,
      password: 'initial-admin-password'
    }, { Cookie: preCookie });
    assert.strictEqual(loginRes.status, 302);
    const adminCookie = extractCookiePair(loginRes.headers['set-cookie'], 'ks_admin_sess');

    const dash = await request(port, 'GET', '/', null, { Cookie: adminCookie });
    assert.strictEqual(dash.status, 200);
    assert.ok(dash.body.includes('rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="display:inline-block; margin-right:10px;"'));
    assert.ok(!dash.body.includes('name="allowPdfDownloads" value="1" checked'));
    const csrf = extractCsrf(dash.body);

    // Reject weak admin password
    const weakPwRes = await request(port, 'POST', '/settings', {
      _csrf: csrf,
      libraryName: 'Test',
      port: '8080',
      adminPort: '7979',
      adminHost: '127.0.0.1',
      basePath: '',
      scanIntervalValue: '0',
      scanIntervalUnit: 'hours',
      libraries: '/tmp/books',
      adminPassword: '123'
    }, { Cookie: adminCookie });
    assert.ok(weakPwRes.headers.location.includes('err='));

    // Reject non-loopback adminHost without password
    delete process.env.ADMIN_PASSWORD;
    const nonLoopbackRes = await request(port, 'POST', '/settings', {
      _csrf: csrf,
      libraryName: 'Test',
      port: '8080',
      adminPort: '7979',
      adminHost: '0.0.0.0',
      basePath: '',
      scanIntervalValue: '0',
      scanIntervalUnit: 'hours',
      libraries: '/tmp/books'
    }, { Cookie: adminCookie });
    assert.ok(nonLoopbackRes.headers.location.includes('err='));

    // Reject invalid basePath
    const badBaseRes = await request(port, 'POST', '/settings', {
      _csrf: csrf,
      libraryName: 'Test',
      port: '8080',
      adminPort: '7979',
      adminHost: '127.0.0.1',
      basePath: '/bad"path',
      scanIntervalValue: '0',
      scanIntervalUnit: 'hours',
      libraries: '/tmp/books'
    }, { Cookie: adminCookie });
    assert.ok(badBaseRes.headers.location.includes('err='));

    // Admin logout revokes old adminCookie via sessionVersion
    process.env.ADMIN_PASSWORD = 'initial-admin-password';
    const logoutRes = await request(port, 'POST', '/logout', { _csrf: csrf }, { Cookie: adminCookie });
    assert.strictEqual(logoutRes.status, 302);
    const replayDash = await request(port, 'GET', '/', null, { Cookie: adminCookie });
    assert.strictEqual(replayDash.status, 302);
    assert.strictEqual(replayDash.headers.location, '/login');
  } finally {
    if (prevAdminPw === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevAdminPw;
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
