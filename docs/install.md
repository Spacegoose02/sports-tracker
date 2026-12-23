# Installing Stat Scraps

Stat Scraps is a single Docker container. A ready-made image is published to
GitHub Container Registry:

```
ghcr.io/spacegoose02/sports-tracker:latest
```

It runs on amd64 and arm64, keeps everything it saves (the SQLite database
with accounts, follows, family leagues and notable games, plus the push-alert
keys and nightly backups) in `/app/data`, and has a built-in health check
(`GET /healthz`) so Docker and Unraid show it as healthy or unhealthy. Set
`PUID`/`PGID` to choose which user owns the files in the data folder
(Unraid's default is `99`/`100`).

At minimum, set `ADMIN_PASSWORD` and `SESSION_SECRET` (a long random string,
for example the output of `openssl rand -hex 32`). Every other setting is in
[configuration](configuration.md) and [`.env.example`](../.env.example).

## Unraid: Docker tab template (recommended)

1. Download the template onto your server from the Unraid terminal:

   ```bash
   wget -O /boot/config/plugins/dockerMan/templates-user/my-cfb-tracker.xml \
     https://raw.githubusercontent.com/Spacegoose02/sports-tracker/main/unraid/cfb-tracker.xml
   ```

2. In the **Docker** tab, click **Add Container** and pick **cfb-tracker**
   from the **Template** dropdown.
3. Fill in **Admin password** and **Session secret**. Change the favorite
   team or add a CFBD API key if you like; the rest is under
   **Show more settings**. App data defaults to
   `/mnt/user/appdata/cfb-tracker`.
4. Click **Apply**, then open the WebUI from the container's icon.

Updates show up in the Docker tab like any other container ("update ready"),
and your data in appdata survives them.

## Docker Compose (Compose Manager, Portainer or plain Compose)

[`docker-compose.yml`](../docker-compose.yml) uses the published image and
lists every setting, most of them commented out. Change `ADMIN_PASSWORD` and
`SESSION_SECRET`, then `docker compose up -d` (or **Compose Up** in the
Compose Manager plugin). To build from source instead, swap `image:` for
`build: .` in that file.

## Plain `docker run`

```bash
docker run -d \
  --name cfb-tracker \
  --restart unless-stopped \
  -p 3000:3000 \
  -e PUID=99 -e PGID=100 \
  -e ADMIN_PASSWORD="something-private" \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -e FAVORITE_TEAM_ID="259" \
  -e FAVORITE_TEAM_NAME="Virginia Tech Hokies" \
  -v /mnt/user/appdata/cfb-tracker:/app/data \
  ghcr.io/spacegoose02/sports-tracker:latest
```

Then open `http://<server>:3000`.

## Behind a reverse proxy

When the site sits behind Nginx Proxy Manager, SWAG, Traefik or a Cloudflare
tunnel, set `TRUST_PROXY=1` and `PUBLIC_URL` to the public address (for
example `https://sports.example.com`). Without `TRUST_PROXY`, every visitor
looks like the proxy, so they share one rate-limit bucket and session cookies
can't be marked secure. Without `PUBLIC_URL`, sign-in redirects, invites and
calendar links are built from the request's Host header. Point uptime
monitors at `/healthz`.

Instant live scores use one long-lived connection per open page
(`/api/live/stream`, server-sent events). Most proxies pass it through as
is. If scores only update every minute behind yours, turn off response
buffering for that path (Nginx: `proxy_buffering off;`; the app already
sends `X-Accel-Buffering: no`) and allow a read timeout over 30 seconds.

HTTPS also unlocks game alerts and installing the site on phones, which
browsers only allow on a secure address.

## Optional extras

Each of these is off until you set it:

| To get | Set |
|---|---|
| Ask Scrappy chat, AI previews, recaps and power rankings | `ANTHROPIC_API_KEY`, or `OLLAMA_URL` |
| The morning recap by email | `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` ([email settings](configuration.md#email)) |
| Recruiting tabs, commitments tracker, advanced CFB stats | `CFBD_API_KEY` (free at https://collegefootballdata.com/key) |
| Single sign-on (Tinyauth, Google, OIDC) | **Admin > Sign-in providers** ([admin guide](admin.md#sign-in-providers)) |
| ESPN relay and Watch on BingeBandit links | `RELAY_API_KEY`, `BINGEBANDIT_URL` ([integrations](integrations.md#bingebandit)) |
| ESPN fallback | `NCAA_API_BASE` (your [ncaa-api](https://github.com/henrygd/ncaa-api) instance) |

## Updating

Pull the new image and recreate the container: Unraid's **Update** button,
`docker compose pull && docker compose up -d`, or `docker pull` then re-run.
Your data in `/mnt/user/appdata/cfb-tracker` is kept. Read the
[release notes](releases/) for anything to do after a version bump.

## Running without Docker

```bash
npm install
cp .env.example .env   # edit ADMIN_PASSWORD / SESSION_SECRET
npm start
```

Then open `http://localhost:3000`. More in the
[development guide](development.md).
