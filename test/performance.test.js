// Bundled assets (src/assets.js) and server-rendered first views (src/ssr.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers');
const { createApp } = require('../src/app');
const { createAssets, bundlingEnabled } = require('../src/assets');
const { createRenderers, applyRender, fillById } = require('../src/ssr');

function tmpPublic(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-test-'));
  Object.entries(files).forEach(([name, text]) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  });
  return dir;
}

async function listen(app) {
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

// ---- Bundling ----------------------------------------------------------------

test('bundling is on in production and can be switched either way', () => {
  assert.strictEqual(bundlingEnabled({ NODE_ENV: 'production' }), true);
  assert.strictEqual(bundlingEnabled({}), false);
  assert.strictEqual(bundlingEnabled({ NODE_ENV: 'production', BUNDLE_ASSETS: 'false' }), false);
  assert.strictEqual(bundlingEnabled({ BUNDLE_ASSETS: 'true' }), true);
});

test('runs of tags become one minified, fingerprinted file each, in order', () => {
  const dir = tmpPublic({
    'js/a.js': '// comment\nvar Shared = { n: 1 };\n',
    'js/b.js': 'function useIt() { return Shared.n + 1; }',
    'js/late.js': 'var Late = true',
    'js/c.js': 'var C = 3',
    'css/x.css': '.x { color: red; }\n',
    'css/y.css': '.y { color: blue; }',
  });
  const assets = createAssets({ publicDir: dir, env: { BUNDLE_ASSETS: 'true' }, logger: { warn() {} } });
  const page = [
    '<script src="/js/late.js" defer></script>',
    '<link rel="stylesheet" href="/css/x.css" />',
    '<link rel="stylesheet" href="/css/y.css" />',
    '<script src="/js/a.js"></script>',
    '<p>body</p>',
    '<script src="/js/a.js"></script>',
    '<script src="/js/b.js"></script>',
    '<script src="/js/c.js" defer></script>',
  ].join('\n');
  const out = assets.rewrite(page);
  const urls = [...out.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  // Head run: styles first, then the blocking script, the deferred one
  // last (one file each, so a single file stays as it was). Body run: two
  // blocking scripts bundled, the deferred one after.
  assert.match(urls[0], /^\/assets\/css-[a-f0-9]{12}\.css$/);
  assert.strictEqual(urls[1], '/js/a.js');
  assert.strictEqual(urls[2], '/js/late.js');
  assert.match(urls[3], /^\/assets\/js-[a-f0-9]{12}\.js$/);
  assert.strictEqual(urls[4], '/js/c.js');
  assert.ok(out.indexOf('<p>body</p>') > out.indexOf('/js/late.js'), 'nothing moves past other markup');
  const css = assets.bundles.get(urls[0].slice(8)).body;
  assert.ok(css.indexOf('.x') < css.indexOf('.y') && !/\n\s+color/.test(css));
  const js = assets.bundles.get(urls[3].slice(8)).body;
  assert.ok(!js.includes('comment'));
  // Classic scripts: the bundle still defines Shared and useIt globally.
  const scope = {};
  new Function('scope', `${js}; scope.r = useIt();`)(scope); // eslint-disable-line no-new-func
  assert.strictEqual(scope.r, 2);
});

test('files most pages share go in a core bundle that every such page reuses', () => {
  const head = '<link rel="stylesheet" href="/css/base.css" />\n<link rel="stylesheet" href="/css/theme.css" />\n';
  const dir = tmpPublic({
    'css/base.css': '.base { color: red; }',
    'css/theme.css': '.theme { color: blue; }',
    'css/one.css': '.one { color: green; }',
    'css/two.css': '.two { color: gray; }',
    'js/shared.js': 'var Shared = 1',
    'js/one.js': 'var One = Shared + 1',
    'js/two.js': 'var Two = Shared + 2',
    'one.html': `${head}<link rel="stylesheet" href="/css/one.css" />\n<script src="/js/shared.js"></script>\n<script src="/js/one.js"></script>`,
    'two.html': `${head}<link rel="stylesheet" href="/css/two.css" />\n<script src="/js/shared.js"></script>\n<script src="/js/two.js"></script>`,
    'three.html': head,
  });
  const assets = createAssets({ publicDir: dir, env: { BUNDLE_ASSETS: 'true' }, logger: { warn() {} } });
  const urlsOf = (f) => [...assets.rewrite(fs.readFileSync(path.join(dir, f), 'utf8')).matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  const one = urlsOf('one.html');
  const two = urlsOf('two.html');
  // css core, css page, js core, js page.
  assert.strictEqual(one.length, 4, one.join(' '));
  assert.strictEqual(one[0], two[0], 'same core stylesheet bundle');
  assert.strictEqual(one[2], two[2], 'same core script bundle');
  assert.notStrictEqual(one[3], two[3]);
  assert.notStrictEqual(one[1], two[1]);
  const core = assets.bundles.get(one[0].slice(8)).body;
  assert.ok(core.indexOf('.base') < core.indexOf('.theme') && !core.includes('.one'));
  assert.ok(assets.bundles.get(one[1].slice(8)).body.includes('.one'));
});

test('a file that changes gets a new bundle name', () => {
  const dir = tmpPublic({ 'js/a.js': 'var A = 1', 'js/b.js': 'var B = 2' });
  const assets = createAssets({ publicDir: dir, env: { BUNDLE_ASSETS: 'true' }, logger: { warn() {} } });
  const page = '<script src="/js/a.js"></script>\n<script src="/js/b.js"></script>';
  const first = assets.rewrite(page);
  const later = new Date(Date.now() + 5000);
  fs.writeFileSync(path.join(dir, 'js/b.js'), 'var B = 3');
  fs.utimesSync(path.join(dir, 'js/b.js'), later, later);
  assert.notStrictEqual(assets.rewrite(page), first);
});

test('a file esbuild cannot parse leaves its run as written', () => {
  const dir = tmpPublic({ 'js/a.js': 'var A = 1', 'js/b.js': 'this is not ( javascript' });
  const assets = createAssets({ publicDir: dir, env: { BUNDLE_ASSETS: 'true' }, logger: { warn() {} } });
  const page = '<script src="/js/a.js"></script>\n<script src="/js/b.js"></script>';
  assert.strictEqual(assets.rewrite(page).trim(), page);
});

test('pages are served with bundles, and bundles with a year-long immutable cache', async () => {
  const app = await listen(createApp({ env: { BUNDLE_ASSETS: 'true', SSR: 'false' }, logger: { warn() {} } }));
  try {
    const html = await (await fetch(`${app.url}/game.html?id=1`)).text();
    const urls = [...html.matchAll(/<script src="([^"]+)"|<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1] || m[2]);
    // A shared core bundle and the page's own one for each kind of run.
    assert.ok(urls.length <= 7, `game page loads ${urls.length} files`);
    assert.ok(urls.every((u) => u.startsWith('/assets/')), urls.join(' '));
    const res = await fetch(`${app.url}${urls[0]}`);
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get('cache-control'), /max-age=31536000, immutable/);
    assert.strictEqual((await fetch(`${app.url}/assets/js-000000000000.js`)).status, 404);
  } finally {
    await app.close();
  }
});

// ---- Server rendering --------------------------------------------------------

const team = (id, name, extra = {}) => ({ id, name, shortName: name, logo: `https://a.espncdn.com/${id}.png`, ...extra });

function fakeDs() {
  const g = (id, state, extra = {}) => ({
    id,
    date: '2026-11-29T20:00Z',
    venue: 'Rice Stadium',
    broadcast: 'ESPN',
    status: { state, completed: state === 'post', detail: state === 'post' ? 'Final' : 'Sat, Dec 6th at 3:30 PM EST', shortDetail: state === 'in' ? 'Q3 4:12' : state === 'post' ? 'Final' : 'Sat, Dec 6th at 3:30 PM EST' },
    away: { ...team('1', 'Rice Owls'), score: 21, winner: false, records: [{ summary: '6-6' }] },
    home: { ...team('2', 'Tulane <Green Wave>'), score: 28, winner: true, records: [{ summary: '9-3' }] },
    ...extra,
  });
  return {
    calls: [],
    async getGameSummary(id) {
      this.calls.push(['game', id]);
      if (id === '999') throw new Error('ESPN is down');
      return {
        id, date: '2026-11-29T20:00Z', venue: 'Yulman Stadium', broadcast: 'ESPN2',
        status: { state: 'post', completed: true, detail: 'Final', shortDetail: 'Final' },
        teams: [
          { ...team('1', 'Rice Owls'), homeAway: 'away', score: 21, winner: false, record: '6-6' },
          { ...team('2', 'Tulane Green Wave'), homeAway: 'home', score: 28, winner: true, record: '9-3', rank: 22 },
        ],
      };
    },
    async getTeamInfo(id) { return { id, name: 'Tulane Green Wave', logo: 'https://a.espncdn.com/2.png', record: '9-3', standingSummary: '1st in AAC', rank: 22 }; },
    async getTeamSchedule() { return { games: [g('10', 'post'), g('11', 'pre')] }; },
    async getScoreboard() { return { week: 14, games: [g('10', 'post'), g('12', 'in')] }; },
  };
}

const fakeHome = {
  async buildHome() {
    return {
      counts: { live: 1 },
      leagues: [
        { key: 'cfb', label: 'College Football', shortLabel: 'CFB', inSeason: true, counts: { live: 1 }, games: [{ id: '12', status: { state: 'in', shortDetail: 'Q3 4:12' }, away: team('1', 'Rice', { score: 7 }), home: team('2', 'Tulane', { score: 10 }) }], events: [] },
        { key: 'mlb', label: 'MLB', shortLabel: 'MLB', inSeason: false, counts: {}, games: [], events: [] },
      ],
    };
  },
};

async function ssrApp(extra = {}) {
  const ds = fakeDs();
  const renderers = createRenderers({ ds, home: fakeHome, savedStory: () => ({ kind: 'recap', headline: 'Tulane holds on', body: 'One.\n\nTwo.' }), logger: { warn() {} }, ...extra });
  const app = await listen(createApp({ env: { PUBLIC_URL: 'https://example.test' }, logger: { warn() {} }, ssr: { renderers } }));
  return { app, ds };
}

test('game pages arrive with the score, a real title, the recap and schema.org data', async () => {
  const { app } = await ssrApp();
  try {
    const html = await (await fetch(`${app.url}/game.html?id=401&source=espn&sport=cfb&utm=x`)).text();
    assert.match(html, /<title>Rice Owls 21, Tulane Green Wave 28 \(Final\) &middot; Stat Scraps<\/title>/);
    assert.match(html, /<meta property="og:title" content="Rice Owls 21, Tulane Green Wave 28 \(Final\) · Stat Scraps" \/>/);
    assert.match(html, /<meta name="description" content="College Football: Rice Owls 21, Tulane Green Wave 28\. Final at Yulman Stadium\./);
    assert.match(html, /<link rel="canonical" href="https:\/\/example\.test\/game\.html\?id=401&amp;sport=cfb" \/>/);
    assert.match(html, /id="gameScorebug" data-ssr>.*game-side-score winner">28</s);
    assert.match(html, /href="\/team\.html\?id=2&amp;source=espn">#22 Tulane Green Wave</);
    assert.ok(!/Loading&hellip;<\/div>\s*<div class="game-scorebug/.test(html));
    // The saved recap, shown (no longer hidden).
    assert.match(html, /<div id="gameStory" class="game-story" data-ssr><details class="game-story-card" open>.*Tulane holds on.*<p>One\.<\/p><p>Two\.<\/p>/s);
    const ld = JSON.parse(/<script type="application\/ld\+json">([^<]*)<\/script>/.exec(html)[1]);
    assert.strictEqual(ld['@type'], 'SportsEvent');
    assert.strictEqual(ld.homeTeam.name, 'Tulane Green Wave');
    assert.strictEqual(ld.url, 'https://example.test/game.html?id=401');
  } finally {
    await app.close();
  }
});

test('team pages arrive with the team, upcoming games and results, escaped', async () => {
  const { app } = await ssrApp();
  try {
    const html = await (await fetch(`${app.url}/team.html?id=2&sport=nfl`)).text();
    assert.match(html, /<title>Tulane Green Wave NFL scores, schedule and stats &middot; Stat Scraps<\/title>/);
    assert.match(html, /<h1 id="pageTitle" data-ssr>Tulane Green Wave<\/h1>/);
    assert.match(html, /9-3 overall · 1st in AAC/);
    assert.match(html, /<link rel="canonical" href="https:\/\/example\.test\/team\.html\?id=2&amp;sport=nfl" \/>/);
    const upcoming = /id="teamUpcoming" data-ssr>(.*?)<\/section>/s.exec(html)[1];
    assert.match(upcoming, /href="\/game\.html\?id=11&amp;source=espn&amp;sport=nfl"/);
    assert.match(upcoming, /Tulane &lt;Green Wave&gt;/);
    assert.ok(!upcoming.includes('<Green'));
    assert.match(html, /id="teamResults" data-ssr>.*data-id="10"/s);
  } finally {
    await app.close();
  }
});

test('the scores and home pages arrive with games, and the shell comes back when ESPN fails', async () => {
  const { app } = await ssrApp();
  try {
    const scores = await (await fetch(`${app.url}/scores`)).text();
    assert.match(scores, /<title>College Football scores, week 14 &middot; Stat Scraps<\/title>/);
    assert.match(scores, /<div id="gameList" data-ssr><div class="game-list"><div class="game-card is-final" data-id="10"/);
    assert.match(scores, /1 live now/);
    // A picked week is left to the page.
    assert.match(await (await fetch(`${app.url}/scores?week=3`)).text(), /<div id="gameList">\s*<div class="game-list"><\/div>/);
    const front = await (await fetch(`${app.url}/`)).text();
    assert.match(front, /id="homeSummary" aria-live="polite" data-ssr>1 game live right now across 1 league\./);
    assert.match(front, /class="lc-title" href="\/scores"/);
    assert.ok(!/MLB scores/.test(front), 'leagues out of season are left out');
    const down = await (await fetch(`${app.url}/game.html?id=999`)).text();
    assert.match(down, /<title>Game &middot; Stat Scraps<\/title>/);
    assert.match(down, /id="gameScorebug">Loading&hellip;/);
  } finally {
    await app.close();
  }
});

test('a slow source gives up at the time budget and sends the shell', async () => {
  const slow = { getGameSummary: () => new Promise((r) => setTimeout(() => r(null), 2000)) };
  const r = createRenderers({ ds: slow, home: fakeHome, timeoutMs: 50, logger: { warn() {} } });
  const started = Date.now();
  assert.strictEqual(await r.render('game.html', { query: { id: '5' } }, { base: '' }), null);
  assert.ok(Date.now() - started < 1000);
  assert.strictEqual(await r.render('news.html', { query: {} }), null, 'pages without a renderer');
  assert.strictEqual(await r.render('game.html', { query: { id: '../x' } }), null, 'bad ids');
});

test('fillById replaces nested containers whole and leaves the rest', () => {
  const html = '<div id="a" hidden><div class="x"><div>old</div></div></div><div id="b">keep</div>';
  assert.strictEqual(fillById(html, 'a', 'new'), '<div id="a" data-ssr>new</div><div id="b">keep</div>');
  assert.strictEqual(fillById(html, 'missing', 'new'), html);
  assert.strictEqual(applyRender(html, null), html);
});
