// The team page's deeper tabs: Depth Chart, Trends (poll rank chart and
// results against the line), Recruiting (college football) and History.
// team.js calls TeamHub.load<Tab>(box, ctx) the first time a tab opens.
// ctx = { teamId, team, season }.
const TeamHub = (function () {
  const esc = CFB.esc;

  function empty(msg) {
    return `<div class="empty-note">${esc(msg)}</div>`;
  }

  function api(path, ctx, extra) {
    const q = new URLSearchParams(extra || {});
    if (ctx.season) q.set('season', ctx.season);
    const qs = q.toString();
    return CFB.withSport(`/api/team/${encodeURIComponent(ctx.teamId)}/${path}${qs ? `?${qs}` : ''}`);
  }

  function record(w, l, t) {
    return `${w}-${l}${t ? `-${t}` : ''}`;
  }

  function tile(label, value, note) {
    return `<div class="summary-tile"><span>${esc(label)}</span><strong>${esc(value)}</strong>${note ? `<em>${esc(note)}</em>` : ''}</div>`;
  }

  // ---- Depth chart ---------------------------------------------------------

  async function loadDepth(box, ctx) {
    try {
      const data = await CFB.getJson(api('depth', { ...ctx, season: null }));
      if (!data.available) {
        box.innerHTML = empty('No depth chart is published for this team.');
        return;
      }
      const charts = data.charts;
      const render = (i) => {
        const chart = charts[i];
        const depth = Math.min(4, Math.max(...chart.positions.map((p) => p.athletes.length)));
        const head = Array.from({ length: depth }, (_, n) => `<th>${['Starter', '2nd', '3rd', '4th'][n]}</th>`).join('');
        box.innerHTML = `
          ${charts.length > 1 ? `<div class="division-toggle depth-pick" role="group" aria-label="Unit">${charts.map((c, n) => `<button type="button" data-chart="${n}" class="${n === i ? 'active' : ''}" aria-pressed="${n === i}">${esc(c.name)}</button>`).join('')}</div>` : ''}
          <div class="table-wrap">
            <table class="data-table depth-table">
              <thead><tr><th>Pos</th>${head}</tr></thead>
              <tbody>${chart.positions.map((p) => `
                <tr>
                  <th scope="row" title="${esc(p.name)}">${esc(p.abbreviation)}</th>
                  ${Array.from({ length: depth }, (_, n) => {
                    const a = p.athletes[n];
                    if (!a) return '<td></td>';
                    const name = a.id ? `<a class="team-link" href="${CFB.playerLink(a)}">${esc(a.name)}</a>` : esc(a.name);
                    return `<td>${name}${a.injury ? ` <span class="injury-tag">${esc(a.injury)}</span>` : ''}</td>`;
                  }).join('')}
                </tr>`).join('')}
              </tbody>
            </table>
          </div>`;
        box.querySelectorAll('[data-chart]').forEach((b) => b.addEventListener('click', () => render(Number(b.dataset.chart))));
      };
      render(0);
    } catch (err) {
      box.innerHTML = empty('Could not load the depth chart.');
    }
  }

  // ---- Trends ----------------------------------------------------------------

  const POLL_COLORS = ['var(--accent)', 'var(--favorite)', 'var(--text-dim)'];

  // Week-by-week rank, 1 at the top, unranked weeks left as gaps.
  // width: the space it gets, so text stays readable on a phone.
  function rankChart(ranks, width) {
    const weeks = ranks.weeks || [];
    const polls = ranks.polls || [];
    if (!polls.length || !weeks.some((w) => polls.some((p) => w.ranks[p]))) return '';
    const W = Math.max(300, Math.min(760, Math.round(width || 640)));
    const H = W < 500 ? 200 : 230;
    const pad = { l: 34, r: 12, t: 12, b: 26 };
    const maxRank = 25;
    const x = (i) => pad.l + (weeks.length === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (weeks.length - 1));
    const y = (r) => pad.t + ((r - 1) * (H - pad.t - pad.b)) / (maxRank - 1);
    const grid = [1, 5, 10, 15, 20, 25].map((r) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(r)}" y2="${y(r)}" class="rc-grid"/><text x="${pad.l - 6}" y="${y(r) + 4}" class="rc-axis" text-anchor="end">${r}</text>`).join('');
    const xLabels = weeks.map((w, i) => (weeks.length <= 16 || i % 2 === 0 ? `<text x="${x(i)}" y="${H - 8}" class="rc-axis" text-anchor="middle">${w.week}</text>` : '')).join('');
    const lines = polls.map((p, pi) => {
      const color = POLL_COLORS[pi % POLL_COLORS.length];
      const segs = [];
      let cur = [];
      weeks.forEach((w, i) => {
        const r = w.ranks[p];
        if (r) cur.push(`${x(i).toFixed(1)},${y(r).toFixed(1)}`);
        else if (cur.length) { segs.push(cur); cur = []; }
      });
      if (cur.length) segs.push(cur);
      const dots = weeks.map((w, i) => (w.ranks[p] ? `<circle cx="${x(i)}" cy="${y(w.ranks[p])}" r="3.5" fill="${color}"><title>${esc(p)} week ${w.week}: #${w.ranks[p]}</title></circle>` : '')).join('');
      return segs.map((sg) => `<polyline points="${sg.join(' ')}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/>`).join('') + dots;
    }).join('');
    const latest = weeks[weeks.length - 1];
    const summary = polls.map((p) => `${p} ${latest.ranks[p] ? `#${latest.ranks[p]}` : 'unranked'}`).join(', ');
    return `
      <section>
        <h2 class="section-title">Poll rank by week</h2>
        <div class="rank-legend">${polls.map((p, i) => `<span><i style="background:${POLL_COLORS[i % POLL_COLORS.length]}"></i>${esc(p)}</span>`).join('')}</div>
        <svg class="rank-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Poll rank by week. Latest: ${esc(summary)}">${grid}${xLabels}${lines}</svg>
        <div class="rank-foot">Week number along the bottom; gaps are weeks outside the top 25.</div>
      </section>`;
  }

  function fmtSpread(s) {
    if (s === null || s === undefined) return '–';
    if (s === 0) return 'PK';
    return s > 0 ? `+${s}` : String(s);
  }

  function linesHtml(lines) {
    const graded = (lines.games || []).filter((g) => g.ats || g.total);
    if (!graded.length) return `<section><h2 class="section-title">Against the line</h2>${empty('No closing lines for this team\'s finished games yet.')}</section>`;
    const t = (o, a, b) => record(o[a], o[b], o.push);
    const tiles = [
      tile('Against the spread', t(lines.ats, 'cover', 'miss')),
      tile('As favorite', t(lines.favorite, 'cover', 'miss')),
      tile('As underdog', t(lines.underdog, 'cover', 'miss')),
      tile('Over / under', `${lines.totals.over}-${lines.totals.under}${lines.totals.push ? `-${lines.totals.push}` : ''}`),
    ];
    const label = { cover: 'Covered', miss: 'Missed', push: 'Push' };
    return `
      <section>
        <h2 class="section-title">Against the line</h2>
        <div class="team-summary">${tiles.join('')}</div>
        <div class="table-wrap">
          <table class="data-table ats-table">
            <thead><tr><th>Date</th><th>Opponent</th><th>Result</th><th>Line</th><th>ATS</th><th>Total</th><th>O/U</th></tr></thead>
            <tbody>${lines.games.map((g) => `
              <tr>
                <td>${esc(g.date ? new Date(g.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '')}</td>
                <td>${g.where === 'away' ? '@ ' : g.where === 'neutral' ? 'vs ' : ''}${g.opponent ? esc(g.opponent.name || g.opponent.abbreviation) : ''}</td>
                <td><a class="team-link" href="${CFB.gameLink(g.id)}"><span class="form-${esc(g.result)}">${esc(g.result)}</span> ${esc(g.score)}</a></td>
                <td>${esc(fmtSpread(g.spread))}</td>
                <td class="ats-${esc(g.ats || 'none')}">${esc(label[g.ats] || '–')}</td>
                <td>${g.overUnder !== null && g.overUnder !== undefined ? esc(g.overUnder) : '–'}</td>
                <td>${g.total ? `${esc(g.total[0].toUpperCase() + g.total.slice(1))} (${esc(g.points)})` : '–'}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="rank-foot">Closing lines from ESPN${CFB.sport().key === 'cfb' ? ' (CollegeFootballData.com for past seasons)' : ''}. Informational only.</div>
      </section>`;
  }

  async function loadTrends(box, ctx) {
    try {
      const data = await CFB.getJson(api('trends', ctx));
      const chart = rankChart(data.ranks || {}, box.clientWidth);
      const kid = typeof CFB.kidMode === 'function' && CFB.kidMode();
      box.innerHTML = (chart || (CFB.sport().rankings ? `<section><h2 class="section-title">Poll rank by week</h2>${empty('Not ranked in any poll this season.')}</section>` : ''))
        + (kid ? '' : linesHtml(data.lines || {}));
      if (!box.innerHTML.trim()) box.innerHTML = empty('No trends yet this season.');
    } catch (err) {
      box.innerHTML = empty('Could not load trends.');
    }
  }

  // ---- Recruiting (college football) -----------------------------------------

  function starStr(n) {
    const k = Math.max(0, Math.min(5, Number(n) || 0));
    return k ? '★'.repeat(k) : '';
  }

  function recruitLink(r, year) {
    if (r.id) return `/recruit.html?kind=recruit&year=${encodeURIComponent(year)}&id=${encodeURIComponent(r.id)}&name=${encodeURIComponent(r.name)}`;
    return null;
  }

  function portalLink(p, year) {
    return `/recruit.html?kind=portal&year=${encodeURIComponent(year)}&name=${encodeURIComponent(p.name)}&from=${encodeURIComponent(p.origin || '')}`;
  }

  function portalTable(rows, year, otherKey, otherLabel) {
    if (!rows.length) return empty('None yet.');
    return `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Player</th><th>Pos</th><th>Stars</th><th>${esc(otherLabel)}</th><th>Elig.</th></tr></thead>
      <tbody>${rows.map((p) => `<tr>
        <td><a class="team-link" href="${portalLink(p, year)}">${esc(p.name)}</a></td>
        <td>${esc(p.position || '')}</td>
        <td class="stars">${esc(starStr(p.stars))}</td>
        <td>${esc(p[otherKey] || (otherKey === 'destination' ? 'Uncommitted' : ''))}</td>
        <td>${esc(p.eligibility || '')}</td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  async function loadRecruiting(box, ctx) {
    const name = ctx.team && (ctx.team.name || ctx.team.location);
    if (!name) {
      box.innerHTML = empty('Recruiting needs the team name, which did not load.');
      return;
    }
    let data;
    try {
      const q = new URLSearchParams({ team: name });
      if (ctx.season) q.set('year', ctx.season);
      const res = await fetch(`/api/recruiting/team?${q}`);
      if (res.status === 404) {
        box.innerHTML = empty('Team recruiting is not available on this server yet.');
        return;
      }
      data = await res.json().catch(() => ({}));
      if (data.needsKey) {
        box.innerHTML = empty('Recruiting classes and the transfer portal need a free CollegeFootballData.com API key (CFBD_API_KEY) on the server.');
        return;
      }
      if (!res.ok) throw new Error(data.error || 'failed');
    } catch (err) {
      box.innerHTML = empty('Could not load recruiting.');
      return;
    }
    const year = data.year;
    const commits = data.commits || [];
    const tiles = [
      tile(`${year} class rank`, data.classRank ? `#${data.classRank}` : '–'),
      tile('Commits', String(commits.length)),
      tile('Avg. rating', data.averageRating ? Number(data.averageRating).toFixed(4) : '–'),
      tile('Avg. stars', data.averageStars ? Number(data.averageStars).toFixed(2) : '–'),
      tile('Portal in / out', `${(data.portalIn || []).length} / ${(data.portalOut || []).length}`),
    ];
    box.innerHTML = `
      <div class="team-summary">${tiles.join('')}</div>
      <section>
        <h2 class="section-title">${esc(year)} commits</h2>
        ${commits.length ? `<div class="table-wrap"><table class="data-table">
          <thead><tr><th>Rank</th><th>Player</th><th>Pos</th><th>Stars</th><th>Rating</th><th>From</th></tr></thead>
          <tbody>${commits.map((r) => {
            const href = recruitLink(r, year);
            return `<tr>
              <td>${esc(r.rank || '')}</td>
              <td>${href ? `<a class="team-link" href="${href}">${esc(r.name)}</a>` : esc(r.name)}</td>
              <td>${esc(r.position || '')}</td>
              <td class="stars">${esc(starStr(r.stars))}</td>
              <td>${r.rating ? esc(Number(r.rating).toFixed(4)) : ''}</td>
              <td>${esc([r.school, [r.city, r.state].filter(Boolean).join(', ')].filter(Boolean).join(' · '))}</td>
            </tr>`;
          }).join('')}</tbody></table></div>` : empty('No commits yet.')}
      </section>
      <section>
        <h2 class="section-title">Transfer portal: arrivals</h2>
        ${portalTable(data.portalIn || [], year, 'origin', 'From')}
      </section>
      <section>
        <h2 class="section-title">Transfer portal: departures</h2>
        ${portalTable(data.portalOut || [], year, 'destination', 'To')}
      </section>
      <div class="rank-foot">From CollegeFootballData.com. <a href="/recruiting.html">All recruiting &rarr;</a></div>`;
  }

  // ---- History ----------------------------------------------------------------

  async function loadHistory(box, ctx) {
    try {
      const data = await CFB.getJson(api('history', { ...ctx, season: null }));
      const seasons = data.seasons || [];
      if (!seasons.length) {
        box.innerHTML = empty('No past seasons found.');
        return;
      }
      const t = data.totals;
      const postLabel = CFB.sport().key === 'cfb' ? 'Bowls & playoff' : 'Postseason';
      const tiles = [
        tile(`Last ${t.seasons} seasons`, record(t.wins, t.losses, t.ties)),
        tile('Winning seasons', `${t.winningSeasons} of ${t.seasons}`),
        tile(postLabel, record(t.postseasonWins, t.postseasonLosses)),
      ];
      const best = seasons.filter((s) => s.games).slice().sort((a, b) => (b.wins / b.games) - (a.wins / a.games))[0];
      if (best) tiles.push(tile('Best season', `${best.season}: ${record(best.wins, best.losses, best.ties)}`));
      box.innerHTML = `
        <div class="team-summary">${tiles.join('')}</div>
        <div class="table-wrap">
          <table class="data-table history-table">
            <thead><tr><th>Season</th><th>Record</th>${data.conferenceRecords ? '<th>Conf</th>' : ''}<th>PF</th><th>PA</th><th>Coach</th><th>${esc(postLabel)}</th></tr></thead>
            <tbody>${seasons.map((s) => `
              <tr>
                <td><a class="team-link" href="${CFB.withSport(`/team.html?id=${encodeURIComponent(ctx.teamId)}&season=${s.season}`)}">${esc(s.season)}</a>${s.lastRank ? ` <span class="rank-badge">${esc(s.lastRank)}</span>` : ''}</td>
                <td>${esc(record(s.wins, s.losses, s.ties))}</td>
                ${data.conferenceRecords ? `<td>${s.confWins + s.confLosses ? esc(record(s.confWins, s.confLosses)) : '–'}</td>` : ''}
                <td>${esc(s.pointsFor)}</td>
                <td>${esc(s.pointsAgainst)}</td>
                <td>${esc(s.coach || '')}</td>
                <td>${s.postseason.map((p) => `<a class="team-link" href="${CFB.gameLink(p.id)}"><span class="form-${esc(p.result)}">${esc(p.result)}</span> ${esc(p.name)} vs ${esc(p.opponent)}, ${esc(p.score)}</a>`).join('<br>')}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="rank-foot">Ranks are the team's poll rank going into its last game of that season. Tap a season to see its schedule.</div>`;
    } catch (err) {
      box.innerHTML = empty('Could not load history.');
    }
  }

  return { loadDepth, loadTrends, loadRecruiting, loadHistory, rankChart, fmtSpread };
}());
