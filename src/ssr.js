// The first view of the home, scores, team and game pages, rendered on the
// server.
//
// Every page in public/ is a shell that its scripts fill in, so search
// engines and link previews (iMessage, Slack, Discord...) saw "Loading..."
// and a generic title. Before a page is sent, its renderer here fetches
// the same data the page would (through the same caches) and fills the
// page's main containers with plain markup, sets a real <title>,
// description and canonical URL, and adds schema.org data for games.
// The page's own scripts then load as before and redraw those containers
// with the live, interactive version.
//
// A renderer gets SSR_BUDGET_MS (1.5 s by default) to answer. If ESPN is
// slow or down, or anything throws, the page goes out as the plain shell,
// exactly as it did before. SSR=false turns this off.

const { SPORTS, DEFAULT_SPORT, getSport } = require('./sports');

const esc = (s) => String(s === null || s === undefined ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const safeUrl = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? esc(u) : '');
const hasScore = (t) => t && t.score !== null && t.score !== undefined;

function sportOf(req) {
  const key = typeof req.query.sport === 'string' ? req.query.sport : '';
  return getSport(key || DEFAULT_SPORT);
}

// Links carry ?sport= only when it isn't college football, like the
// pages' own links do.
function withSport(url, sport) {
  if (!sport || sport.key === DEFAULT_SPORT) return url;
  return `${url}${url.includes('?') ? '&' : '?'}sport=${encodeURIComponent(sport.key)}`;
}
const gameUrl = (id, sport) => withSport(`/game.html?id=${encodeURIComponent(id)}&source=espn`, sport);
const teamUrl = (id, sport) => withSport(`/team.html?id=${encodeURIComponent(id)}&source=espn`, sport);

function statusText(g) {
  const s = g.status || {};
  if (s.state === 'in') return s.shortDetail || 'Live';
  if (s.state === 'post') return s.detail && s.detail !== 'Final' ? `Final (${s.detail})` : 'Final';
  // ESPN's own wording ("Sat, Dec 6th at 12:00 PM EST"): the server
  // doesn't know the visitor's time zone, the page fixes it on load.
  return s.shortDetail || s.detail || '';
}

function recordOf(t) {
  if (!t) return '';
  if (t.record) return t.record;
  const r = (t.records || [])[0];
  return r ? r.summary : '';
}

function teamRow(t, g, sport) {
  if (!t) return '<div class="team-row"><span class="team-name">TBD</span></div>';
  const done = g.status && g.status.completed;
  const pre = g.status && g.status.state === 'pre';
  const rank = t.curatedRank || t.rank;
  const name = esc(t.name || t.shortName || 'TBD');
  return `<div class="team-row${done && hasScore(t) && !t.winner ? ' loser' : ''}">`
    + `<span class="rank">${rank ? `#${esc(rank)}` : ''}</span>`
    + (safeUrl(t.logo) ? `<img src="${safeUrl(t.logo)}" alt="" data-fallback="hide">` : '')
    + (t.id ? `<a class="team-name team-link${t.winner ? ' winner' : ''}" href="${esc(teamUrl(t.id, sport))}">${name}</a>` : `<span class="team-name">${name}</span>`)
    + (pre ? `<span class="score score-pre">${esc(recordOf(t))}</span>` : `<span class="score">${hasScore(t) ? esc(t.score) : ''}</span>`)
    + '</div>';
}

// A plain game card: the same look as the page's own cards, with a real
// link to the game for crawlers.
function gameCard(g, sport, { showDate = false } = {}) {
  const live = g.status && g.status.state === 'in';
  const done = g.status && g.status.completed;
  const date = showDate && g.date ? ` <span class="card-date">&middot; ${esc(new Date(g.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' }))}</span>` : '';
  return `<div class="game-card${live ? ' is-live' : ''}${done ? ' is-final' : ''}" data-id="${esc(g.id)}" data-source="espn">`
    + `<div class="status-row"><a class="${live ? 'live-dot' : ''}" href="${esc(gameUrl(g.id, sport))}">${esc(statusText(g))}</a>${date}`
    + `${g.broadcast ? `<span class="card-tv">${esc(g.broadcast)}</span>` : ''}</div>`
    + teamRow(g.away, g, sport)
    + teamRow(g.home, g, sport)
    + (g.headline ? `<div class="venue card-headline">${esc(g.headline)}</div>` : '')
    + (g.venue ? `<div class="venue">${esc(g.venue)}</div>` : '')
    + '</div>';
}

function matchupLine(away, home, g) {
  const a = (away && away.name) || 'TBD';
  const h = (home && home.name) || 'TBD';
  const st = g.status || {};
  if (st.state === 'pre' || !hasScore(away) || !hasScore(home)) return `${a} at ${h}`;
  return `${a} ${away.score}, ${h} ${home.score}`;
}

// schema.org SportsEvent for a game, which search engines show as a
// score or fixture card.
function sportsEvent(g, away, home, sport, url) {
  const team = (t) => t && { '@type': 'SportsTeam', name: t.name };
  const st = g.status || {};
  return {
    '@context': 'https://schema.org',
    '@type': 'SportsEvent',
    name: `${(away && away.name) || 'TBD'} at ${(home && home.name) || 'TBD'}`,
    sport: sport.label,
    url,
    startDate: g.date || undefined,
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: g.venue ? { '@type': 'Place', name: g.venue } : undefined,
    awayTeam: team(away),
    homeTeam: team(home),
    competitor: [team(away), team(home)].filter(Boolean),
    ...(st.completed && hasScore(away) && hasScore(home) ? { description: `Final: ${matchupLine(away, home, g)}` } : {}),
  };
}

function paragraphs(text) {
  return String(text || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join('');
}

function createRenderers({ ds, home, savedStory = () => null, timeoutMs, logger = console, env = process.env } = {}) {
  ds = ds || require('./datasource');
  home = home || require('./home');
  const enabled = env.SSR !== 'false';
  const budget = timeoutMs || Number(env.SSR_BUDGET_MS) || 1500;

  // ---- Game page --------------------------------------------------------
  async function game(req, { base }) {
    const id = String(req.query.id || '');
    if (!/^\d{1,15}$/.test(id) || (req.query.source && req.query.source !== 'espn')) return null;
    const sport = sportOf(req);
    if (!sport) return null;
    const g = await ds.getGameSummary(id, 'espn', sport.key);
    if (!g || !Array.isArray(g.teams) || !g.teams.length) return null;
    const away = g.teams.find((t) => t.homeAway === 'away') || g.teams[0];
    const home = g.teams.find((t) => t.homeAway === 'home') || g.teams[1];
    const st = g.status || {};
    const line = matchupLine(away, home, g);
    const title = st.state === 'post' ? `${line} (Final)` : st.state === 'in' ? `${line} (${statusText(g)})` : line;
    const when = st.state === 'pre' ? statusText(g) : st.state === 'post' ? 'Final' : `Live, ${statusText(g)}`;
    const description = `${sport.label}: ${line}. ${when}${g.venue ? ` at ${g.venue}` : ''}.${g.broadcast && st.state !== 'post' ? ` On ${g.broadcast}.` : ''} Box score, play-by-play and stats on Stat Scraps.`;
    const side = (t, cls) => `<div class="game-side game-side-${cls}">`
      + (safeUrl(t && t.logo) ? `<img class="logo" src="${safeUrl(t.logo)}" alt="" data-fallback="hide">` : '')
      + '<div class="game-side-meta">'
      + (t && t.id ? `<a class="team-name team-link${t.winner ? ' winner' : ''}" href="${esc(teamUrl(t.id, sport))}">${t.rank ? `#${esc(t.rank)} ` : ''}${esc(t.name)}</a>` : '<span class="team-name">TBD</span>')
      + (t && t.record ? `<div class="record">${esc(t.record)}</div>` : '')
      + `</div><div class="game-side-score${t && t.winner ? ' winner' : ''}">${st.state !== 'pre' && hasScore(t) ? esc(t.score) : ''}</div></div>`;
    const fill = {
      gameScorebug: `<div class="game-status-row">${st.state === 'in' ? '<span class="live-dot">&#9679; LIVE</span>' : ''}<span>${esc(statusText(g))}</span>`
        + `${g.broadcast ? `<span class="tv-badge">&#128250; ${esc(g.broadcast)}</span>` : ''}</div>`
        + `<div class="game-sides">${side(away, 'away')}<div class="game-vs">@</div>${side(home, 'home')}</div>`,
    };
    // Scrappy's preview or recap, when one is already written (never
    // written here: that waits for the page's own request).
    const story = st.state !== 'in' ? await Promise.resolve(savedStory(id, sport.key)).catch(() => null) : null;
    if (story && story.headline) {
      fill.gameStory = `<details class="game-story-card" open><summary><img src="/img/scrappy-head.png" alt="" width="28" height="28">`
        + `<span class="gs-label">${story.kind === 'recap' ? "Scrappy's recap" : "Scrappy's preview"}</span><strong class="gs-headline">${esc(story.headline)}</strong></summary>`
        + `<div class="gs-body">${paragraphs(story.body)}</div></details>`;
    }
    const query = `?id=${encodeURIComponent(id)}`;
    return { title, description, query, fill, jsonLd: sportsEvent(g, away, home, sport, `${base}/game.html${withSport(query, sport)}`) };
  }

  // ---- Team page --------------------------------------------------------
  async function team(req) {
    const id = String(req.query.id || '');
    if (!/^[A-Za-z0-9-]{1,20}$/.test(id) || (req.query.source && req.query.source !== 'espn')) return null;
    const sport = sportOf(req);
    if (!sport || sport.teams === false) return null;
    const season = /^\d{4}$/.test(String(req.query.season || '')) ? Number(req.query.season) : undefined;
    const [info, schedule] = await Promise.all([
      ds.getTeamInfo(id, sport.key),
      ds.getTeamSchedule(id, season, sport.key).catch(() => null),
    ]);
    if (!info || !info.name) return null;
    const games = (schedule && schedule.games) || [];
    const upcoming = games.filter((g) => !(g.status && g.status.completed));
    const results = games.filter((g) => g.status && g.status.completed).reverse();
    const meta = [info.record ? `${info.record} overall` : '', info.standingSummary || ''].filter(Boolean);
    const next = upcoming[0];
    const nextLine = next ? ` Next: ${matchupLine(next.away, next.home, next)}, ${statusText(next)}.` : '';
    const fill = {
      pageTitle: esc(info.name),
      teamHero: (safeUrl(info.logo) ? `<img class="logo" src="${safeUrl(info.logo)}" alt="" data-fallback="hide">` : '')
        + `<div><div class="name">${info.rank ? `<span class="rank-badge">${esc(info.rank)}</span>` : ''}${esc(info.name)}</div>`
        + `<div class="meta">${esc(meta.join(' · '))}</div></div>`,
      teamUpcoming: upcoming.length ? upcoming.map((g) => gameCard(g, sport)).join('') : '<div class="empty-note">No games left on the schedule.</div>',
      teamResults: results.length ? results.map((g) => gameCard(g, sport, { showDate: true })).join('') : '<div class="empty-note">No results yet this season.</div>',
    };
    if (!schedule) { delete fill.teamUpcoming; delete fill.teamResults; }
    return {
      title: `${info.name} ${sport.shortLabel || sport.label} scores, schedule and stats`,
      description: `${info.name}${meta.length ? ` (${meta.join(', ')})` : ''}: schedule, results, roster and stats.${nextLine}`,
      query: `?id=${encodeURIComponent(id)}${season ? `&season=${season}` : ''}`,
      fill,
    };
  }

  // ---- Scores page ------------------------------------------------------
  async function scores(req) {
    // Only the default view: a picked week or day is the page's job.
    if (['week', 'year', 'season', 'seasontype', 'date', 'dates'].some((k) => req.query[k] !== undefined)) return null;
    const sport = sportOf(req);
    if (!sport || sport.format === 'card' || sport.format === 'race') return null;
    const board = await ds.getScoreboard({ sport: sport.key });
    const list = (board && board.games) || [];
    const live = list.filter((g) => g.status && g.status.state === 'in').length;
    const period = board && board.week ? `Week ${board.week}` : 'Today';
    return {
      title: `${sport.label} scores${board && board.week ? `, week ${board.week}` : ''}`,
      description: `${sport.label} scores and schedule: ${list.length} game${list.length === 1 ? '' : 's'} ${period.toLowerCase() === 'today' ? 'today' : `in ${period.toLowerCase()}`}${live ? `, ${live} live now` : ''}. Live scores, odds and TV listings on Stat Scraps.`,
      fill: {
        gameList: `<div class="game-list">${list.length ? list.slice(0, 60).map((g) => gameCard(g, sport)).join('') : '<div class="empty-note">No games on this slate.</div>'}</div>`,
      },
    };
  }

  // ---- Home page --------------------------------------------------------
  async function front() {
    const data = await home.buildHome({});
    const on = (data.leagues || []).filter((l) => l.inSeason);
    if (!on.length) return null;
    const scoresUrl = (key) => withSport('/scores', getSport(key));
    const league = (l) => {
      const sport = getSport(l.key) || SPORTS[DEFAULT_SPORT];
      const items = (l.events && l.events.length)
        ? l.events.map((e) => `<a class="home-game home-event" href="${esc(scoresUrl(l.key))}"><div class="he-name">${esc(e.name)}</div>${e.summary ? `<div class="he-summary">${esc(e.summary)}</div>` : ''}</a>`).join('')
        : (l.games || []).map((g) => `<a class="home-game" href="${esc(gameUrl(g.id, sport))}"><div class="hg-status"><span>${esc(statusText(g))}</span></div>`
          + [g.away, g.home].map((t) => `<div class="hg-team">${t && safeUrl(t.logo) ? `<img src="${safeUrl(t.logo)}" alt="" loading="lazy" data-fallback="invisible">` : '<span class="hg-logo-gap"></span>'}`
            + `<span class="hg-name">${t && t.curatedRank ? `<span class="hg-rank">${esc(t.curatedRank)}</span>` : ''}${esc((t && (t.shortName || t.name)) || 'TBD')}</span>`
            + `<span class="hg-score">${g.status && g.status.state !== 'pre' && hasScore(t) ? esc(t.score) : ''}</span></div>`).join('')
          + '</a>').join('');
      return `<article class="league-card"><header class="lc-head"><a class="lc-title" href="${esc(scoresUrl(l.key))}">`
        + `<span class="lc-short">${esc(l.shortLabel || sport.shortLabel || '')}</span><span class="lc-label">${esc(l.label || sport.label)}</span></a></header>`
        + `<div class="lc-games">${items || '<div class="empty-note">Nothing on right now.</div>'}</div>`
        + `<a class="lc-more" href="${esc(scoresUrl(l.key))}">All ${esc(l.shortLabel || sport.shortLabel || '')} scores &rsaquo;</a></article>`;
    };
    const live = (data.counts && data.counts.live) || 0;
    return {
      fill: {
        homeSummary: esc(live
          ? `${live} game${live === 1 ? '' : 's'} live right now across ${on.length} league${on.length === 1 ? '' : 's'}.`
          : `${on.length} league${on.length === 1 ? '' : 's'} in season.`),
        homeLeagues: on.map(league).join(''),
      },
    };
  }

  const byPage = { 'game.html': game, 'team.html': team, 'index.html': scores, 'home.html': front };

  // The page's server-rendered parts, or null to send the shell.
  async function render(name, req, ctx = {}) {
    const fn = enabled && byPage[name];
    if (!fn) return null;
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), budget); });
    try {
      return await Promise.race([fn(req, ctx).catch((err) => {
        logger.warn(`[ssr] ${name}: ${err.message}`);
        return null;
      }), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  return { enabled, render, pages: Object.keys(byPage) };
}

// ---- Applying a render to a page -------------------------------------------

// Replaces the inside of the element with this id. Counts nested tags of
// the same name, so a container holding its own <div>s is replaced whole.
function fillById(html, id, inner) {
  const open = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\bid="${id}"[^>]*>`, 'i').exec(html);
  if (!open) return html;
  const tag = open[1].toLowerCase();
  const re = new RegExp(`<${tag}\\b[^>]*>|</${tag}>`, 'gi');
  re.lastIndex = open.index + open[0].length;
  let depth = 1;
  let m;
  while ((m = re.exec(html))) {
    depth += m[0][1] === '/' ? -1 : 1;
    if (depth === 0) {
      // Mark it, so the page's script can tell, and show it if hidden.
      const openTag = open[0].replace(/\shidden(?=[\s>])/, '').replace(/>$/, ' data-ssr>');
      return html.slice(0, open.index) + openTag + inner + html.slice(m.index);
    }
  }
  return html;
}

function applyRender(html, out) {
  if (!out) return html;
  let page = html;
  if (out.title) page = page.replace(/<title>[^<]*<\/title>/i, () => `<title>${esc(out.title)} &middot; Stat Scraps</title>`);
  if (out.description) {
    const tag = `<meta name="description" content="${esc(out.description)}" />`;
    page = /<meta name="description"[^>]*>/i.test(page) ? page.replace(/<meta name="description"[^>]*>/i, () => tag) : page.replace(/<\/title>/i, () => `</title>\n${tag}`);
  }
  Object.entries(out.fill || {}).forEach(([id, inner]) => { page = fillById(page, id, inner); });
  if (out.jsonLd) {
    // A data block, not a script: the CSP doesn't apply, and "<" is
    // escaped so nothing in it can close the tag.
    const json = JSON.stringify(out.jsonLd).replace(/</g, '\\u003c');
    page = page.replace(/<\/head>/i, () => `<script type="application/ld+json">${json}</script>\n</head>`);
  }
  return page;
}

module.exports = { createRenderers, applyRender, fillById, gameCard, statusText };
