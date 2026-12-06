const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const {
  isValidPin,
  hashSecret,
  verifySecret,
  getSecretKey,
  signToken,
  verifyToken,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  createDownloadSig,
  verifyDownloadSig,
  createRateLimiter,
  validateOriginHost
} = require('../src/auth');

test('src/auth.js: hashSecret and verifySecret use scrypt and timingSafeEqual', async () => {
  const hash = await hashSecret('1234');
  assert.ok(hash.includes(':'));
  assert.strictEqual(await verifySecret('1234', hash), true);
  assert.strictEqual(await verifySecret('wrong', hash), false);
  assert.strictEqual(await verifySecret('1234', null), false);
  assert.strictEqual(await verifySecret('1234', 'malformed'), false);
});

test('src/auth.js: getSecretKey auto-generates 0600 key and reuses it', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-auth-'));
  const keyPath = path.join(tmpDir, 'nested', 'secret.key');
  try {
    const k1 = getSecretKey(keyPath);
    assert.ok(k1.length >= 32);
    const mode = fs.statSync(keyPath).mode & 0o777;
    assert.strictEqual(mode, 0o600);
    const k2 = getSecretKey(keyPath);
    assert.strictEqual(k1, k2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('src/auth.js: signToken and verifyToken validate HMAC and expiration', () => {
  const secret = 'test-secret-key';
  const token = signToken({ uid: 42, ver: 1, exp: Date.now() + 60000 }, secret);
  const decoded = verifyToken(token, secret);
  assert.strictEqual(decoded.uid, 42);
  assert.strictEqual(decoded.ver, 1);

  // Tampered token fails
  const [payload, sig] = token.split('.');
  const tampered = `${payload}.${sig.slice(0, -1)}${sig.endsWith('a') ? 'b' : 'a'}`;
  assert.strictEqual(verifyToken(tampered, secret), null);

  // Expired token fails
  const expired = signToken({ uid: 42, exp: Date.now() - 1000 }, secret);
  assert.strictEqual(verifyToken(expired, secret), null);
});

test('src/auth.js: parseCookies, setSessionCookie (auto Secure on HTTPS), and clearSessionCookie', () => {
  const cookies = parseCookies({ headers: { cookie: 'ks_sess=abc.123; other=hello%20world' } });
  assert.strictEqual(cookies.ks_sess, 'abc.123');
  assert.strictEqual(cookies.other, 'hello world');

  // HTTP request -> no Secure flag
  const headersHttp = [];
  const resHttp = {
    getHeader: () => headersHttp,
    setHeader: (k, v) => { headersHttp.splice(0, headersHttp.length, ...(Array.isArray(v) ? v : [v])); }
  };
  setSessionCookie({ secure: false, headers: {} }, resHttp, 'ks_sess', 'tok1', { maxAgeSec: 3600, path: '/books' });
  assert.ok(headersHttp[0].includes('ks_sess=tok1'));
  assert.ok(headersHttp[0].includes('HttpOnly'));
  assert.ok(headersHttp[0].includes('Path=/books'));
  assert.ok(!headersHttp[0].includes('Secure'));

  // HTTPS via x-forwarded-proto -> includes Secure flag
  const headersHttps = [];
  const resHttps = {
    getHeader: () => headersHttps,
    setHeader: (k, v) => { headersHttps.splice(0, headersHttps.length, ...(Array.isArray(v) ? v : [v])); }
  };
  setSessionCookie({ secure: false, headers: { 'x-forwarded-proto': 'https' } }, resHttps, 'ks_sess', 'tok2', { maxAgeSec: 3600, path: '/' });
  assert.ok(headersHttps[0].includes('Secure'));

  clearSessionCookie({ secure: true, headers: {} }, resHttps, 'ks_sess', { path: '/' });
  assert.ok(headersHttps.some((h) => h.includes('Max-Age=0') && h.includes('Secure')));
});

test('src/auth.js: createDownloadSig and verifyDownloadSig enforce bookId and 5-min TTL', () => {
  const secret = 'dl-secret';
  const sig = createDownloadSig('book-1', 7, 2, secret, 5000);
  const valid = verifyDownloadSig(sig, 'book-1', secret);
  assert.strictEqual(valid.uid, 7);
  assert.strictEqual(valid.ver, 2);

  assert.strictEqual(verifyDownloadSig(sig, 'book-2', secret), null);
  const expiredSig = createDownloadSig('book-1', 7, 2, secret, -100);
  assert.strictEqual(verifyDownloadSig(expiredSig, 'book-1', secret), null);
});

test('src/auth.js: createRateLimiter blocks after 5 failures in 15 min window and resets on success', () => {
  const limiter = createRateLimiter({ maxAttempts: 5, windowMs: 15 * 60 * 1000 });
  const ip = '10.0.0.1';
  const t0 = 1000000;

  for (let i = 0; i < 4; i++) {
    limiter.recordFailure(ip, t0 + i * 1000);
    assert.strictEqual(limiter.isBlocked(ip, t0 + i * 1000).blocked, false);
  }
  limiter.recordFailure(ip, t0 + 4000);
  assert.strictEqual(limiter.isBlocked(ip, t0 + 5000).blocked, true);

  // After 15 min window expires, unblocked
  assert.strictEqual(limiter.isBlocked(ip, t0 + 15 * 60 * 1000 + 5000).blocked, false);

  // Reset clears failures
  limiter.recordFailure(ip, t0 + 2000000);
  limiter.reset(ip);
  assert.strictEqual(limiter.isBlocked(ip, t0 + 2000001).blocked, false);
});

test('src/auth.js: validateOriginHost rejects mismatched Origin/Referer', () => {
  assert.strictEqual(validateOriginHost({ headers: { host: 'localhost:7979', origin: 'http://localhost:7979' } }), true);
  assert.strictEqual(validateOriginHost({ headers: { host: 'localhost:7979', origin: 'http://evil.com' } }), false);
  assert.strictEqual(validateOriginHost({ headers: { host: 'localhost:7979', referer: 'http://evil.com/page' } }), false);
  assert.strictEqual(validateOriginHost({ headers: { host: 'localhost:7979' } }), true);
});

test('src/auth.js: isValidPin enforces minimum 6-character PIN', () => {
  assert.strictEqual(isValidPin('12345'), false);
  assert.strictEqual(isValidPin('     '), false);
  assert.strictEqual(isValidPin('123456'), true);
  assert.strictEqual(isValidPin('secret-pin'), true);
});
