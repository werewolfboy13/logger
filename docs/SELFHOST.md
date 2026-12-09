# Self-hosting Logger

> **Draft.** This guide is written ahead of the first release and will be merged into the README.
> Until then:
> - `werewolfboy13/logger` is not published on Docker Hub yet, so the pull-only quick start doesn't
>   work. Build from a clone instead ("Building from source").
> - The slash commands are still being ported to discord.js (step 6 of
>   [the plan](plan/PLAN.md)). Registering them works, but the bot doesn't answer them yet.

Logger runs as three containers: the bot, Postgres (settings and recently seen messages) and Redis
(a cache). `compose.yaml` starts all three. Every image it uses is public, so no registry account
is needed to run it.

## Quick start (pull only)

You need Docker Engine 25 or newer with the Compose plugin (`docker version`,
`docker compose version`). Node isn't needed.

1. Make a folder and download the two files:

   ```bash
   mkdir logger && cd logger
   curl -fsSLO https://raw.githubusercontent.com/werewolfboy13/logger/development/compose.yaml
   curl -fsSL -o .env https://raw.githubusercontent.com/werewolfboy13/logger/development/env.example
   ```

2. Create the bot in the [Discord developer portal](https://discord.com/developers/applications):
   - **New Application**, then **Bot**. Copy the token (**Reset Token**).
   - Under **Privileged Gateway Intents**, turn on **Server Members Intent** and
     **Message Content Intent**. The bot can't log member changes or message text without them.

3. Fill in `.env`. The required values are `BOT_TOKEN`, `AES_KEY`, `PGPASSWORD` and
   `REDIS_PASSWORD`. Generate each secret with:

   ```bash
   openssl rand -hex 32
   ```

   **Keep `AES_KEY` safe and never change it.** Stored messages are encrypted with it; with a
   different key they can't be read.

4. Start it:

   ```bash
   docker compose up -d
   docker compose ps          # all three should become "healthy" (the bot within ~2 minutes)
   docker compose logs -f logger
   ```

5. Register the slash commands (once, and again after an update that changes them):

   ```bash
   # Everywhere (global commands can take a while to appear):
   docker compose run --rm --no-deps logger node src/miscellaneous/setslashcmds.js
   # Or in one server only, which is instant:
   docker compose run --rm --no-deps logger node src/miscellaneous/setslashcmds.js --scope guild --guild-id YOUR_SERVER_ID
   ```

6. Invite the bot. Replace `CLIENT_ID` with the application ID from the portal's
   **General Information** page:

   ```
   https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot+applications.commands&permissions=537218176
   ```

   That asks for View Channels, Send Messages, Embed Links, Read Message History, Use External
   Emojis, View Audit Log and Manage Webhooks (logs are sent through webhooks). To also log which
   invite a member joined with, use `permissions=537218224`, which adds Manage Channels and Manage
   Server: Discord shares invite details only with those.

7. In your server, run `/setup` in the channel that should receive the logs.

## Building from source

```bash
git clone https://github.com/werewolfboy13/logger && cd logger
cp env.example .env        # and fill it in as above
docker compose up -d --build
```

The image builds on [Docker Hardened Images](https://docs.docker.com/dhi/) by default, which needs a
free Docker account and `docker login dhi.io`. Without one, use the official Node images instead by
setting these in `.env`:

```bash
NODE_IMAGE=node:26-slim
NODE_DEV_IMAGE=node:26
```

The build runs the test suite with networking turned off; a failing test stops the build.

A local build is tagged with the same name as the published image
(`werewolfboy13/logger:${LOGGER_TAG}`), so it replaces the pulled one. To go back to the published
image, run `docker compose pull && docker compose up -d`.

## Updating

```bash
docker compose pull
docker compose up -d
```

To stay on one version, set `LOGGER_TAG` in `.env` (for example `LOGGER_TAG=3.4` for 3.4.x fixes,
or `3.4.0` exactly). `latest` is the newest release; `edge` follows the development branch and may
break.

`compose.yaml` pins Postgres and Redis by digest. Download a newer `compose.yaml` to update them.

## Backups

Everything worth keeping is in Postgres, in the `pgdata` volume. Redis holds only a cache.

`docker compose down` keeps the volume. **`docker compose down -v` deletes it, and with it every
server's settings.**

Back up (replace `logger` with your `PGUSER` and `PGDATABASE` if you changed them):

```bash
docker compose exec -T postgres pg_dump -U logger -d logger -Fc > logger-$(date +%F).dump
```

Keep a copy of `AES_KEY` with the backups: the stored messages in them can't be read without it.

Restore into a running stack:

```bash
docker compose stop logger
docker compose exec -T postgres pg_restore -U logger -d logger --clean --if-exists --no-owner < logger-2026-12-01.dump
docker compose start logger
```

## Optional: Postgres and Redis on Docker Hardened Images

`compose.dhi.yaml` swaps both for their Docker Hardened Images versions (needs `docker login dhi.io`):

```bash
docker compose -f compose.yaml -f compose.dhi.yaml up -d
```

or set `COMPOSE_FILE=compose.yaml:compose.dhi.yaml` in `.env`. The DHI Postgres uses its own volume,
`pgdata-dhi`, because it keeps its files in a different folder and as a different user. Switching in
either direction starts with an empty database: back up first and restore after.

## Running without Docker

You need Node 26, Postgres 14 or newer, and Redis.

```bash
git clone https://github.com/werewolfboy13/logger && cd logger
cp env.example .env        # set PGHOST=localhost and REDIS_HOST=localhost
npm ci --omit=dev
node index.js
node src/miscellaneous/setslashcmds.js   # register the slash commands
```

The bot creates its tables on start. Run it under a supervisor (systemd, pm2) that restarts it: it
exits on purpose when it can't reach Postgres at startup, or after 5 minutes without Discord.

## What the image is

- Built on Docker Hardened Images: Node 26 on Debian 13, with no shell and no package manager.
- Runs as user `1000:1000`, never root. The app's files are owned by root and read-only to it.
- `compose.yaml` runs it with a read-only filesystem (only `/tmp` is writable, for the health
  heartbeat), all Linux capabilities dropped, `no-new-privileges`, a memory limit
  (`LOGGER_MEM_LIMIT`, default 512m) and log rotation.
- Postgres and Redis sit on an internal network with no internet access and no published ports.
  Only the bot can reach them, and only the bot can reach Discord.
- Health: the bot writes a heartbeat file every 30 s while connected to Discord, and the image's
  health check fails when it is older than 90 s. Docker doesn't restart unhealthy containers, so
  the bot also exits by itself after 5 minutes without Discord, and `restart: unless-stopped`
  brings it back.
- On `docker compose stop` it saves its buffered messages and closes its connections (up to 8 s;
  Compose waits 20 s).
- Published images carry SBOM and provenance attestations
  (`docker buildx imagetools inspect werewolfboy13/logger:latest`) and OCI labels pointing at this
  repository. Logger is AGPL-3.0-or-later; the source of every image is the commit in its
  `org.opencontainers.image.revision` label.

### Debugging without a shell

`docker compose exec logger sh` doesn't work: there is no shell. Instead:

- `docker compose logs logger` and `docker compose ps` (health).
- Run Node itself: `docker compose run --rm --no-deps logger node -e "console.log(process.versions)"`.
- [`docker debug`](https://docs.docker.com/reference/cli/docker/debug/) attaches a toolbox shell to a
  running container without changing the image.
- Or build on the official images (`NODE_IMAGE=node:26-slim`), which include a shell.

## Moving from upstream's `docker-compose.yml`

This repository used to have a `docker-compose.yml` (from curtisf/logger's `selfhost` branch). It
has been replaced by `compose.yaml`, and `.env.example` is now `env.example`. The old file ran an
unpinned `postgres` image with its data in `./pgdata`. That folder may be from an older Postgres
major version, which Postgres 18 can't start on, so move the data with a dump instead of reusing the
folder:

1. In the old folder, with the old compose file, dump the database. First pin the old file's
   Postgres to the version that wrote the data: an unpinned `postgres` would now pull 18, which
   can't open an older folder.

   ```bash
   cat pgdata/PG_VERSION      # for example 16
   # In docker-compose.yml, change "image: postgres" to "image: postgres:16" (that number).
   docker compose up -d postgres
   docker compose exec -T postgres pg_dump -U YOUR_PGUSER -d YOUR_PGDATABASE -Fc > logger.dump
   docker compose down
   ```

2. Set up the new stack as in the quick start, but copy `BOT_TOKEN`, `PGUSER`, `PGPASSWORD`,
   `PGDATABASE` and, above all, **the old `AES_KEY`** from the old `.env`. Add a `REDIS_PASSWORD`.

3. Start only Postgres, restore, then start everything:

   ```bash
   docker compose up -d postgres
   docker compose exec -T postgres pg_restore -U YOUR_PGUSER -d YOUR_PGDATABASE --no-owner < logger.dump
   docker compose up -d
   ```

4. Once the bot works, the old `pgdata` and `redisdata` folders can be deleted. The service is now
   called `logger` (it was `loggerbot`).
