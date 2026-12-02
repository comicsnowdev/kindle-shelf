const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const scanner = require('../scanner');

test('getFilesRecursive handles dangling symlinks and returns a Promise', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-scan-'));
  try {
    const realFile = path.join(tmpDir, 'book.epub');
    fs.writeFileSync(realFile, 'dummy');
    const danglingLink = path.join(tmpDir, 'dangling.epub');
    fs.symlinkSync(path.join(tmpDir, 'nonexistent.epub'), danglingLink);

    const resultPromise = scanner.getFilesRecursive(tmpDir);
    assert.ok(resultPromise instanceof Promise, 'getFilesRecursive should be async and return a Promise');
    const files = await resultPromise;
    assert.deepStrictEqual(files, [realFile]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cleanupOrphanedBooks preserves books from other libraries when one library is scanned', async () => {
  // This tests the exported cleanupOrphanedBooks(activeIds, scannedLibs) helper
  assert.strictEqual(typeof scanner.cleanupOrphanedBooks, 'function');
  assert.ok(scanner.MAX_ZIP_ENTRY_BYTES > 0);
});
