const { test } = require('node:test');
const assert = require('node:assert');

const {
  normalizeSort,
  normalizeType,
  normalizePage,
  buildBrowseUrl,
  buildSearchUrl,
  getOrderByClause,
  filterBooksByType,
  sortBookGroups,
  extractAvailableTypes,
  renderFilterBar
} = require('../browseHelpers');

test('normalizeSort handles valid values, aliases, and defaults safely', () => {
  assert.strictEqual(normalizeSort('name'), 'name');
  assert.strictEqual(normalizeSort('title'), 'name');
  assert.strictEqual(normalizeSort('date'), 'date');
  assert.strictEqual(normalizeSort('date_added'), 'date');
  assert.strictEqual(normalizeSort('newest'), 'date');
  assert.strictEqual(normalizeSort('author'), 'author');
  assert.strictEqual(normalizeSort('  AUTHOR  '), 'author');
  assert.strictEqual(normalizeSort(''), 'name');
  assert.strictEqual(normalizeSort(undefined), 'name');
  assert.strictEqual(normalizeSort('DROP TABLE books'), 'name');
});

test('normalizeType handles extensions with or without dots and defaults to all', () => {
  assert.strictEqual(normalizeType('epub'), 'epub');
  assert.strictEqual(normalizeType('.EPUB'), 'epub');
  assert.strictEqual(normalizeType('pdf'), 'pdf');
  assert.strictEqual(normalizeType('mobi'), 'mobi');
  assert.strictEqual(normalizeType('azw3'), 'azw3');
  assert.strictEqual(normalizeType('cbz'), 'cbz');
  assert.strictEqual(normalizeType('cbr'), 'cbr');
  assert.strictEqual(normalizeType('azw'), 'azw');
  assert.strictEqual(normalizeType('prc'), 'prc');
  assert.strictEqual(normalizeType('all'), 'all');
  assert.strictEqual(normalizeType(''), 'all');
  assert.strictEqual(normalizeType(undefined), 'all');
  assert.strictEqual(normalizeType('exe'), 'all');
});

test('normalizePage returns positive integer >= 1', () => {
  assert.strictEqual(normalizePage('3'), 3);
  assert.strictEqual(normalizePage(2), 2);
  assert.strictEqual(normalizePage('0'), 1);
  assert.strictEqual(normalizePage('-5'), 1);
  assert.strictEqual(normalizePage('abc'), 1);
  assert.strictEqual(normalizePage(undefined), 1);
});

test('getOrderByClause returns safe whitelisted SQL ORDER BY strings', () => {
  assert.match(getOrderByClause('name'), /title COLLATE NOCASE ASC/i);
  assert.match(getOrderByClause('date'), /scannedAt.*DESC/i);
  assert.match(getOrderByClause('author'), /author COLLATE NOCASE ASC/i);
  assert.strictEqual(getOrderByClause('invalid'), getOrderByClause('name'));
});

test('buildBrowseUrl and buildSearchUrl preserve query params cleanly', () => {
  assert.strictEqual(
    buildBrowseUrl({ baseUrl: '', subdir: '', sort: 'name', type: 'all', page: 1 }),
    '/'
  );
  assert.strictEqual(
    buildBrowseUrl({ baseUrl: '/books', subdir: 'Sci Fi', sort: 'date', type: 'epub', page: 2 }),
    '/books/browse/Sci%20Fi?sort=date&type=epub&p=2'
  );
  assert.strictEqual(
    buildBrowseUrl({ baseUrl: '', subdir: '', sort: 'author', type: 'pdf', page: 1 }),
    '/?sort=author&type=pdf'
  );
  assert.strictEqual(
    buildSearchUrl({ baseUrl: '/books', query: 'dune', sort: 'date', type: 'mobi', page: 3 }),
    '/books/search?q=dune&sort=date&type=mobi&p=3'
  );
  assert.strictEqual(
    buildSearchUrl({ baseUrl: '', query: 'dune', sort: 'name', type: 'all', page: 1 }),
    '/search?q=dune'
  );
});

test('filterBooksByType filters raw book rows by normalized extension', () => {
  const books = [
    { id: '1', fileExtension: '.epub' },
    { id: '2', fileExtension: '.PDF' },
    { id: '3', fileExtension: '.mobi' }
  ];
  assert.strictEqual(filterBooksByType(books, 'all').length, 3);
  assert.deepStrictEqual(filterBooksByType(books, 'pdf').map(b => b.id), ['2']);
  assert.deepStrictEqual(filterBooksByType(books, '.epub').map(b => b.id), ['1']);
  assert.deepStrictEqual(filterBooksByType(books, 'cbz'), []);
});

test('sortBookGroups sorts by name, date added (newest first), and author', () => {
  const groups = [
    { title: 'Zebra', author: 'Alice', addedAt: 100 },
    { title: 'Alpha', author: 'Charlie', addedAt: 300 },
    { title: 'Middle', author: '', addedAt: 200 },
    { title: 'Beta', author: 'alice', addedAt: 150 }
  ];

  assert.deepStrictEqual(
    sortBookGroups(groups, 'name').map(g => g.title),
    ['Alpha', 'Beta', 'Middle', 'Zebra']
  );

  assert.deepStrictEqual(
    sortBookGroups(groups, 'date').map(g => g.title),
    ['Alpha', 'Middle', 'Beta', 'Zebra']
  );

  // Author A-Z, with empty author sorted last and title as tie-breaker
  assert.deepStrictEqual(
    sortBookGroups(groups, 'author').map(g => g.title),
    ['Beta', 'Zebra', 'Alpha', 'Middle']
  );
});

test('extractAvailableTypes returns sorted unique normalized extensions', () => {
  const books = [
    { fileExtension: '.PDF' },
    { fileExtension: '.epub' },
    { fileExtension: '.epub' },
    { fileExtension: '.cbz' }
  ];
  assert.deepStrictEqual(extractAvailableTypes(books), ['cbz', 'epub', 'pdf']);
});

test('renderFilterBar outputs plain HTML links preserving params and marking active pills', () => {
  const html = renderFilterBar({
    mode: 'search',
    baseUrl: '',
    query: 'dune',
    sort: 'date',
    type: 'epub',
    availableTypes: ['epub', 'pdf', 'mobi']
  });

  // Zero JS event handlers
  assert.ok(!/onclick|onchange|<script/i.test(html), 'must not contain inline JS or scripts');
  // Active sort and type marked
  assert.ok(html.includes('filter-pill active'));
  // Preserves q and type when switching sort
  assert.ok(html.includes('/search?q=dune&amp;sort=author&amp;type=epub'));
  // Preserves q and sort when switching type
  assert.ok(html.includes('/search?q=dune&amp;sort=date&amp;type=pdf'));
  // All formats link clears type while keeping q and sort
  assert.ok(html.includes('/search?q=dune&amp;sort=date"'));
});

test('renderFolderView hides filter bar and empty-state when folder has only subfolders and type is all', () => {
  const { renderFolderView } = require('../src/views/userViews');
  const baseOpts = {
    libraryName: 'TestLib',
    currentSubdir: '',
    subdirs: ['Sci-Fi'],
    books: [],
    page: 1,
    totalPages: 1,
    isScanning: false,
    sort: 'name',
    availableTypes: ['epub', 'pdf']
  };

  const subfoldersOnlyHtml = renderFolderView({ ...baseOpts, type: 'all' });
  assert.ok(subfoldersOnlyHtml.includes('Sci-Fi'));
  assert.ok(!subfoldersOnlyHtml.includes('filter-pill'), 'filter bar should be hidden');
  assert.ok(!subfoldersOnlyHtml.includes('No books found in this folder.'), 'empty state should be hidden');

  const filteredHtml = renderFolderView({ ...baseOpts, type: 'epub' });
  assert.ok(filteredHtml.includes('filter-pill'), 'filter bar should show when type !== all');
  assert.ok(filteredHtml.includes('Show All Formats'), 'Show All Formats should show when type !== all');

  const trulyEmptyHtml = renderFolderView({ ...baseOpts, subdirs: [], type: 'all' });
  assert.ok(trulyEmptyHtml.includes('filter-pill'), 'filter bar should show when both subdirs and books are empty');
  assert.ok(trulyEmptyHtml.includes('No books found in this folder.'), 'empty state should show when both subdirs and books are empty');
});
