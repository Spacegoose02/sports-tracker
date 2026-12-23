// Builds the Express app without starting a server, so tests can spin it
// up on a random port. server.js is the real entry point.

const path = require('path');
const seo = require('./seo');
const cache = require('./cache');
const express = require('express');
const cookieSession = require('cookie-session');
const compression = require('compression');

const { resolveSecurityConfig, securityHeaders } = require('./security');
const { createRelayRouter } = require('./relay');
const { createBingeBanditRouter } = require('./bingebandit');
const { createScrappyRouter } = require('./routes/scrappy');
const { createRecapper } = require('./recap');
const { createStoriesRouter } = require('./routes/stories');
const { createFamilyRouter, createBracketsRouter } = require('./routes/family');
const { createAssets } = require('./assets');
const { createRenderers } = require('./ssr');
const { savedGameStory } = require('./stories');

function createApp({ env = process.env, logger = console, relay = {}, sso = {}, scrappy = {}, bingebandit = {}, recap = {}, family = {}, stories = {}, ssr = {}, procyon = {}, mcp = {} } = {}) {
  const security = resolveSecurityConfig(env);
  security.warnings.forEach((w) => logger.warn(`[security] ${w}`));

  const apiRoutes = require('./routes/api');
  const createAdminRouter = require('./routes/admin');
  const { createAccountRouter, createAccountPublicRouter } = require('./routes/account');

  const app = express();
  app.disable('x-powered-by');
  // Behind a reverse proxy (Nginx Proxy Manager, Traefik, Cloudflare
  // tunnel...) set TRUST_PROXY=1 so the login rate limit sees each
  // visitor's real IP instead of the proxy's.
  if (env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY);
  app.locals.adminEnabled = security.adminEnabled;
  app.locals.adminPassword = env.ADMIN_PASSWORD || 'changeme';
  app.use(securityHeaders);

  // Stale-on-error data (src/cache.js): each request runs in its own
  // context, and when any upstream data it used was an old copy (ESPN was
  // down), JSON answers carry X-Data-Stale-Since so the page can say so.
  app.use(cache.staleMiddleware);
  if (env.UPSTREAM_CACHE_DISK !== 'false') {
    const upstreamStore = require('./upstreamstore');
    cache.setPersistence(upstreamStore);
    upstreamStore.start();
  }

  // Liveness check for Docker's HEALTHCHECK and uptime monitors. Confirms
  // the database opens and answers; does not call ESPN.
  app.get('/healthz', (req, res) => {
    try {
      require('./db').db.prepare('SELECT 1').get();
      res.set('Cache-Control', 'no-store').json({ ok: true });
    } catch (err) {
      res.status(503).json({ ok: false, error: 'database unavailable' });
    }
  });
  // Gzip responses (HTML, CSS, JS, JSON). Server-sent event streams are left
  // alone so live updates are not held in the compression buffer.
  app.use(compression({
    filter: (req, res) => {
      const type = String(res.getHeader('Content-Type') || '');
      if (type.startsWith('text/event-stream')) return false;
      return compression.filter(req, res);
    },
  }));
  // Kids Zone data (picks, stickers) saved to an account can run past the
  // site-wide 20kb body limit, so its routes get their own parser first.
  app.use('/api/family', express.json({ limit: '512kb' }));
  app.use(express.json({ limit: '20kb' }));
  app.use(
    cookieSession({
      name: 'cfb_session',
      secret: security.sessionSecret,
      maxAge: 12 * 60 * 60 * 1000, // 12 hours; account sign-ins extend it to 30 days
      httpOnly: true,
      sameSite: 'lax',
    })
  );
  // Over HTTPS (directly, or behind a proxy that TRUST_PROXY trusts), the
  // session cookie is marked Secure so a browser never sends it over plain
  // http. Plain-http LAN access keeps working.
  app.use((req, res, next) => {
    if (req.secure && req.sessionOptions) req.sessionOptions.secure = true;
    next();
  });
  // Behind a reverse proxy without TRUST_PROXY, every visitor looks like the
  // proxy's IP, so one person can use up the login and Scrappy limits for
  // everyone. Say so once in the log.
  if (!env.TRUST_PROXY) {
    let warned = false;
    app.use((req, res, next) => {
      if (!warned && req.get('x-forwarded-for')) {
        warned = true;
        logger.warn('[security] Requests are arriving through a reverse proxy (X-Forwarded-For is set) but TRUST_PROXY is not. Rate limits see every visitor as the proxy. Set TRUST_PROXY=1 (one proxy hop).');
      }
      next();
    });
  }

  // SSO_* env vars become a provider the first time they're seen; after
  // that providers are edited in Admin.
  try {
    require('./sso').seedFromEnv(env, logger);
  } catch (err) {
    logger.warn(`[sso] Could not import SSO settings from the environment: ${err.message}`);
  }
  app.use('/api/admin', createAdminRouter({ env, fetchImpl: sso.fetch }));
  // Scrappy's daily recap. server.js starts its schedule; the account
  // routes use it for "Send me one now".
  const recapper = createRecapper({ env, logger, client: scrappy.client, ...recap });
  app.locals.recapper = recapper;
  app.use('/api/account', createAccountRouter({ env, recapper }));
  app.use(createAccountPublicRouter({ env, fetchImpl: sso.fetch }));
  // Family leagues and the playoff hub (src/family.js, src/brackets.js).
  app.use('/api/family', createFamilyRouter({ deps: family.deps }));
  app.use('/api', createBracketsRouter({ deps: family.deps }));
  // Scrappy, the AI chat bubble. Off unless ANTHROPIC_API_KEY or OLLAMA_URL is set.
  app.use('/api', createScrappyRouter({ env, logger, ...scrappy }));
  // "Watch on BingeBandit" channel links. Off unless BINGEBANDIT_URL is set.
  app.use('/api/bingebandit', createBingeBanditRouter({ env, logger, ...bingebandit }));
  // Scrappy's game previews, recaps and weekly power rankings.
  app.use('/api', createStoriesRouter({ env, logger, client: scrappy.client, ...stories }));
  app.use('/api', require('./routes/stats'));
  app.use('/api', apiRoutes);
  // ESPN's site API, cached, for other apps such as BingeBandit (src/relay.js).
  app.use('/espn', createRelayRouter({ env, logger, ...relay }));
  // MCP server for AI assistants (src/mcp.js). Off unless MCP_ENABLED or
  // MCP_API_KEY is set.
  app.use('/mcp', require('./mcp').createMcpRouter({ env, logger, runTool: mcp.runTool }));
  // Procyon dashboard tiles (src/procyon.js): public, cached, quick.
  const procyonWidget = require('./procyon').createHandler({ env, deps: procyon.deps });
  app.get('/procyon-widget.json', procyonWidget);

  const publicDir = path.join(__dirname, '..', 'public');
  // The front page is the all-sports hub; each sport's scoreboard lives
  // at /scores (index.html, which still answers at /index.html too).
  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(seo.robotsTxt(seo.baseUrl(req, env)));
  });
  // A plain-text guide for AI assistants and agents (llmstxt.org).
  app.get('/llms.txt', (req, res) => {
    res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(seo.llmsTxt(seo.baseUrl(req, env), { mcp: require('./mcp').mcpEnabled(env) }));
  });
  app.get('/sitemap.xml', (req, res) => {
    res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(seo.sitemapXml(seo.baseUrl(req, env)));
  });
  // Pages, with link-preview tags added (src/seo.js). /news is a friendly
  // alias for the News page.
  // Scripts and styles, bundled and minified with long-cached names
  // (src/assets.js), and the first view of the home, scores, team and game
  // pages rendered on the server (src/ssr.js).
  const assets = createAssets({ publicDir, env, logger });
  if (assets.enabled) {
    const pages = assets.warm();
    if (typeof logger.log === 'function') logger.log(`[assets] Bundled the scripts and styles of ${pages} pages`);
  }
  app.use(assets.middleware);
  const renderers = ssr.renderers || createRenderers({ env, logger, savedStory: savedGameStory, ...ssr });
  app.use(seo.createPageServer({
    publicDir,
    env,
    aliases: { '/': 'home.html', '/scores': 'index.html', '/news': 'news.html', '/admin': 'admin.html' },
    transform: assets.rewrite,
    render: renderers.enabled ? renderers.render : null,
  }));
  app.use(express.static(publicDir, { setHeaders: staticCacheHeaders, index: false }));

  // Unknown API paths answer JSON; anything else gets a real 404 page
  // instead of the scoreboard with a 200 (which search engines index).
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((req, res) => {
    res.status(404);
    if (req.accepts('html')) return res.sendFile(path.join(publicDir, '404.html'), { headers: { 'Cache-Control': 'no-cache' } });
    res.type('text/plain').send('Not found');
  });

  return app;
}

// Cache rules for files in public/. File names are not fingerprinted, so
// pages, scripts and styles are revalidated on every load (cheap 304s via
// ETag); the service worker makes repeat loads instant on top of that.
// Images rarely change and are cached for a week. sw.js itself must never
// be cached, or browsers could keep running an old worker.
function staticCacheHeaders(res, filePath) {
  const base = path.basename(filePath);
  if (base === 'sw.js') {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Service-Worker-Allowed', '/');
  } else if (base === 'manifest.webmanifest') {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
  } else if (/[\\/]img[\\/]/.test(filePath)) {
    res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
  } else {
    res.setHeader('Cache-Control', 'no-cache');
  }
}

module.exports = { createApp };
