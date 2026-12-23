// Chat with Scrappy (src/scrappy.js). Public like the rest of the site, but
// rate limited per IP since every message costs an API call.
//
//   GET  /api/scrappy        -> { enabled }   (the bubble hides when false)
//   POST /api/scrappy/chat   { messages: [{ role, content }], lang?: 'en' | 'es', page?: { path, sport, id, title } } -> { reply }
//
// Scrappy is told which page the visitor is on and, when they're signed
// in, the teams they follow.

const express = require('express');
const { rateLimit } = require('../security');
const { createScrappy, cleanHistory } = require('../scrappy');
const { sessionUserId } = require('../auth');
const db = require('../db');

function createScrappyRouter({ env = process.env, client, logger = console, fetch: fetchImpl } = {}) {
  const router = express.Router();
  const scrappy = createScrappy({ env, client, logger, fetchImpl });
  const perMinute = Number(env.SCRAPPY_RATE_PER_MINUTE) || 8;
  const perDay = Number(env.SCRAPPY_RATE_PER_DAY) || 100;
  const minuteLimit = rateLimit({ windowMs: 60 * 1000, max: perMinute });
  const dayLimit = rateLimit({ windowMs: 24 * 60 * 60 * 1000, max: perDay });
  // SCRAPPY_REQUIRE_ACCOUNT=true keeps the chat (and its API bill) to
  // signed-in accounts; the bubble stays hidden for everyone else.
  const requireAccount = String(env.SCRAPPY_REQUIRE_ACCOUNT || '').toLowerCase() === 'true';
  const allowed = (req) => !requireAccount || !!sessionUserId(req);

  router.get('/scrappy', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ enabled: scrappy.enabled && allowed(req) });
  });

  router.post('/scrappy/chat', (req, res, next) => {
    if (!scrappy.enabled) return res.status(503).json({ error: 'Scrappy is off. Set ANTHROPIC_API_KEY or OLLAMA_URL to turn him on.' });
    if (!allowed(req)) return res.status(401).json({ error: 'Sign in to chat with Scrappy.' });
    return next();
  }, minuteLimit, dayLimit, async (req, res) => {
    const history = cleanHistory(req.body && req.body.messages);
    if (!history) return res.status(400).json({ error: 'Send messages ending with a question.' });
    try {
      const lang = req.body && req.body.lang === 'es' ? 'es' : 'en';
      const userId = sessionUserId(req);
      const follows = userId ? db.listFollows(userId) : [];
      const reply = await scrappy.chat(history, { lang, context: { page: req.body.page, follows } });
      res.set('Cache-Control', 'no-store').json({ reply });
    } catch (err) {
      logger.warn(`[scrappy] ${err.status || ''} ${err.message}`);
      res.status(502).json({ error: 'Scrappy tripped over a trash can. Try again in a minute.' });
    }
  });

  return router;
}

module.exports = { createScrappyRouter };
