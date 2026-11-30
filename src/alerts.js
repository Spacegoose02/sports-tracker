// Game alerts: a push notification when a followed team's game starts and
// when it ends, and (opt-in) on every score by a followed team, a close
// finish or a brewing upset in any game of a sport the person follows, a
// top 10 team losing, a followed team's line moving 3+ points, a new AP or
// CFP poll, and commitments and portal moves for followed CFB teams. Every minute the poller reads the current scoreboard of
// each sport someone follows a team in (one cached ESPN call per sport and
// division), and notifies the followers of any game that changed state.
//
// The alerts_sent table records each alert, so a restart never repeats
// one. To avoid a burst of stale alerts after downtime, a start alert only
// goes out within START_WINDOW_MS of kickoff, and a final alert only for a
// game this server saw live (or already sent the start alert for).

const ds = require('./datasource');
const db = require('./db');
const push = require('./push');
const { getSport } = require('./sports');
const drama = require('./drama');
const { matchesSchool } = require('./schools');
const KidsCore = require('../public/js/kids-core.js');

const POLL_MS = 60 * 1000;
const START_WINDOW_MS = 45 * 60 * 1000;
// A line move worth an alert, in points, and how far ahead to watch.
const LINE_MOVE = 3;
const LINE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
// A final is only news for a few hours (no stale alerts after downtime).
const FINAL_FRESH_MS = 6 * 60 * 60 * 1000;
// New polls come out weekly; checking every 10 minutes is plenty.
const RANKINGS_EVERY_MS = 10 * 60 * 1000;

// The first spread seen for each upcoming game, when ESPN doesn't give
// the opening line, so a restart doesn't lose the starting point.
db.connection.exec(`
  CREATE TABLE IF NOT EXISTS line_watch (
    sport TEXT NOT NULL,
    game_id TEXT NOT NULL,
    first_spread REAL NOT NULL,
    first_seen TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (sport, game_id)
  );
`);

const seenLive = new Set();
// Last score seen for each live game, for score alerts.
const lastScores = new Map();

function teamLabel(team) {
  return (team && (team.shortName || team.name || team.abbreviation)) || 'TBD';
}

function gameUrl(sportKey, game) {
  return `/game.html?id=${encodeURIComponent(game.id)}&source=espn&sport=${encodeURIComponent(sportKey)}`;
}

function alertPayload(sportKey, game, kind) {
  const sport = getSport(sportKey);
  const away = game.away || {};
  const home = game.home || {};
  if (kind === 'start') {
    return {
      title: `${teamLabel(away)} at ${teamLabel(home)} has started`,
      body: [sport && sport.label, game.broadcast ? `On ${game.broadcast}` : null].filter(Boolean).join(' · '),
      url: gameUrl(sportKey, game),
      tag: `${sportKey}-${game.id}`,
    };
  }
  const score = (t) => (t.score !== null && t.score !== undefined ? ` ${t.score}` : '');
  return {
    title: `Final: ${teamLabel(away)}${score(away)}, ${teamLabel(home)}${score(home)}`,
    body: (game.status && game.status.detail && game.status.detail !== 'Final') ? game.status.detail : (sport ? sport.label : ''),
    url: gameUrl(sportKey, game),
    tag: `${sportKey}-${game.id}`,
  };
}

// What to shout for a score, from the kids' celebration words
// ("TOUCHDOWN!", "GOAL!", "RUN SCORES!").
function scoreLabel(sportKey, points) {
  return KidsCore.celebrationLabel(sportKey, points);
}

function scorePayload(sportKey, game, team, points) {
  const away = game.away || {};
  const home = game.home || {};
  const line = `${teamLabel(away)} ${away.score}, ${teamLabel(home)} ${home.score}`;
  const when = game.status && (game.status.shortDetail || game.status.detail);
  return {
    title: `${scoreLabel(sportKey, points)} ${teamLabel(team)}`,
    body: [line, when].filter(Boolean).join(' · '),
    url: gameUrl(sportKey, game),
    tag: `${sportKey}-${game.id}-score`,
  };
}

function closePayload(sportKey, game) {
  const away = game.away || {};
  const home = game.home || {};
  return {
    title: `Close one: ${teamLabel(away)} ${away.score}, ${teamLabel(home)} ${home.score}`,
    body: [game.status && (game.status.shortDetail || game.status.detail), game.broadcast ? `On ${game.broadcast}` : null].filter(Boolean).join(' · '),
    url: gameUrl(sportKey, game),
    tag: `${sportKey}-${game.id}-close`,
  };
}

function upsetPayload(sportKey, game, victim) {
  const away = game.away || {};
  const home = game.home || {};
  const rank = victim && victim.curatedRank ? `No. ${victim.curatedRank} ` : '';
  return {
    title: `Upset alert: ${rank}${teamLabel(victim)} is losing`,
    body: [`${teamLabel(away)} ${away.score}, ${teamLabel(home)} ${home.score}`, game.status && game.status.shortDetail, game.broadcast ? `On ${game.broadcast}` : null].filter(Boolean).join(' · '),
    url: gameUrl(sportKey, game),
    tag: `${sportKey}-${game.id}-upset`,
  };
}

// ---- Top 10 upsets ---------------------------------------------------------

// The top 10 team that lost a final to an unranked team or one ranked at
// least five spots lower, with the winner, or null.
function top10Upset(game) {
  if (!game || !game.status || game.status.state !== 'post' || !game.home || !game.away) return null;
  const h = Number(game.home.score);
  const a = Number(game.away.score);
  if (!Number.isFinite(h) || !Number.isFinite(a) || h === a || game.home.score === null || game.away.score === null) return null;
  const [loser, winner] = h < a ? [game.home, game.away] : [game.away, game.home];
  const lr = drama.rankOf(loser);
  const wr = drama.rankOf(winner);
  if (!lr || lr > 10) return null;
  if (wr && wr - lr < 5) return null;
  return { loser, winner };
}

function upset10Payload(sportKey, game, { loser, winner }) {
  const away = game.away || {};
  const home = game.home || {};
  const wr = drama.rankOf(winner);
  return {
    title: `Upset! ${wr ? `No. ${wr}` : 'Unranked'} ${teamLabel(winner)} beats No. ${drama.rankOf(loser)} ${teamLabel(loser)}`,
    body: `Final: ${teamLabel(away)} ${away.score}, ${teamLabel(home)} ${home.score}`,
    url: gameUrl(sportKey, game),
    tag: `${sportKey}-${game.id}-upset10`,
  };
}

// ---- Line moves --------------------------------------------------------------

// "Hokies -7", "Seminoles -3.5" or "Pick'em", from the home spread.
function spreadText(game, homeSpread) {
  if (homeSpread === 0) return "Pick'em";
  const fav = homeSpread < 0 ? game.home : game.away;
  return `${teamLabel(fav)} -${Math.abs(homeSpread)}`;
}

// { from, to } when a game's spread has moved LINE_MOVE points or more
// from its opening line (ESPN's, or the first one this server saw).
function lineMove(sportKey, game) {
  const odds = game.odds;
  const now = odds && Number(odds.homeSpread);
  if (!odds || odds.homeSpread === null || odds.homeSpread === undefined || !Number.isFinite(now)) return null;
  let open = odds.open && odds.open.homeSpread;
  if (open === null || open === undefined || !Number.isFinite(Number(open))) {
    db.connection.prepare('INSERT OR IGNORE INTO line_watch (sport, game_id, first_spread) VALUES (?, ?, ?)').run(sportKey, String(game.id), now);
    open = db.connection.prepare('SELECT first_spread FROM line_watch WHERE sport = ? AND game_id = ?').get(sportKey, String(game.id)).first_spread;
  }
  open = Number(open);
  return Math.abs(now - open) >= LINE_MOVE ? { from: open, to: now } : null;
}

function linePayload(sportKey, game, move) {
  const away = game.away || {};
  const home = game.home || {};
  return {
    title: `Line move: ${teamLabel(away)} at ${teamLabel(home)}`,
    body: `Now ${spreadText(game, move.to)}, opened ${spreadText(game, move.from)}`,
    url: gameUrl(sportKey, game),
    tag: `${sportKey}-${game.id}-line`,
  };
}

async function deliver(sportKey, game, teamIds, kind, payload, send, sent, dedupeKind = kind) {
  if (!db.markAlertSent(sportKey, game.id, dedupeKind)) return;
  const recipients = db.alertRecipients(sportKey, teamIds, kind);
  if (recipients.length) await send(recipients, payload);
  sent.push({ gameId: String(game.id), kind, recipients: recipients.length });
}

// Works out which alerts a scoreboard calls for and sends them. Exposed
// for tests; `send` defaults to web push.
async function checkGames(sportKey, games, followedIds, { now = Date.now(), send = push.sendToSubscriptions } = {}) {
  const sent = [];
  for (const game of games) {
    if (!game || !game.id || !game.status) continue;
    const teamIds = [game.home && game.home.id, game.away && game.away.id].filter(Boolean).map(String);
    const key = `${sportKey}:${game.id}`;
    const state = game.status.state;

    // A top 10 team losing: any game of a followed sport, while fresh.
    if (state === 'post' && now - Date.parse(game.date || 0) < FINAL_FRESH_MS) {
      const upset = top10Upset(game);
      if (upset && !db.alertSent(sportKey, game.id, 'upset10')) {
        await deliver(sportKey, game, teamIds, 'upset10', upset10Payload(sportKey, game, upset), send, sent);
      }
    }

    // Close finishes and upsets: any game of a followed sport.
    if (state === 'in') {
      if (drama.isCloseFinish(game, sportKey) && !db.alertSent(sportKey, game.id, 'close')) {
        await deliver(sportKey, game, teamIds, 'close', closePayload(sportKey, game), send, sent);
      }
      const victim = drama.isUpsetBrewing(game, sportKey);
      if (victim && !db.alertSent(sportKey, game.id, 'upset')) {
        await deliver(sportKey, game, teamIds, 'upset', upsetPayload(sportKey, game, victim), send, sent);
      }
    }

    if (!teamIds.some((id) => followedIds.has(id))) continue;

    // A followed team's line moving before kickoff, once per game.
    if (state === 'pre' && game.odds && Date.parse(game.date || 0) - now < LINE_WINDOW_MS && !db.alertSent(sportKey, game.id, 'line')) {
      const move = lineMove(sportKey, game);
      if (move) await deliver(sportKey, game, teamIds, 'line', linePayload(sportKey, game, move), send, sent);
    }

    // Every score by a followed team (not basketball, which scores every
    // few seconds). Only for a score change this server saw happen, so a
    // restart mid-game stays quiet.
    if (state === 'in' && KidsCore.celebratesEveryScore(sportKey)) {
      const before = lastScores.get(key);
      const nowScores = { home: Number(game.home && game.home.score), away: Number(game.away && game.away.score) };
      lastScores.set(key, nowScores);
      if (before) {
        for (const side of ['away', 'home']) {
          const team = game[side];
          const points = nowScores[side] - before[side];
          if (!team || !followedIds.has(String(team.id)) || !(points > 0)) continue;
          const dedupe = `score:${nowScores.away}-${nowScores.home}`;
          await deliver(sportKey, game, [String(team.id)], 'score', scorePayload(sportKey, game, team, points), send, sent, dedupe);
        }
      }
    } else if (state === 'post') {
      lastScores.delete(key);
    }

    let kind = null;
    if (state === 'in') {
      const startedAgo = now - Date.parse(game.date || 0);
      const wasLive = seenLive.has(key);
      seenLive.add(key);
      if (!wasLive && startedAgo < START_WINDOW_MS && !db.alertSent(sportKey, game.id, 'start')) kind = 'start';
    } else if (state === 'post' && (seenLive.has(key) || db.alertSent(sportKey, game.id, 'start'))) {
      seenLive.delete(key);
      if (!db.alertSent(sportKey, game.id, 'end')) kind = 'end';
    }
    if (!kind) continue;
    await deliver(sportKey, game, teamIds, kind, alertPayload(sportKey, game, kind), send, sent);
  }
  return sent;
}

// ---- New polls --------------------------------------------------------------

// The polls worth an alert: the AP poll and the College Football Playoff
// rankings (and the AP poll in college basketball).
function alertPolls(rankings) {
  return ((rankings && rankings.polls) || []).filter((p) => p && p.ranks && p.ranks.length
    && /\bAP\b|playoff/i.test(`${p.name || ''} ${p.shortName || ''}`));
}

function pollTitle(poll) {
  return /playoff/i.test(`${poll.name} ${poll.shortName}`) ? 'College Football Playoff rankings' : (poll.shortName || poll.name || 'Poll');
}

// The notification for one person: where their teams landed, or the top
// three when none of them is ranked.
function rankingsPayload(sportKey, rankings, poll, teamIds) {
  const mine = poll.ranks.filter((r) => r.team && teamIds.has(String(r.team.id)));
  const move = (r) => {
    if (r.isNew) return ' (new)';
    if (r.movement > 0) return ` (up ${r.movement})`;
    if (r.movement < 0) return ` (down ${-r.movement})`;
    return '';
  };
  const lines = mine.length
    ? mine.slice(0, 4).map((r) => `No. ${r.rank} ${r.team.shortName || r.team.name}${move(r)}`)
    : poll.ranks.slice(0, 3).map((r) => `No. ${r.rank} ${r.team && (r.team.shortName || r.team.name)}`);
  return {
    title: `${pollTitle(poll)} ${/rankings$/i.test(pollTitle(poll)) ? 'are' : 'is'} out${rankings.week ? ` · Week ${rankings.week}` : ''}`,
    body: lines.join(', '),
    url: `/rankings.html?sport=${encodeURIComponent(sportKey)}`,
    tag: `${sportKey}-rankings-${poll.id || poll.shortName}`,
  };
}

// Sends a rankings alert the first time a new AP or CFP poll shows up. The
// first poll seen after an install is only recorded.
async function checkRankings(sportKey, rankings, { send = push.sendToSubscriptions } = {}) {
  const sent = [];
  for (const poll of alertPolls(rankings)) {
    const id = `poll:${rankings.season || ''}:${rankings.week || ''}:${poll.id || poll.shortName}`;
    if (db.alertSent(sportKey, id, 'rankings')) continue;
    const quiet = !db.anyAlertSent(sportKey, 'rankings');
    if (!db.markAlertSent(sportKey, id, 'rankings') || quiet) continue;
    const byUser = new Map();
    db.alertRecipients(sportKey, [], 'rankings').forEach((r) => {
      if (!byUser.has(r.userId)) byUser.set(r.userId, []);
      byUser.get(r.userId).push(r);
    });
    for (const [userId, subs] of byUser) {
      const teamIds = new Set(db.listFollows(userId).filter((f) => f.sport === sportKey).map((f) => String(f.id)));
      await send(subs, rankingsPayload(sportKey, rankings, poll, teamIds));
    }
    sent.push({ poll: id, users: byUser.size });
  }
  return sent;
}

// ---- Commitments and portal moves --------------------------------------------

const starText = (n) => (n ? `${n}-star ` : '');

function movePayload(m) {
  const who = `${starText(m.stars)}${m.position ? `${m.position} ` : ''}${m.name}`;
  const q = new URLSearchParams({ kind: m.kind.startsWith('portal') ? 'portal' : 'recruit', year: String(m.year), name: m.name });
  if (m.kind.startsWith('portal') && m.fromTeam) q.set('from', m.fromTeam);
  const titles = {
    commit: `Commitment: ${who} to ${m.toTeam}`,
    flip: `Flip: ${who} from ${m.fromTeam} to ${m.toTeam}`,
    decommit: `Decommitment: ${who} from ${m.fromTeam}`,
    portal_entry: `Portal: ${m.fromTeam} ${who} entered the transfer portal`,
    portal_commit: `Portal: ${who} (from ${m.fromTeam}) commits to ${m.toTeam}`,
  };
  const detail = m.kind.startsWith('portal')
    ? 'Transfer portal'
    : [m.rank ? `No. ${m.rank} in the class of ${m.year}` : `Class of ${m.year}`, m.school, m.hometown].filter(Boolean).join(' · ');
  return { title: titles[m.kind] || `${m.name}: ${m.kind}`, body: detail, url: `/recruit.html?${q.toString()}`, tag: `recruiting-${m.kind}-${m.name}` };
}

// Tells each person who turned on recruiting alerts about the moves that
// touch their followed college football teams. More than three at once
// become one summary, so a busy signing day doesn't bury the phone.
async function recruitingAlerts(moves, { send = push.sendToSubscriptions } = {}) {
  if (!moves || !moves.length) return [];
  const byUser = new Map();
  db.alertRecipients('cfb', [], 'recruiting').forEach((r) => {
    if (!byUser.has(r.userId)) byUser.set(r.userId, []);
    byUser.get(r.userId).push(r);
  });
  const sent = [];
  for (const [userId, subs] of byUser) {
    const names = db.listFollows(userId).filter((f) => f.sport === 'cfb').map((f) => f.name).filter(Boolean);
    const mine = moves.filter((m) => names.some((n) => matchesSchool(m.toTeam, n) || matchesSchool(m.fromTeam, n)));
    if (!mine.length) continue;
    if (mine.length > 3) {
      const gains = mine.filter((m) => m.kind === 'commit' || m.kind === 'flip' || m.kind === 'portal_commit').length;
      await send(subs, {
        title: `${mine.length} recruiting moves for your teams`,
        body: `${gains} commitment${gains === 1 ? '' : 's'} and ${mine.length - gains} departure${mine.length - gains === 1 ? '' : 's'} or portal entr${mine.length - gains === 1 ? 'y' : 'ies'}`,
        url: '/recruiting.html#tracker',
        tag: 'recruiting-summary',
      });
    } else {
      for (const m of mine) await send(subs, movePayload(m));
    }
    sent.push({ userId, moves: mine.length });
  }
  return sent;
}

const lastRankingsCheck = new Map();

// CFB FCS teams live in a second division (groups=81), so poll every
// division a sport has. Unused divisions just return games nobody follows.
async function pollOnce(opts = {}) {
  const bySport = db.followedTeamsBySport();
  for (const [sportKey, teamIds] of bySport) {
    const sport = getSport(sportKey);
    if (!sport || sport.teams === false) continue;
    const groups = sport.groups && sport.groups.length ? sport.groups.map((g) => g.value) : [undefined];
    for (const group of groups) {
      try {
        const board = await ds.getScoreboard({ sport: sportKey, groups: group });
        await checkGames(sportKey, board.games || [], teamIds, opts);
      } catch (err) {
        console.warn(`[alerts] ${sportKey} scoreboard failed:`, err.message);
      }
    }
    if (sport.rankings && Date.now() - (lastRankingsCheck.get(sportKey) || 0) >= RANKINGS_EVERY_MS) {
      lastRankingsCheck.set(sportKey, Date.now());
      try {
        await checkRankings(sportKey, await ds.getRankings({ sport: sportKey }), opts);
      } catch (err) {
        console.warn(`[alerts] ${sportKey} rankings failed:`, err.message);
      }
    }
  }
}

function start({ logger = console } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await pollOnce();
    } catch (err) {
      logger.warn('[alerts] poll failed:', err.message);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, POLL_MS);
  timer.unref();
  setTimeout(tick, 5000).unref();
  return () => clearInterval(timer);
}

module.exports = {
  start,
  pollOnce,
  checkGames,
  checkRankings,
  recruitingAlerts,
  alertPayload,
  movePayload,
  top10Upset,
  seenLive,
  lastScores,
  START_WINDOW_MS,
};
