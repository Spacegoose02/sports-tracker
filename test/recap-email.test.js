const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-recap-email-'));

const ds = require('../src/datasource');
const db = require('../src/db');
const { createApp } = require('../src/app');
const recap = require('../src/recap');
const recapEmail = require('../src/recap-email');
const { createMailer, smtpOptions, fromAddress } = require('../src/mailer');

const ENV = { NODE_ENV: 'production', ADMIN_PASSWORD: 'a-real-password', SESSION_SECRET: 'z'.repeat(40) };
const NOW = Date.parse('2026-11-02T15:45:00Z'); // 7:45 AM in Los Angeles

const VT = { id: '259', name: 'Virginia Tech Hokies', shortName: 'Virginia Tech', abbreviation: 'VT' };
const shifted = (iso, base) => new Date(Date.parse(iso) - NOW + base).toISOString();
function stubEspn(base = NOW) {
  const saved = { getTeamSchedule: ds.getTeamSchedule, getTeamInfo: ds.getTeamInfo, getNews: ds.getNews };
  ds.getTeamSchedule = async (id) => ({
    games: id !== '259' ? [] : [
      { id: '401', date: shifted('2026-11-01T23:00:00Z', base), name: 'Florida State at Virginia Tech',
        status: { state: 'post', detail: 'Final' },
        home: { ...VT, score: 31 }, away: { id: '52', shortName: 'Florida State', score: 24 } },
      { id: '402', date: shifted('2026-11-07T17:00:00Z', base), timeValid: false, broadcast: 'ACC Network', name: 'Virginia Tech at Miami',
        status: { state: 'pre' }, home: { id: '2390', shortName: 'Miami', rank: 9 }, away: { ...VT } },
    ],
  });
  ds.getTeamInfo = async (id) => (id === '259' ? { ...VT, record: '7-2', rank: 22 } : { id, name: 'Idle U' });
  ds.getNews = async () => [];
  return () => Object.assign(ds, saved);
}

function fakeMailer() {
  const sent = [];
  const mailer = createMailer({ transport: { sendMail: async (msg) => { sent.push(msg); return { messageId: String(sent.length) }; } } });
  return { mailer, sent };
}

const linkIn = (text, pathname) => {
  const m = text.match(new RegExp(`https?://[^\\s]+${pathname.replace(/\//g, '\\/')}\\?t=[^\\s]+`));
  return m && m[0];
};

test('SMTP settings come from SMTP_URL or SMTP_HOST, and email is off without them', () => {
  assert.strictEqual(smtpOptions({}), null);
  assert.strictEqual(createMailer({ env: {} }).enabled, false);
  const opts = smtpOptions({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'me@example.com', SMTP_PASS: 'pw' });
  assert.deepStrictEqual([opts.host, opts.port, opts.secure, opts.auth.user], ['smtp.example.com', 587, false, 'me@example.com']);
  assert.strictEqual(smtpOptions({ SMTP_HOST: 'h', SMTP_PORT: '465' }).secure, true);
  assert.strictEqual(smtpOptions({ SMTP_HOST: 'h', SMTP_PORT: '465', SMTP_SECURE: 'false' }).secure, false);
  assert.strictEqual(fromAddress({ SMTP_USER: 'me@example.com' }), 'Stat Scraps <me@example.com>');
  assert.strictEqual(fromAddress({ SMTP_URL: 'smtps://bot%40example.com:pw@smtp.example.com' }), 'Stat Scraps <bot@example.com>');
  assert.strictEqual(fromAddress({ SMTP_FROM: 'Scrappy <s@example.com>', SMTP_USER: 'x@example.com' }), 'Scrappy <s@example.com>');
  // A host with no sender address can't send.
  assert.strictEqual(createMailer({ env: { SMTP_HOST: 'h', SMTP_USER: 'apikey' }, logger: { warn() {} } }).enabled, false);
  assert.strictEqual(createMailer({ env: { SMTP_HOST: 'h', SMTP_FROM: 'a@b.co' } }).enabled, true);
});

test('the recap email has the recap, a scoreboard, and unsubscribe links, all escaped', () => {
  const user = { recap_email_token: 'tok_'.padEnd(30, 'x'), recap_email_base: 'http://tower.local:3000' };
  const saved = {
    date: '2026-11-02',
    headline: 'Hokies <hold off> FSU',
    text: 'Big night in Blacksburg!\nNext up: Miami.',
    teams: [
      { name: 'Virginia Tech Hokies', rank: 22, record: '7-2',
        result: { opponent: 'Florida State', home: true, teamScore: 31, opponentScore: 24, outcome: 'W' },
        next: { opponent: 'Miami', opponentRank: 9, home: false, when: 'Sat, Nov 7, time TBD', tv: 'ACC Network' } },
      { name: 'Idle U' },
    ],
  };
  const msg = recapEmail.recapMessage(saved, { user, env: {} });
  assert.strictEqual(msg.subject, 'Hokies <hold off> FSU');
  assert.match(msg.html, /Hokies &lt;hold off&gt; FSU/);
  assert.doesNotMatch(msg.html, /<hold off>/);
  assert.match(msg.html, /#22 Virginia Tech Hokies \(7-2\)/);
  assert.match(msg.html, /Won 31-24 vs Florida State/);
  assert.match(msg.html, /at #9 Miami, Sat, Nov 7, time TBD on ACC Network/);
  assert.doesNotMatch(msg.html, /Idle U/, 'quiet teams are left out');
  assert.match(msg.text, /Result: Won 31-24 vs Florida State/);
  assert.match(msg.text, /Stop these emails: http:\/\/tower\.local:3000\/recap-email\/stop\?t=tok_x+/);
  assert.strictEqual(msg.headers['List-Unsubscribe'], `<http://tower.local:3000/recap-email/stop?t=${user.recap_email_token}>`);
  assert.strictEqual(msg.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  // PUBLIC_URL wins over the saved address.
  const pub = recapEmail.recapMessage(saved, { user, env: { PUBLIC_URL: 'https://scores.example.com/' } });
  assert.match(pub.text, /https:\/\/scores\.example\.com\/recap-email\/stop/);
});

test('turn on, confirm, receive, and unsubscribe from the recap by email', async () => {
  const restore = stubEspn(Date.now());
  const { mailer, sent } = fakeMailer();
  const app = createApp({ env: ENV, logger: { warn() {} }, recap: { send: async () => 0, mailer } });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (pathname, { method = 'GET', body, form, headers = {} } = {}) => {
    const res = await fetch(pathname.startsWith('http') ? pathname : `${base}${pathname}`, {
      method,
      redirect: 'manual',
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined,
    });
    const set = res.headers.getSetCookie();
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    return res;
  };
  try {
    assert.strictEqual((await call('/api/account/signup', { method: 'POST', body: { email: 'mail@example.com', password: 'password123', displayName: 'Sam' } })).status, 201);
    await call('/api/account/follows', { method: 'POST', body: { sport: 'cfb', id: '259', name: 'Virginia Tech Hokies' } });

    let me = await (await call('/api/account/me')).json();
    assert.strictEqual(me.options.recapEmail, true);
    assert.deepStrictEqual([me.user.recapEmail, me.user.recapEmailTo, me.user.recapEmailConfirmed], [false, 'mail@example.com', false]);

    assert.strictEqual((await call('/api/account/me', { method: 'PATCH', body: { recapEmail: true, recapEmailTo: 'not-an-email' } })).status, 400);

    // Turning it on sends a confirmation email, not a recap.
    let res = await call('/api/account/me', { method: 'PATCH', body: { recapEnabled: true, recapEmail: true, recapTimeZone: 'America/Chicago' } });
    let data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(data.confirmSent, true);
    assert.deepStrictEqual([data.user.recapEmail, data.user.recapEmailConfirmed], [true, false]);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].to, 'mail@example.com');
    assert.match(sent[0].subject, /Confirm your email/);
    const confirmUrl = linkIn(sent[0].text, '/recap-email/confirm');
    assert.ok(confirmUrl && confirmUrl.startsWith(base), confirmUrl);

    // Not confirmed yet: send-now pushes nothing by email.
    res = await call('/api/account/recap/now', { method: 'POST' });
    data = await res.json();
    assert.strictEqual(data.emailed, false);
    assert.strictEqual(sent.length, 1);

    // Opening the link only shows a button; a bad token is a friendly 404.
    const userId = me.user.id;
    res = await call(confirmUrl);
    assert.strictEqual(res.status, 200);
    assert.match(await res.text(), /Yes, email me the recap/);
    assert.strictEqual(db.getUser(userId).recap_email_confirmed, 0);
    assert.strictEqual((await call('/recap-email/confirm?t=nope-nope-nope-nope-nope-nope')).status, 404);

    const token = new URL(confirmUrl).searchParams.get('t');
    res = await call('/recap-email/confirm', { method: 'POST', form: { t: token } });
    assert.strictEqual(res.status, 200);
    assert.match(await res.text(), /all set/);
    me = await (await call('/api/account/me')).json();
    assert.strictEqual(me.user.recapEmailConfirmed, true);

    // Now the recap goes out by email.
    res = await call('/api/account/recap/now', { method: 'POST' });
    data = await res.json();
    assert.strictEqual(data.emailed, true);
    assert.strictEqual(sent.length, 2);
    assert.strictEqual(sent[1].to, 'mail@example.com');
    assert.strictEqual(sent[1].subject, data.recap.headline);
    assert.match(sent[1].html, /Florida State/);
    const stopUrl = sent[1].headers['List-Unsubscribe'].slice(1, -1);

    // Same address again: nothing to confirm.
    data = await (await call('/api/account/me', { method: 'PATCH', body: { recapEmail: true, recapEmailTo: 'MAIL@example.com' } })).json();
    assert.strictEqual(data.confirmSent, false);
    assert.strictEqual(data.user.recapEmailConfirmed, true);

    // Mail apps' one-click unsubscribe posts straight to the stop link.
    res = await call(stopUrl, { method: 'POST', form: { 'List-Unsubscribe': 'One-Click' }, headers: { Cookie: '' } });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(db.getUser(userId).recap_email, 0);
    res = await call('/api/account/recap/now', { method: 'POST' });
    assert.strictEqual((await res.json()).emailed, false);
    assert.strictEqual(sent.length, 2);

    // A new address needs confirming again, and the old links stop working.
    data = await (await call('/api/account/me', { method: 'PATCH', body: { recapEmail: true, recapEmailTo: 'other@example.com' } })).json();
    assert.deepStrictEqual([data.confirmSent, data.user.recapEmailConfirmed, data.user.recapEmailTo], [true, false, 'other@example.com']);
    assert.strictEqual(sent[2].to, 'other@example.com');
    assert.strictEqual((await call(stopUrl)).status, 404);

    // Confirmation emails are limited to 3 an hour per account (two so far).
    assert.strictEqual((await call('/api/account/recap/email/resend', { method: 'POST' })).status, 200);
    assert.strictEqual(sent.length, 4);
    assert.strictEqual((await call('/api/account/recap/email/resend', { method: 'POST' })).status, 429);
  } finally {
    restore();
    await new Promise((r) => server.close(r));
  }
});

test('the scheduler emails confirmed addresses on days with news only', async () => {
  const restore = stubEspn();
  try {
    const fan = db.createUser({ email: 'sched@example.com', displayName: 'Pat' });
    db.addFollow(fan.id, { sport: 'cfb', id: '259', name: 'Virginia Tech Hokies' });
    db.updateUser(fan.id, {
      recapEnabled: true, recapTime: '07:30', recapTz: 'America/Los_Angeles',
      recapEmail: true, recapEmailTo: 'sched@example.com', recapEmailConfirmed: true,
      recapEmailToken: db.newToken(), recapEmailBase: 'http://tower.local:3000',
    });
    // Turned on but never confirmed: no email.
    const pending = db.createUser({ email: 'pending@example.com' });
    db.addFollow(pending.id, { sport: 'cfb', id: '259' });
    db.updateUser(pending.id, { recapEnabled: true, recapTz: 'America/Los_Angeles', recapEmail: true, recapEmailTo: 'pending@example.com', recapEmailToken: db.newToken() });
    // Following only a team with nothing going on: a quiet day, no email.
    const quiet = db.createUser({ email: 'quiet@example.com' });
    db.addFollow(quiet.id, { sport: 'cfb', id: '999' });
    db.updateUser(quiet.id, { recapEnabled: true, recapTz: 'America/Los_Angeles', recapEmail: true, recapEmailTo: 'quiet@example.com', recapEmailConfirmed: true, recapEmailToken: db.newToken() });

    const { mailer, sent } = fakeMailer();
    const recapper = recap.createRecapper({ env: {}, logger: { warn() {} }, send: async () => 0, mailer });
    await recapper.runDue({ now: NOW });
    await recapper.runDue({ now: NOW + 60 * 1000 });
    assert.deepStrictEqual(sent.map((m) => m.to), ['sched@example.com'], 'once, to the confirmed address only');
    assert.strictEqual(sent[0].subject, 'Virginia Tech Hokies won!');
    assert.match(sent[0].text, /http:\/\/tower\.local:3000\/recap-email\/stop\?t=/);

    // A mail server failure doesn't stop the recap being saved.
    const broken = createMailer({ transport: { sendMail: async () => { throw new Error('535 auth failed'); } } });
    const warnings = [];
    const failing = recap.createRecapper({ env: {}, logger: { warn: (m) => warnings.push(m) }, send: async () => 0, mailer: broken });
    const out = await failing.deliver(db.getUser(fan.id), { now: NOW, force: true });
    assert.strictEqual(out.emailed, false);
    assert.match(out.emailError, /535/);
    assert.ok(out.recap);
    assert.ok(warnings.some((w) => /email to user/.test(w)));
  } finally {
    restore();
  }
});

test('without SMTP settings the account page says email is off and the API refuses it', async () => {
  const app = createApp({ env: ENV, logger: { warn() {} }, recap: { send: async () => 0 } });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (pathname, { method = 'GET', body } = {}) => {
    const res = await fetch(`${base}${pathname}`, {
      method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie();
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    return res;
  };
  try {
    await call('/api/account/signup', { method: 'POST', body: { email: 'nosmtp@example.com', password: 'password123' } });
    const me = await (await call('/api/account/me')).json();
    assert.strictEqual(me.options.recapEmail, false);
    const res = await call('/api/account/me', { method: 'PATCH', body: { recapEmail: true } });
    assert.strictEqual(res.status, 400);
    assert.match((await res.json()).error, /SMTP/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
