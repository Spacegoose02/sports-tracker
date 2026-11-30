// Conference hubs (/conference.html). Without ?conf= it lists every
// conference of the sport; with ?conf=SEC it shows that conference's
// standings, this week's games with a member team, the title race
// (college football) and conference news.
(function () {
  const el = CFB.el;
  const esc = CFB.esc;
  const params = new URLSearchParams(location.search);
  const state = { conf: (params.get('conf') || '').trim(), group: null, data: null };

  function hubUrl(slug) {
    const q = new URLSearchParams();
    q.set('sport', CFB.sport().key);
    if (slug) q.set('conf', slug);
    if (state.group && CFB.sport().groups && state.group !== CFB.sport().groups[0].value) q.set('group', state.group);
    return `/conference.html?${q}`;
  }

  function apiQuery(extra) {
    const q = new URLSearchParams({ sport: CFB.sport().key, ...extra });
    if (state.group) q.set('group', state.group);
    return q.toString();
  }

  // ---- Directory -----------------------------------------------------------
  async function loadDirectory() {
    const body = el('confBody');
    el('confTitle').textContent = 'Conferences';
    document.title = `Conferences · ${CFB.sport().label} · Stat Scraps`;
    el('sourceNote').textContent = CFB.sport().label;
    try {
      const data = await CFB.getJson(`/api/conferences?${apiQuery({})}`);
      const list = data.conferences || [];
      if (!list.length) {
        body.innerHTML = '<div class="empty-note">No conferences to show for this sport right now.</div>';
        return;
      }
      body.innerHTML = `
        <div class="conf-grid">
          ${list.map((c) => `
            <a class="conf-tile" href="${esc(hubUrl(c.slug))}">
              <span class="conf-tile-name">${esc(c.displayName || c.shortName)}</span>
              ${c.name && c.name !== (c.displayName || c.shortName) ? `<span class="conf-tile-meta">${esc(c.name)}</span>` : ''}
              <span class="conf-tile-logos" aria-hidden="true">${c.logos.map((l) => `<img src="${CFB.safeUrl(l)}" alt="" loading="lazy" onerror="this.remove()">`).join('')}</span>
              <span class="conf-tile-meta">${c.teams} teams${c.leader && !c.independent ? ` &middot; ${esc(c.leader.name)} leads` : ''}</span>
            </a>`).join('')}
        </div>`;
    } catch (err) {
      body.innerHTML = '<div class="empty-note">Could not load conferences right now.</div>';
    }
  }

  // ---- One conference --------------------------------------------------------
  const COLUMNS = [
    { key: 'conference', label: 'Conf' },
    { key: 'overall', label: 'Overall' },
    { key: 'gamesBehind', label: 'GB' },
    { key: 'points', label: 'Pts' },
    { key: 'home', label: 'Home' },
    { key: 'road', label: 'Away' },
    { key: 'streak', label: 'Streak' },
  ];

  function standingsHtml(entries) {
    const cols = COLUMNS.filter((c) => entries.some((e) => e[c.key]));
    const followed = CFB.follows.ids();
    return `
      <section class="conf-section">
        <h2 class="section-title">Standings</h2>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th scope="col">#</th><th scope="col">Team</th>${cols.map((c) => `<th scope="col">${c.label}</th>`).join('')}</tr></thead>
            <tbody>
              ${entries.map((e, i) => `
                <tr class="${e.team && followed.has(String(e.team.id)) ? 'is-favorite-row' : ''}">
                  <td>${i + 1}</td>
                  <td><div class="team-cell">
                    ${e.team && e.team.logo ? `<img src="${CFB.safeUrl(e.team.logo)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
                    ${e.team ? `<a class="team-link" href="${CFB.teamLink(e.team)}">${esc(e.team.name)}</a>` : 'TBD'}
                  </div></td>
                  ${cols.map((c) => `<td>${esc(e[c.key] || '')}</td>`).join('')}
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>`;
  }

  function gamesHtml(data) {
    const title = data.week ? `Week ${data.week} games` : 'Recent and upcoming games';
    const games = data.games || [];
    const followedIds = CFB.follows.ids();
    const conf = games.filter((g) => g.conferenceGame);
    const non = games.filter((g) => !g.conferenceGame);
    const block = (label, list) => (list.length ? `
      <h3 class="conf-sub">${label}</h3>
      <div class="game-list">${list.map((g) => CFB.gameCardHtml(g, { followedIds })).join('')}</div>` : '');
    return `
      <section class="conf-section">
        <h2 class="section-title">${esc(title)}</h2>
        ${games.length
          ? `${block('Conference games', conf)}${block('Non-conference', non)}`
          : '<div class="empty-note">No games for this conference right now.</div>'}
      </section>`;
  }

  const RACE_STATUS = { clinched: 'Clinched', control: 'Controls destiny', tiebreak: 'Needs tiebreakers', help: 'Needs help', out: 'Out' };

  function raceHtml(r) {
    if (!r || !r.teams || !r.teams.length) return '';
    const alive = r.teams.filter((t) => t.status !== 'out');
    return `
      <section class="conf-section">
        <h2 class="section-title">Title race</h2>
        <p class="conf-dim">${alive.length} still alive for ${r.spots === 1 ? 'the division title' : '2 title game spots'}. <a href="/race.html">Every conference race &rsaquo;</a></p>
        <ul class="conf-race">
          ${alive.map((t) => `
            <li><a class="team-link" href="${CFB.teamLink(t.team)}">${esc(t.team.shortName || t.team.name)}</a>
              <span class="conf-dim">${esc(t.conference)}</span>
              <span class="race-chip race-${esc(t.status)}">${esc(RACE_STATUS[t.status] || t.status)}</span></li>`).join('')}
        </ul>
      </section>`;
  }

  async function loadNews(data) {
    const box = el('confNews');
    if (!box) return;
    try {
      const res = await CFB.getJson(`/api/news?${apiQuery({ conference: data.slug })}`);
      const items = (res.items || []).slice(0, 8);
      box.innerHTML = items.length
        ? `<ul class="conf-news">${items.map((n) => `
            <li><a href="${CFB.safeUrl(n.link)}" target="_blank" rel="noopener">${esc(n.title)}</a>
              <span class="conf-dim">${esc(n.source || '')}</span></li>`).join('')}</ul>
           <a class="conf-more" href="${esc(`/news.html?sport=${encodeURIComponent(data.sport)}&conference=${encodeURIComponent(data.slug)}`)}">More ${esc(data.displayName || data.shortName)} news &rsaquo;</a>`
        : '<div class="empty-note">No recent headlines.</div>';
    } catch (err) {
      box.innerHTML = '<div class="empty-note">Could not load headlines.</div>';
    }
  }

  function renderSwitcher(data) {
    const sel = el('confSwitch');
    const label = (c) => c.displayName || c.shortName;
    const all = [{ slug: data.slug, shortName: data.shortName, displayName: data.displayName }, ...(data.others || [])]
      .sort((a, b) => label(a).localeCompare(label(b)));
    sel.innerHTML = `<option value="">All conferences</option>${all.map((c) => `<option value="${esc(c.slug)}"${c.slug === data.slug ? ' selected' : ''}>${esc(label(c))}</option>`).join('')}`;
    el('confSwitchWrap').hidden = false;
  }

  async function loadConference() {
    const body = el('confBody');
    try {
      const data = await CFB.getJson(`/api/conference?${apiQuery({ conf: state.conf })}`);
      state.data = data;
      el('confTitle').textContent = data.displayName || data.shortName;
      document.title = `${data.displayName || data.shortName} · ${CFB.sport().label} · Stat Scraps`;
      el('sourceNote').innerHTML = `${esc(data.name && data.name !== data.displayName ? `${data.name} · ` : '')}${esc(CFB.sport().label)} &middot; <a href="${esc(hubUrl(''))}">All conferences</a>`;
      renderSwitcher(data);
      body.innerHTML = `
        <div class="conf-layout">
          <div class="conf-main">
            ${gamesHtml(data)}
            ${standingsHtml(data.standings || [])}
          </div>
          <aside class="conf-side">
            ${raceHtml(data.race)}
            <section class="conf-section">
              <h2 class="section-title">News</h2>
              <div id="confNews"><div class="empty-note">Loading&hellip;</div></div>
            </section>
          </aside>
        </div>`;
      CFB.wireGameCardClicks(body);
      loadNews(data);
    } catch (err) {
      const missing = /404|Unknown/.test(String(err && err.message));
      body.innerHTML = missing
        ? `<div class="empty-note">No conference called "${esc(state.conf)}" in ${esc(CFB.sport().label)}. <a href="${esc(hubUrl(''))}">See every conference</a>.</div>`
        : '<div class="empty-note">Could not load this conference right now.</div>';
      el('sourceNote').textContent = CFB.sport().label;
    }
  }

  function load() {
    return state.conf ? loadConference() : loadDirectory();
  }

  el('confSwitch').addEventListener('change', (e) => {
    location.href = hubUrl(e.target.value);
  });

  CFB.loadSports().then((sport) => {
    CFB.initSportBar();
    if (sport.standings === false || sport.teams === false) {
      el('sourceNote').textContent = sport.label;
      el('divisionToggle').style.display = 'none';
      el('confBody').innerHTML = `<div class="empty-note">${esc(sport.label)} doesn't have conferences. Pick a college sport above.</div>`;
      return;
    }
    const groupParam = Number(params.get('group'));
    CFB.initDivisionToggle((value) => {
      // A hub link with ?group= (FCS) wins over the remembered toggle.
      const first = state.group === null && groupParam;
      state.group = first ? groupParam : value;
      // Switching division leaves the conference (it belongs to the other one).
      if (!first && state.data) state.conf = '';
      load();
    });
  });
})();
