// Rosters, player pages, stat leaders and fantasy football. Kept apart from
// routes/api.js so these features can grow without touching the scores and
// game routes. Takes the same ?sport= as every other /api route.

const express = require('express');
const players = require('../players');
const leaders = require('../leaders');
const advanced = require('../advanced');
const teamhub = require('../teamhub');
const explorer = require('../explorer');
const ratings = require('../ratings');
const ds = require('../datasource');
const { isSafeId } = require('../security');
const { getSport, DEFAULT_SPORT } = require('../sports');

const router = express.Router();

router.param('id', (req, res, next, id) => {
  if (!isSafeId(id)) return res.status(400).json({ error: 'Invalid id' });
  return next();
});

function withSport(req, res, next) {
  const key = String(req.query.sport || DEFAULT_SPORT);
  const sport = getSport(key);
  if (!sport) return res.status(400).json({ error: `Unknown sport: ${key}` });
  req.sport = sport;
  return next();
}

const optionalNumber = (v) => (v !== undefined && /^\d{1,4}$/.test(String(v)) ? Number(v) : undefined);

router.get('/team/:id/roster', withSport, async (req, res) => {
  if (!req.sport.teams) return res.status(404).json({ error: `${req.sport.label} has no team rosters` });
  try {
    res.json(await players.getTeamRoster(req.params.id, req.sport.key));
  } catch (err) {
    res.status(502).json({ error: 'Could not load roster', detail: err.message });
  }
});

// Stat Explorer (src/explorer.js): ?view=players|teams&group=&season=
router.get('/explorer', withSport, async (req, res) => {
  if (!req.sport.explorer) return res.status(404).json({ error: `No stat explorer for ${req.sport.label}` });
  const group = /^[a-z-]{1,40}$/i.test(String(req.query.group || '')) ? String(req.query.group) : undefined;
  try {
    res.json(await explorer.getExplorer({
      sport: req.sport.key,
      view: req.query.view === 'teams' ? 'teams' : 'players',
      group,
      season: optionalNumber(req.query.season),
    }));
  } catch (err) {
    res.status(err.status || 502).json({ error: 'Could not load stats', detail: err.message });
  }
});

// Power ratings, projections and model-vs-Vegas lines (src/ratings.js).
router.get('/ratings', withSport, async (req, res) => {
  if (!req.sport.ratings) return res.status(404).json({ error: `No ratings for ${req.sport.label}` });
  try {
    res.json(await ratings.getRatings({ sport: req.sport.key, season: optionalNumber(req.query.season) }));
  } catch (err) {
    res.status(err.status || 502).json({ error: 'Could not load ratings', detail: err.message });
  }
});

// Team page tabs beyond the basics (src/teamhub.js).
router.get('/team/:id/depth', withSport, async (req, res) => {
  if (!req.sport.teams) return res.status(404).json({ error: `${req.sport.label} has no team pages` });
  if (!req.sport.depthChart) return res.json({ available: false, charts: [] });
  try {
    res.json(await teamhub.getDepthChart(req.params.id, req.sport.key));
  } catch (err) {
    res.status(502).json({ error: 'Could not load the depth chart', detail: err.message });
  }
});

router.get('/team/:id/trends', withSport, async (req, res) => {
  if (!req.sport.teams || req.sport.format !== 'game') return res.status(404).json({ error: `${req.sport.label} has no team pages` });
  try {
    res.json(await teamhub.getTrends(req.params.id, req.sport.key, req.sport, optionalNumber(req.query.season)));
  } catch (err) {
    res.status(502).json({ error: 'Could not load trends', detail: err.message });
  }
});

router.get('/team/:id/history', withSport, async (req, res) => {
  if (!req.sport.teams || req.sport.format !== 'game') return res.status(404).json({ error: `${req.sport.label} has no team pages` });
  try {
    res.json(await teamhub.getHistory(req.params.id, req.sport.key, req.sport));
  } catch (err) {
    res.status(502).json({ error: 'Could not load history', detail: err.message });
  }
});

router.get('/player/:id', withSport, async (req, res) => {
  try {
    res.json(await players.getPlayer(req.params.id, req.sport.key));
  } catch (err) {
    res.status(502).json({ error: 'Could not load player', detail: err.message });
  }
});

// Advanced college football stats (SP+, EPA, success rate) from
// CollegeFootballData.com; { available: false, reason: 'no-key' } without
// CFBD_API_KEY.
router.get('/team/:id/advanced', withSport, async (req, res) => {
  if (req.sport.key !== 'cfb') return res.json({ available: false, reason: 'sport' });
  try {
    const info = await ds.getTeamInfo(req.params.id, 'cfb');
    const teamName = (info && (info.location || info.shortName || info.name)) || null;
    if (!teamName) return res.json({ available: false, reason: 'not-found' });
    return res.json(await advanced.teamAdvanced({ teamName, year: optionalNumber(req.query.season) }));
  } catch (err) {
    return res.status(502).json({ error: 'Could not load advanced stats', detail: err.message });
  }
});

router.get('/game/:id/advanced', withSport, async (req, res) => {
  if (req.sport.key !== 'cfb') return res.json({ available: false, reason: 'sport' });
  try {
    return res.json(await advanced.gameAdvanced(req.params.id));
  } catch (err) {
    return res.status(502).json({ error: 'Could not load advanced stats', detail: err.message });
  }
});

router.get('/leaders', withSport, async (req, res) => {
  if (!req.sport.leaders) return res.json({ categories: [] });
  try {
    res.json(await leaders.getLeaders({
      sport: req.sport.key,
      season: optionalNumber(req.query.season),
      seasontype: optionalNumber(req.query.seasontype),
    }));
  } catch (err) {
    res.status(502).json({ error: 'Could not load stat leaders', detail: err.message });
  }
});

router.get('/fantasy', withSport, async (req, res) => {
  if (!req.sport.fantasy) return res.status(404).json({ error: `Fantasy scoring isn't available for ${req.sport.label}` });
  const format = ['ppr', 'half', 'standard'].includes(req.query.format) ? req.query.format : 'ppr';
  try {
    res.json(await leaders.getWeeklyFantasy({
      sport: req.sport.key,
      season: optionalNumber(req.query.season),
      week: optionalNumber(req.query.week),
      seasontype: optionalNumber(req.query.seasontype),
      format,
    }));
  } catch (err) {
    res.status(502).json({ error: 'Could not load fantasy scores', detail: err.message });
  }
});

module.exports = router;
