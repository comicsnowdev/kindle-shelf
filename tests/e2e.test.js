const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { firefox } = require('playwright');

const { db, initDb } = require('../db');
const { hashSecret } = require('../src/auth');
const { adminApp } = require('../server');
const { getRuntimeConfig } = require('../src/config');
const { createUserRouter } = require('../src/routes/userRoutes');

function attachErrorListeners(page) {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  return { consoleErrors, pageErrors };
}

test('Playwright Firefox E2E: user browse, sort/filter, search preservation, and admin console', async () => {
  await initDb();
  const { libraryName, prefix } = getRuntimeConfig();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-e2e-'));
  const libDir = path.join(tmpDir, 'books');
  const testFolder = '__e2e_test_folder__';
  fs.mkdirSync(path.join(libDir, testFolder), { recursive: true });
  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ libraries: [libDir] }));

  const e2eUserApp = express();
  e2eUserApp.use(prefix || '/', express.static(path.join(__dirname, '..', 'public')));
  e2eUserApp.use(prefix || '/', createUserRouter({
    prefix,
    libraryName,
    configPath: cfgPath,
    getIsScanning: () => false
  }));

  const userServer = e2eUserApp.listen(0, '127.0.0.1');
  const adminServer = adminApp.listen(0, '127.0.0.1');
  await Promise.all([
    new Promise((resolve) => userServer.once('listening', resolve)),
    new Promise((resolve) => adminServer.once('listening', resolve))
  ]);

  const userPort = userServer.address().port;
  const adminPort = adminServer.address().port;
  const userBase = `http://127.0.0.1:${userPort}${prefix}`;
  const adminBase = `http://127.0.0.1:${adminPort}${prefix}`;

  const testIds = ['__e2e_b1__', '__e2e_b2__', '__e2e_b3__'];
  let userId = null;
  let browser = null;

  try {
    const userRes = db.prepare('INSERT INTO users (username, pinHash, sessionVersion) VALUES (?, ?, 1)')
      .run(`__e2e_user_${userPort}__`, await hashSecret('123456'));
    userId = userRes.lastInsertRowid;
    db.prepare('INSERT INTO user_permissions (userId, allowedFolder) VALUES (?, ?)').run(userId, testFolder);

    const deleteBook = db.prepare('DELETE FROM books WHERE id = ?');
    for (const id of testIds) deleteBook.run(id);

    const insertBook = db.prepare(`
      INSERT INTO books (id, title, author, fileName, filePath, fileExtension, fileSize, parentDir, coverPath, scannedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertBook.run(testIds[0], 'Zebra Tale', 'Aaron Author', 'Zebra Tale.epub', path.join(libDir, testFolder, 'Zebra Tale.epub'), '.epub', 1024, testFolder, '', 1000);
    insertBook.run(testIds[1], 'Alpha Guide', 'Zoe Writer', 'Alpha Guide.pdf', path.join(libDir, testFolder, 'Alpha Guide.pdf'), '.pdf', 2048, testFolder, '', 3000);
    insertBook.run(testIds[2], 'Middle Story', 'Ben Creator', 'Middle Story.epub', path.join(libDir, testFolder, 'Middle Story.epub'), '.epub', 1536, testFolder, '', 2000);

    browser = await firefox.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    const { consoleErrors, pageErrors } = attachErrorListeners(page);

    // 1. User browse page loads with 0 uncaught console/page errors
    const browseRes = await page.goto(`${userBase}/browse/${encodeURIComponent(testFolder)}`, { waitUntil: 'networkidle' });
    assert.strictEqual(browseRes.status(), 200, `Expected 200 from browse page, got ${browseRes.status()}`);
    const bookTitlesDefault = await page.locator('.book-title').allTextContents();
    assert.deepStrictEqual(
      bookTitlesDefault,
      ['Alpha Guide', 'Middle Story', 'Zebra Tale'],
      `Body text was: ${await page.locator('body').innerText()}`
    );

    // 2. Sorting (date, author, name) and file-type filtering work via clicks/URL params
    await page.locator('.filter-pill', { hasText: 'Date Added' }).click();
    await page.waitForLoadState('networkidle');
    assert.ok(page.url().includes('sort=date'));
    const byDate = await page.locator('.book-title').allTextContents();
    assert.deepStrictEqual(byDate, ['Alpha Guide', 'Middle Story', 'Zebra Tale']);

    await page.locator('.filter-pill', { hasText: 'Author (A-Z)' }).click();
    await page.waitForLoadState('networkidle');
    assert.ok(page.url().includes('sort=author'));
    const byAuthor = await page.locator('.book-title').allTextContents();
    assert.deepStrictEqual(byAuthor, ['Zebra Tale', 'Middle Story', 'Alpha Guide']);

    await page.locator('.filter-pill', { hasText: 'EPUB' }).click();
    await page.waitForLoadState('networkidle');
    assert.ok(page.url().includes('sort=author'));
    assert.ok(page.url().includes('type=epub'));
    const epubOnly = await page.locator('.book-title').allTextContents();
    assert.deepStrictEqual(epubOnly, ['Zebra Tale', 'Middle Story']);

    // 3. Search form submission (<form method="GET">) preserves sort & type
    await page.locator('input[name="q"]').fill('Middle Story');
    await Promise.all([
      page.waitForURL(/\/search/),
      page.locator('.search-box input[type="submit"]').click()
    ]);
    await page.waitForLoadState('networkidle');
    assert.ok(page.url().includes('/search'));
    assert.ok(page.url().includes('q=Middle+Story'));
    assert.ok(page.url().includes('sort=author'));
    assert.ok(page.url().includes('type=epub'));
    const searchTitles = await page.locator('.book-title').allTextContents();
    assert.deepStrictEqual(searchTitles, ['Middle Story']);

    // 4. Admin console (renderAdminView) loads with Settings form and 0 uncaught console/page errors
    await page.goto(`${adminBase}/`, { waitUntil: 'networkidle' });
    const adminHeading = await page.locator('.admin-logo').textContent();
    assert.ok(adminHeading.includes('KINDLE SHELF'));
    assert.ok(await page.locator('input[name="requireLogin"]').isVisible());

    // 5. Enable requireLogin=true and verify zero-JS E-Ink login + logout flow
    fs.writeFileSync(cfgPath, JSON.stringify({ libraries: [libDir], requireLogin: true }));
    await page.goto(`${userBase}/browse`, { waitUntil: 'networkidle' });
    assert.ok(page.url().includes('/login'));

    await page.locator('input[name="username"]').fill(`__e2e_user_${userPort}__`);
    await page.locator('input[name="pin"]').fill('123456');
    await Promise.all([
      page.waitForURL(/\/browse/),
      page.locator('button[type="submit"]').click()
    ]);
    assert.ok((await page.locator('.folder-name').allTextContents()).includes(testFolder));

    await Promise.all([
      page.waitForURL(/\/login/),
      page.locator('.nav-form button[type="submit"]').click()
    ]);

    assert.deepStrictEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
    assert.deepStrictEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  } finally {
    if (browser) await browser.close();
    const deleteBook = db.prepare('DELETE FROM books WHERE id = ?');
    for (const id of testIds) deleteBook.run(id);
    if (userId) {
      db.prepare('DELETE FROM user_permissions WHERE userId = ?').run(userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    }
    await Promise.all([
      new Promise((resolve) => userServer.close(resolve)),
      new Promise((resolve) => adminServer.close(resolve))
    ]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
