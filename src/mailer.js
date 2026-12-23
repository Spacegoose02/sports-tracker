// Outgoing email over SMTP, for the emailed morning recap. Off unless the
// site owner sets SMTP_HOST (or SMTP_URL). Works with any mail provider that
// speaks SMTP: Gmail or Fastmail with an app password, Brevo, Mailgun,
// Amazon SES, Resend, or a relay on your own network.
//
//   SMTP_URL                 smtps://user:pass@smtp.example.com:465 (instead of the rest)
//   SMTP_HOST / SMTP_PORT    server and port (587 by default)
//   SMTP_SECURE              true for TLS from the start (port 465); default true on 465
//   SMTP_USER / SMTP_PASS    login, if the server needs one
//   SMTP_FROM                "Stat Scraps <scrappy@example.com>"; defaults to SMTP_USER

const nodemailer = require('nodemailer');

function smtpOptions(env) {
  if (env.SMTP_URL) return env.SMTP_URL;
  if (!env.SMTP_HOST) return null;
  const port = Number(env.SMTP_PORT) || 587;
  const secure = env.SMTP_SECURE !== undefined && env.SMTP_SECURE !== ''
    ? String(env.SMTP_SECURE).toLowerCase() === 'true'
    : port === 465;
  return {
    host: env.SMTP_HOST,
    port,
    secure,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS || '' } : undefined,
    connectionTimeout: 20 * 1000,
    greetingTimeout: 20 * 1000,
    socketTimeout: 60 * 1000,
  };
}

function fromAddress(env) {
  const from = (env.SMTP_FROM || '').trim();
  if (from) return from;
  if (env.SMTP_USER && env.SMTP_USER.includes('@')) return `Stat Scraps <${env.SMTP_USER}>`;
  if (env.SMTP_URL) {
    try {
      const user = decodeURIComponent(new URL(env.SMTP_URL).username);
      if (user.includes('@')) return `Stat Scraps <${user}>`;
    } catch (err) { /* fall through */ }
  }
  return null;
}

// `transport` lets tests pass a fake ({ sendMail }) instead of a real server.
function createMailer({ env = process.env, transport = null, logger = console } = {}) {
  const options = transport ? null : smtpOptions(env);
  const from = fromAddress(env) || (transport ? 'Stat Scraps <scrappy@localhost>' : null);
  const enabled = Boolean(transport || (options && from));
  if (options && !from) logger.warn('[mail] SMTP is set up but there is no sender address. Set SMTP_FROM, e.g. "Stat Scraps <scrappy@example.com>".');
  let transporter = transport;

  async function send({ to, subject, text, html, headers }) {
    if (!enabled) throw new Error('Email is not set up on this site');
    if (!transporter) transporter = nodemailer.createTransport(options);
    const info = await transporter.sendMail({ from, to, subject, text, html, headers });
    return info;
  }

  return { enabled, from, send };
}

module.exports = { createMailer, smtpOptions, fromAddress };
