// Stat Explorer: every player or team in the league with every stat of
// one category as sortable columns. Filters (conference, position, games,
// my teams, search) and the sort live in the link, so a table can be
// shared. Data: GET /api/explorer?sport=&view=&group=&season=
(function () {
  const el = CFB.el;
  const esc = CFB.esc;
  const PAGE = 100;
  const params = new URLSearchParams(location.search);
  const state = {
    view: params.get('view') === 'teams' ? 'teams' : 'players',
    group: params.get('group') || '',
    season: /^\d{4}$/.test(params.get('season') || '') ? params.get('season') : '',
    sort: params.get('sort') || '',
    dir: params.get('dir') === 'asc' ? 'asc' : 'desc',
    conf: params.get('conf') || '',
    pos: params.get('pos') || '',
    minGames: Number(params.get('min')) || 0,
    mine: params.get('mine') === '1',
    q: '',
    showAll: false,
  };
  let data = null;
  let seq = 0;

  function saveUrl() {
    const q = new URLSearchParams(location.search);
    const set = (k, v) => { if (v) q.set(k, v); else q.delete(k); };
    set('view', state.view === 'teams' ? 'teams' : '');
    set('group', state.group);
    set('season', state.season);
    set('sort', state.sort);
    set('dir', state.dir === 'asc' ? 'asc' : '');
    set('conf', state.conf);
    set('pos', state.view === 'players' ? state.pos : '');
    set('min', state.view === 'players' && state.minGames ? String(state.minGames) : '');
    set('mine', state.mine ? '1' : '');
    history.replaceState(null, '', `${location.pathname}?${q}`);
  }

  // Stats where a smaller number is better sort ascending first.
  const LOWER_FIRST = /interception|fumble|sack|allowed|era|whip|loss|turnover|penalt|bogey|against|walks/i;

  function defaultDir(col, view, group) {
    if (!col) return 'desc';
    const opp = view === 'teams' && /-opp$/.test(group);
    let lower = LOWER_FIRST.test(col.key) || LOWER_FIRST.test(col.name);
    if (/^(sacks)$/.test(col.key) && view === 'players' && group === 'defense') lower = false;
    if (opp) lower = !lower;
    return lower ? 'asc' : 'desc';
  }

  function seasonOptions() {
    const now = new Date();
    const s = CFB.sport();
    // Football seasons are named for the fall they start in; ESPN names
    // basketball and hockey seasons for the year they end in.
    let latest = now.getFullYear();
    if (s.schedule === 'week') latest = now.getMonth() < 6 ? latest - 1 : latest;
    else if (s.kind === 'basketball' || s.kind === 'hockey') latest = now.getMonth() >= 8 ? latest + 1 : latest;
    else latest = now.getMonth() < 2 ? latest - 1 : latest;
    const label = (y) => (s.schedule === 'week' || s.kind === 'baseball' ? String(y) : `${y - 1}-${String(y).slice(2)}`);
    return [`<option value="">Current</option>`].concat(Array.from({ length: 5 }, (_, i) => latest - 1 - i).map((y) => `<option value="${y}">${label(y)}</option>`)).join('');
  }

  async function load() {
    const mine = ++seq;
    el('explorerBody').innerHTML = '<tr><td class="empty-note">Loading&hellip;</td></tr>';
    const q = new URLSearchParams({ view: state.view });
    if (state.group) q.set('group', state.group);
    if (state.season) q.set('season', state.season);
    try {
      const res = await CFB.getJson(CFB.withSport(`/api/explorer?${q}`));
      if (mine !== seq) return;
      data = res;
      state.group = res.group;
      if (!res.columns.some((c) => c.key === state.sort)) {
        // Default sort: the category's headline stat (yards, points...).
        const pref = res.columns.find((c) => /^(passingYards|rushingYards|receivingYards|totalTackles|interceptions|avgPoints|points|avg|ERA|totalPointsPerGame|yardsPerGame|fieldGoalsMade|goals)$/.test(c.key));
        state.sort = (pref || res.columns[0] || {}).key || '';
        state.dir = defaultDir(pref || res.columns[0], state.view, state.group);
      }
      renderControls();
      render();
    } catch (err) {
      if (mine !== seq) return;
      el('explorerHead').innerHTML = '';
      el('explorerBody').innerHTML = `<tr><td class="empty-note">${esc(err.message || 'Could not load stats.')}</td></tr>`;
    }
  }

  function renderControls() {
    document.querySelectorAll('#viewToggle button').forEach((b) => {
      const on = b.dataset.view === state.view;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    el('groupPick').innerHTML = (data.groups || []).map((g) => `<option value="${esc(g.key)}"${g.key === state.group ? ' selected' : ''}>${esc(g.label)}</option>`).join('');
    const confs = [...new Set(data.rows.map((r) => r.conference).filter(Boolean))].sort();
    el('confPick').innerHTML = `<option value="">All</option>${confs.map((c) => `<option${c === state.conf ? ' selected' : ''}>${esc(c)}</option>`).join('')}`;
    el('confPick').parentElement.hidden = !confs.length;
    const players = state.view === 'players';
    const positions = players ? [...new Set(data.rows.map((r) => r.position).filter(Boolean))].sort() : [];
    el('posPick').innerHTML = `<option value="">All</option>${positions.map((p) => `<option${p === state.pos ? ' selected' : ''}>${esc(p)}</option>`).join('')}`;
    el('posPick').parentElement.hidden = !positions.length;
    el('minGames').parentElement.hidden = !players || !data.rows.some((r) => r.games);
    el('minGames').value = String(state.minGames);
    el('mineOnly').checked = state.mine;
    el('mineOnly').parentElement.hidden = !CFB.follows.list().length;
    el('pageTitle').textContent = `${CFB.sport().shortLabel || CFB.sport().label} Stat Explorer`;
    document.title = `${CFB.sport().label} Stat Explorer · Stat Scraps`;
    el('sourceNote').textContent = `${data.season ? `${data.season} season` : 'This season'} · ${players ? 'players' : 'teams'}`;
  }

  function filteredRows() {
    const mineIds = CFB.follows.ids();
    const q = state.q.trim().toLowerCase();
    const col = data.columns.findIndex((c) => c.key === state.sort);
    let rows = data.rows.filter((r) => {
      if (state.conf && r.conference !== state.conf) return false;
      if (state.view === 'players') {
        if (state.pos && r.position !== state.pos) return false;
        if (state.minGames && (r.games || 0) < state.minGames) return false;
      }
      const teamId = state.view === 'players' ? r.team && r.team.id : r.id;
      if (state.mine && !mineIds.has(String(teamId))) return false;
      if (q) {
        const hay = [r.name, r.abbreviation, r.team && r.team.name, r.team && r.team.abbreviation].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (col >= 0) {
      const sign = state.dir === 'asc' ? 1 : -1;
      rows = rows.slice().sort((a, b) => {
        const x = a.values[col];
        const y = b.values[col];
        if (x === null && y === null) return 0;
        if (x === null) return 1;
        if (y === null) return -1;
        return (x - y) * sign;
      });
    }
    return { rows, col, mineIds };
  }

  function render() {
    const { rows, col, mineIds } = filteredRows();
    const players = state.view === 'players';
    const cols = data.columns;
    const head = `<tr>
      <th class="rank-cell">#</th>
      <th class="sticky-col">${players ? 'Player' : 'Team'}</th>
      ${players ? '<th>Team</th><th>Pos</th>' : ''}
      ${rows.some((r) => r.conference) ? '<th>Conf</th>' : ''}
      ${players && rows.some((r) => r.games) ? '<th>GP</th>' : ''}
      ${cols.map((c, i) => `<th class="num sortable${i === col ? ` sorted ${state.dir}` : ''}" data-col="${esc(c.key)}" title="${esc(c.name)}${c.description && c.description !== c.name ? `: ${esc(c.description)}` : ''}" aria-sort="${i === col ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button">${esc(c.label)}</button></th>`).join('')}
    </tr>`;
    el('explorerHead').innerHTML = head;
    const showConf = rows.some((r) => r.conference);
    const showGp = players && rows.some((r) => r.games);
    const shown = state.showAll ? rows : rows.slice(0, PAGE);
    // Ties share a rank.
    let lastVal;
    let lastRank = 0;
    el('explorerBody').innerHTML = shown.length ? shown.map((r, i) => {
      const v = col >= 0 ? r.values[col] : null;
      const rank = i === 0 || v !== lastVal ? i + 1 : lastRank;
      lastVal = v;
      lastRank = rank;
      const teamId = players ? r.team && r.team.id : r.id;
      const isMine = teamId && mineIds.has(String(teamId));
      const team = players ? r.team : r;
      const teamCell = team && team.id
        ? `<a class="team-link" href="${CFB.withSport(`/team.html?id=${encodeURIComponent(team.id)}`)}">${team.logo ? `<img class="explorer-logo" src="${CFB.safeUrl(team.logo)}" alt="" loading="lazy" data-fallback="hide">` : ''}${esc(players ? (team.abbreviation || team.name) : team.name)}</a>`
        : esc((team && (team.abbreviation || team.name)) || '');
      return `<tr${isMine ? ' class="is-favorite-row"' : ''}>
        <td class="rank-cell">${rank}</td>
        <td class="sticky-col">${players ? (r.id ? `<a class="team-link" href="${CFB.playerLink(r)}">${esc(r.name)}</a>` : esc(r.name)) : teamCell}</td>
        ${players ? `<td>${teamCell}</td><td>${esc(r.position || '')}</td>` : ''}
        ${showConf ? `<td>${esc(r.conference || '')}</td>` : ''}
        ${showGp ? `<td class="num">${r.games === null ? '' : esc(r.games)}</td>` : ''}
        ${cols.map((c, ci) => `<td class="num${ci === col ? ' sorted' : ''}">${esc(r.display[ci] !== null && r.display[ci] !== undefined && r.display[ci] !== '-' ? r.display[ci] : (r.values[ci] === null ? '' : r.values[ci]))}</td>`).join('')}
      </tr>`;
    }).join('') : `<tr><td class="empty-note" colspan="${cols.length + 5}">Nothing matches those filters.</td></tr>`;
    el('moreBtn').hidden = state.showAll || rows.length <= PAGE;
    el('moreBtn').textContent = `Show all ${rows.length}`;
    el('explorerMeta').textContent = `${rows.length} ${players ? 'players' : 'teams'}${rows.length > PAGE && !state.showAll ? `, showing the top ${PAGE}` : ''}`;
    el('explorerHead').querySelectorAll('th.sortable').forEach((th) => {
      th.querySelector('button').addEventListener('click', () => {
        const key = th.dataset.col;
        if (state.sort === key) state.dir = state.dir === 'asc' ? 'desc' : 'asc';
        else {
          state.sort = key;
          state.dir = defaultDir(data.columns.find((c) => c.key === key), state.view, state.group);
        }
        saveUrl();
        render();
      });
    });
  }

  function csvCell(v) {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function downloadCsv() {
    if (!data) return;
    const { rows } = filteredRows();
    const players = state.view === 'players';
    const header = [players ? 'Player' : 'Team'].concat(players ? ['Team', 'Pos'] : [], ['Conf'], players ? ['GP'] : [], data.columns.map((c) => c.name));
    const lines = [header.map(csvCell).join(',')].concat(rows.map((r) => [players ? r.name : r.name]
      .concat(players ? [r.team && (r.team.abbreviation || r.team.name), r.position] : [], [r.conference], players ? [r.games] : [], r.values)
      .map(csvCell).join(',')));
    const blob = new Blob([`${lines.join('\n')}\n`], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${CFB.sport().key}-${state.view}-${state.group}${data.season ? `-${data.season}` : ''}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function wire() {
    document.querySelectorAll('#viewToggle button').forEach((b) => b.addEventListener('click', () => {
      if (state.view === b.dataset.view) return;
      state.view = b.dataset.view;
      state.group = '';
      state.sort = '';
      state.pos = '';
      state.showAll = false;
      saveUrl();
      load();
    }));
    el('groupPick').addEventListener('change', (e) => { state.group = e.target.value; state.sort = ''; state.showAll = false; saveUrl(); load(); });
    el('seasonPick').innerHTML = seasonOptions();
    el('seasonPick').value = state.season;
    el('seasonPick').addEventListener('change', (e) => { state.season = e.target.value; saveUrl(); load(); });
    el('confPick').addEventListener('change', (e) => { state.conf = e.target.value; saveUrl(); render(); });
    el('posPick').addEventListener('change', (e) => { state.pos = e.target.value; saveUrl(); render(); });
    el('minGames').addEventListener('change', (e) => { state.minGames = Number(e.target.value) || 0; saveUrl(); render(); });
    el('mineOnly').addEventListener('change', (e) => { state.mine = e.target.checked; saveUrl(); render(); });
    let timer = null;
    el('explorerSearch').addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.q = e.target.value; if (data) render(); }, 150);
    });
    el('moreBtn').addEventListener('click', () => { state.showAll = true; render(); });
    el('csvBtn').addEventListener('click', downloadCsv);
  }

  CFB.loadSports().then(() => {
    CFB.initSportBar();
    if (!CFB.sport().explorer) {
      el('explorerBody').innerHTML = `<tr><td class="empty-note">The Stat Explorer covers college football, men's and women's college basketball, the NFL, NBA, WNBA, MLB and NHL. Pick one of those above.</td></tr>`;
      document.querySelectorAll('.explorer-bar').forEach((b) => { b.hidden = true; });
      return;
    }
    wire();
    load();
  });
}());
