// User accounts: email + password, SSO (Tinyauth or any OpenID provider),
// followed teams and notable games stored on the account, game alerts, the
// calendar feed, and the keyed read-only APIs that Den Duty, Home Assistant
// and Glance/Dynacat dashboards read (see docs/dashboards.md).
//
//   /api/account/...      JSON API used by the site (session cookie)
//   /auth/sso/...         SSO redirect flow
//   /calendar/<key>.ics   a user's private calendar feed
//   /calendar.ics?teams=  calendar for any list of teams, no account needed

const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const sso = require('../sso');
const push = require('../push');
const { buildIcs, loadSchedules, myTeamsSummary } = require('../calendar');
const { rateLimit, isSafeId, safeHttpUrl } = require('../security');
const { getSport } = require('../sports');
const recapLib = require('../recap');
const recapEmail = require('../recap-email');
const { buildNotableFeed } = require('../notable');
const { SESSION_DAYS, sessionUserId } = require('../auth');

const MIN_PASSWORD = 8;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
// Compared against when an email has no account, so a wrong email takes as
// long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

function baseUrl(req, env) {
  const configured = (env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return configured || `${req.protocol}://${req.get('host')}`;
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name || (user.email ? user.email.split('@')[0] : 'Fan'),
    hasPassword: !!user.password_hash,
    sso: db.countUserLogins(user.id) > 0,
    alertStart: !!user.alert_start,
    alertEnd: !!user.alert_end,
    alertScore: !!user.alert_score,
    alertClose: !!user.alert_close,
    alertUpset: !!user.alert_upset,
    alertRankings: !!user.alert_rankings,
    alertLine: !!user.alert_line,
    alertRecruiting: !!user.alert_recruiting,
    alertUpset10: !!user.alert_upset10,
    recapEnabled: !!user.recap_enabled,
    recapTime: recapLib.cleanTime(user.recap_time) || '07:30',
    recapTimeZone: recapLib.isValidTimeZone(user.recap_tz) ? user.recap_tz : 'America/New_York',
    recapEmail: !!user.recap_email,
    recapEmailTo: recapEmail.recapAddress(user),
    recapEmailConfirmed: !!(user.recap_email_confirmed && user.recap_email_to),
  };
}

// Signed-in user from the session, or from the private feed key so other
// apps (Den Duty, Home Assistant, Glance/Dynacat dashboards) can read
// without a cookie. The key goes in "Authorization: Bearer <key>"; read-only
// routes that pass allowQuery also take ?key=<key> for widgets that can't
// send headers (the header is better: URLs end up in logs).
function userFromKeyOrSession(req, { allowQuery = false } = {}) {
  const header = String(req.get('authorization') || '');
  let token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token && allowQuery && typeof req.query.key === 'string') token = req.query.key.trim();
  return token ? db.getUserByFeedToken(token) : currentUser(req);
}

const KEY_HELP = 'Sign in or send Authorization: Bearer <feed key>';

// Season/week from a query or body; null when missing or out of range.
function seasonWeek(src) {
  const season = Number(src && src.season);
  const week = Number(src && src.week);
  if (!Number.isInteger(season) || season < 2000 || season > 2100) return null;
  if (!Number.isInteger(week) || week < 1 || week > 30) return null;
  return { season, week };
}

function signIn(req, user) {
  req.session.userId = user.id;
  req.session.signedInAt = Date.now();
  req.sessionOptions.maxAge = SESSION_DAYS * 24 * 60 * 60 * 1000;
}

function currentUser(req) {
  const id = sessionUserId(req);
  return id ? db.getUser(id) : null;
}

function requireUser(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in first' });
  req.user = user;
  return next();
}

function cleanText(value, max = 120) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

// A followed team from the browser: { sport, id, name, abbreviation, logo }.
function cleanFollow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sport = getSport(String(raw.sport || ''));
  const id = String(raw.id || '');
  if (!sport || sport.teams === false || !isSafeId(id)) return null;
  return {
    sport: sport.key,
    id,
    name: cleanText(raw.name),
    abbreviation: cleanText(raw.abbreviation, 12),
    logo: safeHttpUrl(raw.logo),
  };
}

// Safe same-site path to return to after SSO ("/team.html?id=1"), never
// another site ("//evil.example", "https://...").
function safeNext(value) {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value.slice(0, 500) : '/account.html';
}

function feedLinks(req, env, user) {
  const base = baseUrl(req, env);
  const ics = `${base}/calendar/${user.feed_token}.ics`;
  return {
    calendarUrl: ics,
    webcalUrl: ics.replace(/^https?:/, 'webcal:'),
    teamsApiUrl: `${base}/api/account/teams`,
    recapApiUrl: `${base}/api/account/recap`,
    notableApiUrl: `${base}/api/account/notable/feed`,
    dashboardApiUrl: `${base}/api/account/dashboard`,
    feedKey: user.feed_token,
  };
}

function createAccountRouter({ env = process.env, recapper = null } = {}) {
  const router = express.Router();
  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });
  const allowSignup = String(env.ALLOW_SIGNUP || 'true').toLowerCase() !== 'false';
  // Each "Send me one now" can cost a Claude call.
  const recapNowLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: Number(env.RECAP_NOW_PER_HOUR) || 6 });
  const mailer = recapper && recapper.mailer;
  const mailOn = () => Boolean(mailer && mailer.enabled);
  // Confirmation emails per account per hour, so the form can't be used to
  // flood someone's inbox.
  const confirmSends = new Map();
  const CONFIRMS_PER_HOUR = 3;

  // Points the recap email at `address` (unconfirmed, with a fresh token)
  // and sends the confirmation email. Returns the updated user.
  async function startRecapEmail(req, user, address) {
    const now = Date.now();
    const recent = (confirmSends.get(user.id) || []).filter((t) => now - t < 60 * 60 * 1000);
    if (recent.length >= CONFIRMS_PER_HOUR) {
      const err = new Error('That\'s a lot of confirmation emails. Check your inbox (and spam folder), or try again in an hour.');
      err.status = 429;
      throw err;
    }
    const updated = db.updateUser(user.id, {
      recapEmail: true,
      recapEmailTo: address,
      recapEmailConfirmed: false,
      recapEmailToken: db.newToken(),
      recapEmailBase: baseUrl(req, env),
    });
    try {
      await mailer.send({ to: address, ...recapEmail.confirmMessage({ user: updated, env }) });
    } catch (err) {
      console.warn(`[mail] confirmation email for user ${user.id} failed: ${err.message}`);
      const e = new Error("Couldn't send the confirmation email. The site's mail settings may be wrong; ask whoever runs it.");
      e.status = 502;
      throw e;
    }
    recent.push(now);
    confirmSends.set(user.id, recent);
    return updated;
  }

  router.get('/me', (req, res) => {
    const user = currentUser(req);
    const providers = sso.loginProviders().map((p) => ({ id: p.id, label: p.label }));
    // sso is the first button, for anything still reading the old shape.
    const options = { signup: allowSignup, ssoProviders: providers, sso: providers[0] ? { label: providers[0].label } : null };
    if (!user) return res.json({ user: null, options });
    return res.json({
      user: publicUser(user),
      follows: db.listFollows(user.id),
      pushDevices: db.countPushSubscriptions(user.id),
      logins: db.listUserLogins(user.id),
      feed: feedLinks(req, env, user),
      options: { ...options, recapEmail: mailOn() },
    });
  });

  router.post('/signup', authLimiter, async (req, res) => {
    if (!allowSignup) return res.status(403).json({ error: 'New accounts are turned off on this site.' });
    const { email, password, displayName } = req.body || {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!EMAIL_RE.test(cleanEmail)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 200) {
      return res.status(400).json({ error: `Use a password of at least ${MIN_PASSWORD} characters.` });
    }
    if (db.getUserByEmail(cleanEmail)) return res.status(409).json({ error: 'That email already has an account. Sign in instead.' });
    const user = db.createUser({
      email: cleanEmail,
      passwordHash: await bcrypt.hash(password, 10),
      displayName: cleanText(displayName, 60),
    });
    signIn(req, user);
    return res.status(201).json({ user: publicUser(user) });
  });

  router.post('/login', authLimiter, async (req, res) => {
    const { email, password } = req.body || {};
    const user = typeof email === 'string' ? db.getUserByEmail(email.trim().toLowerCase()) : null;
    const ok = await bcrypt.compare(String(password || ''), (user && user.password_hash) || DUMMY_HASH);
    if (!user || !user.password_hash || !ok) return res.status(401).json({ error: 'Wrong email or password.' });
    signIn(req, user);
    return res.json({ user: publicUser(user) });
  });

  router.post('/logout', (req, res) => {
    if (req.session) {
      delete req.session.userId;
      delete req.session.signedInAt;
    }
    res.json({ ok: true });
  });

  // The read-only routes from here to requireUser also take the private
  // feed key, so other apps (Den Duty, Home Assistant, dashboards) can read.
  router.get('/teams', async (req, res) => {
    const user = userFromKeyOrSession(req, { allowQuery: true });
    if (!user) return res.status(401).json({ error: KEY_HELP });
    try {
      const teams = await myTeamsSummary(db.listFollows(user.id), { baseUrl: baseUrl(req, env) });
      res.set('Cache-Control', 'private, max-age=30');
      return res.json({ user: { displayName: publicUser(user).displayName }, teams, recap: db.getRecap(user.id) });
    } catch (err) {
      return res.status(502).json({ error: 'Could not load teams', detail: err.message });
    }
  });

  // Scrappy's latest daily recap and the recap settings. Home Assistant's
  // recap sensor and Den Duty read this with the feed key.
  router.get('/recap', (req, res) => {
    const user = userFromKeyOrSession(req, { allowQuery: true });
    if (!user) return res.status(401).json({ error: KEY_HELP });
    res.set('Cache-Control', 'private, no-cache');
    return res.json({ user: { displayName: publicUser(user).displayName }, ...recapLib.recapState(user) });
  });

  // This account's notable games for one week (the rows only). The home
  // page matches them against the scoreboard it already has.
  router.get('/notable', (req, res) => {
    const user = userFromKeyOrSession(req, { allowQuery: true });
    if (!user) return res.status(401).json({ error: KEY_HELP });
    const sw = seasonWeek(req.query);
    if (!sw) return res.status(400).json({ error: 'season and week are required' });
    res.set('Cache-Control', 'private, no-cache');
    return res.json(db.listUserNotableGames(user.id, sw.season, sw.week));
  });

  // This account's notable games with live scores, grouped by week. Same
  // shape as the public /api/notable/feed; built for dashboard widgets.
  // ?weeks=3 (max 8), ?season=&startWeek= default to the current week.
  router.get('/notable/feed', async (req, res) => {
    const user = userFromKeyOrSession(req, { allowQuery: true });
    if (!user) return res.status(401).json({ error: KEY_HELP });
    try {
      const feed = await buildNotableFeed((season, week) => db.listUserNotableGames(user.id, season, week), req.query);
      res.set('Cache-Control', 'private, max-age=30');
      return res.json({ user: { displayName: publicUser(user).displayName }, ...feed });
    } catch (err) {
      return res.status(502).json({ error: 'Could not load notable games feed', detail: err.message });
    }
  });

  // Everything a personal dashboard shows, in one call: followed teams
  // (live, next and last game), notable games with live scores, and
  // Scrappy's latest recap. ?weeks= is passed to the notable feed.
  router.get('/dashboard', async (req, res) => {
    const user = userFromKeyOrSession(req, { allowQuery: true });
    if (!user) return res.status(401).json({ error: KEY_HELP });
    const [teams, notable] = await Promise.all([
      myTeamsSummary(db.listFollows(user.id), { baseUrl: baseUrl(req, env) }).catch(() => null),
      buildNotableFeed((season, week) => db.listUserNotableGames(user.id, season, week), req.query).catch(() => null),
    ]);
    const liveTeams = (teams || []).filter((t) => t.liveGame).length;
    res.set('Cache-Control', 'private, max-age=30');
    return res.json({
      user: { displayName: publicUser(user).displayName },
      generatedAt: new Date().toISOString(),
      counts: {
        teams: teams ? teams.length : 0,
        teamsLive: liveTeams,
        notable: notable ? notable.counts.games : 0,
        notableLive: notable ? notable.counts.live : 0,
      },
      teams: teams || [],
      notable,
      recap: db.getRecap(user.id),
      errors: [!teams && 'teams', !notable && 'notable'].filter(Boolean),
    });
  });

  router.use(requireUser);

  router.post('/notable', (req, res) => {
    const body = req.body || {};
    const sw = seasonWeek(body);
    if (!sw || !body.eventId) return res.status(400).json({ error: 'season, week, and eventId are required' });
    if (!isSafeId(String(body.eventId))) return res.status(400).json({ error: 'Invalid eventId' });
    if (body.source && !['espn', 'ncaa-api'].includes(body.source)) return res.status(400).json({ error: 'Invalid source' });
    const rows = db.addUserNotableGame(req.user.id, {
      ...sw,
      eventId: String(body.eventId),
      source: body.source,
      label: cleanText(body.label, 120),
      gameName: cleanText(body.gameName, 120),
    });
    if (!rows) return res.status(409).json({ error: `You can pick up to ${db.MAX_NOTABLE_PER_WEEK} notable games a week.` });
    return res.json(rows);
  });

  router.delete('/notable/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id' });
    db.removeUserNotableGame(req.user.id, id);
    return res.json({ ok: true });
  });

  router.post('/notable/reorder', (req, res) => {
    const body = req.body || {};
    const sw = seasonWeek(body);
    if (!sw || !Array.isArray(body.orderedIds)) return res.status(400).json({ error: 'season, week, and orderedIds[] are required' });
    return res.json(db.reorderUserNotableGames(req.user.id, sw.season, sw.week, body.orderedIds.slice(0, 100).map(Number)));
  });

  // Copies the admin's site-wide picks into this account: one week when
  // season and week are given, otherwise every week. Existing picks stay.
  router.post('/notable/import', (req, res) => {
    const body = req.body || {};
    const sw = body.season || body.week ? seasonWeek(body) : {};
    if (!sw) return res.status(400).json({ error: 'Invalid season or week' });
    return res.json({ added: db.copySiteNotableToUser(req.user.id, sw) });
  });


  router.patch('/me', async (req, res) => {
    const { displayName, alertStart, alertEnd, alertScore, alertClose, alertUpset, alertRankings, alertLine, alertRecruiting, alertUpset10, recapEnabled, recapTime, recapTimeZone, recapEmail: wantEmail, recapEmailTo } = req.body || {};
    if (recapTime !== undefined && !recapLib.cleanTime(recapTime)) return res.status(400).json({ error: 'Pick a recap time like 07:30.' });
    if (recapTimeZone !== undefined && !recapLib.isValidTimeZone(recapTimeZone)) return res.status(400).json({ error: 'Unknown time zone.' });
    if (recapEmailTo !== undefined && !recapEmail.cleanEmail(recapEmailTo)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (wantEmail !== undefined && typeof wantEmail !== 'boolean') return res.status(400).json({ error: 'recapEmail is true or false.' });

    // The recap by email: a new address, or turning it on for one that isn't
    // confirmed yet, sends a confirmation email first.
    let confirmSent = false;
    const current = req.user;
    const emailOn = wantEmail !== undefined ? wantEmail : !!current.recap_email;
    if (emailOn && (wantEmail === true || recapEmailTo !== undefined)) {
      if (!mailOn()) return res.status(400).json({ error: "Email isn't set up on this site yet. Whoever runs it needs to add the SMTP settings." });
      const address = recapEmailTo !== undefined ? recapEmail.cleanEmail(recapEmailTo) : recapEmail.recapAddress(current);
      if (!address) return res.status(400).json({ error: 'Enter the email address to send it to.' });
      const sameConfirmed = current.recap_email_confirmed && current.recap_email_to
        && current.recap_email_to.toLowerCase() === address.toLowerCase();
      if (sameConfirmed) {
        db.updateUser(current.id, { recapEmail: true });
      } else {
        try {
          await startRecapEmail(req, current, address);
          confirmSent = true;
        } catch (err) {
          return res.status(err.status || 500).json({ error: err.message });
        }
      }
    } else if (wantEmail === false) {
      db.updateUser(current.id, { recapEmail: false });
    }

    const user = db.updateUser(req.user.id, {
      displayName: displayName !== undefined ? cleanText(displayName, 60) : undefined,
      alertStart: typeof alertStart === 'boolean' ? alertStart : undefined,
      alertEnd: typeof alertEnd === 'boolean' ? alertEnd : undefined,
      alertScore: typeof alertScore === 'boolean' ? alertScore : undefined,
      alertClose: typeof alertClose === 'boolean' ? alertClose : undefined,
      alertUpset: typeof alertUpset === 'boolean' ? alertUpset : undefined,
      alertRankings: typeof alertRankings === 'boolean' ? alertRankings : undefined,
      alertLine: typeof alertLine === 'boolean' ? alertLine : undefined,
      alertRecruiting: typeof alertRecruiting === 'boolean' ? alertRecruiting : undefined,
      alertUpset10: typeof alertUpset10 === 'boolean' ? alertUpset10 : undefined,
      recapEnabled: typeof recapEnabled === 'boolean' ? recapEnabled : undefined,
      recapTime: recapTime !== undefined ? recapLib.cleanTime(recapTime) : undefined,
      recapTz: recapTimeZone !== undefined ? recapTimeZone : undefined,
    });
    res.json({ user: publicUser(user), confirmSent });
  });

  // Sends the confirmation email again for the recap's email address.
  router.post('/recap/email/resend', async (req, res) => {
    const user = req.user;
    if (!mailOn()) return res.status(400).json({ error: "Email isn't set up on this site." });
    if (!user.recap_email || !user.recap_email_to) return res.status(400).json({ error: 'Turn on the recap by email first.' });
    if (user.recap_email_confirmed) return res.json({ user: publicUser(user), confirmSent: false });
    try {
      const updated = await startRecapEmail(req, user, user.recap_email_to);
      return res.json({ user: publicUser(updated), confirmSent: true });
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  router.get('/follows', (req, res) => {
    res.json({ follows: db.listFollows(req.user.id) });
  });

  router.post('/follows', (req, res) => {
    const team = cleanFollow(req.body);
    if (!team) return res.status(400).json({ error: 'Invalid team' });
    if (!db.addFollow(req.user.id, team)) return res.status(409).json({ error: `You can follow up to ${db.MAX_FOLLOWS} teams.` });
    return res.json({ follows: db.listFollows(req.user.id) });
  });

  router.delete('/follows/:sport/:id', (req, res) => {
    if (!isSafeId(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
    db.removeFollow(req.user.id, String(req.params.sport), req.params.id);
    res.json({ follows: db.listFollows(req.user.id) });
  });

  // Teams followed in this browser before signing in.
  router.post('/follows/merge', (req, res) => {
    const list = Array.isArray(req.body && req.body.follows) ? req.body.follows.slice(0, db.MAX_FOLLOWS) : [];
    const teams = list.map(cleanFollow).filter(Boolean);
    res.json({ follows: db.mergeFollows(req.user.id, teams) });
  });

  router.get('/push/key', (req, res) => {
    res.json({ publicKey: push.vapidKeys(env).publicKey });
  });

  router.post('/push/subscribe', (req, res) => {
    const sub = req.body && req.body.subscription;
    const endpoint = sub && safeHttpUrl(sub.endpoint);
    const keys = sub && sub.keys;
    if (!endpoint || !push.isAllowedPushEndpoint(sub.endpoint, env) || !keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string'
      || keys.p256dh.length > 200 || keys.auth.length > 100 || sub.endpoint.length > 1000) {
      return res.status(400).json({ error: 'Invalid push subscription' });
    }
    db.savePushSubscription(req.user.id, { endpoint: sub.endpoint, keys });
    res.json({ ok: true, pushDevices: db.countPushSubscriptions(req.user.id) });
  });

  router.post('/push/unsubscribe', (req, res) => {
    const endpoint = req.body && req.body.endpoint;
    if (typeof endpoint === 'string') db.removePushSubscription(endpoint, req.user.id);
    res.json({ ok: true, pushDevices: db.countPushSubscriptions(req.user.id) });
  });

  router.post('/push/test', async (req, res) => {
    const subs = db.pushSubscriptionsForUser(req.user.id);
    if (!subs.length) return res.status(400).json({ error: 'Turn on alerts on this device first.' });
    const delivered = await push.sendToSubscriptions(subs, {
      title: 'Alerts are on',
      body: "You'll hear from us when your teams' games start and end.",
      url: '/account.html',
      tag: 'test',
    });
    res.json({ delivered });
  });

  // Writes today's recap right now and pushes it to this account's devices.
  router.post('/recap/now', recapNowLimiter, async (req, res) => {
    if (!recapper) return res.status(503).json({ error: 'Recaps are off on this site.' });
    if (!db.listFollows(req.user.id).length) return res.status(400).json({ error: 'Follow a team first.' });
    try {
      const out = await recapper.deliver(req.user, { force: true });
      return res.set('Cache-Control', 'no-store').json({ recap: out.recap, delivered: out.delivered, emailed: !!out.emailed, emailError: out.emailError ? "The email didn't go out. The site's mail settings may be wrong." : undefined });
    } catch (err) {
      return res.status(502).json({ error: "Scrappy couldn't put the recap together. Try again in a minute.", detail: err.message });
    }
  });

  // Removes a Tinyauth/Google/... login from this account. The last way to
  // sign in can't be removed: set a password first.
  router.post('/logins/unlink', (req, res) => {
    const subject = req.body && req.body.subject;
    if (typeof subject !== 'string' || !db.listUserLogins(req.user.id).some((l) => l.subject === subject)) {
      return res.status(404).json({ error: 'That login isn\'t linked to your account.' });
    }
    if (!req.user.password_hash && db.countUserLogins(req.user.id) <= 1) {
      return res.status(400).json({ error: 'This is the only way you can sign in. Link another login first, or ask the site owner to set you up with a password.' });
    }
    db.unlinkOidc(req.user.id, subject);
    return res.json({ logins: db.listUserLogins(req.user.id) });
  });

  // New private key: old calendar links and Den Duty keys stop working.
  router.post('/feed/reset', (req, res) => {
    const user = db.resetFeedToken(req.user.id);
    res.json({ feed: feedLinks(req, env, user) });
  });

  return router;
}

// SSO and calendar routes, mounted at the site root.
function createAccountPublicRouter({ env = process.env, fetchImpl } = {}) {
  const router = express.Router();
  const ssoLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });
  const recapEmailLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });
  const formBody = express.urlencoded({ extended: false, limit: '2kb' });

  // Confirm and unsubscribe links from the recap emails. Opening a link
  // shows a page with a button; only the button (a POST) changes anything,
  // so mail scanners that open every link don't. Mail apps' own
  // "Unsubscribe" button posts straight to the stop link (RFC 8058).
  function sendPage(res, status, opts) {
    res.status(status).set('Cache-Control', 'no-store').type('html').send(recapEmail.page(opts));
  }
  const tokenOf = (req) => String((req.body && req.body.t) || req.query.t || '');
  const badLink = (res) => sendPage(res, 404, {
    title: 'That link has expired',
    message: 'This link is from an older email, or the address was changed since. Your recap settings are on your account page.',
  });

  router.get('/recap-email/confirm', recapEmailLimiter, (req, res) => {
    const user = db.getUserByRecapEmailToken(tokenOf(req));
    if (!user) return badLink(res);
    if (user.recap_email_confirmed) {
      return sendPage(res, 200, { title: "You're all set", message: `Scrappy's morning recap goes to ${user.recap_email_to}.` });
    }
    return sendPage(res, 200, {
      title: 'Confirm your email',
      message: `Send Scrappy's morning recap to ${user.recap_email_to}?`,
      form: { action: '/recap-email/confirm', token: user.recap_email_token, label: 'Yes, email me the recap' },
    });
  });

  router.post('/recap-email/confirm', recapEmailLimiter, formBody, (req, res) => {
    const user = db.getUserByRecapEmailToken(tokenOf(req));
    if (!user) return badLink(res);
    db.updateUser(user.id, { recapEmail: true, recapEmailConfirmed: true, recapEnabled: true });
    const time = recapLib.cleanTime(user.recap_time) || '07:30';
    return sendPage(res, 200, {
      title: "You're all set",
      message: `Scrappy's morning recap will show up at ${user.recap_email_to} around ${time} on days your teams have news.`,
    });
  });

  router.get('/recap-email/stop', recapEmailLimiter, (req, res) => {
    const user = db.getUserByRecapEmailToken(tokenOf(req));
    if (!user) return badLink(res);
    if (!user.recap_email) return sendPage(res, 200, { title: 'Unsubscribed', message: `No more recap emails to ${user.recap_email_to}.` });
    return sendPage(res, 200, {
      title: 'Stop the recap emails?',
      message: `Scrappy's morning recap won't be emailed to ${user.recap_email_to} anymore. Alerts on your devices stay as they are.`,
      form: { action: '/recap-email/stop', token: user.recap_email_token, label: 'Unsubscribe' },
    });
  });

  router.post('/recap-email/stop', recapEmailLimiter, formBody, (req, res) => {
    const user = db.getUserByRecapEmailToken(tokenOf(req));
    if (!user) return badLink(res);
    db.updateUser(user.id, { recapEmail: false });
    return sendPage(res, 200, { title: 'Unsubscribed', message: `No more recap emails to ${user.recap_email_to}. You can turn them back on from your account page.` });
  });

  async function redirectToProvider(req, res, cfg, extra = {}) {
    try {
      const { url, pending } = await sso.startLogin(cfg, `${baseUrl(req, env)}/auth/sso/callback`, fetchImpl);
      req.session.sso = { ...pending, providerId: cfg.id, next: safeNext(req.query.next), ...extra };
      return res.redirect(url);
    } catch (err) {
      console.warn('[sso]', err.message);
      return res.redirect('/account.html?error=sso');
    }
  }

  // ?provider=<id> picks the provider; without it, the first one on the
  // sign-in page (so old "/auth/sso/login" links keep working). A provider
  // hidden from the sign-in page still works from a direct link.
  // ?link=1 adds the login to the signed-in account instead of signing in.
  router.get('/auth/sso/login', ssoLimiter, async (req, res) => {
    const cfg = req.query.provider ? sso.getProvider(req.query.provider) : sso.loginProviders()[0];
    if (!cfg || !cfg.enabled) return res.status(404).send('Single sign-on is not set up on this site.');
    if (req.query.link) {
      const user = currentUser(req);
      if (!user) return res.redirect('/account.html');
      return redirectToProvider(req, res, cfg, { linkUserId: user.id, next: '/account.html' });
    }
    return redirectToProvider(req, res, cfg);
  });

  // A one-time link from Admin > Users: whoever opens it and signs in with
  // the provider gets that login added to the account the admin picked.
  router.get('/auth/sso/link/:token', ssoLimiter, async (req, res) => {
    const invite = db.getLinkInvite(req.params.token);
    if (!invite) return res.redirect('/account.html?error=sso-invite');
    const cfg = sso.getProvider(invite.providerId);
    if (!cfg || !cfg.enabled) return res.redirect('/account.html?error=sso-invite');
    return redirectToProvider(req, res, cfg, { linkUserId: invite.userId, inviteToken: req.params.token, next: '/account.html' });
  });

  router.get('/auth/sso/callback', ssoLimiter, async (req, res) => {
    const pending = req.session && req.session.sso;
    if (req.session) delete req.session.sso;
    const cfg = pending && sso.getProvider(pending.providerId);
    if (!cfg || !cfg.enabled || !req.query.code || req.query.state !== pending.state) {
      return res.redirect('/account.html?error=sso');
    }
    try {
      const claims = await sso.finishLogin(cfg, pending, String(req.query.code), fetchImpl);
      const subject = `${cfg.issuer}|${claims.sub}`;
      const email = typeof claims.email === 'string' && EMAIL_RE.test(claims.email.trim()) ? claims.email.trim().toLowerCase() : null;
      const name = cleanText(claims.name, 60) || cleanText(claims.preferred_username, 60);
      const info = { issuer: cfg.issuer, email, name };

      // Linking a login to an account (from the account page, or an
      // Admin link), whatever the emails say.
      if (pending.linkUserId) {
        if (pending.inviteToken) {
          const invite = db.getLinkInvite(pending.inviteToken);
          if (!invite || invite.userId !== pending.linkUserId) return res.redirect('/account.html?error=sso-invite');
        } else {
          const me = currentUser(req);
          if (!me || me.id !== pending.linkUserId) return res.redirect('/account.html?error=sso');
        }
        const target = db.getUser(pending.linkUserId);
        if (!target) return res.redirect('/account.html?error=sso');
        // Signing in with it proves the login is theirs, so a login that
        // sat on another account here (often one made by an earlier SSO
        // sign-in) moves to this one.
        const previous = db.getUserByOidcSub(subject);
        let moved = false;
        if (previous && previous.id !== target.id) {
          db.unlinkOidc(previous.id, subject);
          moved = true;
        }
        db.linkOidc(target.id, subject, info);
        if (pending.inviteToken) db.useLinkInvite(pending.inviteToken);
        signIn(req, target);
        return res.redirect(`/account.html?linked=${moved ? 'moved' : '1'}`);
      }

      let user = db.getUserByOidcSub(subject);
      if (user) db.touchOidc(subject, info);
      if (!user && email && claims.email_verified !== false) {
        // Same email as an existing account: sign-in links the two, so a
        // person has one account whichever way they sign in. Not when that
        // account already has a different login from this same provider:
        // that's someone else claiming the email.
        const existing = db.getUserByEmail(email);
        if (existing && !db.hasOidcFromIssuer(existing.id, cfg.issuer)) {
          db.linkOidc(existing.id, subject, info);
          user = existing;
        }
      }
      if (!user) {
        // Providers that let anyone in (Google) leave auto-create off, so
        // only people who already have an account here can use them.
        if (!cfg.autoCreate) return res.redirect('/account.html?error=sso-noaccount');
        user = db.createUser({ email: email && !db.getUserByEmail(email) ? email : null, displayName: name, oidcSub: subject, oidcInfo: info });
      }
      signIn(req, user);
      return res.redirect(pending.next || '/account.html');
    } catch (err) {
      console.warn('[sso]', err.message);
      return res.redirect('/account.html?error=sso');
    }
  });

  router.get('/calendar/:token.ics', async (req, res) => {
    const user = db.getUserByFeedToken(req.params.token);
    if (!user) return res.status(404).send('Calendar not found');
    const schedules = await loadSchedules(db.listFollows(user.id));
    const name = `${publicUser(user).displayName}'s teams`;
    res.set('Content-Type', 'text/calendar; charset=utf-8');
    res.set('Cache-Control', 'private, max-age=900');
    return res.send(buildIcs(schedules, { name, baseUrl: baseUrl(req, env) }));
  });

  // ?teams=cfb:259,nba:2 — lets visitors without an account add their
  // followed teams to a calendar too.
  router.get('/calendar.ics', async (req, res) => {
    const follows = String(req.query.teams || '').split(',').slice(0, db.MAX_FOLLOWS).map((pair) => {
      const [sport, id] = pair.split(':');
      return cleanFollow({ sport, id });
    }).filter(Boolean);
    if (!follows.length) return res.status(400).send('Add ?teams=sport:teamId,...');
    const schedules = await loadSchedules(follows);
    res.set('Content-Type', 'text/calendar; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=900');
    return res.send(buildIcs(schedules, { name: 'My teams', baseUrl: baseUrl(req, env) }));
  });

  return router;
}

module.exports = { createAccountRouter, createAccountPublicRouter, safeNext, cleanFollow };
