// Scrappy's preview (before kickoff) or recap (once final) above the game
// tabs. Listens for the game page's own load event, so it costs nothing
// while a game is live. Data: GET /api/game/:id/story?sport=
(function () {
  const params = new URLSearchParams(location.search);
  const gameId = params.get('id');
  const source = params.get('source') || 'espn';
  const box = document.getElementById('gameStory');
  if (!box || !gameId || source !== 'espn') return;
  let shownFor = '';

  function paragraphs(text) {
    return String(text || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
      .map((p) => `<p>${CFB.esc(p)}</p>`).join('');
  }

  async function load(state) {
    shownFor = state;
    try {
      const story = await CFB.getJson(CFB.withSport(`/api/game/${encodeURIComponent(gameId)}/story`));
      if (!story || !story.available || shownFor !== state) return;
      const label = story.kind === 'recap' ? "Scrappy's recap" : "Scrappy's preview";
      box.innerHTML = `
        <details class="game-story-card" open>
          <summary><img src="/img/scrappy-head.png" alt="" width="28" height="28"><span class="gs-label">${label}</span><strong class="gs-headline">${CFB.esc(story.headline || '')}</strong></summary>
          <div class="gs-body">${paragraphs(story.body)}</div>
          <p class="gs-foot">${story.source === 'scrappy' ? 'Written by Scrappy (AI) from the stats on this page.' : 'Put together from the stats on this page.'}</p>
        </details>`;
      box.hidden = false;
    } catch (err) {
      box.hidden = true;
    }
  }

  window.addEventListener('tracker:game-loaded', (e) => {
    const detail = e.detail || {};
    const state = detail.status && detail.status.state;
    if (state === 'in') { box.hidden = true; shownFor = 'in'; return; }
    if ((state === 'pre' || state === 'post') && state !== shownFor) load(state);
  });
}());
