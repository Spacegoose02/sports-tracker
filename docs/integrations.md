# Integrations

Stat Scraps works with Home Assistant, dashboards, Den Duty, BingeBandit and AI assistants.

- [Home Assistant](home-assistant.md): sensors for your teams, a live
  scorecard and score events for automations.
- [Dashboards (Dynacat / Glance)](dashboards.md): ready-to-paste widgets.
- [Your teams in other apps (Den Duty)](#your-teams-in-other-apps-den-duty)
- [BingeBandit](#bingebandit)
- [AI assistants (MCP server)](#ai-assistants-mcp-server): Claude, ChatGPT and
  Home Assistant's voice assistant can read your scores and stats.

## Private feed key

Every signed-in account has a private, read-only key on the account page,
under **Connect other apps**. Another app sends it as
`Authorization: Bearer <key>`. **Make a new key** revokes the old one (and
changes the calendar link). Signed in on the site itself, the same endpoints
work with the session cookie and no key.

| Endpoint | Returns |
|---|---|
| `/api/account/teams` | Followed teams with live, next and last game, plus Scrappy's latest recap |
| `/api/account/recap` | Scrappy's latest morning recap and its schedule |
| `/api/account/dashboard` | Teams, notable games and the recap in one call |
| `/api/account/notable/feed?weeks=3` | Your notable games with live scores |
| `/calendar/<key>.ics` | Calendar feed of every game for your teams |

## Your teams in other apps (Den Duty)

Den Duty reads each person's followed teams to show them on its family wall
and kid boards.

<p>
  <img src="img/den-duty-family-wall.png" alt="Den Duty family wall" width="430" />
  <img src="img/den-duty-kid-board.png" alt="Den Duty kid board" width="200" />
</p>

```
GET /api/account/teams
Authorization: Bearer <key>
```

```json
{
  "user": { "displayName": "Sam" },
  "teams": [{
    "sport": "cfb", "sportLabel": "College Football",
    "id": "259", "name": "Virginia Tech Hokies", "abbreviation": "VT",
    "logo": "https://...", "color": "#630031", "record": "6-3", "rank": null,
    "url": "https://sports.example.com/team.html?id=259&source=espn&sport=cfb",
    "liveGame": null,
    "nextGame": { "id": "401...", "date": "2026-11-07T20:00Z", "status": { "state": "pre" }, "home": {...}, "away": {...}, "broadcast": "ACC Network" },
    "lastGame": { ... },
    "upcoming": [ ... next 3 games ... ]
  }],
  "recap": { ... }
}
```

Games have the same shape as `/api/scoreboard` games. `recap` is Scrappy's
latest morning recap, or `null`.

### Scrappy's morning recap

```
GET /api/account/recap
Authorization: Bearer <key>
```

```json
{
  "user": { "displayName": "Sam" },
  "enabled": true, "time": "07:30", "timeZone": "America/New_York",
  "recap": {
    "date": "2026-11-02",
    "headline": "Hokies hold off FSU 31-24",
    "text": "Big night in Blacksburg! ...",
    "source": "scrappy",
    "createdAt": "2026-11-02T12:30:04Z",
    "teams": [{ "sport": "cfb", "id": "259", "name": "Virginia Tech Hokies", "record": "7-2", "rank": 22,
                "result": { "opponent": "Florida State", "teamScore": 31, "opponentScore": 24, "outcome": "W", ... },
                "live": null,
                "next": { "opponent": "Miami", "when": "Sat, Nov 7 3:30 PM", "tv": "ACC Network", ... } }]
  }
}
```

The schedule checks once a minute (`DAILY_RECAP=false` turns it off). If the
server is down at someone's time, their recap still goes out when it comes
back, up to three hours late. With `ANTHROPIC_API_KEY` set, Scrappy writes it
from the live data only; without a key, a plain recap is built from the same
facts. Home Assistant has a recap sensor; see
[the Home Assistant guide](home-assistant.md#scrappys-daily-recap).

## BingeBandit

### Sharing ESPN data (the ESPN relay)

Other apps on your network can read ESPN through Stat Scraps, so ESPN is
asked once and everyone shares the cached answer. BingeBandit's Sports
section uses this.

1. Set `RELAY_API_KEY` to a long random string (for example the output of
   `openssl rand -hex 24`) and restart the container. The relay stays off
   while it's unset.
2. In BingeBandit, open **Server → Settings → Sports data**, enter this
   server's address (e.g. `http://192.168.1.10:3000`) and the same key.

`GET /espn/site/v2/sports/{sport}/{league}/{endpoint}` with header
`X-Api-Key: <key>` answers what ESPN's
`https://site.api.espn.com/apis/site/v2/sports/...` would, for any league.
Only the read endpoints apps need are relayed: `scoreboard`, `teams`,
`teams/{id}`, `teams/{id}/schedule`, `summary`, `rankings` and `news`.
Answers are kept 15 seconds while a game in them is live or about to start,
5 to 10 minutes otherwise, and 12 hours for team lists. If ESPN fails, the
last copy (up to a day old) is served with `X-Cache: STALE`. If Stat Scraps
is down, BingeBandit reads ESPN directly until it's back.

### Watch on BingeBandit

The game page's **Where to watch** box can link straight to the BingeBandit
Live TV channel showing the game.

<img src="img/where-to-watch.png" alt="Where to watch with a Watch on BingeBandit link" width="450" />

1. Pair the apps as above (`RELAY_API_KEY` here, the same key in
   BingeBandit's **Sports data** settings).
2. Set `BINGEBANDIT_URL` to BingeBandit's address (e.g.
   `http://192.168.1.10:8484`) and restart.

For each of a game's TV networks, BingeBandit picks the channel an admin tied
to it under **Admin → Live TV → Networks**, or else a channel named for it
("US: ESPN 2 HD" for ESPN2). Networks with no channel get no link, and the
link isn't shown once the game is over. Opening the link still needs a
BingeBandit sign-in. Answers are cached for 5 minutes, and if BingeBandit is
down the links just don't appear.

**Not seeing the button?** Open `/admin` and look at **Watch on
BingeBandit**. It names the first missing step: `BINGEBANDIT_URL` unset, no
key, BingeBandit unreachable, BingeBandit older than v0.43.0, no Sports data
key in BingeBandit, keys that don't match, or no channel for the main sports
networks.

If browsers should open BingeBandit at a different address than this server
uses to reach it, set `BINGEBANDIT_LINK_URL`. To use a different key than the
relay's, set `BINGEBANDIT_API_KEY` and put that key in BingeBandit's Sports
data settings instead.

## AI assistants (MCP server)

Stat Scraps can serve its data to AI assistants over the
[Model Context Protocol](https://modelcontextprotocol.io). Hook it up to
Claude, ChatGPT, Claude Code or Home Assistant's voice assistant and ask
"When do the Hokies play next?" or "What are Virginia Tech's bowl odds?"
from anywhere, answered from your own server's live data.

Turn it on with `MCP_ENABLED=true` (open to anyone who can reach the
site, like the rest of it) or `MCP_API_KEY=<a long random string>` (only
apps with the key). The address is `https://<your site>/mcp`.

It offers Scrappy's tools, all read-only: `find_team`, `get_scoreboard`,
`get_team`, `get_game`, `get_rankings`, `get_standings`,
`get_stat_leaders`, `find_player`, `get_player`, `get_news`,
`get_ratings`, `get_postseason`, `get_bowl_games`, `get_conference_race`,
`get_award_races`, `get_recruiting`, `get_recruiting_moves` and
`get_advanced_stats`. Recruiting and advanced stats need `CFBD_API_KEY`.

**Claude (claude.ai or the apps):** Settings → Connectors → Add custom
connector, and enter `https://<your site>/mcp`. With an API key, use
`https://<your site>/mcp?key=<key>`. The site must be reachable from the
internet over HTTPS (a Cloudflare tunnel or reverse proxy works).

**Claude Code:**

```bash
claude mcp add --transport http stat-scraps https://<your site>/mcp \
  --header "Authorization: Bearer <key>"
```

**Home Assistant:** add the *Model Context Protocol* integration with the
same address, then give its tools to your voice assistant's conversation
agent.

Each IP gets 60 requests a minute (`MCP_RATE_PER_MINUTE`). The tools call
ESPN through the same cache as the site, so assistants don't add much load.

### llms.txt

`/llms.txt` is a short Markdown guide to the site for AI assistants and
agents: what it covers, the public JSON API and, when it's on, the MCP
server. It's always on.

