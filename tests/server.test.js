const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const {
  isPathAllowed,
  startUserListener,
  stopUserListener,
  writeConfigAtomic,
  loadConfig
} = require('../server');

test('isPathAllowed is case-sensitive on Linux', () => {
  assert.strictEqual(isPathAllowed('Kids', ['Kids']), true);
  assert.strictEqual(isPathAllowed('Kids/Sub', ['Kids']), true);
  assert.strictEqual(isPathAllowed('kids', ['Kids']), false);
  assert.strictEqual(isPathAllowed('KIDS', ['Kids']), false);
  assert.strictEqual(isPathAllowed('KidsBooks', ['Kids']), false);
  assert.strictEqual(isPathAllowed('anything', ['']), true);
});

test('writeConfigAtomic writes valid JSON atomically and loadConfig handles corrupt JSON', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-cfg-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  try {
    writeConfigAtomic(cfgPath, { port: 8080, libraries: ['/tmp'] });
    const parsed = loadConfig(cfgPath);
    assert.strictEqual(parsed.port, 8080);

    fs.writeFileSync(cfgPath, '{corrupt json', 'utf8');
    const fallback = loadConfig(cfgPath);
    assert.deepStrictEqual(fallback, {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('startUserListener returns false when port is already in use', async () => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '0.0.0.0', resolve));
  const { port } = blocker.address();

  try {
    const started = await startUserListener(port);
    assert.strictEqual(started, false);
  } finally {
    stopUserListener(port);
    await new Promise((resolve) => blocker.close(resolve));
  }
});
