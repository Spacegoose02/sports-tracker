# Change notes from before v1.0.0

These notes used to sit at the top of the README. They describe changes made
before versioned releases started, and some of them (the blue color scheme,
the Uprights logo, the "CFB Tracker" name) were later replaced. For what's
current, see the [feature guide](features.md) and the [release notes](releases/).

## Also in this version

- The `/admin` page is no longer linked from the site nav — it's still live
  at `/admin`, just not advertised, so bookmark it.
- Finished games now always show an explicit **W** / **L** chip next to
  each team, not just a bolded name, so a final score is unambiguous at a
  glance (this also fixed a bug where the team-schedule page showed
  "Final" with no score at all for some games — ESPN's per-team schedule
  feed shapes scores differently than the main scoreboard feed does).
- An **FBS / FCS** toggle now appears on Schedule & Scores, Rankings, and
  Standings. FCS rankings in particular are best-effort — ESPN's public
  API has thin FCS poll coverage, so that page may say "not available"
  depending on the week; schedules/scores/standings work for FCS either way.
- The color scheme is no longer maroon-and-orange everywhere. Site chrome
  (header, tabs, buttons) now uses a neutral blue accent; the "this is my
  team" cues (favorite card border, favorite badge, is-favorite highlight)
  use a distinct neutral gold so they read as "your team," not as a
  specific team's colors. Individual team pages now pull that team's own
  real color from ESPN for their header stripe, so Miami's page looks like
  Miami and Virginia Tech's still looks like Virginia Tech.
- The header got a small wordmark treatment (icon + gradient title). Now
  using your own logo — see "Latest round of changes" below.
- New: **`GET /api/notable/feed`** — your notable-game picks, grouped by
  week and pre-joined with live score/status/broadcast/venue, meant for
  pulling into an external dashboard (see below).

## Latest round of changes (new logo)

- **New logo**: the penguin mascot is replaced by the "Uprights" mark (a
  football between goalposts) in Turf Green `#17703C`, used for the header
  icon on every page, the favicon (SVG + 32px PNG) and the touch icon. A
  white horizontal lockup is in `public/img/cfbtracker-horizontal-white.svg`
  if you want it elsewhere. Same filenames as before, so nothing else changed.

## Latest round of changes (live field position diagram)

- **The individual game page now shows where the ball actually is.** When
  a game is live, a yard-line field diagram appears under the scorebug
  with the ball drawn at the current spot, a dashed yellow first-down
  marker, each team's color/logo in their own end zone, a small arrow
  showing which direction the offense is driving, a "RED ZONE" badge when
  applicable, and each team's remaining timeouts. It's built from ESPN's
  live `situation` data (down/distance/yardLine/possession), which isn't
  officially documented — **this is the one piece of this feature that's
  unverified against a real live game**: it assumes `yardLine` is 0-100
  measured from the possessing team's own goal line (so 35 = their own
  35-yard line, 65 = midfield-and-35-yards-further). If you ever watch a
  live game and the ball shows up on the wrong side of the field from
  where the broadcast has it, that assumption is the first thing to check
  — see the comments next to `parseSituation` in `src/espn.js` and
  `computeFieldData` in `public/js/game.js`. The diagram only appears for
  live games with usable situation data; it's hidden for games that
  haven't started or have finished.

## Previous round of changes (fixed news images for real, YouTube video feed)

- **News images, properly fixed this time.** The previous fix (checking
  `content:encoded` as well as `description`) was correct but wasn't
  enough on its own — it can only find an image if the RSS feed embeds
  one somewhere, and apparently your ESPN feed (via the rss.example.net
  bridge) just doesn't carry one at all, while Fox Sports' only carries a
  small icon-sized thumbnail that then got stretched into a blurry 16:9
  card. The real fix: for every article, the app now fetches the article
  page itself (just enough of it to read `<head>`, not the whole page)
  and pulls its `og:image` meta tag — the same "featured image" every
  article publishes for link previews on social media. That's almost
  always present and full-resolution, so it now replaces the feed's own
  image (or fills in when there wasn't one) for every source. Results are
  cached per-article for 24 hours, so this cost is paid once per story,
  not on every page load. If you'd rather skip this (fewer outbound
  requests, faster refresh, back to feed-only images) set
  `NEWS_FETCH_OG_IMAGES=0`.
- **New Videos tab**, next to News, pulling recent uploads from the 7
  YouTube channels in your Dynacat config (Hokie Sports, Joel Klatt Show,
  247Sports, Josh Pate's CFB Show, ACC Digital Network, ESPN College
  Football, On3) via YouTube's public per-channel feed — no API key or
  quota needed. Click a thumbnail to play the video right there in the
  card (an embedded player swaps in) instead of leaving the site. Change
  the channel list anytime with `YOUTUBE_CHANNELS_JSON` (see the env
  table below) without touching code.

## Previous round of changes (Upcoming as its own page, news image fix)

- **"Upcoming This Week" moved off the home page** into its own page
  (`/upcoming.html`, linked in the nav next to Rankings/Standings) with
  its own season/week/type/FBS-FCS controls — it was cramped as a home
  page widget. Each game there now also shows its broadcast channel next
  to the kickoff time, so a full week's slate is easy to scan by network.
- **Fixed ESPN images not showing in the News tab.** Two bugs: the image
  lookup checked the `description` field OR `content:encoded`, but with
  `||` — so if `description` existed at all (even with no image in it),
  `content:encoded` never got checked, which is exactly the shape ESPN's
  feed apparently comes through this bridge in. Now both are checked
  independently, plus a last-resort scan for any bare image URL in the
  item, in case a namespaced tag (`media:thumbnail`, etc.) got stripped
  somewhere along the way. Fox Sports/CBS Sports were unaffected since
  their images apparently came through a tag this already handled.

## Branding: Stat Scraps with Scrappy

- The app is now called **Stat Scraps**, with Scrappy the raccoon as its
  mascot. His head is the header icon, favicon and installed-app icon; the
  full logo is in `public/img/scrappy-logo.png`.
- The default **Classic** theme uses Scrappy's maroon and orange
  (`public/css/brand.css`). The other sports themes keep their own colors.
- Container name, image (`ghcr.io/spacegoose02/sports-tracker`), app data
  folder (`/mnt/user/appdata/cfb-tracker`) and database file are unchanged,
  so existing installs update in place.

## Previous round of changes (logo, play-by-play, odds, possession, calendar, richer news)

- **Logo & branding**: the site now uses your `cfbtracker.png` mascot as
  its icon/wordmark everywhere (browser tab favicon, every page header,
  Dynacat left as-is since that's a separate config). The app is now
  branded "CFB Tracker" consistently instead of the old full "College
  Football Tracker" name.
- **Play-by-play**: a game's page now has a full Play-by-Play feed (not
  just the last few plays of the current drive) — every play from every
  drive so far, newest first, with scoring plays highlighted. This only
  shows once a game has actually started; ESPN's `drives` data is empty
  pregame.
- **Over/Under & spread**: every game card (schedule, notable games) shows
  a compact odds line when ESPN has a line for that game, and the game
  page has a dedicated Odds section. This is best-effort — ESPN doesn't
  publish odds for every game (mostly just current-week FBS matchups with
  a real sportsbook line), so plenty of games simply won't show one.
- **Possession indicator**: a small football icon now appears next to
  whichever team currently has the ball on live game cards and the game
  page's scorebug, using ESPN's live "situation" data.
- **Upcoming This Week**: a new calendar-style strip on the home page,
  grouped by day, showing every not-yet-played game for the week you're
  viewing — click one to jump straight to its game page.
- **News tab redesign**: cards now show a thumbnail image when the RSS
  feed provides one (tries `media:content`, `enclosure`, and an `<img>`
  inside the article description, in that order), laid out like an
  actual news section instead of a plain link list. Feeds without an
  image get a plain placeholder card instead of a broken image.
- **Removed "data via ESPN / ncaa-api" text** from the footer and page
  subtitles across the site, per your request — the app still falls back
  to ncaa-api the same as before, it just doesn't advertise which source
  answered a given request anymore.

## Previous round of changes

- **Games now open their own page** (`/game.html?id=...`) instead of a
  popup modal — clicking a game card always takes you to that game's
  score/leaders/box score/latest drive, and clicking a team name inside a
  card (or on the game page itself) always takes you to that team's own
  schedule + season stats page. The link is shareable/bookmarkable now,
  and it fixed a rough edge where the two click targets (game vs. team)
  could feel like they were fighting each other in the old popup.
- **Rankings page**: removed the separate FBS/FCS toggle. It turned out
  redundant — ESPN's rankings endpoint already returns every poll it has
  (AP Top 25, AFCA Coaches, FCS Coaches Poll, AFCA Division II/III
  Coaches) in one response, and the existing Poll dropdown already lets
  you pick among them. Schedule & Scores and Standings still have their
  FBS/FCS toggle since those really are separate ESPN queries.
- **New News tab** on the home page, pulling headlines from your
  configured RSS feeds (ESPN, Fox Sports, and CBS Sports college football
  feeds by default) and merging them newest-first. See
  `NEWS_FEEDS_JSON` below if you ever need to change which feeds it pulls
  from.
