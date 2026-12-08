// Simple shared-password admin auth. The password lives in the
// ADMIN_PASSWORD env var (see .env.example); there's no user table because
// this app is meant for a single household/admin on a home server.
// Session state is a signed cookie (cookie-session), so no server-side
// session store is needed either.
//
// A signed cookie never expires by itself (its Max-Age only tells the
// browser when to drop it), so the admin flag carries its own timestamp
// and a fingerprint of the admin password. An admin session ends after
// ADMIN_SESSION_HOURS (12 by default) even if the cookie is copied, and
// changing ADMIN_PASSWORD signs every admin out.

const crypto = require('crypto');

const DEFAULT_ADMIN_HOURS = 12;

function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    // Still run a comparison of equal length to avoid leaking length via
    // timing, then return false.
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function checkPassword(candidate, expected = process.env.ADMIN_PASSWORD || 'changeme') {
  return timingSafeEqual(candidate || '', expected);
}

// Short fingerprint of the admin password, kept in the session so a new
// password ends old admin sessions. The cookie is signed but readable, so
// this is a keyed hash, never the password.
function passwordFingerprint(password) {
  return crypto.createHmac('sha256', 'cfb-admin-session').update(String(password || '')).digest('base64url').slice(0, 16);
}

function adminSessionMs(env = process.env) {
  const hours = Number(env.ADMIN_SESSION_HOURS);
  return (Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_ADMIN_HOURS) * 60 * 60 * 1000;
}

function startAdminSession(req, password, now = Date.now()) {
  req.session.isAdmin = true;
  req.session.adminAt = now;
  req.session.adminKey = passwordFingerprint(password);
}

function endAdminSession(req) {
  if (!req.session) return;
  delete req.session.isAdmin;
  delete req.session.adminAt;
  delete req.session.adminKey;
}

function isAdminSession(req, { now = Date.now(), env = process.env } = {}) {
  const s = req.session;
  if (!s || !s.isAdmin) return false;
  const password = req.app && req.app.locals ? req.app.locals.adminPassword : env.ADMIN_PASSWORD;
  const fresh = typeof s.adminAt === 'number' && now >= s.adminAt && now - s.adminAt < adminSessionMs(env);
  if (fresh && s.adminKey === passwordFingerprint(password)) return true;
  endAdminSession(req);
  return false;
}

function requireAdmin(req, res, next) {
  if (isAdminSession(req)) return next();
  return res.status(401).json({ error: 'Not authenticated' });
}

// Account sign-ins last SESSION_DAYS, checked on the server as well as by
// the cookie's Max-Age. Cookies from before this check have no timestamp;
// they get one now, so nobody is signed out by an update.
const SESSION_DAYS = 30;
const USER_SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;

function sessionUserId(req, now = Date.now()) {
  const s = req.session;
  if (!s || !s.userId) return null;
  if (typeof s.signedInAt !== 'number') s.signedInAt = now;
  if (now < s.signedInAt || now - s.signedInAt >= USER_SESSION_MS) {
    delete s.userId;
    delete s.signedInAt;
    return null;
  }
  return s.userId;
}

module.exports = { SESSION_DAYS, sessionUserId, checkPassword, requireAdmin, isAdminSession, startAdminSession, endAdminSession, passwordFingerprint };
