const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { db, initDb } = require('../db');
const { hashSecret } = require('../src/auth');
const { createUserRouter } = require('../src/routes/userRoutes');
const { createAdminRouter } = require('../src/routes/adminRoutes');

function request(port, method, urlPath, body = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...extraHeaders };
    let payload = null;
    if (body !== null) {
      payload = typeof body === 'string' ? body : new URLSearchParams(body).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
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

test('src/routes/userRoutes.js: supports no-login default and requireLogin=true with ks_sess, ?sig=, permissions, and rate limit', async () => {
  await initDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-user-rt-'));
  const libDir = path.join(tmpDir, 'lib');
  const subDir = path.join(libDir, 'SciFi');
  const otherDir = path.join(libDir, 'Other');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });
  const bookFile = path.join(subDir, 'Dune.mobi');
  fs.writeFileSync(bookFile, 'dummy-mobi-content');

  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ libraries: [libDir], requireLogin: false }));

  const app = express();
  app.set('trust proxy', 1);
  app.use('/books', createUserRouter({
    prefix: '/books',
    libraryName: 'Route Test Shelf',
    configPath: cfgPath,
    getIsScanning: () => false,
    secretKey: 'route-test-secret'
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  let userId = null;
  const bookId = '__route_test_book_1__';
  const testUser = `__rt_user_${port}__`;

  try {
    db.prepare(`
      INSERT OR REPLACE INTO books (id, title, author, fileName, filePath, fileExtension, fileSize, parentDir, coverPath, scannedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(bookId, 'Dune', 'Frank Herbert', 'Dune.mobi', bookFile, '.mobi', 18, 'SciFi', `/thumbnail/${bookId}`, 1000);

    // 1. Default requireLogin=false: browse, search, download work without login
    const noLoginRoot = await request(port, 'GET', '/books/?sort=date');
    assert.strictEqual(noLoginRoot.status, 302);
    assert.strictEqual(noLoginRoot.headers.location, '/books/browse?sort=date');

    const noLoginBrowse = await request(port, 'GET', '/books/browse/SciFi');
    assert.strictEqual(noLoginBrowse.status, 200);
    assert.ok(noLoginBrowse.body.includes('Dune'));

    const noLoginDl = await request(port, 'GET', `/books/download/${bookId}`);
    assert.strictEqual(noLoginDl.status, 200);
    assert.strictEqual(noLoginDl.body, 'dummy-mobi-content');

    // 2. Enable requireLogin=true
    fs.writeFileSync(cfgPath, JSON.stringify({ libraries: [libDir], requireLogin: true }));
    const userRes = db.prepare('INSERT INTO users (username, pinHash, sessionVersion) VALUES (?, ?, 1)')
      .run(testUser, await hashSecret('654321'));
    userId = userRes.lastInsertRowid;
    db.prepare('INSERT INTO user_permissions (userId, allowedFolder) VALUES (?, ?)').run(userId, 'SciFi');

    // Unauthenticated HTML routes redirect to /books/login
    const unauthBrowse = await request(port, 'GET', '/books/browse');
    assert.strictEqual(unauthBrowse.status, 302);
    assert.strictEqual(unauthBrowse.headers.location, '/books/login');

    const unauthDl = await request(port, 'GET', `/books/download/${bookId}`);
    assert.strictEqual(unauthDl.status, 401);

    const unauthThumb = await request(port, 'GET', `/books/thumbnail/${bookId}`);
    assert.strictEqual(unauthThumb.status, 401);

    // Fetch login page for CSRF token + cookie
    const loginPage = await request(port, 'GET', '/books/login');
    assert.strictEqual(loginPage.status, 200);
    const loginCsrf = extractCsrf(loginPage.body);
    const loginCsrfCookie = extractCookiePair(loginPage.headers['set-cookie'], 'ks_login_csrf');

    // 5 failed logins trigger 429 rate limiter (use distinct forwarded IP)
    for (let i = 0; i < 5; i++) {
      const bad = await request(port, 'POST', '/books/login', { username: testUser, pin: '000000', _csrf: loginCsrf }, {
        Cookie: loginCsrfCookie,
        'X-Forwarded-For': '198.51.100.10'
      });
      assert.strictEqual(bad.status, 401);
    }
    const blocked = await request(port, 'POST', '/books/login', { username: testUser, pin: '654321', _csrf: loginCsrf }, {
      Cookie: loginCsrfCookie,
      'X-Forwarded-For': '198.51.100.10'
    });
    assert.strictEqual(blocked.status, 429);

    // Valid login sets ks_sess (with Secure when X-Forwarded-Proto=https)
    const loginRes = await request(port, 'POST', '/books/login', { username: testUser, pin: '654321', _csrf: loginCsrf }, {
      Cookie: loginCsrfCookie,
      'X-Forwarded-For': '198.51.100.11',
      'X-Forwarded-Proto': 'https'
    });
    assert.strictEqual(loginRes.status, 302);
    assert.strictEqual(loginRes.headers.location, '/books/browse');
    const setCookies = Array.isArray(loginRes.headers['set-cookie']) ? loginRes.headers['set-cookie'] : [loginRes.headers['set-cookie']];
    assert.ok(setCookies.some((c) => c.includes('ks_sess=') && c.includes('HttpOnly') && c.includes('Secure')));
    const sessCookie = extractCookiePair(setCookies, 'ks_sess');

    // Restricted user sees virtual root
    const virtualRoot = await request(port, 'GET', '/books/browse', null, { Cookie: sessCookie });
    assert.strictEqual(virtualRoot.status, 200);
    assert.ok(virtualRoot.body.includes('SciFi'));

    // Disallowed folder -> 403
    const forbidden = await request(port, 'GET', '/books/browse/Other', null, { Cookie: sessCookie });
    assert.strictEqual(forbidden.status, 403);

    // Allowed folder -> 200 with signed download link
    const allowed = await request(port, 'GET', '/books/browse/SciFi', null, { Cookie: sessCookie });
    assert.strictEqual(allowed.status, 200);
    assert.ok(allowed.body.includes('Dune'));
    const sigMatch = allowed.body.match(/\/books\/download\/__route_test_book_1__\?sig=([^"&]+)/);
    assert.ok(sigMatch, 'Expected ?sig= token on download link');

    // ?sig= download works without cookie
    const sigDl = await request(port, 'GET', `/books/download/${bookId}?sig=${sigMatch[1]}`);
    assert.strictEqual(sigDl.status, 200);
    assert.strictEqual(sigDl.body, 'dummy-mobi-content');

    // Logout clears ks_sess (with CSRF)
    const logoutCsrf = extractCsrf(allowed.body);
    const logoutRes = await request(port, 'POST', '/books/logout', { _csrf: logoutCsrf }, { Cookie: sessCookie });
    assert.strictEqual(logoutRes.status, 302);
    assert.strictEqual(logoutRes.headers.location, '/books/login');
  } finally {
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
    if (userId) {
      db.prepare('DELETE FROM user_permissions WHERE userId = ?').run(userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    }
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('src/routes/adminRoutes.js: auth, _csrf, Origin/Host, settings, user PIN validation, and permissions', async () => {
  await initDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-admin-rt-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ port: 8080, libraries: ['/tmp/books'], scanIntervalValue: 1, scanIntervalUnit: 'days' }));

  const prevAdminPw = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_PASSWORD = 'admin-secret-pw';

  let scanCalled = 0;
  let scheduleSetupCalled = 0;

  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use('/books', createAdminRouter({
    prefix: '/books',
    libraryName: 'Admin Test Shelf',
    configPath: cfgPath,
    adminPort: 7979,
    defaultUserPort: 8080,
    scanLibrary: async () => { scanCalled += 1; },
    getIsScanning: () => false,
    setupScanScheduler: () => { scheduleSetupCalled += 1; },
    secretKey: 'admin-route-test-secret'
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const testUsername = `__admin_rt_u_${port}__`;

  try {
    // Unauthenticated GET /books/ redirects to /books/login
    const unauthDash = await request(port, 'GET', '/books/');
    assert.strictEqual(unauthDash.status, 302);
    assert.strictEqual(unauthDash.headers.location, '/books/login');

    // Login page provides CSRF token + cookie
    const loginPage = await request(port, 'GET', '/books/login');
    assert.strictEqual(loginPage.status, 200);
    const loginCsrf = extractCsrf(loginPage.body);
    const preCookie = extractCookiePair(loginPage.headers['set-cookie'], 'ks_admin_sess');

    // Authenticate admin
    const loginPost = await request(port, 'POST', '/books/login', {
      _csrf: loginCsrf,
      password: 'admin-secret-pw'
    }, { Cookie: preCookie, Origin: `http://127.0.0.1:${port}` });
    assert.strictEqual(loginPost.status, 302);
    assert.strictEqual(loginPost.headers.location, '/books/');
    const adminCookie = extractCookiePair(loginPost.headers['set-cookie'], 'ks_admin_sess');

    // Dashboard renders
    const dash = await request(port, 'GET', '/books/?success=Ready', null, { Cookie: adminCookie });
    assert.strictEqual(dash.status, 200);
    assert.ok(dash.body.includes('KINDLE SHELF'));
    const csrf = extractCsrf(dash.body);

    // Missing CSRF -> 403
    const noCsrf = await request(port, 'POST', '/books/scan', {}, { Cookie: adminCookie });
    assert.strictEqual(noCsrf.status, 403);

    // Mismatched Origin -> 403
    const badOrigin = await request(port, 'POST', '/books/scan', { _csrf: csrf }, {
      Cookie: adminCookie,
      Origin: 'http://evil.example'
    });
    assert.strictEqual(badOrigin.status, 403);

    // Valid scan POST
    const scanRes = await request(port, 'POST', '/books/scan', { _csrf: csrf }, { Cookie: adminCookie });
    assert.strictEqual(scanRes.status, 302);
    assert.strictEqual(scanCalled, 1);

    // Save full settings
    const settingsRes = await request(port, 'POST', '/books/settings', {
      _csrf: csrf,
      libraryName: 'Updated Shelf',
      port: '8082',
      adminPort: '7980',
      adminHost: '127.0.0.1',
      basePath: '/mybooks',
      scanIntervalValue: '2',
      scanIntervalUnit: 'weeks',
      libraries: '/tmp/lib1\n/tmp/lib2',
      requireLogin: '1'
    }, { Cookie: adminCookie });
    assert.strictEqual(settingsRes.status, 302);
    assert.ok(settingsRes.headers.location.includes('success='));
    assert.strictEqual(scheduleSetupCalled, 1);
    const savedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.strictEqual(savedCfg.libraryName, 'Updated Shelf');
    assert.strictEqual(savedCfg.port, 8082);
    assert.strictEqual(savedCfg.adminPort, 7980);
    assert.strictEqual(savedCfg.adminHost, '127.0.0.1');
    assert.strictEqual(savedCfg.basePath, '/mybooks');
    assert.strictEqual(savedCfg.requireLogin, true);
    assert.deepStrictEqual(savedCfg.libraries, ['/tmp/lib1', '/tmp/lib2']);

    // Reject < 6-digit PIN on user/add
    const shortPin = await request(port, 'POST', '/books/user/add', {
      _csrf: csrf,
      username: testUsername,
      pin: '12345'
    }, { Cookie: adminCookie });
    assert.ok(shortPin.headers.location.includes('err='));
    assert.strictEqual(db.prepare('SELECT * FROM users WHERE username = ?').get(testUsername), undefined);

    // Accept >= 6-digit PIN on user/add
    const addUser = await request(port, 'POST', '/books/user/add', {
      _csrf: csrf,
      username: testUsername,
      pin: '123456'
    }, { Cookie: adminCookie });
    assert.ok(addUser.headers.location.includes('success='));
    const userRow = db.prepare('SELECT * FROM users WHERE username = ?').get(testUsername);
    assert.ok(userRow && userRow.pinHash);
    assert.strictEqual(userRow.sessionVersion, 1);

    // Update PIN bumps sessionVersion
    const pinUpdate = await request(port, 'POST', `/books/user/pin/${userRow.id}`, {
      _csrf: csrf,
      pin: '654321'
    }, { Cookie: adminCookie });
    assert.ok(pinUpdate.headers.location.includes('success='));
    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userRow.id);
    assert.strictEqual(updatedUser.sessionVersion, 2);

    // Grant, revoke permission, and delete user
    const grantRes = await request(port, 'POST', '/books/permission/add', {
      _csrf: csrf,
      userId: String(userRow.id),
      folder: 'SciFi'
    }, { Cookie: adminCookie });
    assert.ok(grantRes.headers.location.includes('success='));
    const permRow = db.prepare('SELECT * FROM user_permissions WHERE userId = ?').get(userRow.id);
    assert.ok(permRow);

    const revokeRes = await request(port, 'POST', `/books/permission/delete/${permRow.id}`, { _csrf: csrf }, { Cookie: adminCookie });
    assert.ok(revokeRes.headers.location.includes('success='));

    const delUser = await request(port, 'POST', `/books/user/delete/${userRow.id}`, { _csrf: csrf }, { Cookie: adminCookie });
    assert.ok(delUser.headers.location.includes('success='));
  } finally {
    if (prevAdminPw === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevAdminPw;
    db.prepare('DELETE FROM users WHERE username LIKE ?').run(`${testUsername}%`);
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('src/routes/adminRoutes.js: User Portal link handles local IP/port and remote reverse-proxy hosts', async () => {
  await initDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-admin-portal-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ port: 8080, libraries: ['/tmp/books'] }));

  const prevAdminPw = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use('/', createAdminRouter({
    prefix: '',
    libraryName: 'Root Portal Test',
    configPath: cfgPath,
    adminPort: 7979,
    defaultUserPort: 8080,
    scanLibrary: async () => {},
    getIsScanning: () => false,
    setupScanScheduler: () => {},
    secretKey: 'admin-portal-root-secret'
  }));
  app.use('/books', createAdminRouter({
    prefix: '/books',
    libraryName: 'Prefixed Portal Test',
    configPath: cfgPath,
    adminPort: 7979,
    defaultUserPort: 8080,
    scanLibrary: async () => {},
    getIsScanning: () => false,
    setupScanScheduler: () => {},
    secretKey: 'admin-portal-prefix-secret'
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  try {
    // 1. Local IP with explicit admin port (root basePath)
    const localIpRes = await request(port, 'GET', '/', null, { Host: '192.168.1.50:7979' });
    assert.strictEqual(localIpRes.status, 200);
    assert.ok(
      localIpRes.body.includes('href="http://192.168.1.50:8080/browse"'),
      'Expected local IP User Portal link to include :8080/browse'
    );

    // 2. Localhost with explicit admin port and basePath
    const localhostPrefixedRes = await request(port, 'GET', '/books/', null, { Host: 'localhost:7979' });
    assert.strictEqual(localhostPrefixedRes.status, 200);
    assert.ok(
      localhostPrefixedRes.body.includes('href="http://localhost:8080/books/browse"'),
      'Expected localhost prefixed User Portal link to include :8080/books/browse'
    );

    // 3. Remote HTTPS reverse proxy without explicit port (root basePath)
    const proxyRootRes = await request(port, 'GET', '/', null, {
      Host: 'shelf.example.com',
      'X-Forwarded-Proto': 'https'
    });
    assert.strictEqual(proxyRootRes.status, 200);
    assert.ok(
      proxyRootRes.body.includes('href="https://shelf.example.com/browse"'),
      'Expected remote proxy User Portal link to omit userPort and use https'
    );

    // 4. Remote HTTPS reverse proxy without explicit port and with basePath
    const proxyPrefixedRes = await request(port, 'GET', '/books/', null, {
      Host: 'shelf.example.com',
      'X-Forwarded-Proto': 'https'
    });
    assert.strictEqual(proxyPrefixedRes.status, 200);
    assert.ok(
      proxyPrefixedRes.body.includes('href="https://shelf.example.com/books/browse"'),
      'Expected remote proxy prefixed User Portal link to omit userPort and include /books/browse'
    );
  } finally {
    if (prevAdminPw !== undefined) process.env.ADMIN_PASSWORD = prevAdminPw;
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('src/routes/userRoutes.js & adminRoutes.js: device-aware format support (Kindle, Kobo, Desktop) and allowPdfDownloads', async () => {
  await initDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-device-rt-'));
  const libDir = path.join(tmpDir, 'lib');
  const subDir = path.join(libDir, 'DeviceTest');
  fs.mkdirSync(subDir, { recursive: true });

  const epubFile = path.join(subDir, 'Sample.epub');
  const azw3File = path.join(subDir, 'Sample.azw3');
  const pdfFile = path.join(subDir, 'Sample.pdf');
  fs.writeFileSync(epubFile, 'dummy-epub');
  fs.writeFileSync(azw3File, 'dummy-azw3');
  fs.writeFileSync(pdfFile, 'dummy-pdf');

  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ libraries: [libDir], requireLogin: false, allowPdfDownloads: true }));

  const userApp = express();
  userApp.use('/', createUserRouter({
    prefix: '',
    libraryName: 'Device Test Shelf',
    configPath: cfgPath,
    getIsScanning: () => false,
    secretKey: 'device-test-secret'
  }));

  const prevAdminPw = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;

  const adminApp = express();
  adminApp.use(express.urlencoded({ extended: true }));
  adminApp.use('/', createAdminRouter({
    prefix: '',
    libraryName: 'Device Test Shelf',
    configPath: cfgPath,
    adminPort: 7979,
    defaultUserPort: 8080,
    scanLibrary: async () => {},
    getIsScanning: () => false,
    setupScanScheduler: () => {},
    secretKey: 'device-admin-secret'
  }));

  const userServer = userApp.listen(0, '127.0.0.1');
  const adminServer = adminApp.listen(0, '127.0.0.1');
  await Promise.all([
    new Promise((resolve) => userServer.once('listening', resolve)),
    new Promise((resolve) => adminServer.once('listening', resolve))
  ]);
  const userPort = userServer.address().port;
  const adminPort = adminServer.address().port;

  const ids = ['__dev_epub__', '__dev_azw3__', '__dev_pdf__'];
  const kindleUA = 'Mozilla/5.0 (X11; U; Linux armv7l like Android; en-us) AppleWebKit/531.2+ Kindle/3.0+';
  const koboUA = 'Mozilla/5.0 (Linux; U; Android 2.0; en-us;) AppleWebKit/533.1 (Kobo Touch)';
  const desktopUA = 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0';

  try {
    const insert = db.prepare(`
      INSERT OR REPLACE INTO books (id, title, author, fileName, filePath, fileExtension, fileSize, parentDir, coverPath, scannedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insert.run(ids[0], 'Device Book __dev__', 'Test Author', 'Sample.epub', epubFile, '.epub', 10, 'DeviceTest', '', 1000);
    insert.run(ids[1], 'Device Book __dev__', 'Test Author', 'Sample.azw3', azw3File, '.azw3', 10, 'DeviceTest', '', 1000);
    insert.run(ids[2], 'Device Book __dev__', 'Test Author', 'Sample.pdf', pdfFile, '.pdf', 10, 'DeviceTest', '', 1000);

    // Kindle on /browse and /search
    const kindleBrowse = await request(userPort, 'GET', '/browse/DeviceTest', null, { 'User-Agent': kindleUA });
    assert.strictEqual(kindleBrowse.status, 200);
    assert.ok(!kindleBrowse.body.includes('/download/__dev_epub__'));
    assert.ok(kindleBrowse.body.includes('Not supported on Kindle'));
    assert.ok(kindleBrowse.body.includes('/download/__dev_azw3__'));
    assert.ok(kindleBrowse.body.includes('/download/__dev_pdf__'));

    const kindleSearch = await request(userPort, 'GET', '/search?q=__dev__', null, { 'User-Agent': kindleUA });
    assert.strictEqual(kindleSearch.status, 200);
    assert.ok(!kindleSearch.body.includes('/download/__dev_epub__'));
    assert.ok(kindleSearch.body.includes('Not supported on Kindle'));
    assert.ok(kindleSearch.body.includes('/download/__dev_azw3__'));

    // Kobo on /browse and /search
    const koboBrowse = await request(userPort, 'GET', '/browse/DeviceTest', null, { 'User-Agent': koboUA });
    assert.strictEqual(koboBrowse.status, 200);
    assert.ok(koboBrowse.body.includes('/download/__dev_epub__'));
    assert.ok(!koboBrowse.body.includes('/download/__dev_azw3__'));
    assert.ok(koboBrowse.body.includes('Not supported on Kobo'));
    assert.ok(koboBrowse.body.includes('/download/__dev_pdf__'));

    const koboSearch = await request(userPort, 'GET', '/search?q=__dev__', null, { 'User-Agent': koboUA });
    assert.strictEqual(koboSearch.status, 200);
    assert.ok(koboSearch.body.includes('/download/__dev_epub__'));
    assert.ok(!koboSearch.body.includes('/download/__dev_azw3__'));
    assert.ok(koboSearch.body.includes('Not supported on Kobo'));

    // Desktop on /browse
    const desktopBrowse = await request(userPort, 'GET', '/browse/DeviceTest', null, { 'User-Agent': desktopUA });
    assert.strictEqual(desktopBrowse.status, 200);
    assert.ok(desktopBrowse.body.includes('/download/__dev_epub__'));
    assert.ok(desktopBrowse.body.includes('/download/__dev_azw3__'));
    assert.ok(desktopBrowse.body.includes('/download/__dev_pdf__'));
    assert.ok(!desktopBrowse.body.includes('Not supported on'));

    // Admin disables allowPdfDownloads via /settings
    const adminDash = await request(adminPort, 'GET', '/');
    assert.strictEqual(adminDash.status, 200);
    assert.ok(adminDash.body.includes('name="allowPdfDownloads"'));
    const csrf = extractCsrf(adminDash.body);
    const adminCookie = extractCookiePair(adminDash.headers['set-cookie'], 'ks_admin_sess');

    const saveRes = await request(adminPort, 'POST', '/settings', {
      _csrf: csrf,
      libraryName: 'Device Test Shelf',
      port: '8080',
      adminPort: '7979',
      adminHost: '127.0.0.1',
      basePath: '',
      scanIntervalValue: '0',
      scanIntervalUnit: 'hours',
      libraries: libDir
      // allowPdfDownloads omitted (unchecked) -> false
    }, { Cookie: adminCookie });
    assert.strictEqual(saveRes.status, 302);
    const savedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.strictEqual(savedCfg.allowPdfDownloads, false);

    // Kindle & Kobo no longer get PDF download link; /download PDF returns 403 for e-ink, 200 for Desktop
    const kindleNoPdf = await request(userPort, 'GET', '/browse/DeviceTest', null, { 'User-Agent': kindleUA });
    assert.ok(!kindleNoPdf.body.includes('/download/__dev_pdf__'));
    assert.ok(kindleNoPdf.body.includes('Not supported on Kindle'));

    const koboNoPdf = await request(userPort, 'GET', '/browse/DeviceTest', null, { 'User-Agent': koboUA });
    assert.ok(!koboNoPdf.body.includes('/download/__dev_pdf__'));
    assert.ok(koboNoPdf.body.includes('Not supported on Kobo'));

    const desktopStillPdf = await request(userPort, 'GET', '/browse/DeviceTest', null, { 'User-Agent': desktopUA });
    assert.ok(desktopStillPdf.body.includes('/download/__dev_pdf__'));

    const kindlePdfDl = await request(userPort, 'GET', '/download/__dev_pdf__', null, { 'User-Agent': kindleUA });
    assert.strictEqual(kindlePdfDl.status, 403);
    const desktopPdfDl = await request(userPort, 'GET', '/download/__dev_pdf__', null, { 'User-Agent': desktopUA });
    assert.strictEqual(desktopPdfDl.status, 200);
  } finally {
    if (prevAdminPw === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevAdminPw;
    for (const id of ids) {
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
    }
    await Promise.all([
      new Promise((resolve) => userServer.close(resolve)),
      new Promise((resolve) => adminServer.close(resolve))
    ]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
