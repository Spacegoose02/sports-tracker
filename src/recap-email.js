// The morning recap by email, for people who don't use push alerts.
//
// Opt-in on the account page ("Also email it to me"). The address has to be
// confirmed from a link before any recap goes to it, so nobody can sign a
// stranger up. Every email has a one-click unsubscribe link and the
// List-Unsubscribe headers mail apps use for their own "Unsubscribe" button.
//
// The email holds Scrappy's recap text plus a small scoreboard of the
// followed teams with news: last result, live score, next game with TV.

const db = require('./db');

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

const COLORS = {
  maroon: '#7b2341',
  orange: '#e0662c',
  ink: '#1d1f24',
  muted: '#5f6470',
  line: '#e6e1e3',
  page: '#f5f2f3',
  win: '#1d7a3e',
  loss: '#a3302f',
};

function cleanEmail(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v.length <= 254 && EMAIL_RE.test(v) ? v : null;
}

// The address to suggest: the account's email, or the one a single sign-on
// provider sent.
function defaultAddress(user) {
  if (user.email && cleanEmail(user.email)) return user.email;
  const login = db.listUserLogins(user.id).reverse().find((l) => cleanEmail(l.email || ''));
  return login ? login.email : null;
}

function recapAddress(user) {
  return user.recap_email_to || defaultAddress(user);
}

// Whether today's recap should be emailed to this user.
function shouldEmail(user) {
  return Boolean(user.recap_email && user.recap_email_confirmed && user.recap_email_to && user.recap_email_token);
}

// The site's address for links in an email: PUBLIC_URL, or the address the
// person used when they turned emails on.
function siteBase(user, env = process.env) {
  const configured = (env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return configured || (user && user.recap_email_base) || null;
}

function links(user, env) {
  const base = siteBase(user, env);
  if (!base) return { site: null, account: null, stop: null, confirm: null };
  const t = encodeURIComponent(user.recap_email_token || '');
  return {
    site: `${base}/`,
    account: `${base}/account.html#recap`,
    stop: `${base}/recap-email/stop?t=${t}`,
    confirm: `${base}/recap-email/confirm?t=${t}`,
  };
}

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ---- the recap --------------------------------------------------------------

function rank(r) {
  return r ? `#${r} ` : '';
}

function score(a, b) {
  return a !== null && a !== undefined && b !== null && b !== undefined ? `${a}-${b}` : '';
}

// One line per thing going on for a team: { label, text, tone }.
function teamLines(team) {
  const lines = [];
  const r = team.result;
  if (r) {
    const word = r.outcome === 'W' ? 'Won' : r.outcome === 'L' ? 'Lost' : r.outcome === 'T' ? 'Tied' : 'Final';
    const s = score(r.teamScore, r.opponentScore);
    lines.push({
      label: 'Result',
      text: `${word}${s ? ` ${s}` : ''} ${r.home ? 'vs' : 'at'} ${r.opponent}`,
      tone: r.outcome === 'W' ? 'win' : r.outcome === 'L' ? 'loss' : null,
    });
  }
  const l = team.live;
  if (l) {
    const s = score(l.teamScore, l.opponentScore);
    lines.push({ label: 'Live', text: `${s ? `${s} ` : ''}${l.home ? 'vs' : 'at'} ${l.opponent} (${l.status})${l.tv ? ` on ${l.tv}` : ''}`, tone: 'live' });
  }
  const n = team.next;
  if (n) {
    lines.push({ label: 'Next', text: `${n.home ? 'vs' : 'at'} ${rank(n.opponentRank)}${n.opponent}, ${n.when}${n.tv ? ` on ${n.tv}` : ''}` });
  }
  return lines;
}

function teamTitle(team) {
  return `${rank(team.rank)}${team.name}${team.record ? ` (${team.record})` : ''}`;
}

function paragraphs(text) {
  return String(text || '').split(/\n+/).map((p) => p.trim()).filter(Boolean);
}

function button(href, label) {
  return `<a href="${esc(href)}" style="display:inline-block;background:${COLORS.orange};color:#ffffff;text-decoration:none;font-weight:bold;padding:10px 18px;border-radius:6px">${esc(label)}</a>`;
}

function layout({ preheader, bodyHtml, footerHtml }) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="color-scheme" content="light"><title>Stat Scraps</title></head>
<body style="margin:0;padding:0;background:${COLORS.page};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${COLORS.ink}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader || '')}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLORS.page}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid ${COLORS.line}">
<tr><td style="background:${COLORS.maroon};padding:16px 24px;color:#ffffff;font-size:18px;font-weight:bold;letter-spacing:0.5px">STAT <span style="color:#f6b089">SCRAPS</span></td></tr>
<tr><td style="padding:24px">${bodyHtml}</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px"><tr><td style="padding:16px 24px;font-size:12px;line-height:1.5;color:${COLORS.muted};text-align:center">${footerHtml}</td></tr></table>
</td></tr></table>
</body></html>`;
}

// Builds the recap email. `recap` is the saved recap (db.getRecap).
function recapMessage(recap, { user, env = process.env } = {}) {
  const l = links(user, env);
  const teams = (recap.teams || []).filter((t) => t.result || t.live || t.next);

  const textParts = [recap.headline, '', recap.text];
  if (teams.length) {
    textParts.push('', 'YOUR TEAMS');
    teams.forEach((t) => {
      textParts.push(teamTitle(t));
      teamLines(t).forEach((line) => textParts.push(`  ${line.label}: ${line.text}`));
    });
  }
  textParts.push('', '--');
  if (l.site) textParts.push(`Scores and stats: ${l.site}`);
  textParts.push(l.stop ? `Stop these emails: ${l.stop}` : 'Stop these emails from your account page on Stat Scraps.');
  const text = textParts.join('\n');

  const toneColor = { win: COLORS.win, loss: COLORS.loss, live: COLORS.orange };
  const teamRows = teams.map((t) => {
    const rows = teamLines(t).map((line) => `<tr><td style="padding:2px 10px 2px 0;font-size:12px;text-transform:uppercase;color:${COLORS.muted};white-space:nowrap;vertical-align:top">${esc(line.label)}</td><td style="padding:2px 0;font-size:14px;color:${toneColor[line.tone] || COLORS.ink}">${esc(line.text)}</td></tr>`).join('');
    return `<tr><td style="padding:12px 0;border-top:1px solid ${COLORS.line}"><div style="font-weight:bold;font-size:15px;margin-bottom:4px">${esc(teamTitle(t))}</div><table role="presentation" cellpadding="0" cellspacing="0">${rows}</table></td></tr>`;
  }).join('');

  const bodyHtml = [
    `<div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:${COLORS.orange};font-weight:bold">Scrappy's morning recap</div>`,
    `<h1 style="margin:6px 0 14px;font-size:22px;line-height:1.25;color:${COLORS.ink}">${esc(recap.headline)}</h1>`,
    ...paragraphs(recap.text).map((p) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.55">${esc(p)}</p>`),
    teamRows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px">${teamRows}</table>` : '',
    l.site ? `<div style="margin-top:18px">${button(l.site, 'Scores and stats')}</div>` : '',
  ].join('\n');

  const footerHtml = [
    "You get this because you turned on Scrappy's morning recap by email.",
    l.stop
      ? `<a href="${esc(l.stop)}" style="color:${COLORS.muted}">Unsubscribe</a> &middot; <a href="${esc(l.account)}" style="color:${COLORS.muted}">Change the time</a>`
      : 'Turn it off on your account page.',
  ].join('<br>');

  const headers = {};
  if (l.stop) {
    headers['List-Unsubscribe'] = `<${l.stop}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  headers['X-Entity-Ref-ID'] = `recap-${recap.date}`;

  return {
    subject: recap.headline,
    text,
    html: layout({ preheader: paragraphs(recap.text)[0] || '', bodyHtml, footerHtml }),
    headers,
  };
}

// ---- confirming the address -------------------------------------------------

function confirmMessage({ user, env = process.env }) {
  const l = links(user, env);
  const text = [
    'Confirm your email for Scrappy\'s morning recap',
    '',
    'Someone (hopefully you) asked Stat Scraps to email a morning recap of their teams to this address.',
    `To start getting it, open this link: ${l.confirm}`,
    '',
    "If that wasn't you, ignore this email and nothing will be sent.",
  ].join('\n');
  const bodyHtml = [
    `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25">Confirm your email</h1>`,
    `<p style="margin:0 0 12px;font-size:15px;line-height:1.55">Someone (hopefully you) asked Stat Scraps to email a morning recap of their teams to this address. Confirm it and Scrappy's recap starts showing up here each morning.</p>`,
    `<div style="margin:18px 0">${button(l.confirm, 'Confirm my email')}</div>`,
    `<p style="margin:0;font-size:13px;line-height:1.5;color:${COLORS.muted}">If that wasn't you, ignore this email and nothing will be sent.</p>`,
  ].join('\n');
  return {
    subject: "Confirm your email for Scrappy's morning recap",
    text,
    html: layout({ preheader: 'One click and the recap starts showing up each morning.', bodyHtml, footerHtml: 'Stat Scraps' }),
  };
}

// ---- the confirm and unsubscribe pages -------------------------------------

// A small page on the site itself. Forms post back to the same address, so
// mail scanners that open links don't confirm or unsubscribe anyone.
function page({ title, message, form = null, back = true }) {
  const formHtml = form
    ? `<form method="post" action="${esc(form.action)}"><input type="hidden" name="t" value="${esc(form.token)}"><button type="submit" class="primary-btn">${esc(form.label)}</button></form>`
    : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex">
<title>${esc(title)} &middot; Stat Scraps</title>
<link rel="icon" type="image/png" sizes="32x32" href="/img/statscraps-icon-32.png">
<link rel="stylesheet" href="/css/styles.css"><link rel="stylesheet" href="/css/brand.css"><link rel="stylesheet" href="/css/account.css">
</head><body>
<main class="container" style="max-width:480px;margin:48px auto;padding:0 16px;text-align:center">
<img src="/img/scrappy-head.png" alt="" width="72" height="72">
<h1 class="section-title" style="margin:12px 0">${esc(title)}</h1>
<p class="account-note">${esc(message)}</p>
${formHtml}
${back ? '<p style="margin-top:24px"><a href="/account.html#recap">Recap settings</a> &middot; <a href="/">Stat Scraps home</a></p>' : ''}
</main></body></html>`;
}

module.exports = {
  cleanEmail,
  defaultAddress,
  recapAddress,
  shouldEmail,
  siteBase,
  links,
  recapMessage,
  confirmMessage,
  page,
  teamLines,
};
