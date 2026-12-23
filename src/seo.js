// Search engines and link previews: robots.txt, sitemap.xml, the
// share-preview tags (Open Graph / Twitter card) on every page, and a real
// "not found" page.
//
// Pages are plain files in public/, so the preview tags are added as each
// page is sent: the page's own <title> and description, plus the site's
// absolute address, which crawlers need for og:image and og:url. The
// address comes from PUBLIC_URL when set (recommended behind a proxy),
// otherwise from the request.

const fs = require('fs');
const path = require('path');
const { SPORTS } = require('./sports');
const { applyRender } = require('./ssr');

const DEFAULT_DESCRIPTION = 'Live scores, stats, schedules, rankings and news for college football and every major sport.';

// Pages listed in the sitemap: the home page once, then each sport's main
// pages (only the ones that sport has).
const SPORT_PAGES = [
  { path: '/scores', always: true },
  { path: '/news.html', always: true },
  { path: '/rankings.html', when: (s) => s.rankings },
  { path: '/standings.html', when: (s) => s.standings !== false && s.teams !== false },
  { path: '/leaders.html', when: (s) => s.leaders },
  { path: '/stats.html', when: (s) => s.key === 'cfb' },
  { path: '/explorer.html', when: (s) => s.explorer },
  { path: '/ratings.html', when: (s) => s.ratings },
  { path: '/bowls.html', when: (s) => s.key === 'cfb' },
  { path: '/conference.html', when: (s) => s.group === 'college' && s.standings !== false && s.teams !== false },
];
const SITE_PAGES = ['/', '/brackets.html', '/race.html', '/recruiting.html', '/coaching.html', '/awards.html', '/player.html'];

function baseUrl(req, env) {
  const configured = env && env.PUBLIC_URL ? String(env.PUBLIC_URL).replace(/\/+$/, '') : '';
  if (configured) return configured;
  return `${req.protocol}://${req.get('host')}`;
}

function robotsTxt(base) {
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /admin',
    'Disallow: /account.html',
    '',
    `Sitemap: ${base}/sitemap.xml`,
    '',
  ].join('\n');
}

// /llms.txt: what the site is and how an AI assistant or agent can read
// it, in Markdown (https://llmstxt.org). Lists the MCP server when it is on
// and the public JSON API, which needs no key.
function llmsTxt(base, { mcp = false } = {}) {
  const sports = Object.values(SPORTS).map((s) => `${s.key} (${s.label})`).join(', ');
  const lines = [
    '# Stat Scraps',
    '',
    '> Live scores, schedules, rankings, standings, stats, news and recruiting for college football and every major sport, plus Stat Scraps\' own power ratings and season simulations. Data comes live from ESPN and CollegeFootballData.com.',
    '',
    `Sports, by the key every API call takes as \`?sport=\`: ${sports}. The default is cfb.`,
    '',
  ];
  if (mcp) {
    lines.push(
      '## MCP server',
      '',
      `- [${base}/mcp](${base}/mcp): Model Context Protocol server (Streamable HTTP, POST only). Read-only tools: find_team, get_scoreboard, get_team, get_game, get_rankings, get_standings, get_stat_leaders, find_player, get_player, get_news, get_ratings, get_postseason, get_bowl_games, get_conference_race, get_award_races, get_recruiting, get_recruiting_moves, get_coaching_changes, get_advanced_stats.`,
      '',
    );
  }
  const api = [
    ['/api/sports', 'Every sport the site covers, with its key and features'],
    ['/api/scoreboard?sport=cfb', 'Scores and schedule. Football takes week and seasontype (2 regular, 3 postseason); other sports take dates=YYYYMMDD'],
    ['/api/teams?sport=cfb', 'Every team with its id'],
    ['/api/team/{id}?sport=cfb', "A team's record and full schedule with results"],
    ['/api/game/{id}?sport=cfb', 'One game: box score, leaders, plays, odds, TV, venue'],
    ['/api/rankings?sport=cfb', 'AP, Coaches and CFP polls'],
    ['/api/standings?sport=cfb', 'Conference standings'],
    ['/api/leaders?sport=cfb', 'Season stat leaders'],
    ['/api/player/{id}?sport=cfb', "A player's bio, career stats and game log"],
    ['/api/ratings?sport=cfb', "Stat Scraps' power ratings, simulated season odds and predicted scores"],
    ['/api/brackets?sport=cfb', 'College Football Playoff bracket (or the NCAA tournament for mcbb and wcbb)'],
    ['/api/cfb/bowls', 'Bowl games'],
    ['/api/race', 'Conference title races with magic numbers'],
    ['/api/awards?sport=cfb', 'Heisman and award watch lists'],
    ['/api/recruiting/moves', 'Latest commitments, flips and transfer portal moves'],
    ['/api/coaching', 'College football coaching carousel: openings, interims and hires this cycle'],
    ['/api/news?sport=cfb', 'Headlines; add team={id} for one team'],
    ['/api/search?q=', 'Search teams and players'],
  ];
  lines.push('## JSON API', '', 'Public, read-only, no key. Responses are JSON; ids are ESPN ids.', '');
  api.forEach(([p, what]) => lines.push(`- [${p}](${base}${p}): ${what}`));
  lines.push('', '## Pages', '');
  [['/', 'Home: every sport today'], ['/scores?sport=cfb', 'Scores'], ['/rankings.html?sport=cfb', 'Rankings'], ['/standings.html?sport=cfb', 'Standings'],
    ['/ratings.html?sport=cfb', 'Ratings and projections'], ['/brackets.html', 'Playoff hub'], ['/recruiting.html', 'Recruiting and the transfer portal'], ['/coaching.html', 'Coaching carousel'], ['/news.html', 'News']]
    .forEach(([p, what]) => lines.push(`- [${what}](${base}${p})`));
  lines.push('');
  return lines.join('\n');
}

function xmlEsc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sitemapUrls(base, sports) {
  const urls = SITE_PAGES.map((p) => `${base}${p}`);
  for (const s of Object.values(sports || SPORTS)) {
    for (const page of SPORT_PAGES) {
      if (page.always || (page.when && page.when(s))) urls.push(`${base}${page.path}?sport=${encodeURIComponent(s.key)}`);
    }
  }
  return [...new Set(urls)];
}

function sitemapXml(base, sports) {
  const items = sitemapUrls(base, sports).map((u) => `  <url><loc>${xmlEsc(u)}</loc><changefreq>hourly</changefreq></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items}\n</urlset>\n`;
}

function htmlAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

// Adds share-preview tags to a page's <head>, leaving any it already has.
function withPreviewTags(html, { base, url }) {
  if (/property="og:title"/.test(html)) return html;
  const titleMatch = /<title>([^<]*)<\/title>/i.exec(html);
  const title = titleMatch ? titleMatch[1].replace(/&middot;/g, '·').replace(/&amp;/g, '&').trim() : 'Stat Scraps';
  const descMatch = /<meta name="description" content="([^"]*)"/i.exec(html);
  const description = descMatch ? descMatch[1] : DEFAULT_DESCRIPTION;
  const image = `${base}/img/statscraps-icon-512.png`;
  const tags = [
    descMatch ? '' : `<meta name="description" content="${htmlAttr(description)}" />`,
    '<meta property="og:site_name" content="Stat Scraps" />',
    '<meta property="og:type" content="website" />',
    `<meta property="og:title" content="${htmlAttr(title)}" />`,
    `<meta property="og:description" content="${htmlAttr(description)}" />`,
    `<meta property="og:url" content="${htmlAttr(url)}" />`,
    `<meta property="og:image" content="${htmlAttr(image)}" />`,
    '<meta name="twitter:card" content="summary" />',
    `<link rel="canonical" href="${htmlAttr(url)}" />`,
  ].filter(Boolean).join('\n');
  return html.replace(/<\/head>/i, () => `${tags}\n</head>`);
}

// Express middleware: serves public/*.html (and the / and /scores
// aliases) with preview tags added. Everything else falls through to
// express.static.
function createPageServer({ publicDir, env, aliases, transform = (html) => html, render = null }) {
  const cache = new Map();
  const read = (file) => {
    // Re-read in development so edits show without a restart.
    if (cache.has(file) && process.env.NODE_ENV === 'production') return cache.get(file);
    const text = fs.readFileSync(file, 'utf8');
    cache.set(file, text);
    return text;
  };
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const name = aliases[req.path] || (req.path.endsWith('.html') ? req.path.slice(1) : null);
    if (!name || name.includes('..') || name.includes('/')) return next();
    const file = path.join(publicDir, name);
    if (!fs.existsSync(file)) return next();
    const base = baseUrl(req, env);
    // Canonical URL keeps ?sport= (it changes the page) and drops the rest.
    const sport = typeof req.query.sport === 'string' && /^[a-z0-9]+$/.test(req.query.sport) ? `?sport=${req.query.sport}` : '';
    const send = (out) => {
      // A rendered page's canonical URL also keeps what identifies it (?id=).
      const query = out && out.query ? `${out.query}${sport ? `&${sport.slice(1)}` : ''}` : sport;
      // Bundling works on the page as written (so it's cached once per
      // page), then the rendered parts and preview tags go in.
      const page = applyRender(transform(read(file)), out);
      const html = withPreviewTags(page, { base, url: `${base}${req.path}${query}` });
      res.set('Cache-Control', 'no-cache');
      res.type('html').send(html);
    };
    if (!render || req.method === 'HEAD') return send(null);
    render(name, req, { base }).then(send, () => send(null)).catch(next);
  };
}

module.exports = { robotsTxt, llmsTxt, sitemapXml, sitemapUrls, withPreviewTags, createPageServer, baseUrl, DEFAULT_DESCRIPTION };
