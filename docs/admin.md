# Admin guide

`/admin` isn't linked from the site, so bookmark it. Sign in with
`ADMIN_PASSWORD`. Admin sign-ins last `ADMIN_SESSION_HOURS` (12 by default)
and end when the password changes. Logins are rate limited to 10 attempts per
15 minutes per IP.

## Notable games

Pick a week and toggle which games are the site's default "notable" picks,
with an optional note ("ACC opener", "Top 10 matchup"). Signed-out visitors
see these on the **Notable Games** tab. Signed-in people keep their own list
(the star on any game card) and can copy the admin's picks into it.

## Radio and TV fixes

Fix the TV channel or radio stations when ESPN is wrong or missing:

- **For one game**: TV channels, national radio, an extra watch link and a
  note.
- **For a team, in any sport**: radio flagship and extra stations, city, a
  free audio link, and a usual TV channel used only when ESPN lists none.

Changes show up right away on scoreboards, team schedules and game pages, and
win over ESPN's data. Save a blank form or press **Remove** to go back to
ESPN's info.

## Sign-in providers

People can always sign in with email and password (`ALLOW_SIGNUP=false`
stops new sign-ups). **Admin > Sign-in providers** adds single sign-on with
Tinyauth, Google or any OpenID Connect provider (Authentik, Authelia,
Pocket ID, Keycloak...). Add as many as you like; each gets its own
**Sign in with ...** button.

<img src="img/admin-sign-in-providers.png" alt="Admin sign-in providers list with the callback URL" width="640" />

Admin shows the callback URL to paste into the provider. It's the same for
every provider (`<PUBLIC_URL>/auth/sso/callback`), so set `PUBLIC_URL` when
the site is behind a reverse proxy.

<img src="img/admin-edit-provider.png" alt="Editing a Tinyauth provider" width="560" />

For each provider, fill in the button name, issuer URL, client ID, client
secret (kept on the server and never shown again; leave it empty when
editing to keep it), any extra scopes, and two switches:

- **Create an account for anyone who signs in with it.** Turn this on only
  for a provider that just lets in people you trust, like your own Tinyauth.
  With Google it would let anyone with a Google account in. When it's off,
  only people who already have an account with the same email can use that
  button.
- **Show on the sign-in page.** Turn it off to hide the button while you
  test (`/auth/sso/login?provider=<id>` still works).

A Tinyauth client looks like this:

```
TINYAUTH_OIDC_CLIENTS_tracker_CLIENTID=cfb-tracker
TINYAUTH_OIDC_CLIENTS_tracker_CLIENTSECRET=<a long random string>
TINYAUTH_OIDC_CLIENTS_tracker_TRUSTEDREDIRECTURIS=https://sports.example.com/auth/sso/callback
TINYAUTH_OIDC_CLIENTS_tracker_NAME=Stat Scraps
TINYAUTH_OIDC_CLIENTS_tracker_TRUSTED=true
```

For Google, make an OAuth client of type "Web application" in Google Cloud
console, add the callback URL as an authorized redirect URI, and use
`https://accounts.google.com` as the issuer.

Don't put the whole site behind Tinyauth's forward auth: the public pages
should stay public, and sign-in happens through these buttons.

The older `SSO_ISSUER`, `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET` and `SSO_LABEL`
variables still work: the first time the server starts with them set, they're
copied into Admin as a provider. After that, edit it in Admin.

## Users and linked logins

If an SSO login's email matches an existing account, the two are joined, so
a person has one account whichever way they sign in. When the emails differ,
link them by hand:

- **From the account page**: under **Ways to sign in**, the person presses
  **Link Tinyauth** (or Google...) and signs in there once. If that login was
  on another account, it moves to this one. Logins can be unlinked there too,
  except the last way to sign in.
- **From Admin > Users**: every account with its logins. **Make a link**
  gives a one-time URL (good for 7 days) to send to that person; when they
  open it and sign in with the provider, that login is linked to the account
  you picked. Admin can also move a login to another account or unlink it.

<img src="img/admin-users.png" alt="Admin users list with linked logins" width="640" />

## Watch on BingeBandit check

The **Watch on BingeBandit** section checks each setup step in order and
names the first one that's missing. See
[integrations](integrations.md#watch-on-bingebandit).

## System status

**Admin > System status** shows each data source (ESPN, CollegeFootballData,
news feeds, YouTube...) with its last good answer, failures and how often an
old copy covered for it, plus which optional features are set up and the
database size. It opens by itself when something is failing.

### When ESPN goes down

Almost everything comes from ESPN's public API, so the app rides out its
hiccups:

- Every upstream answer is kept for 24 hours after it expires
  (`STALE_KEEP_HOURS`). If the next fetch fails, the site serves that copy
  and shows a slim banner: "Showing what we had 6 min ago".
- Last good copies are saved to the database too, so a restart mid-outage
  still has data (`UPSTREAM_CACHE_DISK=false` keeps them in memory only).
- With `NCAA_API_BASE` set, scoreboard calls fall back to your ncaa-api
  instance.

## Backups

Every night (4 AM local time, set by `TZ`) the app saves a copy of its
database (accounts, follows, family leagues, picks, radio and TV fixes,
sign-in providers) to `backups/` in the data folder, as
`cfb-tracker-YYYY-MM-DD.db`, and keeps 14 days. If the container was off at
4 AM it catches up when it starts. **Admin > Backups** lists them and has a
**Back up now** button. Settings are in
[configuration](configuration.md#backups).

To restore: stop the container, copy a backup over `cfb-tracker.db` in the
data folder (delete `cfb-tracker.db-wal` and `cfb-tracker.db-shm` if they're
there), and start it again. On Unraid the data folder is usually
`/mnt/user/appdata/cfb-tracker`; the Appdata Backup plugin picks the
`backups` folder up with the rest.

## Security

- **Set real secrets.** In production, `/admin` stays locked until
  `ADMIN_PASSWORD` is something other than the placeholder. A missing
  `SESSION_SECRET` is replaced with a random one at startup, which works but
  signs everyone out on every restart. The server log says exactly what to
  change.
- **Behind a proxy**, set `TRUST_PROXY=1` and `PUBLIC_URL`. The server logs
  a warning when it looks like it's behind a proxy without `TRUST_PROXY`.
- **Account sessions** last 30 days and are marked `Secure` over HTTPS.
- **Content-Security-Policy.** Pages only run the site's own scripts, only
  embed YouTube clips, and only talk to this server. If an update ever breaks
  a page, `CSP=report-only` logs what it would block instead.
- **Outside content is escaped.** Headlines, video titles, ESPN data, admin
  notes and Scrappy's replies are escaped before they reach the page.
- **Keep Scrappy's bill in check** with the rate limits,
  `SCRAPPY_REQUIRE_ACCOUNT=true`, and a monthly spend limit on the Anthropic
  console.
- **Keep private feed URLs out of the code.** Put RSS-bridge URLs with tokens
  in `NEWS_FEEDS_JSON` in your `.env` or container settings.
