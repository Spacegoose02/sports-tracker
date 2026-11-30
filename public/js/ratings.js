// Ratings & Projections page: power ratings, simulated season odds and the
// model's line next to Vegas. Data: GET /api/ratings?sport=&season=
// (src/ratings.js). Tab, sort, filters and season live in the link.
(function () {
  const el = CFB.el;
  const esc = CFB.esc;
  const params = new URLSearchParams(location.search);
  const TABS = ['ratings', 'odds', 'games', 'column', 'about'];
  const hashTab = location.hash.replace('#', '');
  const state = {
    tab: TABS.includes(hashTab) ? hashTab : 'ratings',
    season: /^\d{4}$/.test(params.get('season') || '') ? params.get('season') : '',
    conf: params.get('conf') || '',
    sort: params.get('sort') || '',
    dir: params.get('dir') === 'asc' ? 'asc' : (params.get('dir') === 'desc' ? 'desc' : ''),
    mine: params.get('mine') === '1',
    q: '',
  };
  let data = null;
  let seq = 0;

  function saveUrl() {
    const q = new URLSearchParams(location.search);
    const set = (k, v) => { if (v) q.set(k, v); else q.delete(k); };
    set('season', state.season);
    set('conf', state.conf);
    set('sort', state.sort);
    set('dir', state.sort ? state.dir : '');
    set('mine', state.mine ? '1' : '');
    history.replaceState(null, '', `${location.pathname}?${q}${state.tab !== 'ratings' ? `#${state.tab}` : ''}`);
  }

  const fmt = (v, digits = 1) => (v === null || v === undefined ? '–' : Number(v).toFixed(digits));
  const signed = (v) => (v === null || v === undefined ? '–' : `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}`);
  const pctText = (v) => {
    if (v === null || v === undefined) return '–';
    if (v >= 99.95) return '100%';
    if (v > 0 && v < 0.1) return '<0.1%';
    if (v > 99.9) return '>99.9%';
    return `${v.toFixed(1)}%`;
  };

  function teamCell(t) {
    const logo = t.logo ? `<img class="explorer-logo" src="${CFB.safeUrl(t.logo)}" alt="" loading="lazy" data-fallback="hide">` : '';
    return `<a class="team-link" href="${CFB.withSport(`/team.html?id=${encodeURIComponent(t.id)}`)}">${logo}${esc(t.name || t.abbreviation || '')}</a>`;
  }

  // Column sets per tab. `get` returns the sort value; higher is better
  // unless `asc` (ranks, where 1 is best).
  function columns() {
    const isCfb = CFB.sport().key === 'cfb';
    if (state.tab === 'odds') {
      return [
        { key: 'rank', label: 'Rk', get: (t) => t.rank, asc: true },
        { key: 'record', label: 'Record', get: (t) => (t.record ? t.record.w - t.record.l : null), html: (t) => (t.record ? `${t.record.w}-${t.record.l}${t.record.t ? `-${t.record.t}` : ''}` : '–') },
        { key: 'projWins', label: 'Proj W-L', title: 'Average final record across 10,000 simulated seasons', get: (t) => t.projWins, html: (t) => `${fmt(t.projWins)}-${fmt(t.projLosses)}` },
        { key: 'winOutPct', label: 'Win out', title: 'Chance to win every remaining game', get: (t) => t.winOutPct, html: (t) => (t.remaining ? pctText(t.winOutPct) : '–') },
        { key: 'titlePct', label: data.titleLabel || 'Title', title: isCfb ? 'Chance to win the conference title' : 'Chance to win the division', get: (t) => t.titlePct, html: (t) => pctText(t.titlePct), bar: true },
        { key: 'playoffPct', label: isCfb ? 'Make CFP' : 'Make playoffs', title: isCfb ? 'Chance to make the 12-team College Football Playoff' : 'Chance to make the playoffs', get: (t) => t.playoffPct, html: (t) => pctText(t.playoffPct), bar: true },
        data.hasFpi ? { key: 'fpiPlayoff', label: 'ESPN FPI', title: "ESPN FPI's playoff chance, for comparison", get: (t) => (t.fpi ? t.fpi.playoffPct : null), html: (t) => (t.fpi && t.fpi.playoffPct !== null ? pctText(t.fpi.playoffPct) : '–') } : null,
      ].filter(Boolean);
    }
    return [
      { key: 'rank', label: 'Rk', get: (t) => t.rank, asc: true },
      { key: 'rating', label: 'Rating', title: 'Points better than an average team on a neutral field', get: (t) => t.rating, html: (t) => `<strong>${signed(t.rating)}</strong>` },
      { key: 'offense', label: 'Off', title: 'Points scored above average', get: (t) => t.offense, html: (t) => `${signed(t.offense)} <small>${t.offenseRank}</small>` },
      { key: 'defense', label: 'Def', title: 'Points allowed below average', get: (t) => t.defense, html: (t) => `${signed(t.defense)} <small>${t.defenseRank}</small>` },
      { key: 'record', label: 'Record', get: (t) => (t.record ? t.record.w - t.record.l : null), html: (t) => (t.record ? `${t.record.w}-${t.record.l}${t.record.t ? `-${t.record.t}` : ''}` : '–') },
      { key: 'sos', label: 'SOS', title: 'Average rating of opponents so far (rank, hardest first)', get: (t) => t.sos, html: (t) => `${signed(t.sos)} <small>${t.sosRank || ''}</small>` },
      data.hasFpi ? { key: 'fpi', label: 'ESPN FPI', title: "ESPN's Football Power Index, for comparison", get: (t) => (t.fpi ? t.fpi.rating : null), html: (t) => (t.fpi ? `${signed(t.fpi.rating)} <small>${t.fpi.rank || ''}</small>` : '–') } : null,
    ].filter(Boolean);
  }

  function filteredTeams() {
    const mine = CFB.follows.ids();
    const q = state.q.trim().toLowerCase();
    return data.teams.filter((t) => (!state.conf || t.conference === state.conf)
      && (!state.mine || mine.has(String(t.id)))
      && (!q || `${t.name} ${t.abbreviation || ''}`.toLowerCase().includes(q)));
  }

  function renderTable(headId, bodyId) {
    const cols = columns();
    const col = cols.find((c) => c.key === state.sort) || cols[0];
    const dir = state.dir || (col.asc ? 'asc' : 'desc');
    const rows = filteredTeams().slice().sort((a, b) => {
      const va = col.get(a); const vb = col.get(b);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return (dir === 'asc' ? va - vb : vb - va) || a.rank - b.rank;
    });
    el(headId).innerHTML = `<tr>${cols.map((c, i) => {
      const sorted = c.key === col.key;
      const th = `<th class="${i ? 'num ' : ''}sortable${sorted ? ` sorted ${dir}` : ''}"${c.title ? ` title="${esc(c.title)}"` : ''}><button type="button" data-sort="${c.key}">${esc(c.label)}</button></th>`;
      return i === 0 ? `${th}<th class="sticky-col">Team</th>` : th;
    }).join('')}</tr>`;
    const mine = CFB.follows.ids();
    el(bodyId).innerHTML = rows.length ? rows.map((t) => `<tr${mine.has(String(t.id)) ? ' class="is-favorite-row"' : ''}>${cols.map((c, i) => {
      const value = c.html ? c.html(t) : esc(String(c.get(t) ?? '–'));
      const cls = `${i ? 'num' : ''}${c.key === col.key ? ' sorted' : ''}`;
      const bar = c.bar && c.get(t) ? ` style="--p:${Math.min(100, c.get(t))}%"` : '';
      const cell = `<td class="${cls.trim()}${c.bar ? ' pct-bar' : ''}"${bar}>${value}</td>`;
      return i === 0 ? `${cell}<td class="sticky-col">${teamCell(t)}${t.conference ? ` <small class="conf-tag">${esc(t.conference)}</small>` : ''}</td>` : cell;
    }).join('')}</tr>`).join('') : `<tr><td class="empty-note" colspan="${cols.length + 1}">No teams match.</td></tr>`;
  }

  function sideName(s) {
    return `${s.rank ? `<small>${s.rank}</small> ` : ''}${esc(s.shortName || s.name || s.abbreviation || '')}`;
  }

  function spreadText(g, homeSpread) {
    if (homeSpread === null || homeSpread === undefined) return '–';
    if (Math.abs(homeSpread) < 0.25) return 'Pick';
    const fav = homeSpread < 0 ? g.home : g.away;
    return `${esc(fav.abbreviation || fav.shortName || '')} -${Math.abs(homeSpread).toFixed(1)}`;
  }

  function renderGames() {
    const mine = CFB.follows.ids();
    const q = state.q.trim().toLowerCase();
    const games = data.upcoming.filter((g) => {
      const teams = [g.home, g.away];
      const ratedTeam = (s) => data.teams.find((t) => String(t.id) === String(s.id));
      return (!state.conf || teams.some((s) => { const t = ratedTeam(s); return t && t.conference === state.conf; }))
        && (!state.mine || teams.some((s) => mine.has(String(s.id))))
        && (!q || teams.some((s) => `${s.name} ${s.abbreviation || ''}`.toLowerCase().includes(q)));
    });
    if (!games.length) {
      el('gamesList').innerHTML = '<p class="empty-note">No upcoming games to show.</p>';
      return;
    }
    // Biggest disagreements with the book first, then games without a line.
    games.sort((a, b) => (b.edge === null ? -1 : Math.abs(b.edge)) - (a.edge === null ? -1 : Math.abs(a.edge)) || Date.parse(a.date) - Date.parse(b.date));
    el('gamesList').innerHTML = games.map((g) => {
      const leanSide = g.lean ? g[g.lean] : null;
      const winHome = g.homeWinPct;
      return `<a class="rating-game" href="${CFB.gameLink(g.id)}">
        <div class="rg-head"><span>${esc(CFB.fmtTime(g.date))}</span>${g.headline ? `<span class="rg-note">${esc(g.headline)}</span>` : ''}</div>
        <div class="rg-teams">
          <div class="rg-team">${g.away.logo ? `<img src="${CFB.safeUrl(g.away.logo)}" alt="" loading="lazy" data-fallback="hide">` : ''}<span>${sideName(g.away)}</span><b>${(100 - winHome).toFixed(0)}%</b></div>
          <div class="rg-team">${g.home.logo ? `<img src="${CFB.safeUrl(g.home.logo)}" alt="" loading="lazy" data-fallback="hide">` : ''}<span>${g.neutral ? 'vs ' : '@ '}${sideName(g.home)}</span><b>${winHome.toFixed(0)}%</b></div>
        </div>
        <div class="rg-bar" style="--p:${(100 - winHome).toFixed(1)}%" aria-hidden="true"></div>
        <dl class="rg-lines">
          <div><dt>Model</dt><dd>${spreadText(g, g.modelSpread)} <small>(${g.modelScore.away}-${g.modelScore.home})</small></dd></div>
          <div><dt>Vegas</dt><dd>${spreadText(g, g.vegasSpread)}</dd></div>
          <div><dt>Lean</dt><dd>${leanSide ? `<strong>${esc(leanSide.abbreviation || leanSide.shortName)}</strong> by ${Math.abs(g.edge).toFixed(1)}` : (g.vegasSpread === null ? 'No line' : 'Agrees')}</dd></div>
        </dl>
      </a>`;
    }).join('');
  }

  // Scrappy's weekly power rankings column (GET /api/power-rankings).
  let column = null;
  let columnLoading = false;
  async function loadColumn() {
    if (column || columnLoading) return;
    columnLoading = true;
    try {
      column = await CFB.getJson(CFB.withSport('/api/power-rankings'));
    } catch (err) {
      column = { error: err.message };
    }
    columnLoading = false;
    renderColumn();
  }

  function moveHtml(t) {
    if (!t.lastWeek) return '<span class="power-move">new</span>';
    const d = t.lastWeek - t.rank;
    if (!d) return '<span class="power-move">&ndash;</span>';
    return `<span class="power-move ${d > 0 ? 'up' : 'down'}">${d > 0 ? '&#9650;' : '&#9660;'} ${Math.abs(d)}</span>`;
  }

  function renderColumn() {
    const box = el('columnBody');
    if (!column) { box.innerHTML = '<p class="empty-note">Loading&hellip;</p>'; return; }
    if (column.error || !column.available) {
      box.innerHTML = `<p class="empty-note">${column.error ? `Couldn't load the power rankings: ${esc(column.error)}` : 'The power rankings start once games have been played.'}</p>`;
      return;
    }
    const teams = (column.data && column.data.teams) || [];
    const week = column.week ? new Date(`${column.week}T12:00:00Z`).toLocaleDateString([], { month: 'long', day: 'numeric' }) : '';
    const mine = CFB.follows.ids();
    box.innerHTML = `
      <div class="power-head">
        <img src="/img/scrappy-head.png" alt="" width="48" height="48">
        <div>
          <h2>${esc(column.headline || 'Power rankings')}</h2>
          <p>${esc(column.body || '')}</p>
          <p class="rank-foot">${week ? `Week of ${esc(week)}. ` : ''}Order from the Stat Scraps ratings; ${column.source === 'scrappy' ? 'words by Scrappy (AI), from the stats.' : 'notes from the stats.'}</p>
        </div>
      </div>
      <ol class="power-list">${teams.map((t) => `
        <li class="power-item${mine.has(String(t.id)) ? ' is-favorite-row' : ''}">
          <div class="power-rank">${t.rank}${moveHtml(t)}</div>
          <div>
            <div class="power-team">${t.logo ? `<img src="${CFB.safeUrl(t.logo)}" alt="" loading="lazy" data-fallback="hide">` : ''}<a class="team-link" href="${CFB.withSport(`/team.html?id=${encodeURIComponent(t.id)}`)}"><strong>${esc(t.name)}</strong></a><small>${esc([t.record, t.conference].filter(Boolean).join(' · '))}</small></div>
            <p>${esc(t.blurb || '')}</p>
          </div>
        </li>`).join('')}</ol>`;
  }

  function render() {
    TABS.forEach((t) => {
      el(`panel-${t}`).hidden = t !== state.tab;
      const btn = document.querySelector(`#ratingsTabs [data-tab="${t}"]`);
      btn.classList.toggle('active', t === state.tab);
      btn.setAttribute('aria-selected', t === state.tab ? 'true' : 'false');
      if (t === state.tab && btn.scrollIntoView) btn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    });
    el('ratingsBar').hidden = state.tab === 'about' || state.tab === 'column';
    if (state.tab === 'column') { loadColumn(); renderColumn(); }
    if (!data || !data.available) return;
    if (state.tab === 'ratings') renderTable('ratingsHead', 'ratingsBody');
    else if (state.tab === 'odds') renderTable('oddsHead', 'oddsBody');
    else if (state.tab === 'games') renderGames();
  }

  function fillConferences() {
    const confs = [...new Set(data.teams.map((t) => t.conference).filter(Boolean))].sort();
    el('confLabel').textContent = CFB.sport().key === 'nfl' ? 'Division' : 'Conference';
    el('confPick').innerHTML = `<option value="">All</option>${confs.map((c) => `<option value="${esc(c)}"${c === state.conf ? ' selected' : ''}>${esc(c)}</option>`).join('')}`;
    if (state.conf && !confs.includes(state.conf)) state.conf = '';
  }

  function seasonOptions() {
    const now = new Date();
    const latest = now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear();
    const years = [];
    for (let y = latest; y > latest - 5; y -= 1) years.push(String(y));
    el('seasonPick').innerHTML = years.map((y) => `<option value="${y}"${y === (state.season || String(latest)) ? ' selected' : ''}>${y}</option>`).join('');
  }

  async function load() {
    const mySeq = ++seq;
    el('ratingsMeta').textContent = 'Running the numbers…';
    try {
      const q = new URLSearchParams();
      if (state.season) q.set('season', state.season);
      const res = await CFB.getJson(CFB.withSport(`/api/ratings?${q}`));
      if (mySeq !== seq) return;
      data = res;
      if (!data.available) {
        el('ratingsMeta').textContent = '';
        const msg = '<tr><td class="empty-note">No games have been played this season yet. Ratings start after the first week.</td></tr>';
        el('ratingsBody').innerHTML = msg;
        el('oddsBody').innerHTML = msg;
        el('gamesList').innerHTML = '<p class="empty-note">No games have been played this season yet.</p>';
        render();
        return;
      }
      fillConferences();
      const updated = data.updated ? new Date(data.updated).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      el('ratingsMeta').textContent = `${data.season} season · ${data.gamesRated} games rated · ${data.gamesLeft} left to simulate · home field worth ${fmt(data.homeField)} points${updated ? ` · updated ${updated}` : ''}`;
      render();
    } catch (err) {
      if (mySeq !== seq) return;
      el('ratingsMeta').textContent = '';
      el('ratingsBody').innerHTML = `<tr><td class="empty-note">Couldn't load ratings: ${esc(err.message)}</td></tr>`;
    }
  }

  function wire() {
    document.querySelectorAll('#ratingsTabs [data-tab]').forEach((b) => b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      state.sort = '';
      state.dir = '';
      saveUrl();
      render();
    }));
    ['ratingsHead', 'oddsHead'].forEach((id) => el(id).addEventListener('click', (e) => {
      const b = e.target.closest('[data-sort]');
      if (!b) return;
      const col = columns().find((c) => c.key === b.dataset.sort);
      const def = col && col.asc ? 'asc' : 'desc';
      const current = state.sort === b.dataset.sort ? (state.dir || def) : null;
      state.sort = b.dataset.sort;
      state.dir = current ? (current === 'asc' ? 'desc' : 'asc') : def;
      saveUrl();
      render();
    }));
    el('confPick').addEventListener('change', (e) => { state.conf = e.target.value; saveUrl(); render(); });
    el('seasonPick').addEventListener('change', (e) => { state.season = e.target.value; saveUrl(); load(); });
    el('mineOnly').checked = state.mine;
    el('mineOnly').addEventListener('change', (e) => { state.mine = e.target.checked; saveUrl(); render(); });
    let timer;
    el('ratingsSearch').addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.q = e.target.value; render(); }, 150);
    });
    window.addEventListener('hashchange', () => {
      const t = location.hash.replace('#', '');
      if (TABS.includes(t) && t !== state.tab) { state.tab = t; render(); }
    });
  }

  CFB.loadSports().then(() => {
    CFB.initSportBar();
    const s = CFB.sport();
    if (!s.ratings) {
      el('ratingsBody').innerHTML = '<tr><td class="empty-note">Ratings and projections cover college football and the NFL. Pick one of those above.</td></tr>';
      el('ratingsBar').hidden = true;
      return;
    }
    el('pageTitle').textContent = `${s.shortLabel || s.label} Ratings & Projections`;
    document.title = `${s.label} Ratings & Projections · Stat Scraps`;
    el('mineOnly').parentElement.hidden = !CFB.follows.list().length;
    seasonOptions();
    wire();
    render();
    load();
  });
}());
