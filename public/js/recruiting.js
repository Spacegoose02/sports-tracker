// Recruiting & Transfer Portal page (college football only). News comes
// from /api/recruiting/news; the portal, top recruits and class rankings
// come from CollegeFootballData.com through /api/recruiting/*, which needs
// the server's CFBD_API_KEY.
(function () {
  const el = CFB.el;
  const esc = CFB.esc;
  const MAX_ROWS = 250;
  const state = { status: null, newsTopic: 'all', news: null, tracker: null, portal: null, players: null, teams: null, portalYear: null, playersYear: null };

  function timeAgo(iso) {
    if (!iso) return '';
    const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
  }

  const stars = (n) => (n ? `<span class="stars" title="${esc(n)}-star">${'&#9733;'.repeat(Math.min(Number(n), 5))}</span>` : '');
  const rating = (r) => (r === null || r === undefined ? '' : esc(r < 1.5 ? r.toFixed(4) : r.toFixed(2)));
  const minStars = (row, min) => !min || (Number(row.stars) || 0) >= Number(min);

  // Recruit and portal player profile links.
  function recruitHref(r, year) {
    const q = new URLSearchParams({ kind: 'recruit', year: String(year || r.year || '') });
    if (r.id) q.set('id', r.id);
    q.set('name', r.name);
    return `/recruit.html?${q.toString()}`;
  }
  function portalHref(p, year) {
    const q = new URLSearchParams({ kind: 'portal', year: String(year || ''), name: p.name });
    if (p.origin) q.set('from', p.origin);
    return `/recruit.html?${q.toString()}`;
  }
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');

  // ---- Followed teams ----------------------------------------------------
  // Follows store ESPN names ("Texas A&M Aggies"); the data uses school
  // names ("Texas A&M"). A follow matches a school when its name is the
  // school plus a mascot, and the next word isn't part of a longer school
  // name ("Texas" must not match "Texas State Bobcats").
  const SCHOOL_WORDS = /^(state|st\.?|tech|a&m|christian|southern|international|atlantic|poly|(\(.*\)))\b/i;
  function followNames() {
    return CFB.follows.list('cfb').map((t) => String(t.name || '').toLowerCase()).filter(Boolean);
  }
  function isMySchool(school, names) {
    if (!school) return false;
    const s = school.toLowerCase();
    return names.some((name) => {
      if (name === s) return true;
      if (!name.startsWith(`${s} `)) return false;
      return !SCHOOL_WORDS.test(name.slice(s.length + 1));
    });
  }

  // ---- Tabs ----------------------------------------------------------------
  const loaders = { news: loadNews, tracker: loadTracker, portal: loadPortal, players: loadPlayers, teams: loadTeams };
  function showTab(tab) {
    document.querySelectorAll('#recruitTabs .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
    if (history.replaceState) history.replaceState(null, '', `#${tab}`);
    if (!state[tab]) loaders[tab]();
  }

  function needsKeyHtml() {
    return `<div class="key-note">
      <strong>One step to turn this on.</strong>
      The transfer portal, top recruits and class rankings come from CollegeFootballData.com.
      Get a free API key at <a href="https://collegefootballdata.com/key" target="_blank" rel="noopener noreferrer">collegefootballdata.com/key</a>
      and set it as <code>CFBD_API_KEY</code> in the server's <code>.env</code> or Docker settings, then restart.
    </div>`;
  }

  function fillYears(select, current) {
    if (select.options.length) return;
    for (let y = current; y >= current - 4; y--) select.add(new Option(y, y));
  }

  function fillPositions(select, rows) {
    const keep = select.value;
    const positions = [...new Set(rows.map((r) => r.position).filter(Boolean))].sort();
    select.innerHTML = '<option value="">All positions</option>' + positions.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
    if (positions.includes(keep)) select.value = keep;
  }

  function fillEligibility(select, rows) {
    const keep = select.value;
    const values = [...new Set(rows.map((r) => r.eligibility).filter(Boolean))].sort();
    select.innerHTML = '<option value="">Any eligibility</option>' + values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    if (values.includes(keep)) select.value = keep;
  }

  async function fetchData(kind, yearSelect) {
    const year = yearSelect.value;
    const data = await CFB.getJson(`/api/recruiting/${kind}${year && yearSelect.dataset.touched ? `?year=${encodeURIComponent(year)}` : ''}`);
    if (String(yearSelect.value) !== String(data.year)) {
      if (![...yearSelect.options].some((o) => o.value === String(data.year))) yearSelect.add(new Option(data.year, data.year));
      yearSelect.value = data.year;
    }
    return data;
  }

  // ---- News ----------------------------------------------------------------
  async function loadNews() {
    const list = el('recruitNews');
    try {
      const data = await CFB.getJson('/api/recruiting/news');
      state.news = data.items || [];
      renderNews();
    } catch (err) {
      list.innerHTML = '<div class="empty-note">Could not load recruiting news right now.</div>';
    }
  }

  function renderNews() {
    const list = el('recruitNews');
    let items = state.news || [];
    if (state.newsTopic !== 'all') items = items.filter((i) => i.topic === state.newsTopic);
    if (!items.length) {
      list.innerHTML = '<div class="empty-note">No recent stories here. Check back soon.</div>';
      return;
    }
    list.innerHTML = items.map((item) => `
        <a class="news-item" href="${CFB.safeUrl(item.link)}" target="_blank" rel="noopener noreferrer">
          ${item.image ? `<img class="news-thumb" src="${CFB.safeUrl(item.image)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
          <div class="news-item-body">
            <div class="news-item-top">
              <span class="news-source">${esc(item.source)} &middot; ${item.topic === 'portal' ? 'Portal' : 'Recruiting'}</span>
              ${item.pubDate ? `<span class="news-time">${timeAgo(item.pubDate)}</span>` : ''}
            </div>
            <div class="news-title">${esc(item.title)}</div>
            ${item.summary && item.summary !== item.title ? `<div class="news-summary">${esc(item.summary)}</div>` : ''}
          </div>
        </a>`).join('');
  }

  // ---- Commitment tracker ----------------------------------------------------
  const MOVE_LABELS = {
    commit: 'Committed',
    flip: 'Flipped',
    decommit: 'Decommitted',
    portal_entry: 'Entered the portal',
    portal_commit: 'Portal commitment',
  };

  function windowLine(w, live) {
    if (!w) return '';
    const start = new Date(w.start);
    const end = new Date(new Date(w.end).getTime() - 1);
    const day = (d) => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    if (live) return `${w.label} is live through ${day(end)}`;
    return `${w.label} opens ${day(start)}`;
  }

  function renderLiveBanner(status) {
    const box = el('recruitLive');
    if (!status || (!status.live && !status.next)) { box.hidden = true; return; }
    box.hidden = false;
    box.classList.toggle('is-live', !!status.live);
    box.innerHTML = status.live
      ? `<span class="live-dot" aria-hidden="true"></span><strong>${esc(windowLine(status.live, true))}.</strong> Commitments and portal moves update here every few minutes.`
      : `<strong>${esc(windowLine(status.next, false))}.</strong> The Commitments tab goes live then.`;
  }

  async function loadTracker() {
    const body = el('trackerBody');
    if (!state.status.cfbd) { body.innerHTML = needsKeyHtml(); state.tracker = []; return; }
    try {
      const data = await CFB.getJson('/api/recruiting/moves?limit=300');
      state.tracker = data.moves || [];
      renderLiveBanner(data);
      renderTracker();
    } catch (err) {
      state.tracker = null;
      body.innerHTML = `<div class="empty-note">Could not load commitments: ${esc(err.message)}</div>`;
    }
  }

  function renderTracker() {
    if (!state.tracker) return;
    const kind = el('trackerKind').value;
    const starFloor = el('trackerStars').value;
    const mineOnly = el('trackerMine').checked;
    const names = followNames();
    const mine = (m) => isMySchool(m.toTeam, names) || isMySchool(m.fromTeam, names);
    const rows = state.tracker.filter((m) => (!kind || m.kind === kind) && minStars(m, starFloor) && (!mineOnly || mine(m)));
    if (!rows.length) {
      el('trackerBody').innerHTML = `<div class="empty-note">${state.tracker.length
        ? (mineOnly && !names.length ? 'Follow teams from their team pages to filter by them.' : 'No moves match.')
        : 'No moves yet. The tracker checks CollegeFootballData.com every few hours (every half hour while signing day or the portal window is live) and lists each new commitment, flip, decommitment and portal move here.'}</div>`;
      return;
    }
    el('trackerBody').innerHTML = `<ul class="move-list">${rows.slice(0, MAX_ROWS).map((m) => {
      const href = m.profile === 'portal' ? portalHref({ name: m.name, origin: m.fromTeam }, m.year) : recruitHref({ name: m.name }, m.year);
      let path;
      if (m.kind === 'commit') path = `to <span class="to-team">${esc(m.toTeam)}</span>`;
      else if (m.kind === 'flip') path = `from ${esc(m.fromTeam)} to <span class="to-team">${esc(m.toTeam)}</span>`;
      else if (m.kind === 'decommit') path = `from ${esc(m.fromTeam)}`;
      else if (m.kind === 'portal_entry') path = `from ${esc(m.fromTeam || '')}`;
      else path = `${esc(m.fromTeam || '')} to <span class="to-team">${esc(m.toTeam)}</span>`;
      const detail = [m.position, m.rank ? `No. ${m.rank} in ${m.year}` : null, m.school, m.hometown].filter(Boolean).map(esc).join(' &middot; ');
      return `<li class="move-item move-${esc(m.kind)}${mine(m) ? ' is-favorite-row' : ''}">
        <span class="move-kind">${esc(MOVE_LABELS[m.kind] || m.kind)}</span>
        <div class="move-body">
          <a class="recruit-link" href="${href}"><strong>${esc(m.name)}</strong></a> ${stars(m.stars)} ${path}
          ${detail ? `<div class="dim">${detail}</div>` : ''}
        </div>
        <span class="news-time">${timeAgo(m.detectedAt)}</span>
      </li>`;
    }).join('')}</ul>`;
  }

  // ---- Transfer portal -------------------------------------------------------
  async function loadPortal() {
    const body = el('portalBody');
    if (!state.status.cfbd) { body.innerHTML = needsKeyHtml(); state.portal = []; return; }
    body.innerHTML = '<div class="empty-note">Loading&hellip;</div>';
    try {
      const data = await fetchData('portal', el('portalYear'));
      state.portal = data.items || [];
      state.portalYear = data.year;
      fillPositions(el('portalPos'), state.portal);
      fillEligibility(el('portalElig'), state.portal);
      renderPortal();
    } catch (err) {
      state.portal = null;
      body.innerHTML = `<div class="empty-note">Could not load the transfer portal: ${esc(err.message)}</div>`;
    }
  }

  function renderPortal() {
    if (!state.portal) return;
    const q = el('portalSearch').value.trim().toLowerCase();
    const pos = el('portalPos').value;
    const status = el('portalStatus').value;
    const mineOnly = el('portalMine').checked;
    const starFloor = el('portalStars').value;
    const elig = el('portalElig').value;
    const sort = el('portalSort').value;
    const names = followNames();
    const rows = state.portal.filter((p) => {
      if (pos && p.position !== pos) return false;
      if (!minStars(p, starFloor)) return false;
      if (elig && p.eligibility !== elig) return false;
      if (status === 'open' && p.destination) return false;
      if (status === 'committed' && !p.destination) return false;
      if (mineOnly && !isMySchool(p.origin, names) && !isMySchool(p.destination, names)) return false;
      if (q && ![p.name, p.origin, p.destination].some((v) => v && v.toLowerCase().includes(q))) return false;
      return true;
    });
    if (sort === 'rating') rows.sort((a, b) => (b.rating || 0) - (a.rating || 0) || (b.stars || 0) - (a.stars || 0));
    else if (sort === 'name') rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const committed = state.portal.filter((p) => p.destination).length;
    const header = `<div class="recruit-count">${state.portal.length.toLocaleString()} players in the portal &middot; ${committed.toLocaleString()} committed &middot; showing ${Math.min(rows.length, MAX_ROWS).toLocaleString()}${rows.length > MAX_ROWS ? ` of ${rows.length.toLocaleString()}` : ''}</div>`;
    if (!rows.length) {
      el('portalBody').innerHTML = header + `<div class="empty-note">${mineOnly && !names.length ? 'Follow teams from their team pages to filter by them.' : 'No players match.'}</div>`;
      return;
    }
    el('portalBody').innerHTML = header + `
      <div class="table-wrap"><table class="data-table recruit-table">
        <thead><tr><th>Player</th><th>Pos</th><th>From</th><th>To</th><th>Rating</th><th>Elig.</th><th>Entered</th></tr></thead>
        <tbody>${rows.slice(0, MAX_ROWS).map((p) => {
          const mine = isMySchool(p.origin, names) || isMySchool(p.destination, names);
          return `<tr class="${mine ? 'is-favorite-row' : ''}">
            <td><a class="recruit-link" href="${portalHref(p, state.portalYear)}"><strong>${esc(p.name)}</strong></a></td>
            <td>${esc(p.position || '')}</td>
            <td>${esc(p.origin || '')}</td>
            <td>${p.destination ? `<span class="to-team">${esc(p.destination)}</span>` : '<span class="dim">Available</span>'}</td>
            <td>${stars(p.stars)} ${rating(p.rating)}</td>
            <td>${esc(p.eligibility || '')}</td>
            <td>${esc(fmtDate(p.transferDate))}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>`;
  }

  // ---- Top recruits ------------------------------------------------------------
  async function loadPlayers() {
    const body = el('playersBody');
    if (!state.status.cfbd) { body.innerHTML = needsKeyHtml(); state.players = []; return; }
    body.innerHTML = '<div class="empty-note">Loading&hellip;</div>';
    try {
      const data = await fetchData('players', el('playersYear'));
      state.players = data.items || [];
      state.playersYear = data.year;
      fillPositions(el('playersPos'), state.players);
      renderPlayers();
    } catch (err) {
      state.players = null;
      body.innerHTML = `<div class="empty-note">Could not load recruits: ${esc(err.message)}</div>`;
    }
  }

  function renderPlayers() {
    if (!state.players) return;
    const q = el('playersSearch').value.trim().toLowerCase();
    const pos = el('playersPos').value;
    const status = el('playersStatus').value;
    const mineOnly = el('playersMine').checked;
    const starFloor = el('playersStars').value;
    const names = followNames();
    const rows = state.players.filter((r) => {
      if (pos && r.position !== pos) return false;
      if (!minStars(r, starFloor)) return false;
      if (status === 'open' && r.committedTo) return false;
      if (status === 'committed' && !r.committedTo) return false;
      if (mineOnly && !isMySchool(r.committedTo, names)) return false;
      if (q && ![r.name, r.school, r.committedTo, r.state, r.city].some((v) => v && v.toLowerCase().includes(q))) return false;
      return true;
    });
    if (!rows.length) {
      el('playersBody').innerHTML = `<div class="empty-note">${mineOnly && !names.length ? 'Follow teams from their team pages to filter by them.' : 'No recruits match.'}</div>`;
      return;
    }
    el('playersBody').innerHTML = `
      <div class="table-wrap"><table class="data-table recruit-table">
        <thead><tr><th class="rank-cell">Rk</th><th>Player</th><th>Pos</th><th>High school</th><th>Rating</th><th>Size</th><th>Committed</th></tr></thead>
        <tbody>${rows.slice(0, MAX_ROWS).map((r) => `
          <tr class="${isMySchool(r.committedTo, names) ? 'is-favorite-row' : ''}">
            <td class="rank-cell">${esc(r.rank || '')}</td>
            <td><a class="recruit-link" href="${recruitHref(r, state.playersYear)}"><strong>${esc(r.name)}</strong></a></td>
            <td>${esc(r.position || '')}</td>
            <td>${esc(r.school || '')}${r.city || r.state ? `<div class="dim">${esc([r.city, r.state].filter(Boolean).join(', '))}</div>` : ''}</td>
            <td>${stars(r.stars)} ${rating(r.rating)}</td>
            <td>${r.height ? esc(`${Math.floor(r.height / 12)}'${Math.round(r.height % 12)}"`) : ''}${r.weight ? ` ${esc(r.weight)}` : ''}</td>
            <td>${r.committedTo ? `<span class="to-team">${esc(r.committedTo)}</span>` : '<span class="dim">Uncommitted</span>'}</td>
          </tr>`).join('')}</tbody>
      </table></div>`;
  }

  // ---- Class rankings -------------------------------------------------------------
  async function loadTeams() {
    const body = el('teamsBody');
    if (!state.status.cfbd) { body.innerHTML = needsKeyHtml(); state.teams = []; return; }
    body.innerHTML = '<div class="empty-note">Loading&hellip;</div>';
    try {
      const data = await fetchData('teams', el('teamsYear'));
      state.teams = data.items || [];
      const names = followNames();
      body.innerHTML = state.teams.length ? `
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th class="rank-cell">Rk</th><th>Team</th><th>Points</th></tr></thead>
          <tbody>${state.teams.map((t) => `
            <tr class="${isMySchool(t.team, names) ? 'is-favorite-row' : ''}">
              <td class="rank-cell">${esc(t.rank || '')}</td>
              <td><strong>${esc(t.team)}</strong></td>
              <td>${t.points !== null ? esc(t.points.toFixed(2)) : ''}</td>
            </tr>`).join('')}</tbody>
        </table></div>` : '<div class="empty-note">No class rankings for this year yet.</div>';
    } catch (err) {
      state.teams = null;
      body.innerHTML = `<div class="empty-note">Could not load class rankings: ${esc(err.message)}</div>`;
    }
  }

  // ---- Wiring --------------------------------------------------------------------
  function wire() {
    document.querySelectorAll('#recruitTabs .tab-btn').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
    el('recruitNewsFilter').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      state.newsTopic = btn.dataset.topic;
      el('recruitNewsFilter').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      renderNews();
    });
    ['trackerKind', 'trackerStars', 'trackerMine'].forEach((id) => el(id).addEventListener('input', renderTracker));
    ['portalSearch', 'portalPos', 'portalStatus', 'portalStars', 'portalElig', 'portalSort', 'portalMine'].forEach((id) => el(id).addEventListener('input', renderPortal));
    ['playersSearch', 'playersPos', 'playersStatus', 'playersStars', 'playersMine'].forEach((id) => el(id).addEventListener('input', renderPlayers));
    [['portalYear', loadPortal], ['playersYear', loadPlayers], ['teamsYear', loadTeams]].forEach(([id, fn]) => {
      el(id).addEventListener('change', () => { el(id).dataset.touched = '1'; fn(); });
    });
  }

  async function init() {
    // The shared header (main links, More menu, phone tab bar, account).
    CFB.loadSports().catch(() => {});
    try {
      state.status = await CFB.getJson('/api/recruiting/status');
    } catch (err) {
      state.status = { cfbd: false, defaultYear: new Date().getFullYear() };
    }
    el('sourceNote').textContent = `College Football · Class of ${state.status.defaultYear}`;
    renderLiveBanner(state.status);
    ['portalYear', 'playersYear', 'teamsYear'].forEach((id) => fillYears(el(id), state.status.defaultYear));
    wire();
    window.addEventListener('hashchange', () => {
      const tab = location.hash.replace('#', '');
      if (loaders[tab]) showTab(tab);
    });
    const start = location.hash.replace('#', '');
    // While signing day or the portal window is live, open on the tracker
    // and keep it fresh.
    showTab(loaders[start] ? start : (state.status.live && state.status.cfbd ? 'tracker' : 'news'));
    if (state.status.live && state.status.cfbd) {
      setInterval(() => { if (!document.hidden) loadTracker(); }, 2 * 60 * 1000);
    }
  }

  init();
})();
