// Web push (the browser's own notifications, no app or third-party service
// needed). Browsers require VAPID keys: set VAPID_PUBLIC_KEY and
// VAPID_PRIVATE_KEY, or leave them out and a pair is generated once and
// saved next to the database, so subscriptions keep working across
// restarts.

const fs = require('fs');
const path = require('path');
const webpush = require('web-push');
const db = require('./db');

let keys = null;

function vapidKeys(env = process.env) {
  if (keys) return keys;
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  } else {
    const dataDir = env.DATA_DIR || path.join(__dirname, '..', 'data');
    const file = path.join(dataDir, 'vapid.json');
    try {
      keys = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      keys = webpush.generateVAPIDKeys();
      fs.writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
    }
  }
  webpush.setVapidDetails(env.VAPID_SUBJECT || 'mailto:admin@localhost', keys.publicKey, keys.privateKey);
  return keys;
}

// Push subscriptions come from the browser, and the server later POSTs to
// their endpoint. Only the browsers' own push services are accepted, so an
// account can't point the server at a machine on the home network. Extra
// host suffixes can be added with PUSH_ENDPOINT_HOSTS (comma separated).
const PUSH_HOSTS = [
  'fcm.googleapis.com', // Chrome, Edge on Android, Brave, Opera, Samsung
  'push.services.mozilla.com', // Firefox
  'notify.windows.com', // Edge on Windows
  'push.apple.com', // Safari, iOS home-screen apps
];

function allowedPushHosts(env = process.env) {
  const extra = String(env.PUSH_ENDPOINT_HOSTS || '').split(',').map((h) => h.trim().toLowerCase().replace(/^\.+/, '')).filter(Boolean);
  return [...PUSH_HOSTS, ...extra];
}

function isAllowedPushEndpoint(endpoint, env = process.env) {
  let url;
  try {
    url = new URL(String(endpoint || ''));
  } catch (err) {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  const host = url.hostname.toLowerCase();
  return allowedPushHosts(env).some((h) => host === h || host.endsWith(`.${h}`));
}

// Sends one notification to each subscription. Subscriptions the browser
// has dropped (404/410) are deleted. Returns how many were delivered.
async function sendToSubscriptions(subscriptions, payload, { send = webpush.sendNotification } = {}) {
  vapidKeys();
  const body = JSON.stringify(payload);
  let delivered = 0;
  await Promise.all(subscriptions.map(async (sub) => {
    // Subscriptions saved before the check above are skipped, not sent to.
    if (!isAllowedPushEndpoint(sub.endpoint)) return;
    try {
      await send({ endpoint: sub.endpoint, keys: sub.keys }, body, { TTL: 60 * 60 });
      delivered += 1;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) db.removePushSubscription(sub.endpoint);
      else console.warn('[push] send failed:', err.statusCode || err.message);
    }
  }));
  return delivered;
}

module.exports = { vapidKeys, sendToSubscriptions, isAllowedPushEndpoint, PUSH_HOSTS };
