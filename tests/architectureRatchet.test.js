const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.join(__dirname, '..');
const MAX_LINES = 380;
const SKIP_DIRS = new Set(['node_modules', '.git', 'data', 'public', 'tests', 'docs']);

function collectJsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        results.push(...collectJsFiles(path.join(dir, entry.name)));
      }
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(path.join(dir, entry.name));
    }
  }
  return results;
}

test('architecture ratchet: no JS source file exceeds 380 lines', () => {
  const files = collectJsFiles(ROOT_DIR);
  assert.ok(files.length > 0, 'Expected at least one JS source file');

  const violations = [];
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const lineCount = content.split('\n').length;
    if (lineCount > MAX_LINES) {
      const rel = path.relative(ROOT_DIR, filePath);
      violations.push(`${rel} (${lineCount} lines)`);
    }
  }

  assert.deepStrictEqual(
    violations,
    [],
    `Files exceeding ${MAX_LINES} lines: ${violations.join(', ')}`
  );
});
