# Stat Scraps feature guide

A tour of everything on the site, with screenshots. For installing and
running it, see the [install guide](install.md). Every setting mentioned
here is listed in [configuration](configuration.md).

Screenshots were taken with sample data, so the teams and scores are made up.

**Contents**

- [Home page](#home-page)
- [Scores and game pages](#scores-and-game-pages)
- [Every sport](#every-sport)
- [College sports and conference hubs](#college-sports-and-conference-hubs)
- [Rankings, standings, teams and players](#rankings-standings-teams-and-players)
- [Stats: leaders, Stat Explorer, team stats and compare](#stats-leaders-stat-explorer-team-stats-and-compare)
- [Ratings, projections and award races](#ratings-projections-and-award-races)
- [Playoffs, brackets and bowls](#playoffs-brackets-and-bowls)
- [Recruiting and the transfer portal](#recruiting-and-the-transfer-portal)
- [Coaching carousel](#coaching-carousel)
- [Betting lines](#betting-lines)
- [News, videos and highlights](#news-videos-and-highlights)
- [Ask Scrappy](#ask-scrappy)
- [Following teams](#following-teams)
- [Accounts, alerts and calendar](#accounts-alerts-and-calendar)
- [Themes, language and accessibility](#themes-language-and-accessibility)
- [Kids Zone and family leagues](#kids-zone-and-family-leagues)
- [TV wall, multiview and countdown](#tv-wall-multiview-and-countdown)
- [Installing on your phone](#installing-on-your-phone)
- [Search](#search)
- [Works with other apps](#works-with-other-apps)

---

## Home page

`/` is the front page for every sport. Your followed teams come first (live
score, next game or last result), then a **Live now** row with the closest
live games across every league, a card per league that's in season with its
top games and live, upcoming and final counts, and the top headlines.
Leagues with no games this week are listed as off-season. Live scores are
instant: the server sends each score change to open pages as it happens
(see [Instant live scores](#instant-live-scores)).

The league chips at the top are grouped into College, Pro, Racing, Fighting
and Golf, with a red count of live games on each.

<p>
  <img src="img/home-desktop.png" alt="Home page on a desktop" width="640" />
  <img src="img/home-phone.png" alt="Home page on a phone" width="220" />
</p>

On phones the nav becomes a bottom tab bar (Home, Scores, Rankings,
Standings, More). Inner pages carry a live ticker of followed and ranked
games along the bottom.

## Scores and game pages

Each sport's scoreboard is at `/scores?sport=...` with **Schedule & Scores**,
**Notable Games**, **News** and **Videos** tabs. Football pages through
weeks; the other sports page through days. Games involving teams you follow
are highlighted and listed first, and filters show only Top 25 or live
games. Football has an **FBS / FCS** toggle.

<p>
  <img src="img/scores-desktop.png" alt="College baseball scores on a desktop" width="640" />
  <img src="img/scores-phone.png" alt="Women's college soccer scores on a phone" width="220" />
</p>

Score cards show team color stripes, a **W** / **L** chip on finals, the
spread and over/under when ESPN has a line, down and distance with a
possession football on live football games, the count and runners on
baseball, and line scores for basketball and hockey. "Games to watch" tags
like **Upset alert** and **Nail-biter** flag the games worth switching to.

**Notable Games** is your own list: tap the star on any game card to add or
remove it. Signed out, the tab shows the picks the admin made for the site.

**Upcoming** (`/upcoming.html`) lists every game still to be played this
week (the next seven days for daily sports) with its kickoff time and TV
channel.

**Game pages** (`/game.html?id=...`) are split into tabs:

- **Gamecast**: the scorebug, a live field diagram for football (the ball at
  the current spot, the first-down line, red zone and timeouts), the
  diamond and count for baseball, and the full play-by-play with scoring
  plays highlighted.
- **Box Score** and leaders, with every player linked to their player page.
  College football adds an advanced box score when `CFBD_API_KEY` is set.
- **Matchup** and a pregame **Preview** with the line, ESPN's win predictor,
  season averages and players to watch.
- **Watch & Listen**: TV channels and radio stations (the admin can fix
  either when ESPN is wrong), plus a **Watch on BingeBandit** link when
  that's set up.
- **Play** and **Chat** for the Kids Zone and family leagues (below).

Before kickoff a game page shows **Scrappy's preview** (both teams' form, the
line and win chance, injuries, season leaders), and once it's final,
**Scrappy's recap** (the result by period, standout performers, a few team
stats, the biggest swing, the spread result). Scrappy writes only from the
facts on the page. Without an AI key, a plain version is built from the same
facts.

<img src="img/where-to-watch.png" alt="Where to watch box with a Watch on BingeBandit link" width="450" />

A finished game shows **highlight clips** above the box score: ESPN's own
clips, which play right on the page, plus uploads from the sport's YouTube
channels whose title names both teams. Clips often show up an hour or two
after the final, so an open page checks again every 10 minutes.

<img src="img/highlights.png" alt="Highlight clips on a finished game's page" width="400" />

### Instant live scores

Scores update the moment they change. While a page shows a live game (the
home page, a Scores board, a game page, the TV wall, multiview and the live
ticker), the server checks that sport's scoreboard every 8 seconds and
sends every open page the games whose score, clock or down changed. One
check serves every page and every person on your server, so ESPN sees the
same traffic whether one tab is open or fifty. The Scores page says
**Live · instant updates** while it's connected. If the connection drops,
the browser reconnects on its own and pages fall back to refreshing on a
timer in the meantime. Settings: `LIVE_PUSH`, `LIVE_PUSH_SECONDS` and
`LIVE_STREAM_MAX` in [configuration](configuration.md).

## Every sport

A sport picker on every page is split into sections:

- **College**: football (the default), men's and women's basketball,
  baseball, softball, men's and women's soccer, women's volleyball, and
  men's and women's hockey
- **Pro**: NFL, NBA, MLB, NHL, WNBA, the Premier League, MLS and the
  Champions League
- **Racing**: NASCAR and Formula 1
- **Fighting**: UFC
- **Golf**: the PGA Tour

Every page takes `?sport=` (`cfb`, `mcbb`, `wcbb`, `cbase`, `csoft`, `msoc`,
`wsoc`, `wvb`, `mchky`, `wchky`, `nfl`, `nba`, `mlb`, `nhl`, `wnba`, `epl`,
`mls`, `ucl`, `ufc`, `nascar`, `f1`, `golf`), so links are shareable. The
last sport you picked is remembered, and leaving `sport` off means college
football.

How the sports differ:

- Rankings only appear for leagues with polls (college football and men's
  and women's college basketball).
- Standings show the columns each league uses: conference record for
  college, win % and games back for the NBA and MLB, points for the NHL, and
  points with goals for, against and difference for soccer.
- **UFC** and **NASCAR** list events instead of games. Each UFC card shows
  every fight (main event first, winner and method once it's over), and each
  NASCAR race shows the top 10 of the running order. **Formula 1** lists race
  weekends, and the **PGA Tour** lists tournaments with the top of the
  leaderboard and each player's score to par. These have no team pages,
  follows or standings.
- Soccer draws are normal, and kids get soccer explanations, trivia and a
  goal horn.

## College sports and conference hubs

Every Division I college sport ESPN covers has scores, schedules, team
pages, game pages and news:

- **Women's basketball** works like the men's game in four quarters, with
  AP and coaches polls, stat leaders and the women's tournament bracket.
- **Baseball** and **softball** show the live count, outs and runners like
  MLB, with Top 25 ranks on game cards. Softball plays seven innings.
- **Soccer** reads overtime periods as OT1 and OT2.
- **Volleyball** scores in sets won, with each set's points in the line
  score.
- **Hockey** plays three periods like the NHL, with conference standings.
- ESPN has no polls or stat leaders for baseball, softball, soccer,
  volleyball or hockey, and no standings for soccer, so those tabs are
  hidden.

**Conference hubs** (`/conference.html?sport=cfb&conf=SEC`, or
**Conferences** in the More menu) give every conference in every college
sport with standings its own page: the standings, this week's games split
into conference and non-conference, the title race (football) and
conference news. Conference names on the Standings page link to their hub.

<p>
  <img src="img/conference-directory.png" alt="Conference directory" width="430" />
  <img src="img/conference-hub.png" alt="Southeastern Conference hub" width="430" />
</p>

The **Conference race** page (`/race.html`, More menu) shows each college football team's
title-game status, from **Clinched** through **Controls destiny**, **Needs
tiebreakers** and **Needs help** to **Out**, with the conference games each
team has left, for every FBS or FCS conference. Tiebreakers aren't modeled,
so a tie for a spot shows as **Needs tiebreakers**.

<img src="img/conference-race.png" alt="Conference race tracker" width="640" />

## Rankings, standings, teams and players

- **Rankings**: every poll ESPN publishes (AP, Coaches, the CFP once it's
  out, FCS and Division II and III). Pick any past week or the final poll to
  see each team's movement, who's new, who dropped out, and the week's
  biggest rise and drop. **Compare polls** puts the CFP, AP and Coaches
  rankings side by side.
- **Standings**: conference record with games back, home and away records,
  points for and against, streaks, and AP rank badges for ranked college
  teams.
- **Team pages**: record splits and recent form, then tabs for **Schedule &
  Results** (with a season picker covering the last ten seasons, bowls and
  playoff games included), a searchable **Roster** with injury tags,
  **Season Stats**, **News**, a **Depth Chart** for NFL, NBA, MLB and NHL
  teams, **Trends** (poll rank by week and the record against the spread and
  over/under), **Recruiting** for college football (needs `CFBD_API_KEY`)
  and **History** (ten seasons of records, coaches and bowl or playoff
  games). Each team page uses that team's own color.
- **Advanced college football stats**: with `CFBD_API_KEY` set, a college
  team's Season Stats tab adds SP+ and offense and defense EPA per play,
  success rate, explosiveness and havoc rate, each with its national rank.
- **Player pages**: bio, this season's game log and season-by-season stats.
  Every roster, box score and leaders entry links here, and the page without
  an id is a player finder.

## Stats: leaders, Stat Explorer, team stats and compare

- **Leaders** (`/leaders.html`): season stat leaders for every team sport.
  For the NFL a **Fantasy** tab adds up each week's box scores into PPR,
  half-PPR or standard points, filterable by QB, RB and WR/TE.
- **Stat Explorer** (`/explorer.html`) puts every player or every team in a
  league in one table, with every stat in a category as columns (passing,
  rushing, receiving, defense and more; batting and pitching for MLB; and so
  on). Tap a column to sort, filter by conference, position, minimum games,
  your teams or a name, and **Download CSV** to save what's on screen. Team
  tables add the opponents' numbers, and the last five seasons are covered.
  Filters and sort are kept in the link, so a table can be shared.
- **Team Stats** (`/stats.html`, college football): where every FBS team
  ranks in 15 stats, plus strength of schedule.
- **Compare** (`/compare.html`): two players or two teams side by side, with
  mirrored bars for every shared stat and, for players, a recent-games trend
  line.

## Ratings, projections and award races

**Ratings & projections** (`/ratings.html`, college football and the NFL) is
the site's own model:

- **Ratings**: every team's offense, defense and overall rating in points
  against an average team on a neutral field, with strength of schedule and
  ESPN's FPI beside it.
- **Projections**: every remaining game played 10,000 times gives projected
  wins, the chance to win out, conference or division title odds, and
  playoff odds (the 12-team CFP, or the NFL's seven per conference).
- **vs. Vegas**: each upcoming game's win chance and model spread next to
  the sportsbook line.
- **Power rankings**: Scrappy's weekly column (top 25 for college, all 32
  NFL teams) with each team's move since last week and a line or two on its
  last result and what's next.
- **About** explains the method in plain words.

**Award races** (`/awards.html`) rank players for the Heisman, Davey
O'Brien, Doak Walker, Biletnikoff and Nagurski awards, and the NFL MVP and
offensive and defensive player of the year. Nobody publishes these as data,
so it's Stat Scraps' own projection from ESPN's season stat leaders, with a
weekly snapshot so arrows show who moved.

## Playoffs, brackets and bowls

`/brackets.html` (**Playoffs** in the header) is the postseason hub:

- **College Football Playoff**: the 12-team bracket with seeds, scores, TV
  and bowl sites. Before the field is set it shows a projection from the
  latest CFP rankings (or the AP poll before those), labeled "if the season
  ended today".
- **What if?** Tap the team you think wins each game of the projected field
  and winners move on until you crown a champion. **Back to projection**
  resets it.
- **Bowls**: every bowl game, grouped by day.
- **March Madness**: the men's and women's tournaments by region, the First
  Four and the Final Four. Before Selection Sunday it shows last year's
  bracket.
- **Family bracket challenge**: each Kids Zone player picks the winner of
  each game before it starts. Bowls are worth 1 point; CFP rounds are 1, 2, 4
  and 8; tournament rounds are 1, 2, 4, 8, 16 and 32.

<img src="img/playoffs-what-if.png" alt="Playoffs hub with the What if picker and family bracket challenge" width="640" />

**Bowl Watch** (`/bowls.html`) tracks bowl eligibility and the bowl
schedule with the latest rankings.

## Recruiting and the transfer portal

`/recruiting.html` (college football) has portal and recruiting news from
Google News plus matching stories from the news feeds. The data tabs use
CollegeFootballData.com and need a free key in `CFBD_API_KEY` (get one at
https://collegefootballdata.com/key). Rows for teams you follow are
highlighted, and each tab can be filtered to them.

- **Commitments** lists every commitment, flip, decommitment, portal entry
  and portal commitment as it happens. The server checks every 4 hours, and
  every 30 minutes during the early signing period, National Signing Day and
  the January portal window. A banner shows the next window, and during one
  the page opens on this tab and refreshes itself.
- **Transfer Portal**: filter by position, star rating, eligibility and
  status, and sort by date or rating.
- **Top Recruits** and **Class Rankings**.

<img src="img/recruiting-commitments.png" alt="Recruiting commitments tracker" width="640" />

<img src="img/recruiting-portal.png" alt="Transfer portal table with filters" width="640" />

Every name opens a **recruit profile** (`/recruit.html`): ratings, rank,
hometown, high school, commitment, portal history, the moves the tracker
saw, recent headlines, and links out to On3 and 247Sports for NIL values and
predictions.

<img src="img/recruit-profile.png" alt="Recruit profile" width="640" />

## Coaching carousel

`/coaching.html` (college football, in the **More** menu) follows every FBS
head coaching change of the cycle: firings, resignations, retirements,
interim coaches and hires. Each school gets one card that shows who left
and how, the interim, who was hired, and the headlines it came from. Filter
by open jobs or hires, by conference, by school or coach, or to the teams
you follow. No API key needed.

- **Where it comes from.** The server keeps the head coach ESPN lists for
  every FBS team and checks every 6 hours (every hour from November through
  January). When ESPN lists a new coach, the card is marked hired. Coaching
  headlines from the news feeds and a Google News search open a card as soon
  as a firing or resignation is reported, and fill it when a hire is
  reported; a sitting FBS head coach taking another job opens his old one.
- **Fixing it.** Signed in to Admin, the page shows **Add a change** and an
  **Edit** button on every card. A card you've saved keeps your names,
  dates and status; new headlines are still added to it.
- **Scrappy** reads it with the `get_coaching_changes` tool ("who did
  Florida hire?", "which SEC jobs are still open?"), and so do AI assistants
  through the MCP server. The JSON is at `/api/coaching`.

## Betting lines

**Lines** (`/lines.html`) shows every game's spread, total and moneylines
for the week (or day), how each line moved since it opened, and once a game
is final, who covered and whether the total went over. A week summary shows
favorites against the spread and overs and unders. Filter to ranked games or
your teams. Lines come from ESPN, so lower-profile games may have none, and
kid mode hides all betting odds.

## News, videos and highlights

The **News** page covers all sports or one, with **My teams**, a team and
conference picker, in-site previews and a videos rail. College football
pulls ESPN, On3, 247Sports, The Athletic, SI and more; other sports use
ESPN's league headlines plus extra outlets.

- When several outlets cover the same story, it becomes one card led by the
  newest, with "+2 more outlets". Opening it lists the other headlines.
- Headlines are tagged with the teams they name, and the tags link to the
  team pages.
- Stories without an image show as compact rows.

The **Videos** tab follows the selected sport, with college football
channels (change them with `YOUTUBE_CHANNELS_JSON`) and official league
channels for the NFL, NBA, MLB, NHL, Premier League and F1. Videos play
right in the card.

## Ask Scrappy

Scrappy, the raccoon mascot, lives in a chat bubble in the corner of every
page. Ask things like "When do the Hokies play next and what channel?",
"Who's in the AP Top 10?" or "Who leads the NFL in passing yards?" and he
answers from the same live data the site shows, for every sport.

<img src="img/scrappy-chat.png" alt="Scrappy chat panel" width="300" />

- Turn him on with `ANTHROPIC_API_KEY`, or run him on an Ollama server with
  `OLLAMA_URL`. With neither set, the bubble doesn't appear.
- He knows the site's own numbers too: the ratings model and its playoff
  and title odds, the CFP bracket and bowls, conference title races, the
  Heisman watch, recruiting and the transfer portal, the coaching carousel,
  and SP+ and EPA.
- He knows which page you're on, so on a game page "who wins this one?"
  just works. Signed in, he knows the teams you follow, so "how did my
  teams do?" works too.
- Optional web search (an Ollama key or your own SearXNG) covers questions
  the site's data doesn't, like coaching news or history.
- Each visitor gets 8 messages a minute and 100 a day by default, and
  `SCRAPPY_REQUIRE_ACCOUNT=true` limits chat to signed-in accounts.
- Scrappy keeps it family-friendly, sticks to sports and won't give betting
  advice. He answers in Spanish for Spanish readers.
- The conversation stays in the browser tab. Nothing is saved on the
  server.

All the Scrappy settings are in [configuration](configuration.md#scrappy-ai).

Other AI assistants can use the same tools through the site's
[MCP server](integrations.md#ai-assistants-mcp-server).

## Following teams

Anyone can follow as many teams as they like, in any sport, without an
account: open a team's page and tap **☆ Follow**. Follows are saved in that
browser.

- **My Teams** at the top of the home page shows each followed team with its
  record and live, next or last game. **Manage** edits the list.
- Games with a followed team are highlighted and listed first, and followed
  teams are highlighted in Rankings and Standings.
- The News tab defaults to **My teams**.
- `FAVORITE_TEAM_ID` is the starting point: a visitor's first visit follows
  that team automatically, and unfollowing it sticks.

## Accounts, alerts and calendar

Signing in (top right, or `/account.html`) adds:

- **Your teams on every device.** Follows are stored on the account.
- **Game alerts.** Turn on alerts on each device to get a notification at
  kickoff and a final score. Opt-in extras: every score by your teams, close
  games late, upsets brewing, top 10 upsets, new AP and CFP rankings, line
  moves of 3 points or more, and recruiting moves for your college football
  teams. Alerts use web push, so the site needs HTTPS; on iPhone, add the
  site to the Home Screen first.
- **Scrappy's morning recap.** A short summary of your teams every morning at
  a time you pick: last night's results, anything live, the next game with
  kickoff time and TV, and a headline when it matters. **Send me one now**
  writes one on the spot. It arrives as a notification on devices with
  alerts on, and, with **Also email it to me**, as an email for anyone who
  doesn't use push alerts: Scrappy's write-up plus a small scoreboard of
  each team's result and next game. The address is confirmed from a link
  before anything is sent, and every email has an unsubscribe link (mail
  apps' own Unsubscribe button works too). Needs the site owner to set up
  [SMTP](configuration.md#email).
- **Calendar.** **Add to calendar** subscribes your phone's calendar to a
  private feed of every game for every team you follow. Without an account,
  the account page still offers a feed for the teams followed in that
  browser.
- **Family leagues** and saved Kids Zone data (below).

<img src="img/account-logins.png" alt="Ways to sign in, with a linked Tinyauth login" width="300" />

There are two ways to sign in, and they work together: **email and
password**, and **single sign-on** with Tinyauth, Google or any OpenID
Connect provider, each with its own **Sign in with ...** button. Under
**Ways to sign in** a person can link another login to their account or
unlink one (never the last). Setting up providers is covered in the
[admin guide](admin.md#sign-in-providers).

## Themes, language and accessibility

The **Theme** button in the header picks **Auto**, **Light** or **Dark**,
and a sports theme:

| Theme | Look |
|---|---|
| Classic | Scrappy's maroon and orange (the default) |
| Match the Sport | Turf for football, hardwood for hoops, ice for hockey |
| Team Colors | The whole app in your team's colors |
| Stadium Lights | A floodlit night game, or a sunny day game in light mode |
| Retro Scoreboard | Amber bulbs on a black board |
| Gridiron | Mowed turf stripes and chalk yard lines |
| Hardwood | Maple court boards and basketball orange |
| Ice Rink | Frosted ice with red and blue lines |
| Diamond | Infield clay and checkerboard grass |
| Octagon | Chain-link cage, fight-night red and gold |
| Speedway | Asphalt, caution yellow and the checkered flag |

<img src="img/theme-picker.png" alt="Theme picker panel" width="360" />

The **Aa** button opens the Display panel:

- **Language**: English or Español. Spanish is picked automatically for
  Spanish browsers, and `?lang=es` or `?lang=en` on any link sets it.
- **Motion**: follow the device, Reduce (no confetti or animations) or Full.
- **Contrast**: follow the device, Standard or High.

The site has a skip link, visible focus rings, keyboard access for game
cards, and screen reader announcements when a score changes. Every theme's
colors pass WCAG AA contrast in light and dark mode.

## Kids Zone and family leagues

Things for kids watching with the family. Signed out, players, picks and
stickers are saved in the browser; signed in, they're saved to the account.

- **Kid mode** (🧒 in the header): bigger logos and scores, simpler status
  words ("Playing now!", "Game over"), no betting odds, and a "What just
  happened?" box on game pages that explains the last play in plain words.
  **Read my scores** and **Read it to me** say it out loud with the
  browser's own voice.
- **Celebrations**: when your team scores, confetti in the team's color, a
  big banner and a fanfare (a goal horn for hockey). Put an mp3 at
  `public/sounds/<sport>-<team id>.mp3` to play a real fight song.
- **Pick'em** (`/kids.html`): each player picks winners for this week's
  games until kickoff, straight up or (grown-ups only) **against the
  spread**. Right picks count on a family leaderboard and earn badges.
- **Trivia**, a **sticker book**, and **trading cards** of a game's stars.
- **Game day games** on each game page's **Play** tab: Game Day Bingo that
  fills itself from the play-by-play, **Call it!** for the next play, and
  **Guess the final score**.
- **Levels and streaks**: everything earns XP, and new levels unlock outfits
  for Scrappy.

<img src="img/pickem-spread.png" alt="Pick'em against the spread with a family leaderboard" width="530" />

A **family league** is a group of accounts. Start one on the Kids Zone's
Pick'em tab and share the invite code or link. Every player on every
member's account shows up on the weekly pick'em leaderboard, the bracket
challenge standings and the league XP. Standings are worked out on the
server from final scores and only count picks saved before kickoff. The
game page's **Chat** tab is a watch party chat for the league.

## TV wall, multiview and countdown

**TV wall** (`/wall.html`) is a full-screen scoreboard for a TV or a tablet.
It rotates through live games first, then games about to start and fresh
finals, with your teams ahead of the rest. Football shows the live field,
baseball the diamond and count, and everything else the score by period.
When a score changes, the wall jumps to it with a "Score!" banner.

<p>
  <img src="img/wall-tv.png" alt="TV wall on a TV" width="600" />
  <img src="img/wall-tablet.png" alt="TV wall on a tablet" width="180" />
</p>

- URL options: `?sports=cfb,nfl`, `?every=15` (seconds per game) and
  `?mine=1` (only your teams).
- Keys: Left and Right step through games, Space pauses, F goes full screen.
- The page keeps the screen awake.

**Multiview** (`/multiview.html`) shows two or four games at once, drawn like
the TV wall. It fills itself with the best live games, or tap **Choose
games**. The picks are kept in the link.

**Countdown** (`/countdown.html`) is a big countdown to the next game of
every team you follow. **Full screen** (or `?kiosk=1`) hides the header.

## Installing on your phone

Stat Scraps is a Progressive Web App:

- **iPhone (Safari):** tap Share, then **Add to Home Screen**.
- **Android (Chrome):** tap the menu, then **Install app**.

Installed, it opens full screen and remembers pages you've visited, so the
last scores you loaded still show on a bad connection. Install and offline
support need HTTPS (or `localhost`).

## Search

The **Search** button in the header, or `/` and Ctrl+K anywhere, finds
teams, players and pages.

## Works with other apps

- **Home Assistant**: sensors for your teams and a scorecard with a live
  field, track, diamond, rink, court and octagon. See the
  [Home Assistant guide](home-assistant.md).

  <img src="img/ha-scorecards.png" alt="Home Assistant scorecards" width="420" />

- **Dynacat / Glance dashboards**: ready-to-paste widgets for your teams,
  notable games and F1. See [dashboards](dashboards.md).
- **Den Duty** reads each person's followed teams and Scrappy's morning
  recap with their private key, for family wall and kid board displays.

  <p>
    <img src="img/den-duty-family-wall.png" alt="Den Duty family wall with team cards" width="430" />
    <img src="img/den-duty-kid-board.png" alt="Den Duty kid board with My teams" width="200" />
  </p>

- **BingeBandit** can read ESPN through Stat Scraps' shared cache, and game
  pages can link to the BingeBandit Live TV channel showing the game.

The APIs and setup for all of these are in [integrations](integrations.md).
