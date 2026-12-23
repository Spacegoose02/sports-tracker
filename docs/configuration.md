# Configuration

Everything is set with environment variables: in the Unraid template, in
`docker-compose.yml`, or in a `.env` file (copy [`.env.example`](../.env.example)).
Only `ADMIN_PASSWORD` and `SESSION_SECRET` are required.

## Basics

| Variable | Default | Purpose |
|---|---|---|
| `ADMIN_PASSWORD` | `changeme` | Password for `/admin`. **Change this**: in production, `/admin` stays locked until you do |
| `SESSION_SECRET` | *(placeholder)* | Cookie signing secret. **Change this**: with a random one, everyone is signed out on every restart |
| `PORT` | `3000` | Port the app listens on inside the container |
| `DATA_DIR` | `/app/data` in Docker | Where the database, push keys and backups live |
| `PUID` / `PGID` | `1000` / `1000` | User and group that own the files in the data folder (Unraid uses `99` / `100`) |
| `TZ` | *(UTC)* | Time zone for logs and the nightly backup hour, e.g. `America/New_York` |
| `FAVORITE_TEAM_ID` | `259` | ESPN team ID a new visitor follows automatically (259 = Virginia Tech) |
| `FAVORITE_TEAM_NAME` | `Virginia Tech Hokies` | Display name for that team |
| `TRUST_PROXY` | *(unset)* | Set to `1` behind a reverse proxy so rate limits see real visitor IPs and cookies are marked secure |
| `PUBLIC_URL` | *(from the request)* | The site's public address, e.g. `https://sports.example.com`. Used for sign-in redirects, invites and calendar links |

To find a team's ESPN ID, check the URL on ESPN's team page
(`espn.com/college-football/team/_/id/<ID>/...`) or the ID in a Stat Scraps
team page link (`/team.html?id=<ID>`).

## Accounts and admin

| Variable | Default | Purpose |
|---|---|---|
| `ALLOW_SIGNUP` | `true` | Set to `false` to stop new email and password sign-ups (existing accounts and SSO keep working) |
| `ADMIN_SESSION_HOURS` | `12` | How long an admin sign-in lasts. Changing `ADMIN_PASSWORD` also signs every admin out |
| `SSO_ISSUER` | *(unset)* | Legacy. Imported once into **Admin > Sign-in providers** on first start; set providers up there instead |
| `SSO_CLIENT_ID` / `SSO_CLIENT_SECRET` | *(unset)* | Legacy, imported with `SSO_ISSUER` |
| `SSO_LABEL` | `Tinyauth` | Legacy button text for the imported provider |

## Alerts and recaps

| Variable | Default | Purpose |
|---|---|---|
| `GAME_ALERTS` | *(on)* | Set to `false` to stop checking scores for game alerts |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | *(generated)* | Web push keys. Left unset, a pair is generated once and saved as `vapid.json` in the data folder |
| `VAPID_SUBJECT` | `mailto:admin@localhost` | Contact address push services see; use your email |
| `PUSH_ENDPOINT_HOSTS` | *(unset)* | Extra push service hosts, comma separated. By default alerts only go to Google, Mozilla, Microsoft and Apple's push services |
| `DAILY_RECAP` | *(on)* | Set to `false` to stop sending Scrappy's morning recaps |
| `RECAP_NOW_PER_HOUR` | `6` | "Send me one now" recaps allowed per IP per hour |

## Email

Off until `SMTP_HOST` (or `SMTP_URL`) is set. Used for the morning recap by
email: people turn it on under **Account > Scrappy's morning recap > Also
email it to me**, confirm their address from a link, and get the recap each
morning their teams have news. Any provider that speaks SMTP works: Gmail or
Fastmail with an app password, Brevo, Mailgun, Amazon SES, Resend, or a relay
on your network. Set `PUBLIC_URL` too, so links in the emails point at the
address people use from outside your network.

| Variable | Default | Purpose |
|---|---|---|
| `SMTP_HOST` | *(unset: email off)* | Mail server, e.g. `smtp.gmail.com` |
| `SMTP_PORT` | `587` | `587` (STARTTLS) or `465` (TLS) |
| `SMTP_SECURE` | `true` on port 465 | `true` for TLS from the start, `false` for STARTTLS |
| `SMTP_USER` / `SMTP_PASS` | *(unset)* | Login for the mail server. For Gmail, use an [app password](https://myaccount.google.com/apppasswords) |
| `SMTP_FROM` | `SMTP_USER` | Sender, e.g. `Stat Scraps <scrappy@example.com>`. Needed when `SMTP_USER` isn't an email address |
| `SMTP_URL` | *(unset)* | All of the above in one, e.g. `smtps://user:pass@smtp.example.com:465` |

Gmail example: `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`,
`SMTP_USER=you@gmail.com`, `SMTP_PASS=<16-letter app password>`. Test it by
turning the email on for your own account: the confirmation email is the
test, and **Send me one now** sends a recap right away.

## Scrappy (AI)

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | *(unset: Scrappy off)* | Turns on the Scrappy chat bubble and AI-written previews, recaps and power rankings. Get a key at [console.anthropic.com](https://console.anthropic.com/) |
| `SCRAPPY_MODEL` | `claude-opus-5-5` | Claude model Scrappy uses, e.g. `claude-sonnet-5-5` or `claude-haiku-5-5` to spend less |
| `OLLAMA_URL` | *(unset)* | Runs Scrappy on an Ollama server instead, e.g. `http://192.168.1.10:11434` or `https://ollama.com` |
| `OLLAMA_MODEL` | `qwen3` | Ollama model; it must support tool calling (`llama3.1`, `qwen2.5` and `gpt-oss` also work) |
| `OLLAMA_API_KEY` | *(unset)* | Ollama account key: needed for `https://ollama.com`, and turns on Scrappy's web search |
| `SEARXNG_URL` | *(unset)* | Your SearXNG instance (with the `json` format enabled), for web search without an Ollama key |
| `SCRAPPY_PROVIDER` | *(auto)* | `anthropic` or `ollama`, when both are configured |
| `OLLAMA_TIMEOUT_SECONDS` | `120` | How long to wait for an Ollama reply |
| `SCRAPPY_RATE_PER_MINUTE` / `SCRAPPY_RATE_PER_DAY` | `8` / `100` | Chat messages allowed per visitor IP |
| `SCRAPPY_REQUIRE_ACCOUNT` | `false` | `true` limits chat to signed-in accounts, which keeps strangers off your AI bill |
| `STORIES_PER_HOUR` | `60` | Game previews, recaps and power rankings Scrappy may write per hour (the rest get the plain version) |

## AI assistants (MCP)

| Variable | Default | Purpose |
|---|---|---|
| `MCP_ENABLED` | `false` | `true` turns on the MCP server at `/mcp`, so AI assistants can read the site's data. See [integrations](integrations.md#ai-assistants-mcp-server) |
| `MCP_API_KEY` | *(unset)* | Turns the MCP server on and requires this key, as `Authorization: Bearer <key>` or `/mcp?key=<key>` |
| `MCP_RATE_PER_MINUTE` | `60` | MCP requests allowed per IP per minute |
| `MCP_ALLOWED_ORIGINS` | *(unset)* | Comma-separated web origins allowed to call `/mcp` from a browser. Apps that aren't browsers need nothing here |

## Data sources

| Variable | Default | Purpose |
|---|---|---|
| `CFBD_API_KEY` | *(unset)* | Free [CollegeFootballData.com](https://collegefootballdata.com/key) key. Turns on the recruiting data tabs, the commitments tracker, recruiting alerts, team recruiting tabs, advanced stats and past-season lines |
| `RECRUITING_TRACKER` | *(on with `CFBD_API_KEY`)* | Set to `false` to stop checking for commitments and portal moves |
| `COACHING_TRACKER` | *(on)* | Set to `false` to stop checking FBS head coaches and coaching headlines for the coaching carousel |
| `COACHING_POLL_MINUTES` / `COACHING_BUSY_POLL_MINUTES` | `360` / `60` | How often the coaching carousel checks ESPN rosters and headlines, normally and from November through January |
| `RECRUITING_POLL_MINUTES` / `RECRUITING_LIVE_POLL_MINUTES` | `240` / `30` | How often the commitments tracker checks CFBD, normally and during signing periods and the portal window |
| `RECRUITING_WINDOWS_JSON` | *(built in)* | Replaces the signing and portal windows: a JSON array of `{"kind":"signing"\|"portal","label","start","end"}` with ISO dates |
| `RECRUITING_FEEDS_JSON` | *(Google News searches)* | JSON array of `{"name","url"}` to replace the Recruiting page's news feeds |
| `NEWS_FEEDS_JSON` | *(built-in college football feeds)* | JSON array of `{"name","url"}` to replace the college football RSS feeds. Put private feed URLs with tokens here, not in the code |
| `NEWS_FETCH_OG_IMAGES` | `1` | Set to `0` to stop fetching each article's preview image |
| `YOUTUBE_CHANNELS_JSON` | *(built in)* | JSON array of `{"id":"UC...","name":"..."}` to replace the college football Videos channels |
| `NCAA_API_BASE` | *(unset: fallback off)* | Your [ncaa-api](https://github.com/henrygd/ncaa-api) instance, used if ESPN is down |
| `NCAA_API_DIVISION` | `fbs` | Division for ncaa-api fallback scoreboard calls |
| `CACHE_TTL_SECONDS` | `20` | How long scoreboard answers are cached in memory |
| `LIVE_PUSH` | *(on)* | Set to `false` to turn off instant live scores (pages go back to refreshing on a timer) |
| `LIVE_PUSH_SECONDS` | `8` | How often a sport's scoreboard is checked for changes while one of its games is live and a page is watching it (3 or more) |
| `LIVE_STREAM_MAX` | `500` | Most pages that can hold an instant-scores connection at once; more fall back to timers |
| `STALE_KEEP_HOURS` | `24` | How long a last good copy is kept to show when a source fails |
| `UPSTREAM_CACHE_DISK` | *(on)* | Set to `false` to keep last good copies in memory only |

## Other apps

| Variable | Default | Purpose |
|---|---|---|
| `RELAY_API_KEY` | *(unset: relay off)* | Turns on the ESPN relay at `/espn/...` for BingeBandit and other apps; they send it as `X-Api-Key` |
| `BINGEBANDIT_URL` | *(unset: off)* | BingeBandit's address. Adds **Watch on BingeBandit** links to game pages |
| `BINGEBANDIT_LINK_URL` | *(`BINGEBANDIT_URL`)* | Address browsers open the links at, when it differs |
| `BINGEBANDIT_API_KEY` | *(`RELAY_API_KEY`)* | Key sent to BingeBandit; must match its **Sports data** key |

## Backups

| Variable | Default | Purpose |
|---|---|---|
| `BACKUPS` | *(on)* | `false` turns nightly backups off |
| `BACKUP_HOUR` | `4` | Hour of the day (0 to 23, local time) to back up |
| `BACKUP_KEEP_DAYS` | `14` | How many days of backups to keep |
| `BACKUP_DIR` | `DATA_DIR/backups` | Where to put them, for example a different disk |

## Performance and security

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | `production` in Docker | Production turns on bundling and locks `/admin` until the password is changed |
| `BUNDLE_ASSETS` | *(on in production)* | `false` serves each script and stylesheet separately; `true` bundles them outside production too |
| `SSR` | *(on)* | `false` sends pages without the server-rendered first view |
| `SSR_BUDGET_MS` | `1500` | How long the server waits for ESPN before sending a page without its first view |
| `CSP` | `on` | `report-only` logs what the Content-Security-Policy would block instead of blocking it; `off` turns it off |
