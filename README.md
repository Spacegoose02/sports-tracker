<p align="center"><img src="public/img/scrappy-logo.png" alt="Stat Scraps with Scrappy" width="320" /></p>

<h1 align="center">Stat Scraps</h1>

<p align="center"><b>Every sport, today.</b> College football first, plus 21 more leagues.<br />
Scores, stats, news, recruiting and an AI sports guru, in one self-hosted Docker container.</p>

<p align="center">
  <a href="docs/features.md">Feature guide</a> ·
  <a href="docs/install.md">Install</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="docs/admin.md">Admin</a> ·
  <a href="docs/integrations.md">Integrations</a> ·
  <a href="docs/releases/">Release notes</a>
</p>

<p align="center">
  <img src="docs/img/home-desktop.png" alt="Stat Scraps home page" width="620" />
  <img src="docs/img/home-phone.png" alt="Stat Scraps on a phone" width="200" />
</p>

Scrappy, the raccoon in the backwards cap, is the site's mascot and resident
college football guru. Stat Scraps pulls live data from ESPN's public API (plus
CollegeFootballData.com for recruiting and advanced stats), keeps your
accounts and picks in one small SQLite file, and runs on anything that runs
Docker, including Unraid.

## What's in it

- **Scores for every sport**: college football, basketball, baseball,
  softball, soccer, volleyball and hockey; the NFL, NBA, MLB, NHL, WNBA,
  Premier League, MLS and Champions League; NASCAR, F1, UFC and the PGA
  Tour. Live field diagrams, play-by-play, box scores, odds, TV and radio.
- **College football depth**: rankings and poll comparisons, conference hubs
  and the conference race, the CFP bracket with a "What if?" picker, bowl
  watch, Heisman watch, SP+ and EPA, and the site's own ratings and
  projections from 10,000 simulations.
- **Recruiting and the transfer portal**: a live commitments tracker, portal
  filters and recruit profiles.
- **Ask Scrappy**: an AI chat that answers from the site's live data, plus
  AI game previews, recaps, weekly power rankings and a morning recap of
  your teams.
- **Your teams everywhere**: follow any team, get game alerts and a
  calendar feed, and sign in with email or SSO (Tinyauth, Google, any OIDC).
- **Family features**: kid mode, pick'em, trivia, game day bingo, family
  leagues and a bracket challenge.
- **For the den**: a TV wall, multiview, countdowns, 11 themes, Spanish,
  and installs on phones as an app.
- **Plays well with others**: Home Assistant scorecards, Dynacat/Glance and Procyon
  widgets, Den Duty and BingeBandit.

<p align="center">
  <img src="docs/img/recruiting-commitments.png" alt="Recruiting commitments tracker" width="410" />
  <img src="docs/img/wall-tv.png" alt="TV wall" width="410" />
</p>
<p align="center">
  <img src="docs/img/scrappy-chat.png" alt="Ask Scrappy chat" width="230" />
  <img src="docs/img/playoffs-what-if.png" alt="CFP What if picker" width="590" />
</p>

See the **[feature guide](docs/features.md)** for the full tour with
screenshots.

## Quick start

```bash
docker run -d \
  --name cfb-tracker \
  --restart unless-stopped \
  -p 3000:3000 \
  -e ADMIN_PASSWORD="something-private" \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -v /path/to/appdata/cfb-tracker:/app/data \
  ghcr.io/spacegoose02/sports-tracker:latest
```

Open `http://<server>:3000`. On Unraid, use the Docker tab template instead.
The [install guide](docs/install.md) covers Unraid, Docker Compose, reverse
proxies and updating.

Optional extras, each off until you set it:

| To get | Set |
|---|---|
| Ask Scrappy and AI previews and recaps | `ANTHROPIC_API_KEY`, or `OLLAMA_URL` |
| The morning recap by email | `SMTP_HOST` and friends ([email settings](docs/configuration.md#email)) |
| Recruiting data and advanced college football stats | `CFBD_API_KEY` (free) |
| Sign in with Tinyauth, Google or OIDC | **Admin > Sign-in providers** |
| Game alerts and installing on phones | Serve the site over HTTPS |

Every setting is in [configuration](docs/configuration.md).

### Procyon dashboard widgets

`/procyon-widget.json` serves live tiles in Procyon's widget format, with
no login needed:

| URL | Tile |
|---|---|
| `/procyon-widget.json?league=cfb` | Scoreboard for one league (`nfl`, `nba`, `mcbb`, `nhl`...) |
| `/procyon-widget.json?league=all` | Live games across every league |
| `/procyon-widget.json?teams=cfb:259,nba:2` | Your teams' live, latest or next games |
| `/procyon-widget.json?view=news&league=cfb` | Top headlines |
| `/procyon-widget.json?view=rankings` | Top 25 poll |

As a Procyon app widget: `"widget": { "path": "/procyon-widget.json?league=cfb", "port": 0, "refresh": 60 }`.
All the options are in [dashboards](docs/dashboards.md#procyon).

## Documentation

| Guide | What's in it |
|---|---|
| [Feature guide](docs/features.md) | Every page and feature, with screenshots |
| [Install](docs/install.md) | Unraid, Docker Compose, `docker run`, reverse proxy, updating |
| [Configuration](docs/configuration.md) | Every environment variable |
| [Admin](docs/admin.md) | Notable games, radio and TV fixes, sign-in providers, users, system status, backups, security |
| [Integrations](docs/integrations.md) | Private feed key, Den Duty, Scrappy's recap API, BingeBandit relay and watch links |
| [Home Assistant](docs/home-assistant.md) | Sensors, scorecards and score automations |
| [Dashboards](docs/dashboards.md) | Dynacat, Glance and Procyon widgets |
| [Development](docs/development.md) | Running locally, tests, how it's built, cutting releases |
| [Release notes](docs/releases/) | What changed in each version |
| [Early change notes](docs/history.md) | Notes from before v1.0.0 |

## Credits

Scores, stats and schedules from ESPN. Recruiting and advanced stats from
[CollegeFootballData.com](https://collegefootballdata.com). Headlines link to
their publishers. Stat Scraps isn't affiliated with any league or team.
