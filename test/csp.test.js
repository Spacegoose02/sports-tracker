require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startApp } = require('./helpers');
const { cspHeader } = require('../src/security');

const PUBLIC = path.join(__dirname, '..', 'public');

test('pages are sent with a Content-Security-Policy that blocks inline scripts', async () => {
  const app = await startApp({});
  try {
    const res = await fetch(`${app.url}/`);
    const csp = res.headers.get('content-security-policy');
    assert.ok(csp, 'no CSP header');
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /object-src 'none'/);
  } finally {
    await app.close();
  }
});

test('CSP can be switched to report-only or off', () => {
  assert.strictEqual(cspHeader({ CSP: 'report-only' }).name, 'Content-Security-Policy-Report-Only');
  assert.strictEqual(cspHeader({ CSP: 'off' }), null);
  assert.strictEqual(cspHeader({}).name, 'Content-Security-Policy');
});

// The policy blocks inline <script> blocks and on*="..." handlers, so any
// new one would silently not run. Keep them out of pages and templates.
test('no inline scripts or inline event handlers in the site', () => {
  const files = [
    ...fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.html')).map((f) => path.join(PUBLIC, f)),
    ...fs.readdirSync(path.join(PUBLIC, 'js')).filter((f) => f.endsWith('.js')).map((f) => path.join(PUBLIC, 'js', f)),
  ];
  const offenders = [];
  files.forEach((file) => {
    const text = fs.readFileSync(file, 'utf8');
    if (/\son(error|load|click|change|input|submit|keydown|keyup|mouseover|focus|blur)\s*=\s*["']/i.test(text)) offenders.push(`${path.basename(file)}: inline handler`);
    if (file.endsWith('.html') && /<script(?![^>]*\bsrc=)[^>]*>/i.test(text)) offenders.push(`${path.basename(file)}: inline <script>`);
  });
  assert.deepStrictEqual(offenders, []);
});
