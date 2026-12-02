const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { db, initDb } = require('../db');
const { createUserRouter } = require('../src/routes/userRoutes');
const { renderFolderView, renderSearchView } = require('../templates');

function httpGet(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: urlPath }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
  });
}

test('renderFolderView preserves sort and type across pagination, subfolders, breadcrumbs, and search form', () => {
  const html = renderFolderView({
    libraryName: 'Test Shelf',
    currentSubdir: 'SciFi/Classics',
    subdirs: ['Dune'],
    books: [
      {
        title: 'Dune',
        author: 'Frank Herbert',
        coverPath: '/thumbnail/1',
        parentDir: 'SciFi/Classics',
        formats: [{ id: '1', fileExtension: '.epub', fileSize: 1024 }]
      }
    ],
    page: 2,
    totalPages: 3,
    isScanning: false,
    baseUrl: '/books',
    sort: 'date',
    type: 'epub',
    availableTypes: ['epub', 'pdf', 'mobi']
  });

  // Pagination links preserve sort and type (page 1 omits redundant p=1)
  assert.ok(html.includes('/books/browse/SciFi%2FClassics?sort=date&amp;type=epub" class="page-btn">&lt;&lt; Previous Page'));
  assert.ok(html.includes('/books/browse/SciFi%2FClassics?sort=date&amp;type=epub&amp;p=3" class="page-btn">Next Page'));
  // Subfolder link preserves sort and type (and resets page)
  assert.ok(html.includes('/books/browse/SciFi%2FClassics%2FDune?sort=date&amp;type=epub"'));
  // Breadcrumb links preserve sort and type
  assert.ok(html.includes('/books/browse/SciFi?sort=date&amp;type=epub"'));
  // Search form preserves sort and type via hidden inputs
  assert.ok(html.includes('name="sort" value="date"'));
  assert.ok(html.includes('name="type" value="epub"'));
  // Zero inline JS in e-ink view
  assert.ok(!/<script|onclick=|onchange=/i.test(html));
});

test('renderSearchView preserves q, sort, and type across pagination and filter links', () => {
  const html = renderSearchView({
    libraryName: 'Test Shelf',
    query: 'foundation',
    books: [
      {
        title: 'Foundation',
        author: 'Isaac Asimov',
        coverPath: '/thumbnail/2',
        parentDir: 'SciFi',
        formats: [{ id: '2', fileExtension: '.mobi', fileSize: 2048 }]
      }
    ],
    page: 2,
    totalPages: 4,
    baseUrl: '/books',
    sort: 'author',
    type: 'mobi',
    availableTypes: ['epub', 'mobi']
  });

  assert.ok(html.includes('/books/search?q=foundation&amp;sort=author&amp;type=mobi" class="page-btn">&lt;&lt; Previous Page'));
  assert.ok(html.includes('/books/search?q=foundation&amp;sort=author&amp;type=mobi&amp;p=3" class="page-btn">Next Page'));
  assert.ok(html.includes('/books/search?q=foundation&amp;sort=date&amp;type=mobi"'));
  assert.ok(html.includes('/books/search?q=foundation&amp;sort=author&amp;type=epub"'));
  assert.ok(!/<script|onclick=|onchange=/i.test(html));
});

test('HTTP /search supports sorting (name, date, author) and file-type filtering', async () => {
  await initDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-browse-int-'));
  const configPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    requireLogin: false,
    baseUrl: '',
    libraryName: 'Test Shelf'
  }));

  const prefix = '';
  const app = express();
  app.use('/', createUserRouter({
    prefix,
    libraryName: 'Test Shelf',
    configPath,
    getIsScanning: () => false
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  const testFolder = '__test_sort_filter_folder__';
  const testIds = ['__tsf_1__', '__tsf_2__', '__tsf_3__'];
  let userId = null;

  try {
    const userRes = db.prepare('INSERT INTO users (username, port) VALUES (?, ?)').run('__test_sf_user__', port);
    userId = userRes.lastInsertRowid;
    db.prepare('INSERT INTO user_permissions (userId, allowedFolder) VALUES (?, ?)').run(userId, testFolder);

    const insertBook = db.prepare(`
      INSERT INTO books (id, filePath, fileName, fileSize, fileExtension, parentDir, title, author, coverPath, mtime, scannedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertBook.run(
      '__tsf_1__', `/tmp/${testFolder}/z_book.epub`, 'z_book.epub', 1000, '.epub',
      testFolder, 'Zebra Chronology __tsf__', 'Alice Writer', '/thumbnail/__tsf_1__', 1000, 1000
    );
    insertBook.run(
      '__tsf_2__', `/tmp/${testFolder}/a_book.pdf`, 'a_book.pdf', 2000, '.pdf',
      testFolder, 'Alpha Manual __tsf__', 'Charlie Writer', '/thumbnail/__tsf_2__', 3000, 3000
    );
    insertBook.run(
      '__tsf_3__', `/tmp/${testFolder}/m_book.mobi`, 'm_book.mobi', 3000, '.mobi',
      testFolder, 'Middle Story __tsf__', 'Bob Writer', '/thumbnail/__tsf_3__', 2000, 2000
    );

    // 1. Default sort (name A-Z)
    const byName = await httpGet(port, `${prefix}/search?q=__tsf__&sort=name`);
    assert.strictEqual(byName.status, 200);
    assert.ok(byName.body.indexOf('Alpha Manual __tsf__') < byName.body.indexOf('Middle Story __tsf__'));
    assert.ok(byName.body.indexOf('Middle Story __tsf__') < byName.body.indexOf('Zebra Chronology __tsf__'));

    // 2. Sort by date added (newest first: Alpha 3000 -> Middle 2000 -> Zebra 1000)
    const byDate = await httpGet(port, `${prefix}/search?q=__tsf__&sort=date`);
    assert.strictEqual(byDate.status, 200);
    assert.ok(byDate.body.indexOf('Alpha Manual __tsf__') < byDate.body.indexOf('Middle Story __tsf__'));
    assert.ok(byDate.body.indexOf('Middle Story __tsf__') < byDate.body.indexOf('Zebra Chronology __tsf__'));

    // 3. Sort by author (Alice -> Bob -> Charlie: Zebra -> Middle -> Alpha)
    const byAuthor = await httpGet(port, `${prefix}/search?q=__tsf__&sort=author`);
    assert.strictEqual(byAuthor.status, 200);
    assert.ok(byAuthor.body.indexOf('Zebra Chronology __tsf__') < byAuthor.body.indexOf('Middle Story __tsf__'));
    assert.ok(byAuthor.body.indexOf('Middle Story __tsf__') < byAuthor.body.indexOf('Alpha Manual __tsf__'));

    // 4. Filter by file type (pdf only)
    const onlyPdf = await httpGet(port, `${prefix}/search?q=__tsf__&type=pdf`);
    assert.strictEqual(onlyPdf.status, 200);
    assert.ok(onlyPdf.body.includes('Alpha Manual __tsf__'));
    assert.ok(!onlyPdf.body.includes('Zebra Chronology __tsf__'));
    assert.ok(!onlyPdf.body.includes('Middle Story __tsf__'));
  } finally {
    for (const id of testIds) {
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
    }
    if (userId) {
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    }
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
