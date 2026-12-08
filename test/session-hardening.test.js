const test = require('node:test');
const assert = require('node:assert');
const { startApp } = require('./helpers');
const auth = require('../src/auth');
const push = require('../src/push');

const HOUR = 60 * 60 * 1000;
const fakeReq = (session, password = 'pw-one') => ({ session, app: { locals: { adminPassword: password } } });

test('admin sessions expire on the server after ADMIN_SESSION_HOURS', () => {
  const req = fakeReq({});
  auth.startAdminSession(req, 'pw-one', 0);
  assert.strictEqual(auth.isAdminSession(req, { now: 11 * HOUR, env: {} }), true);
  assert.strictEqual(auth.isAdminSession(req, { now: 13 * HOUR, env: {} }), false);
  assert.strictEqual(req.session.isAdmin, undefined, 'an expired admin flag is cleared');
  const short = fakeReq({});
  auth.startAdminSession(short, 'pw-one', 0);
  assert.strictEqual(auth.isAdminSession(short, { now: 2 * HOUR, env: { ADMIN_SESSION_HOURS: '1' } }), false);
});

test('changing ADMIN_PASSWORD ends existing admin sessions', () => {
  const session = {};
  auth.startAdminSession(fakeReq(session), 'pw-one', Date.now());
  assert.strictEqual(auth.isAdminSession(fakeReq(session, 'pw-one'), { env: {} }), true);
  assert.strictEqual(auth.isAdminSession(fakeReq({ ...session }, 'pw-two'), { env: {} }), false);
});

test('old admin cookies with only isAdmin are no longer accepted', () => {
  assert.strictEqual(auth.isAdminSession(fakeReq({ isAdmin: true }), { env: {} }), false);
});

test('the admin fingerprint does not contain the password', () => {
  assert.ok(!auth.passwordFingerprint('hunter2-secret').includes('hunter2'));
});

test('account sessions expire after 30 days; older cookies get a timestamp instead of being signed out', () => {
  const day = 24 * HOUR;
  assert.strictEqual(auth.sessionUserId({ session: { userId: 5, signedInAt: 0 } }, 29 * day), 5);
  const old = { session: { userId: 5, signedInAt: 0 } };
  assert.strictEqual(auth.sessionUserId(old, 31 * day), null);
  assert.strictEqual(old.session.userId, undefined);
  const legacy = { session: { userId: 7 } };
  assert.strictEqual(auth.sessionUserId(legacy, 1000), 7);
  assert.strictEqual(legacy.session.signedInAt, 1000);
});

test('push subscriptions only go to the browsers\' push services', () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-by3p.notify.windows.com/w/?token=abc',
    'https://web.push.apple.com/abc',
  ]) assert.ok(push.isAllowedPushEndpoint(ok, {}), ok);
  for (const bad of [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://192.168.1.10/hook',
    'https://localhost/x',
    'https://fcm.googleapis.com.evil.example/x',
    'https://evilfcm.googleapis.com.example/x',
    'https://user:pw@fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'not a url',
  ]) assert.ok(!push.isAllowedPushEndpoint(bad, {}), bad);
  assert.ok(push.isAllowedPushEndpoint('https://push.example.org/x', { PUSH_ENDPOINT_HOSTS: 'push.example.org' }));
});

test('sending skips saved subscriptions that point anywhere else', async () => {
  const sent = [];
  const send = async (sub) => { sent.push(sub.endpoint); };
  const delivered = await push.sendToSubscriptions([
    { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: {} },
    { endpoint: 'https://10.0.0.5/admin', keys: {} },
  ], { title: 't' }, { send });
  assert.strictEqual(delivered, 1);
  assert.deepStrictEqual(sent, ['https://fcm.googleapis.com/fcm/send/1']);
});

test('the session cookie is Secure over HTTPS behind a trusted proxy, and not over plain http', async () => {
  const env = { NODE_ENV: 'production', ADMIN_PASSWORD: 'a-real-password', SESSION_SECRET: 'z'.repeat(40), TRUST_PROXY: '1' };
  const app = await startApp(env);
  try {
    const login = (headers) => fetch(`${app.url}/api/admin/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ password: 'a-real-password' }),
    });
    const https = await login({ 'X-Forwarded-Proto': 'https' });
    assert.strictEqual(https.status, 200);
    assert.ok(https.headers.getSetCookie().every((c) => /;\s*secure/i.test(c)));
    const plain = await login({});
    assert.strictEqual(plain.status, 200);
    assert.ok(plain.headers.getSetCookie().every((c) => !/;\s*secure/i.test(c)));
  } finally {
    await app.close();
  }
});

test('an admin cookie stops working when the server restarts with a new ADMIN_PASSWORD', async () => {
  const base = { NODE_ENV: 'production', SESSION_SECRET: 'q'.repeat(40) };
  const first = await startApp({ ...base, ADMIN_PASSWORD: 'first-password' });
  let cookie;
  try {
    const res = await fetch(`${first.url}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'first-password' }) });
    cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const ok = await fetch(`${first.url}/api/admin/broadcasts`, { headers: { Cookie: cookie } });
    assert.strictEqual(ok.status, 200);
  } finally {
    await first.close();
  }
  const second = await startApp({ ...base, ADMIN_PASSWORD: 'second-password' });
  try {
    const res = await fetch(`${second.url}/api/admin/broadcasts`, { headers: { Cookie: cookie } });
    assert.strictEqual(res.status, 401);
  } finally {
    await second.close();
  }
});
