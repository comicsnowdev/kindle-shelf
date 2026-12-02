const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const {
  ADMIN_PORT,
  loadConfig,
  writeConfigAtomic,
  normalizeBaseUrl,
  getRuntimeConfig
} = require('../src/config');
const {
  SUPPORTED_EXTS,
  KINDLE_COMPATIBLE_EXTS,
  FORMAT_PRIORITY,
  MIME_TYPES,
  isKindleCompatible,
  detectDevice,
  isFormatSupportedForDevice
} = require('../src/formats');
const { renderBookCard } = require('../src/views/partials');
const { renderFolderView, renderSearchView } = require('../src/views/userViews');
const { escapeHtml, formatBytes } = require('../src/htmlUtils');
const {
  isPathAllowed,
  groupBooks,
  paginateItems,
  listSubdirs
} = require('../src/services/libraryService');

test('src/config.js: normalizeBaseUrl normalizes prefixes cleanly', () => {
  assert.strictEqual(normalizeBaseUrl(''), '');
  assert.strictEqual(normalizeBaseUrl('   '), '');
  assert.strictEqual(normalizeBaseUrl('/'), '');
  assert.strictEqual(normalizeBaseUrl('books'), '/books');
  assert.strictEqual(normalizeBaseUrl('/books///'), '/books');
  assert.strictEqual(normalizeBaseUrl(' /library/shelf/ '), '/library/shelf');
});

test('src/config.js: loadConfig, writeConfigAtomic, and getRuntimeConfig work end-to-end', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-unit-cfg-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const prevPort = process.env.PORT;
  try {
    assert.deepStrictEqual(loadConfig(cfgPath), {});

    writeConfigAtomic(cfgPath, {
      port: 9090,
      libraryName: 'My Shelf',
      baseUrl: 'kindle/'
    });
    assert.strictEqual(fs.existsSync(`${cfgPath}.tmp.${process.pid}`), false);

    delete process.env.PORT;
    const runtime = getRuntimeConfig(cfgPath);
    assert.strictEqual(runtime.adminPort, ADMIN_PORT);
    assert.strictEqual(runtime.defaultUserPort, 9090);
    assert.strictEqual(runtime.libraryName, 'My Shelf');
    assert.strictEqual(runtime.prefix, '/kindle');

    process.env.PORT = '8181';
    const envRuntime = getRuntimeConfig(cfgPath);
    assert.strictEqual(envRuntime.defaultUserPort, 8181);
  } finally {
    if (prevPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = prevPort;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('src/formats.js: exports expected constants and isKindleCompatible validates extensions', () => {
  assert.ok(SUPPORTED_EXTS.includes('.epub'));
  assert.ok(KINDLE_COMPATIBLE_EXTS.includes('.azw3'));
  assert.ok(FORMAT_PRIORITY['.azw3'] < FORMAT_PRIORITY['.mobi']);
  assert.strictEqual(MIME_TYPES['.pdf'], 'application/pdf');

  assert.strictEqual(isKindleCompatible('.mobi'), true);
  assert.strictEqual(isKindleCompatible('.AZW3'), true);
  assert.strictEqual(isKindleCompatible('.azw'), true);
  assert.strictEqual(isKindleCompatible('.prc'), true);
  assert.strictEqual(isKindleCompatible('.epub'), false);
  assert.strictEqual(isKindleCompatible('.pdf'), false);
  assert.strictEqual(isKindleCompatible(null), false);
  assert.strictEqual(isKindleCompatible(123), false);
});

test('src/formats.js: detectDevice and isFormatSupportedForDevice handle Kindle, Kobo, Desktop, and allowPdfDownloads', () => {
  assert.strictEqual(detectDevice('Mozilla/5.0 (Linux; U; en-us) AppleWebKit/537.36 Kindle/3.0+'), 'kindle');
  assert.strictEqual(detectDevice('Mozilla/5.0 (Linux; Android 4.4.3; KFTHWI) Silk/51.2.1 like Chrome/51.0'), 'kindle');
  assert.strictEqual(detectDevice('Mozilla/5.0 (Linux; U; Android 2.0; en-us;) AppleWebKit/533.1 (Kobo Touch)'), 'kobo');
  assert.strictEqual(detectDevice('Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0'), 'desktop');
  assert.strictEqual(detectDevice(''), 'desktop');
  assert.strictEqual(detectDevice(null), 'desktop');

  // Kindle: .mobi, .azw, .azw3, .prc, .pdf
  for (const ext of ['.mobi', '.azw', '.azw3', '.prc', '.pdf']) {
    assert.strictEqual(isFormatSupportedForDevice(ext, 'kindle'), true, `Kindle should support ${ext}`);
  }
  for (const ext of ['.epub', '.cbz', '.cbr']) {
    assert.strictEqual(isFormatSupportedForDevice(ext, 'kindle'), false, `Kindle should not support ${ext}`);
  }

  // Kobo: .epub, .pdf, .cbz, .cbr, .mobi
  for (const ext of ['.epub', '.pdf', '.cbz', '.cbr', '.mobi']) {
    assert.strictEqual(isFormatSupportedForDevice(ext, 'kobo'), true, `Kobo should support ${ext}`);
  }
  for (const ext of ['.azw', '.azw3', '.prc']) {
    assert.strictEqual(isFormatSupportedForDevice(ext, 'kobo'), false, `Kobo should not support ${ext}`);
  }

  // Desktop: all SUPPORTED_EXTS
  for (const ext of SUPPORTED_EXTS) {
    assert.strictEqual(isFormatSupportedForDevice(ext, 'desktop'), true, `Desktop should support ${ext}`);
  }

  // allowPdfDownloads: false disables PDF on e-ink devices only
  assert.strictEqual(isFormatSupportedForDevice('.pdf', 'kindle', { allowPdfDownloads: false }), false);
  assert.strictEqual(isFormatSupportedForDevice('.pdf', 'kobo', { allowPdfDownloads: false }), false);
  assert.strictEqual(isFormatSupportedForDevice('.pdf', 'desktop', { allowPdfDownloads: false }), true);
  assert.strictEqual(isFormatSupportedForDevice(null, 'kindle'), false);
});

test('src/views/partials.js & userViews.js: renderBookCard, renderFolderView, and renderSearchView adapt formats per device', () => {
  const book = {
    title: 'Multi Format Book',
    author: 'Jane Doe',
    coverPath: '/thumbnail/1',
    parentDir: 'SciFi',
    formats: [
      { id: 'f-epub', fileExtension: '.epub', fileSize: 1024 },
      { id: 'f-azw3', fileExtension: '.azw3', fileSize: 2048 },
      { id: 'f-pdf', fileExtension: '.pdf', fileSize: 4096 }
    ]
  };

  const kindleCard = renderBookCard(book, '/books', { device: 'kindle' });
  assert.ok(!kindleCard.includes('/books/download/f-epub'));
  assert.ok(kindleCard.includes('Not supported on Kindle'));
  assert.ok(kindleCard.includes('/books/download/f-azw3'));
  assert.ok(kindleCard.includes('/books/download/f-pdf'));

  const koboCard = renderBookCard(book, '/books', { device: 'kobo' });
  assert.ok(koboCard.includes('/books/download/f-epub'));
  assert.ok(!koboCard.includes('/books/download/f-azw3'));
  assert.ok(koboCard.includes('Not supported on Kobo'));
  assert.ok(koboCard.includes('/books/download/f-pdf'));

  const desktopCard = renderBookCard(book, '/books', { device: 'desktop' });
  assert.ok(desktopCard.includes('/books/download/f-epub'));
  assert.ok(desktopCard.includes('/books/download/f-azw3'));
  assert.ok(desktopCard.includes('/books/download/f-pdf'));
  assert.ok(!desktopCard.includes('Not supported on'));

  const kindleNoPdfFolder = renderFolderView({
    libraryName: 'Shelf',
    currentSubdir: 'SciFi',
    subdirs: [],
    books: [book],
    page: 1,
    totalPages: 1,
    isScanning: false,
    baseUrl: '/books',
    device: 'kindle',
    allowPdfDownloads: false
  });
  assert.ok(!kindleNoPdfFolder.includes('/books/download/f-pdf'));
  assert.ok(kindleNoPdfFolder.includes('Not supported on Kindle'));

  const koboSearch = renderSearchView({
    libraryName: 'Shelf',
    query: 'Multi',
    books: [book],
    page: 1,
    totalPages: 1,
    baseUrl: '/books',
    device: 'kobo',
    allowPdfDownloads: false
  });
  assert.ok(koboSearch.includes('/books/download/f-epub'));
  assert.ok(!koboSearch.includes('/books/download/f-pdf'));
  assert.ok(koboSearch.includes('Not supported on Kobo'));
});

test('src/htmlUtils.js: escapeHtml and formatBytes handle edge cases', () => {
  assert.strictEqual(escapeHtml('<a href="x">\'&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&#039;&amp;&#039;&lt;/a&gt;');
  assert.strictEqual(escapeHtml(null), '');
  assert.strictEqual(escapeHtml(42), '42');

  assert.strictEqual(formatBytes(0), '0 B');
  assert.strictEqual(formatBytes(512), '512 B');
  assert.strictEqual(formatBytes(1024), '1 KB');
  assert.strictEqual(formatBytes(1536), '1.5 KB');
  assert.strictEqual(formatBytes(1048576), '1 MB');
});

test('src/services/libraryService.js: isPathAllowed checks exact and nested paths case-sensitively', () => {
  assert.strictEqual(isPathAllowed('Any/Dir', ['']), true);
  assert.strictEqual(isPathAllowed('Fiction', ['Fiction']), true);
  assert.strictEqual(isPathAllowed('Fiction/SciFi', ['Fiction']), true);
  assert.strictEqual(isPathAllowed('FictionBooks', ['Fiction']), false);
  assert.strictEqual(isPathAllowed('fiction', ['Fiction']), false);
  assert.strictEqual(isPathAllowed('Fiction\\SciFi', ['Fiction']), true);
});

test('src/services/libraryService.js: groupBooks prefers EPUB metadata, tracks newest addedAt, and sorts formats', () => {
  const grouped = groupBooks([
    {
      id: 'b1',
      fileName: 'Dune.pdf',
      fileExtension: '.pdf',
      fileSize: 500,
      title: 'Dune PDF',
      author: 'Unknown',
      coverPath: '',
      parentDir: 'SciFi',
      scannedAt: 100
    },
    {
      id: 'b2',
      fileName: 'Dune.epub',
      fileExtension: '.epub',
      fileSize: 300,
      title: 'Dune',
      author: 'Frank Herbert',
      coverPath: '/thumb/b2',
      parentDir: 'SciFi',
      scannedAt: 200
    },
    {
      id: 'b3',
      fileName: 'Dune.azw3',
      fileExtension: '.azw3',
      fileSize: 400,
      title: 'Dune AZW3',
      author: 'Unknown',
      coverPath: '',
      parentDir: 'SciFi',
      scannedAt: 300
    }
  ]);

  assert.strictEqual(grouped.length, 1);
  assert.strictEqual(grouped[0].title, 'Dune');
  assert.strictEqual(grouped[0].author, 'Frank Herbert');
  assert.strictEqual(grouped[0].addedAt, 300);
  assert.deepStrictEqual(
    grouped[0].formats.map((f) => f.fileExtension),
    ['.azw3', '.epub', '.pdf']
  );
});

test('src/services/libraryService.js: paginateItems and listSubdirs behave predictably', () => {
  const emptyPage = paginateItems([], 3, 12);
  assert.deepStrictEqual(emptyPage, { items: [], page: 1, totalPages: 1 });

  const paged = paginateItems([1, 2, 3, 4, 5], 99, 2);
  assert.deepStrictEqual(paged, { items: [5], page: 3, totalPages: 3 });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-dirs-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'Zebra'));
    fs.mkdirSync(path.join(tmpDir, 'alpha'));
    fs.mkdirSync(path.join(tmpDir, '.hidden'));
    fs.writeFileSync(path.join(tmpDir, 'book.epub'), 'data');

    assert.deepStrictEqual(listSubdirs(tmpDir), ['alpha', 'Zebra']);
    assert.deepStrictEqual(listSubdirs(path.join(tmpDir, 'nonexistent')), []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
