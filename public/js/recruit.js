// Recruit and transfer portal player profile (/recruit.html). Reads
// /api/recruiting/profile with the kind ("recruit" or "portal"), the class
// or portal year, and the CFBD id or name from the link.
(function () {
  const el = CFB.el;
  const esc = CFB.esc;
  const params = new URLSearchParams(location.search);

  const MOVE_LABELS = {
    commit: 'Committed to',
    flip: 'Flipped to',
    decommit: 'Decommitted from',
    portal_entry: 'Entered the portal from',
    portal_commit: 'Transferred to',
  };

  const stars = (n) => (n ? `<span class="stars" title="${esc(n)}-star">${'&#9733;'.repeat(Math.min(Number(n), 5))}</span>` : '');
  const fmtRating = (r) => (r === null || r === undefined ? null : (r < 1.5 ? r.toFixed(4) : r.toFixed(2)));
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const height = (h) => (h ? `${Math.floor(h / 12)}'${Math.round(h % 12)}"` : null);

  function fact(label, value) {
    return value === null || value === undefined || value === '' ? '' : `<div class="profile-fact"><span class="dim">${esc(label)}</span><strong>${value}</strong></div>`;
  }

  function recruitCard(r) {
    if (!r) return '';
    return `<section class="profile-card">
      <h2 class="section-title">High school recruiting${r.year ? ` &middot; Class of ${esc(r.year)}` : ''}</h2>
      <div class="profile-facts">
        ${fact('Rating', `${stars(r.stars)} ${esc(fmtRating(r.rating) || '')}`)}
        ${fact('National rank', r.rank ? `No. ${esc(r.rank)}` : null)}
        ${fact('Position', r.position ? esc(r.position) : null)}
        ${fact('High school', r.school ? esc(r.school) : null)}
        ${fact('Hometown', [r.city, r.state].filter(Boolean).map(esc).join(', ') || null)}
        ${fact('Size', [height(r.height), r.weight ? `${esc(r.weight)} lb` : null].filter(Boolean).join(', ') || null)}
        ${fact('Committed to', r.committedTo ? `<span class="to-team">${esc(r.committedTo)}</span>` : '<span class="dim">Uncommitted</span>')}
      </div>
    </section>`;
  }

  function portalCard(p, year) {
    if (!p) return '';
    return `<section class="profile-card">
      <h2 class="section-title">Transfer portal${year ? ` &middot; ${esc(year)}` : ''}</h2>
      <div class="profile-facts">
        ${fact('Left', p.origin ? esc(p.origin) : null)}
        ${fact('Now', p.destination ? `<span class="to-team">${esc(p.destination)}</span>` : '<span class="dim">Still available</span>')}
        ${fact('Transfer rating', p.stars || p.rating ? `${stars(p.stars)} ${esc(fmtRating(p.rating) || '')}` : null)}
        ${fact('Eligibility', p.eligibility ? esc(p.eligibility) : null)}
        ${fact('Entered', p.transferDate ? esc(fmtDate(p.transferDate)) : null)}
      </div>
    </section>`;
  }

  function movesCard(moves) {
    if (!moves || !moves.length) return '';
    return `<section class="profile-card">
      <h2 class="section-title">Timeline</h2>
      <ul class="move-list">${moves.map((m) => {
        const team = m.kind === 'decommit' || m.kind === 'portal_entry' ? m.fromTeam : m.toTeam;
        return `<li class="move-item move-${esc(m.kind)}">
          <div class="move-body">${esc(MOVE_LABELS[m.kind] || m.kind)} <strong>${esc(team || '')}</strong>${m.kind === 'flip' && m.fromTeam ? ` <span class="dim">(was ${esc(m.fromTeam)})</span>` : ''}</div>
          <span class="news-time">${esc(fmtDate(m.detectedAt))}</span>
        </li>`;
      }).join('')}</ul>
    </section>`;
  }

  function newsCard(items) {
    if (!items || !items.length) return '';
    return `<section class="profile-card">
      <h2 class="section-title">In the news</h2>
      <div class="news-list">${items.map((item) => `
        <a class="news-item" href="${CFB.safeUrl(item.link)}" target="_blank" rel="noopener noreferrer">
          <div class="news-item-body">
            <div class="news-item-top"><span class="news-source">${esc(item.source || '')}</span>${item.pubDate ? `<span class="news-time">${esc(fmtDate(item.pubDate))}</span>` : ''}</div>
            <div class="news-title">${esc(item.title)}</div>
          </div>
        </a>`).join('')}</div>
    </section>`;
  }

  function linksCard(links) {
    if (!links || !links.length) return '';
    return `<section class="profile-card">
      <h2 class="section-title">More on this player</h2>
      <p class="dim">NIL values and commitment predictions are On3 and 247Sports data that isn't free to show here.</p>
      <div class="profile-links">${links.map((l) => `<a class="secondary-btn" href="${CFB.safeUrl(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join('')}</div>
    </section>`;
  }

  async function init() {
    CFB.loadSports().catch(() => {});
    const main = el('profileMain');
    const name = params.get('name') || '';
    if (name) el('playerName').textContent = name;
    try {
      const data = await CFB.getJson(`/api/recruiting/profile?${params.toString()}`);
      document.title = `${data.name} · Recruiting · Stat Scraps`;
      el('playerName').textContent = data.name;
      const r = data.recruit;
      const p = data.portal;
      const bits = [data.position];
      if (p) bits.push(p.destination ? `${p.origin || 'Transfer'} to ${p.destination}` : `In the portal from ${p.origin || 'unknown'}`);
      else if (r) bits.push(r.committedTo ? `Committed to ${r.committedTo}` : `Class of ${r.year || data.year}, uncommitted`);
      el('playerSub').textContent = bits.filter(Boolean).join(' · ');
      main.innerHTML = `<div class="profile-grid">
        ${portalCard(p, data.kind === 'portal' ? data.year : null)}
        ${recruitCard(r)}
        ${movesCard(data.moves)}
        ${newsCard(data.news)}
        ${linksCard(data.links)}
      </div>`;
    } catch (err) {
      el('playerSub').textContent = 'Recruiting';
      main.innerHTML = `<div class="empty-note">${esc(err.message || 'Could not load this player.')} <a href="/recruiting.html">Back to recruiting</a></div>`;
    }
  }

  init();
})();
