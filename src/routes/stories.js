// Scrappy's game previews and recaps, and the weekly power rankings column
// (src/stories.js).

const express = require('express');
const { createStories } = require('../stories');
const { isSafeId } = require('../security');
const { getSport, DEFAULT_SPORT } = require('../sports');

function createStoriesRouter({ env = process.env, logger = console, client = null, stories = null, deps } = {}) {
  const router = express.Router();
  const svc = stories || createStories({ env, logger, client, deps });

  function withSport(req, res, next) {
    const key = String(req.query.sport || DEFAULT_SPORT);
    const sport = getSport(key);
    if (!sport) return res.status(400).json({ error: `Unknown sport: ${key}` });
    req.sport = sport;
    return next();
  }

  router.get('/game/:id/story', withSport, async (req, res) => {
    if (!isSafeId(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
    if (req.sport.format && req.sport.format !== 'game') return res.json({ available: false, reason: 'not-a-game' });
    try {
      res.json(await svc.forGame(req.params.id, req.sport.key));
    } catch (err) {
      res.status(502).json({ error: 'Could not load the story', detail: err.message });
    }
  });

  router.get('/power-rankings', withSport, async (req, res) => {
    if (!req.sport.ratings) return res.status(404).json({ error: `No power rankings for ${req.sport.label}` });
    try {
      res.json(await svc.powerRankings(req.sport.key));
    } catch (err) {
      res.status(err.status || 502).json({ error: 'Could not load the power rankings', detail: err.message });
    }
  });

  return router;
}

module.exports = { createStoriesRouter };
