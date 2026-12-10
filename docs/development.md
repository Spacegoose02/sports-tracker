# Development guide

## Running locally

```bash
npm install
cp .env.example .env   # edit ADMIN_PASSWORD / SESSION_SECRET
npm start
```

Then open `http://localhost:3000`. Node 22 is what the Docker image and CI
use.

## Tests

```bash
npm test
```

The Home Assistant integration has its own Python tests
(`tests/home_assistant`, see [the Home Assistant guide](home-assistant.md)).
Both run on every pull request through GitHub Actions.

Those tests use saved samples of ESPN's answers. A separate **live data
check** calls the real ESPN (and CollegeFootballData.com, when a
`CFBD_API_KEY` repository secret is set) through the app's own parsers and
checks the fields the pages rely on are still there:

```bash
npm run test:live
```

GitHub Actions runs it every Monday, on any pull request that changes the
ESPN or CFBD code, and from the Actions tab (**Live data check -> Run
workflow**). A failed run means ESPN changed something, and the failing check
names the field.

## How it's put together

- `server.js` starts Express; routes are in `src/routes/` (`api.js`,
  `stats.js`, `account.js`, `family.js`, `admin.js`, `scrappy.js`,
  `stories.js`).
- `src/espn.js` talks to ESPN. ESPN doesn't publish a schema, so if a field
  looks off on live data it's usually a one-line fix there.
- `src/sports.js` lists every league. To add a league ESPN covers, add one
  entry there.
- Pages are plain HTML in `public/` with their scripts in `public/js/` and
  styles in `public/css/`. `public/js/shared.js` holds the header, search,
  live ticker and helpers every page uses.
- Data is a single SQLite file (`cfb-tracker.db` in `DATA_DIR`), opened in
  `src/db.js`.

Every page and API route takes `?sport=`. Useful routes:

| Route | What |
|---|---|
| `/api/home?teams=cfb:259,nba:25` | Everything on the home page in one call |
| `/api/scoreboard?sport=` | A sport's games |
| `/api/team/:id/roster`, `/depth`, `/trends?season=`, `/history`, `/advanced` | Team hub tabs |
| `/api/player/:id`, `/api/leaders`, `/api/fantasy?week=&format=ppr\|half\|standard` | Players and leaders |
| `/api/explorer?sport=&view=players\|teams&group=&season=` | Stat Explorer |
| `/api/ratings?sport=cfb\|nfl&season=`, `/api/power-rankings?sport=` | Ratings and power rankings |
| `/api/game/:id/story?sport=`, `/api/game/:id/advanced?sport=cfb` | Previews, recaps and advanced box scores |
| `/api/awards?sport=cfb` | Award races |
| `/api/brackets?sport=cfb\|mcbb&season=` | Playoffs and brackets |
| `/api/conferences?sport=`, `/api/conference?sport=&conf=` | Conference hubs |
| `/api/race?sport=cfb&group=` | Conference race |
| `/api/recruiting/team?team=Virginia%20Tech` | One team's class, portal moves and tracker moves |
| `/api/news/teams?sport=cfb&teams=259,52` | News for followed teams |
| `/api/notable/feed` | The admin's notable picks with live scores |
| `/api/f1` | Next race, last results and championships |
| `/api/family/...` | Family leagues, saved Kids Zone data and chat (`src/routes/family.js`) |

### Speed: bundling and server rendering

In production each page's scripts and stylesheets are joined and minified
with esbuild as the page is sent. Bundles are named after their contents
(`/assets/js-<hash>.js`) and cached for a year. Files most pages share go in
a core bundle every page reuses, so moving between pages downloads only that
page's own code. `BUNDLE_ASSETS=false` turns it off.

The home, scores, team and game pages arrive with their first view already
rendered on the server, with a real title, description and canonical link
for search results and link previews. Game pages also carry schema.org
`SportsEvent` data. If ESPN takes longer than `SSR_BUDGET_MS` the plain page
is sent. See `src/assets.js` and `src/ssr.js`.

### Spanish

`public/js/i18n.js` translates the rendered page from a dictionary of the
English UI text (`public/js/i18n-es.js`), so page scripts keep writing
English. To translate new UI text, add the exact English string and its
Spanish version to that file; anything missing shows in English. Team names,
headlines and Scrappy's replies are never run through the dictionary.

### Accessibility

`public/js/a11y.js` and `public/css/a11y.css` add the skip link, focus ring,
keyboard access for clickable cards, `aria-pressed` on tab buttons, and a
screen reader announcement when the score changes on a game page.

### Scrappy

The server side is `src/scrappy.js` (the prompt and tools) and
`src/routes/scrappy.js`; the bubble is `public/js/scrappy.js` and
`public/css/scrappy.css`. Previews, recaps and power rankings are in
`src/stories.js` and `public/js/game-story.js`, and are saved in SQLite so
each is written once (previews are rewritten only when their facts change).

### Kids Zone hooks

Every celebration fires a `tracker:score` event on `window`, for things like
a Home Assistant hook:

```js
window.addEventListener('tracker:score', (e) => {
  // e.detail: { kind: 'score' | 'win', sport, gameId, teamId, teamName,
  //             color, points, label, score, opponent: { id, name, score } }
});
```

Saved data goes through `Kids.store` (`public/js/kids.js`). Listen for
`tracker:kids-data` to know when something changed, and wait for
`Kids.ready` before reading saved data on page load.

### Live field diagram

The football field on game pages, the TV wall and Home Assistant is built
from ESPN's live `situation` data. It assumes `yardLine` is 0 to 100 from the
possessing team's own goal line. If the ball ever shows on the wrong side of
the field, check `parseSituation` in `src/espn.js` and `computeFieldData` in
`public/js/game.js`.

### Service worker

The service worker is `public/sw.js`. If you change how it caches, bump its
`VERSION` so every phone drops the old cache on its next visit.

## Publishing the image and cutting releases

`.github/workflows/docker.yml` builds the image on every pull request and
pushes `latest` (plus a short commit tag) from `main`.

To cut a release, open **Actions**, pick **Release**, click **Run workflow**
and enter a version such as `1.11.0`. It runs the tests, publishes
`ghcr.io/spacegoose02/sports-tracker:1.11.0` (and `1.11`, `latest`), tags
`v1.11.0` and creates the GitHub release. Release notes come from
`docs/releases/v1.11.0.md` if you write one, otherwise GitHub lists the
merged pull requests. Pushing a `v*` tag yourself also publishes versioned
images.

The first time an image is published, open the package on GitHub (your
profile, **Packages**, **sports-tracker**, **Package settings**) and set its
visibility to **Public** so Unraid can pull it without logging in.

## Screenshots

The screenshots in `docs/img/` were taken with sample data at a 2x device
scale, then shrunk and saved as 256-color PNGs to keep the repo small.
