const { test } = require('node:test');
const assert = require('node:assert');
const { escapeHtml } = require('../templates.js');

test('escapeHtml', async (t) => {
  await t.test('escapes special characters correctly', () => {
    assert.strictEqual(escapeHtml('Hello & World'), 'Hello &amp; World');
    assert.strictEqual(escapeHtml('<div>'), '&lt;div&gt;');
    assert.strictEqual(escapeHtml('"quoted"'), '&quot;quoted&quot;');
    assert.strictEqual(escapeHtml("'single'"), '&#039;single&#039;');
    assert.strictEqual(escapeHtml('<script>alert("XSS & fun\'s")</script>'), '&lt;script&gt;alert(&quot;XSS &amp; fun&#039;s&quot;)&lt;/script&gt;');
  });

  await t.test('returns unchanged string if no special characters are present', () => {
    assert.strictEqual(escapeHtml('Hello World'), 'Hello World');
    assert.strictEqual(escapeHtml('12345'), '12345');
  });

  await t.test('handles non-string inputs', () => {
    assert.strictEqual(escapeHtml(null), '');
    assert.strictEqual(escapeHtml(undefined), '');
    assert.strictEqual(escapeHtml(123), '123');
    assert.strictEqual(escapeHtml({}), '[object Object]');
  });
});
