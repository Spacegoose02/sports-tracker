// Instant live scores: server-sent events that push score changes to open
// pages, instead of each page waiting for its next refresh.
//
//   GET /api/live/stream?sports=cfb,nfl
//
// While at least one page is watching a sport, the server checks that
// sport's scoreboard every LIVE_PUSH_SECONDS (default 8) while a game is
// live, every 30 seconds in the half hour before a start, and every two
// minutes otherwise. One ESPN request per sport serves every open page,
// however many there are. When a game's score, clock, period or status
// changes, every page watching that sport gets an `scores` event with the
// new state of the games that changed:
//
//   event: scores
//   data: {"sport":"cfb","games":[{"id":"401…","status":{…},"home":{…},"away":{…},"situation":{…}}]}
//
// Pages use it to update at once (most reload their own data, which is
// already fresh: see overlayBoard() below and the summary expiry in check()).
// A comment line goes out every 25 seconds so proxies keep the connection
// open, and the browser's EventSource reconnects by itself after a drop.
//
// LIVE_PUSH=false turns it off (pages fall back to their timers).
// LIVE_STREAM_MAX caps open connections (default 500).

const realDs = require('./datasource');
const { getSport } = require('./sports');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HEARTBEAT_MS = 25 * SECOND;
const SOON_MS = 30 * SECOND;
const IDLE_MS = 2 * MINUTE;
const TICK_MS = 2 * SECOND;
const START_WINDOW = 30 * MINUTE;
// A sport nobody has watched for this long stops being checked.
const LINGER_MS = 2 * MINUTE;
// A pushed copy of a game is laid over scoreboards for this long.
const OVERLAY_MS = 3 * MINUTE;
const MAX_SPORTS_PER_STREAM = 25;

function liveMs(env = process.env) {
  const secs = Number(env.LIVE_PUSH_SECONDS);
  return (Number.isFinite(secs) && secs >= 3 ? secs : 8) * SECOND;
}

// What a page shows of a game, and so what counts as a change.
function slimTeam(t) {
  if (!t) return null;
  return {
    id: t.id,
    score: t.score === undefined ? null : t.score,
    winner: t.winner === undefined ? null : !!t.winner,
    linescores: t.linescores || undefined,
  };
}

function slimGame(g) {
  return {
    id: String(g.id),
    status: g.status || null,
    situation: g.situation || null,
    home: slimTeam(g.home),
    away: slimTeam(g.away),
  };
}

// Events (UFC cards, races) have no two teams: only their status changes.
function slimEvent(e) {
  return { id: String(e.id), status: e.status || null, event: true };
}

function signature(g) {
  const s = g.status || {};
  const sit = g.situation || {};
  return JSON.stringify([
    s.state, s.detail, s.shortDetail, s.clock, s.period, s.completed,
    g.home && g.home.score, g.away && g.away.score,
    g.home && g.home.winner, g.away && g.away.winner,
    sit.possession, sit.downDistanceText, sit.isRedZone, sit.lastPlay, sit.balls, sit.strikes, sit.outs,
    sit.onFirst, sit.onSecond, sit.onThird,
  ]);
}

// How far along a game is, to never lay an older copy over a newer one.
const STATE_RANK = { pre: 0, in: 1, post: 2 };
function progress(g) {
  const s = g.status || {};
  const score = (t) => (t && Number(t.score)) || 0;
  return [STATE_RANK[s.state] || 0, Number(s.period) || 0, score(g.home) + score(g.away)];
}

function behind(a, b) {
  const x = progress(a);
  const y = progress(b);
  for (let i = 0; i < x.length; i += 1) {
    if (x[i] !== y[i]) return x[i] < y[i];
  }
  return false;
}

function mergeTeam(mine, fresh) {
  if (!mine || !fresh) return mine;
  return {
    ...mine,
    score: fresh.score !== null && fresh.score !== undefined ? fresh.score : mine.score,
    winner: fresh.winner !== null && fresh.winner !== undefined ? fresh.winner : mine.winner,
    linescores: fresh.linescores && fresh.linescores.length ? fresh.linescores : mine.linescores,
  };
}

function boardDelay(items, now, live) {
  if (items.some((g) => g.status && g.status.state === 'in')) return live;
  const soon = items.some((g) => {
    if (!g.status || g.status.state !== 'pre') return false;
    const t = Date.parse(g.date);
    return !Number.isNaN(t) && t - now < START_WINDOW && now - t < 8 * 60 * MINUTE;
  });
  return soon ? SOON_MS : IDLE_MS;
}

function createScoreStream({ ds = realDs, env = process.env, now = () => Date.now() } = {}) {
  const enabled = String(env.LIVE_PUSH || '').toLowerCase() !== 'false';
  const maxClients = Number(env.LIVE_STREAM_MAX) > 0 ? Number(env.LIVE_STREAM_MAX) : 500;
  const LIVE_MS = liveMs(env);
  const clients = new Set();
  // sport key -> { games: Map(id -> {sig, game, at}), nextAt, lastWatched, busy, primed }
  const feeds = new Map();
  let ticker = null;
  let heartbeat = null;

  function feedFor(sport) {
    let feed = feeds.get(sport);
    if (!feed) {
      feed = { games: new Map(), nextAt: 0, lastWatched: now(), busy: false, primed: false };
      feeds.set(sport, feed);
    }
    return feed;
  }

  function send(client, event, data) {
    try {
      client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch (err) {
      drop(client);
    }
  }

  function broadcast(sport, games) {
    for (const client of clients) {
      if (client.sports.has(sport)) send(client, 'scores', { sport, games });
    }
  }

  // Checks one sport's board, remembers each game, and pushes the changes.
  async function check(sport, feed) {
    feed.busy = true;
    try {
      const board = await ds.getScoreboard({ sport, maxAgeMs: LIVE_MS - 1000 });
      const at = now();
      const items = [
        ...((board && board.games) || []).map((g) => [g, slimGame(g)]),
        ...((board && board.events) || []).map((e) => [e, slimEvent(e)]),
      ];
      const changed = [];
      for (const [raw, slim] of items) {
        const sig = signature(slim);
        const before = feed.games.get(slim.id);
        feed.games.set(slim.id, { sig, game: slim, at });
        if (feed.primed && (!before || before.sig !== sig)) changed.push(slim);
      }
      feed.primed = true;
      if (changed.length) {
        for (const g of changed) {
          if (g.event) continue;
          // The game page reads the summary; make its next load fetch anew.
          try { require('./espn').expireGameSummary(g.id, sport); } catch (e) { /* unknown sport */ }
        }
        broadcast(sport, changed);
      }
      feed.nextAt = at + boardDelay(items.map(([raw]) => raw), at, LIVE_MS);
    } catch (err) {
      feed.nextAt = now() + 30 * SECOND;
    } finally {
      feed.busy = false;
    }
  }

  function tick() {
    const t = now();
    const watched = new Set();
    for (const client of clients) client.sports.forEach((s) => watched.add(s));
    for (const [sport, feed] of feeds) {
      if (watched.has(sport)) feed.lastWatched = t;
      else if (t - feed.lastWatched > LINGER_MS) { feeds.delete(sport); continue; }
      else continue;
      if (!feed.busy && t >= feed.nextAt) check(sport, feed);
    }
    if (!clients.size && !feeds.size) stop();
  }

  function start() {
    if (ticker) return;
    // Timers made inside a request would carry its context (src/cache.js
    // marks stale reads on it); start them outside any request.
    const { requestContext } = require('./cache');
    requestContext.exit(() => {
      ticker = setInterval(tick, TICK_MS);
      heartbeat = setInterval(() => {
        for (const client of clients) {
          try { client.res.write(': ping\n\n'); } catch (e) { drop(client); }
        }
      }, HEARTBEAT_MS);
    });
    if (ticker.unref) ticker.unref();
    if (heartbeat.unref) heartbeat.unref();
  }

  function stop() {
    clearInterval(ticker);
    clearInterval(heartbeat);
    ticker = null;
    heartbeat = null;
  }

  function drop(client) {
    clients.delete(client);
  }

  // Express handler for GET /api/live/stream.
  function handler(req, res) {
    if (!enabled) return res.status(404).json({ error: 'Live push is turned off' });
    const keys = [...new Set(String(req.query.sports || req.query.sport || '').split(',').map((s) => s.trim()).filter(Boolean))];
    const sports = keys.map((k) => getSport(k)).filter(Boolean).map((s) => s.key).slice(0, MAX_SPORTS_PER_STREAM);
    if (!sports.length) return res.status(400).json({ error: 'sports must name at least one sport' });
    if (clients.size >= maxClients) {
      res.set('Retry-After', '60');
      return res.status(503).json({ error: 'Too many live connections' });
    }
    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // nginx and similar proxies: don't buffer the stream.
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    if (req.socket && req.socket.setTimeout) req.socket.setTimeout(0);
    const client = { res, sports: new Set(sports) };
    clients.add(client);
    res.write(`retry: 5000\nevent: hello\ndata: ${JSON.stringify({ sports, liveSeconds: LIVE_MS / SECOND })}\n\n`);
    for (const sport of sports) {
      const feed = feedFor(sport);
      feed.lastWatched = now();
    }
    start();
    const close = () => drop(client);
    req.on('close', close);
    res.on('error', close);
  }

  // Lays the newest pushed copy of each game over a scoreboard (status,
  // scores, situation), unless the board's own copy is further along.
  function overlayBoard(board, sport) {
    const feed = feeds.get(sport);
    if (!feed || !feed.games.size || !board || !Array.isArray(board.games)) return board;
    const t = now();
    let touched = false;
    const games = board.games.map((g) => {
      const hit = feed.games.get(String(g.id));
      if (!hit || hit.game.event || t - hit.at > OVERLAY_MS) return g;
      if (signature(slimGame(g)) === hit.sig || behind(hit.game, g)) return g;
      touched = true;
      return {
        ...g,
        status: hit.game.status || g.status,
        situation: hit.game.situation || g.situation,
        home: mergeTeam(g.home, hit.game.home),
        away: mergeTeam(g.away, hit.game.away),
      };
    });
    return touched ? { ...board, games } : board;
  }

  function stats() {
    return { enabled, clients: clients.size, sports: [...feeds.keys()] };
  }

  // Tests: run one round of checks now and wait for it.
  async function flush() {
    const jobs = [];
    for (const [sport, feed] of feeds) if (!feed.busy) jobs.push(check(sport, feed));
    await Promise.all(jobs);
  }

  function closeAll() {
    for (const client of clients) {
      try { client.res.end(); } catch (e) { /* already gone */ }
    }
    clients.clear();
    feeds.clear();
    stop();
  }

  return { handler, overlayBoard, stats, flush, closeAll, tick, enabled };
}

// The one the app uses.
const shared = createScoreStream();

module.exports = {
  createScoreStream,
  handler: (req, res) => shared.handler(req, res),
  overlayBoard: (board, sport) => shared.overlayBoard(board, sport),
  stats: () => shared.stats(),
  shared,
  signature,
  slimGame,
  boardDelay,
};
