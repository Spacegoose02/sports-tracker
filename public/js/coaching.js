// Coaching Carousel page: every college football head coaching change this
// cycle from /api/coaching, filtered here, plus coaching headlines. When
// the visitor is signed in to Admin, each entry can be corrected and new
// ones added (/api/admin/coaching).
(function () {
  const el = CFB.el;
  const esc = CFB.esc;
  const state = { data: null, status: '', conf: '', search: '', mine: false, cycle: null, admin: false, teams: null, editing: null };

  const DEPARTED = { fired: 'Fired', resigned: 'Resigned', retired: 'Retired', left: 'Left', other: 'Left' };
  const HEADLINE_KIND = { fired: 'Fired', resigned: 'Resigned', retired: 'Retired', hire: 'Hire', interim: 'Interim', search: 'Search' };
  const logo = (id) => `https://a.espncdn.com/i/teamlogos/ncaa/500/${encodeURIComponent(id)}.png`;
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');
  const dateInput = (iso) => (iso ? String(iso).slice(0, 10) : '');

  function timeAgo(iso) {
    if (!iso) return '';
    const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (mins < 60) return `${Math.max(mins, 1)}m ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
  }

  function followIds() {
    try {
      return new Set(CFB.follows.list('cfb').map((t) => String(t.id)));
    } catch (e) {
      return new Set();
    }
  }

  // ---- Loading -----------------------------------------------------------
  async function load() {
    const q = new URLSearchParams();
    if (state.cycle) q.set('cycle', state.cycle);
    try {
      state.data = await CFB.getJson(`/api/coaching?${q.toString()}`);
    } catch (err) {
      el('carouselBody').innerHTML = `<div class="empty-note">${esc(err.message || 'Could not load the coaching carousel.')}</div>`;
      el('carouselNews').innerHTML = '';
      return;
    }
    fillCycles();
    fillConferences();
    render();
  }

  function fillCycles() {
    const select = el('carouselCycle');
    const { cycles, cycle } = state.data;
    select.innerHTML = cycles.map((y) => `<option value="${y}"${y === cycle ? ' selected' : ''}>${y}&ndash;${String(y + 1).slice(2)} cycle</option>`).join('');
    select.hidden = cycles.length < 2;
  }

  function fillConferences() {
    const select = el('carouselConf');
    const keep = state.conf;
    select.innerHTML = `<option value="">All conferences</option>${state.data.conferences.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}`;
    select.value = state.data.conferences.includes(keep) ? keep : '';
    state.conf = select.value;
  }

  // ---- Rendering ---------------------------------------------------------
  function filtered() {
    let list = state.data.entries;
    if (state.status) list = list.filter((e) => e.status === state.status);
    if (state.conf) list = list.filter((e) => e.conference === state.conf);
    if (state.mine) {
      const ids = followIds();
      list = list.filter((e) => ids.has(String(e.teamId)));
    }
    const q = state.search.trim().toLowerCase();
    if (q) {
      list = list.filter((e) => [e.team, e.outgoing, e.interim, e.incoming, e.departedTo].some((v) => v && v.toLowerCase().includes(q)));
    }
    // Open jobs first, then newest.
    return [...list].sort((a, b) => (a.status === b.status ? 0 : a.status === 'open' ? -1 : 1));
  }

  function badge(e) {
    if (e.status === 'filled') return '<span class="cc-badge cc-filled">Hired</span>';
    if (e.interim) return '<span class="cc-badge cc-interim">Interim</span>';
    return '<span class="cc-badge cc-open">Open</span>';
  }

  function entryHtml(e) {
    const left = e.outgoing ? `
      <div class="cc-line cc-out">
        <span class="cc-label">Out</span>
        <span class="cc-name">${esc(e.outgoing)}</span>
        <span class="cc-meta">${esc(DEPARTED[e.departure] || 'Leaving')}${e.departedTo ? ` for ${esc(e.departedTo)}` : ''}${e.departedAt ? ` &middot; ${fmtDate(e.departedAt)}` : ''}</span>
      </div>` : '';
    const interim = e.interim ? `
      <div class="cc-line cc-int">
        <span class="cc-label">Interim</span>
        <span class="cc-name">${esc(e.interim)}</span>
      </div>` : '';
    const hire = e.incoming ? `
      <div class="cc-line cc-in">
        <span class="cc-label">In</span>
        <span class="cc-name">${esc(e.incoming)}</span>
        <span class="cc-meta">${e.hiredAt ? `Hired ${fmtDate(e.hiredAt)}` : ''}</span>
      </div>` : (e.status === 'open' ? '<div class="cc-line cc-search"><span class="cc-label">In</span><span class="cc-name dim">Search underway</span></div>' : '');
    const links = (e.links || []).slice(0, 2).map((l) => `
      <a href="${CFB.safeUrl(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.source || 'News')}: ${esc(l.title || 'Story')}</a>`).join('');
    const via = e.source === 'espn' ? 'ESPN now lists the new coach' : e.source === 'admin' ? 'Added by the site' : '';
    return `
      <article class="cc-card cc-${esc(e.status)}" data-id="${e.id}">
        <header class="cc-head">
          <img src="${logo(e.teamId)}" alt="" loading="lazy" data-fallback="hide" />
          <div class="cc-team">
            <a class="team-link" href="/team.html?id=${encodeURIComponent(e.teamId)}&source=espn">${esc(e.team)}</a>
            ${e.conference ? `<span class="dim">${esc(e.conference)}</span>` : ''}
          </div>
          ${badge(e)}
        </header>
        ${left}${interim}${hire}
        ${e.note ? `<p class="cc-note">${esc(e.note)}</p>` : ''}
        ${links ? `<div class="cc-links">${links}</div>` : ''}
        <footer class="cc-foot">
          <span class="dim">${esc(via)}${via ? ' &middot; ' : ''}Updated ${timeAgo(e.updatedAt)}</span>
          ${state.admin ? `<button type="button" class="cc-edit" data-edit="${e.id}">Edit</button>` : ''}
        </footer>
      </article>`;
  }

  function render() {
    const d = state.data;
    const current = !state.cycle || Number(state.cycle) === d.cycles[0];
    el('carouselSummary').innerHTML = `
      <div class="cc-stat"><strong>${d.counts.total}</strong><span>changes</span></div>
      <div class="cc-stat cc-stat-open"><strong>${d.counts.open}</strong><span>open jobs</span></div>
      <div class="cc-stat cc-stat-filled"><strong>${d.counts.filled}</strong><span>hires</span></div>
      <div class="cc-stat-note dim">${d.cycle}&ndash;${String(d.cycle + 1).slice(2)} cycle${current && d.tracking ? ` &middot; watching ${d.tracking} FBS head coaches` : ''}</div>`;

    const list = filtered();
    let empty = 'No coaching changes match.';
    if (!d.entries.length) {
      empty = current
        ? (d.tracking ? 'No head coaching changes yet this cycle. Firings, openings and hires show up here as they happen.'
          : 'The tracker is taking its first look at every FBS head coach. Changes show up here from now on.')
        : 'Nothing was recorded for this cycle.';
    } else if (state.mine && !followIds().size) {
      empty = 'Follow a team (the star on any team page) to filter to your teams.';
    }
    el('carouselBody').innerHTML = list.length ? list.map(entryHtml).join('') : `<div class="empty-note">${empty}</div>`;

    const items = d.headlines || [];
    el('carouselNews').innerHTML = items.length ? items.map((h) => `
      <a class="cc-headline" href="${CFB.safeUrl(h.link)}" target="_blank" rel="noopener noreferrer">
        <span class="cc-hl-top"><span class="cc-hl-kind cc-k-${esc(h.kind)}">${esc(HEADLINE_KIND[h.kind] || 'News')}</span> ${esc(h.source || '')} &middot; ${timeAgo(h.pubDate)}</span>
        <span class="cc-hl-title">${esc(h.title)}</span>
      </a>`).join('') : `<div class="empty-note">${current ? 'No coaching headlines in the last few days.' : 'Headlines are only kept for the current cycle.'}</div>`;
  }

  // ---- Admin -------------------------------------------------------------
  async function checkAdmin() {
    try {
      const s = await CFB.getJson('/api/admin/status');
      state.admin = !!(s && s.loggedIn);
    } catch (e) {
      state.admin = false;
    }
    el('carouselAdd').hidden = !state.admin;
    if (state.admin && state.data) render();
  }

  async function loadTeams() {
    if (state.teams) return state.teams;
    const data = await CFB.getJson('/api/coaching/teams');
    state.teams = data.teams || [];
    el('cfTeam').innerHTML = `<option value="">Pick a school</option>${state.teams.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}${t.coach ? ` (${esc(t.coach)})` : ''}</option>`).join('')}`;
    return state.teams;
  }

  const FORM = { outgoing: 'cfOutgoing', departure: 'cfDeparture', departedTo: 'cfDepartedTo', interim: 'cfInterim', incoming: 'cfIncoming', note: 'cfNote', status: 'cfStatus' };

  async function openForm(entry) {
    state.editing = entry || null;
    el('carouselFormTitle').textContent = entry ? `Edit ${entry.team}` : 'Add a change';
    el('cfDelete').hidden = !entry;
    el('cfError').textContent = '';
    el('carouselForm').hidden = false;
    try {
      await loadTeams();
    } catch (e) {
      el('cfError').textContent = 'Could not load the list of schools.';
    }
    el('cfTeam').value = entry ? entry.teamId : '';
    el('cfTeam').disabled = !!entry;
    Object.entries(FORM).forEach(([k, id]) => { el(id).value = (entry && entry[k]) || (k === 'status' ? 'open' : ''); });
    el('cfDepartedAt').value = dateInput(entry && entry.departedAt);
    el('cfHiredAt').value = dateInput(entry && entry.hiredAt);
    el('carouselForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function closeForm() {
    el('carouselForm').hidden = true;
    state.editing = null;
  }

  async function save(evt) {
    evt.preventDefault();
    const teamId = el('cfTeam').value;
    if (!teamId) { el('cfError').textContent = 'Pick a school.'; return; }
    const body = { teamId, cycle: state.data.cycle, departedAt: el('cfDepartedAt').value, hiredAt: el('cfHiredAt').value };
    Object.entries(FORM).forEach(([k, id]) => { body[k] = el(id).value; });
    const team = (state.teams || []).find((t) => t.id === teamId);
    if (team) { body.team = team.name; body.conference = team.conference; }
    try {
      await CFB.getJson('/api/admin/coaching', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      closeForm();
      await load();
    } catch (err) {
      el('cfError').textContent = err.message;
    }
  }

  async function remove() {
    if (!state.editing) return;
    try {
      await CFB.getJson(`/api/admin/coaching/${encodeURIComponent(state.editing.id)}`, { method: 'DELETE' });
      closeForm();
      await load();
    } catch (err) {
      el('cfError').textContent = err.message;
    }
  }

  // ---- Wiring --------------------------------------------------------------
  el('carouselStatus').addEventListener('click', (evt) => {
    const btn = evt.target.closest('button[data-status]');
    if (!btn) return;
    state.status = btn.dataset.status;
    el('carouselStatus').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    render();
  });
  el('carouselConf').addEventListener('change', (evt) => { state.conf = evt.target.value; render(); });
  el('carouselSearch').addEventListener('input', (evt) => { state.search = evt.target.value; render(); });
  el('carouselMine').addEventListener('change', (evt) => { state.mine = evt.target.checked; render(); });
  el('carouselCycle').addEventListener('change', (evt) => { state.cycle = evt.target.value; load(); });
  el('carouselAdd').addEventListener('click', () => openForm(null));
  el('carouselForm').addEventListener('submit', save);
  el('cfCancel').addEventListener('click', closeForm);
  el('cfDelete').addEventListener('click', remove);
  el('carouselBody').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-edit]');
    if (!btn) return;
    const entry = state.data.entries.find((e) => String(e.id) === btn.dataset.edit);
    if (entry) openForm(entry);
  });

  const params = new URLSearchParams(location.search);
  if (['open', 'filled'].includes(params.get('status'))) {
    state.status = params.get('status');
    el('carouselStatus').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.status === state.status));
  }
  if (params.get('team')) { state.search = params.get('team'); el('carouselSearch').value = state.search; }

  load();
  checkAdmin();
}());
