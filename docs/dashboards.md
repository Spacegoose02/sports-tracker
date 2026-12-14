# Dashboards: Dynacat, Glance, Procyon and anything that reads JSON

Stat Scraps exposes your account's data as read-only JSON so a dashboard
can show it. [Glance](https://github.com/glanceapp/glance) and its fork
Dynacat read it with a `custom-api` widget; Home Assistant, Homepage or a
script can read the same URLs.

## Your key

Sign in, open **Account**, and copy the key under **Connect other apps**.
It can only read your teams, notable games and recap; it can't change
anything. **Make a new key** on the same page revokes the old one (and
changes your calendar link).

Send it as a header:

```
Authorization: Bearer <your key>
```

If a widget can't send headers, `?key=<your key>` on the URL works for the
read-only routes below. Prefer the header: URLs end up in proxy and server
logs.

In Glance/Dynacat, keep the key out of the YAML with an environment
variable:

```yaml
- type: custom-api
  url: http://stat-scraps:3000/api/account/dashboard
  headers:
    Authorization: "Bearer ${STAT_SCRAPS_KEY}"
```

and set `STAT_SCRAPS_KEY` in Dynacat's container environment.

## Endpoints

All are `GET`, return JSON, and take the key (or a signed-in browser
session). Live data is cached for about 30 seconds, so a widget
`cache: 1m` or `2m` is plenty.

| Path | What it returns |
| --- | --- |
| `/api/account/dashboard` | Everything below in one call |
| `/api/account/notable/feed` | Your notable games with live scores, by week |
| `/api/account/notable?season=&week=` | Your notable picks for one week (rows only, no scores) |
| `/api/account/teams` | Followed teams with live, next and last game |
| `/api/account/recap` | Scrappy's latest daily recap and recap settings |
| `/api/notable/feed` | The admin's site-wide picks (no key needed) |
| `/api/f1` | Formula 1: next race, last race results, drivers' and constructors' standings (no key needed) |

### `/api/account/notable/feed`

Query: `weeks` (how many weeks from `startWeek`, default 1, max 8),
`season` and `startWeek` (default to the current college football week),
`seasontype` (2 regular season, 3 postseason).

```json
{
  "user": { "displayName": "Sam" },
  "season": 2026,
  "startWeek": 11,
  "counts": { "games": 4, "live": 1, "final": 2, "upcoming": 1 },
  "weeks": [
    {
      "week": 11,
      "games": [
        {
          "id": "401752...",
          "label": "Game of the week",
          "date": "2026-11-14T20:00:00Z",
          "name": "Florida State Seminoles at Virginia Tech Hokies",
          "shortName": "FSU @ VT",
          "venue": "Lane Stadium",
          "broadcast": "ACC Network",
          "status": { "state": "in", "shortDetail": "Q2 4:12", "completed": false },
          "home": { "id": "259", "name": "Virginia Tech Hokies", "abbreviation": "VT", "logo": "https://...", "score": 14, "winner": false, "curatedRank": 18 },
          "away": { "id": "52", "name": "Florida State Seminoles", "abbreviation": "FSU", "logo": "https://...", "score": 10, "winner": false, "curatedRank": null },
          "odds": { "details": "VT -3.5", "overUnder": 51.5 }
        }
      ]
    }
  ]
}
```

`status.state` is `pre`, `in` or `post`. Games are in the order you picked
them. A week with no picks has `"games": []`.

### `/api/account/dashboard`

```json
{
  "user": { "displayName": "Sam" },
  "generatedAt": "2026-11-14T20:41:07.000Z",
  "counts": { "teams": 3, "teamsLive": 1, "notable": 4, "notableLive": 1 },
  "teams": [ "...same as /api/account/teams" ],
  "notable": { "...same as /api/account/notable/feed" },
  "recap": { "date": "2026-11-14", "headline": "...", "text": "...", "teams": [], "createdAt": "..." },
  "errors": []
}
```

If ESPN can't be reached for one part, that part is `null` and its name
is listed in `errors`, so the rest of the widget still renders.

### `/api/account/teams`

Each team has `sport`, `name`, `abbreviation`, `logo`, `color`, `record`,
`rank`, `url` (its Stat Scraps page), and `liveGame`, `nextGame`,
`lastGame` (each a game like the one above, or `null`) plus `upcoming`
(the next three games).

## Ready-made widgets

- [`dynacat-notable-games-widget.yaml`](../dynacat-notable-games-widget.yaml):
  scorebug cards for your notable games, grouped by week.
- [`dynacat-my-teams-widget.yaml`](../dynacat-my-teams-widget.yaml): one row
  per followed team with its live or next game and last result.

Paste either into a page's `widgets:` list, set the host, and set
`STAT_SCRAPS_KEY`.

## Picking notable games

Signed in on the site, every game card under **Schedule & Scores** has a
star. Tap it to add the game to your notable games (tap again to remove).
The **Notable Games** tab shows your list. If the admin has picked games
for the week and you haven't, that tab offers to copy them in.

The admin's picks in `/admin` are now the site default: what signed-out
visitors see, and what `/api/notable/feed` returns.

### `/api/f1`

Formula 1 for dashboards, from ESPN. No key needed; refreshed every 10
minutes. Ready-made widgets are in `dynacat-f1-widgets.yaml`.

```json
{
  "season": 2026,
  "rounds": 24,
  "nextRace": {
    "name": "Las Vegas Grand Prix",
    "round": 22,
    "date": "2026-11-22T04:00:00.000Z",
    "circuit": "Las Vegas Strip Circuit", "city": "Las Vegas", "country": "United States",
    "sessions": [{ "name": "FP1", "date": "2026-11-20T00:30:00.000Z", "state": "pre" }],
    "results": []
  },
  "lastRace": {
    "name": "Brazilian Grand Prix",
    "results": [{ "position": 1, "name": "…", "shortName": "…", "team": "…", "time": "1:32:10.111", "winner": true }]
  },
  "drivers": [{ "position": 1, "name": "…", "shortName": "…", "team": "…", "points": 350, "wins": 7 }],
  "constructors": [{ "position": 1, "name": "…", "points": 650, "color": "#ff8000" }]
}
```

`nextRace` is null between seasons. If ESPN fails for one part, the rest
still comes back and `errors` says which part is missing.

## Procyon

Procyon dashboard tiles come from `/procyon-widget.json`, which
answers in Procyon's widget JSON (version 1). It needs no key or login
(Procyon sends none, and it only shows data the site already shows to
everyone), answers from a 15 second cache, stays well under Procyon's 8
second and 256 KB limits, and returns a one-row error tile instead of
hanging if ESPN is slow.

### As an app widget

If Stat Scraps is installed as a Procyon app, add this to its `app.json`
or store template:

```json
"widget": { "path": "/procyon-widget.json?league=cfb", "port": 0, "refresh": 60 }
```

`port: 0` uses the app's Web UI port (3000 unless you changed it). Use any
of the URLs below as `path`. One app can only have one widget block, so
add the others as custom widgets.

### As a custom widget

On the Procyon dashboard, click **Add widget**, choose **Widget JSON** and
enter the full URL, e.g. `http://192.168.1.10:3000/procyon-widget.json?league=nfl`.

### URLs

| URL | Tile |
| --- | --- |
| `/procyon-widget.json` | College football scoreboard |
| `/procyon-widget.json?league=nfl` | One league's scoreboard (`nfl`, `nba`, `mcbb`, `nhl`, `mlb`, `epl`... any key from `/api/sports`) |
| `/procyon-widget.json?league=all` | Live games across every league, then what starts next |
| `/procyon-widget.json?teams=cfb:259,nba:2` | Your teams: each one's live game, else its result from the last day, else its next game |
| `/procyon-widget.json?league=nfl&team=12` | The same for teams in one league (`team=12,8`) |
| `/procyon-widget.json?view=news&league=cfb` | Top headlines (`league=all` mixes every sport) |
| `/procyon-widget.json?view=rankings` | College football top 25 (`league=mcbb` or `wcbb` for basketball) |

Options for any of them:

| Option | What it does |
| --- | --- |
| `limit` | How many rows (default 8, rankings 10, max 50) |
| `title` | Tile title instead of the default ("NFL", "My teams") |
| `poll` | Rankings only: `ap`, `coaches` or `cfp` (default: the first poll ESPN lists, the CFP rankings while they're out) |
| `tz` | Time zone for start times, e.g. `America/Chicago` (default: the container's `TZ`) |
| `links=public` | Make links absolute under `PUBLIC_URL`, for when the dashboard is opened from outside your network |

Team ids are ESPN's: they're in the address of a team's page on the site
(`/team.html?id=259`).

### What a scoreboard tile shows

Live games come first (the closest and highest-ranked at the top), then
the next games by start time, then the latest finals. Each game has both
teams' abbreviations (with the poll rank, e.g. `#3 UGA`), scores and ESPN
logos; `sub` is the clock (`2:13 - 4th`), the start time and TV channel
(`Sat 7:30 PM · ABC`), or `Final`. The status is `live` (pulsing), `info`
(upcoming) or `ok` (final). Each game links to its game page on Stat
Scraps and the tile header to the league's scores page. The tile asks for
a 30 second refresh while a game is live and 2 minutes otherwise; news
asks for 10 minutes and rankings an hour.

Links are relative (`/game.html?id=…`), which Procyon points at the host
name you opened it with and Stat Scraps' port, so they open in your
browser.

```json
{
  "version": 1,
  "type": "scoreboard",
  "title": "NFL",
  "link": "/scores?sport=nfl",
  "refresh": 30,
  "updated": "2026-12-07T21:30:00.000Z",
  "items": [
    {
      "away": { "name": "BUF", "score": 21, "logo": "https://a.espncdn.com/i/teamlogos/nfl/500/buf.png" },
      "home": { "name": "KC", "score": 24, "logo": "https://a.espncdn.com/i/teamlogos/nfl/500/kc.png" },
      "sub": "2:13 - 4th",
      "status": "live",
      "link": "/game.html?id=401772938&source=espn&sport=nfl"
    }
  ]
}
```
