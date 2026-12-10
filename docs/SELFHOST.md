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
`docker compose version`). Node isn't needed. Run the commands in this guide in bash, zsh or sh, not
csh, tcsh or fish. On Windows, use WSL or Git Bash: PowerShell can't pass the binary database dumps
through `<`, and Windows PowerShell 5.1's `>` corrupts them.

1. Make a folder in your home folder on the main disk (not on a USB drive formatted exFAT or FAT32,
   or a network share: see Backups) and download the two files. Paste it as one block:

   ```bash
   if [ -e ~/logger ] || [ -L ~/logger ]; then echo "~/logger already exists: nothing was downloaded"; else
     mkdir ~/logger && cd ~/logger &&
     curl -fsSLO https://raw.githubusercontent.com/werewolfboy13/logger/development/compose.yaml &&
     curl -fsSL -o .env https://raw.githubusercontent.com/werewolfboy13/logger/development/env.example &&
     chmod 600 .env
   fi
   ```

   `chmod 600` makes `.env` readable only by you: it will hold the bot token and passwords.

   If it says `~/logger already exists`, nothing was downloaded and nothing was changed:
   - If that folder is your current setup, keep using it. Don't download `env.example` into it
     again: that would replace your `.env` and its keys.
   - If it is an old install from upstream (it has a `docker-compose.yml` and a `pgdata` folder),
     follow "Moving from upstream's `docker-compose.yml`" below instead. Don't rename the folder
     before its step 1 has stopped the old stack: renaming it while that stack runs leaves Docker
     unable to stop it from the folder.
   - If `ls -ld ~/logger` shows `->`, it is a link to a folder elsewhere, for example on a drive
     that isn't plugged in. Plug the drive in and use that setup (see Backups if it is an exFAT or
     FAT32 drive). If `docker volume ls` lists no volume starting with `logger_pgdata`, that setup
     never ran on this computer: remove the link (`rm ~/logger`) and paste the block again. If it
     lists one, that setup's database is still in Docker, and any new setup needs that setup's
     `PGPASSWORD` and `AES_KEY`, so get them from the drive first.
   - If it is left from a run of this block that stopped at a download, move it aside rather than
     deleting it: `mv ~/logger ~/logger-partial` (use a name that doesn't exist yet), then paste the
     block again. Delete `~/logger-partial` once the new setup works.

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
   docker compose ps
   docker compose logs -f logger
   ```

   In `docker compose ps`, all three should become "healthy" (the bot within about 2 minutes).

5. Invite the bot. Replace `CLIENT_ID` with the application ID from the portal's
   **General Information** page:

   ```
   https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot+applications.commands&permissions=537218192
   ```

   `537218192` is the sum of these permissions:

   | Permission | Value | Why |
   | --- | ---: | --- |
   | Manage Channels | 16 | `/logbots`, `/stoplogging` and `/ignorechannel` refuse to run without it |
   | View Audit Log | 128 | Who did what: bans, kicks, deletions, role changes |
   | View Channels | 1,024 | See the channels it logs |
   | Send Messages | 2,048 | Required in the log channel by `/setup` |
   | Embed Links | 16,384 | Required in the log channel by `/setup` |
   | Read Message History | 65,536 | Required in the log channel by `/setup` |
   | Use External Emojis | 262,144 | Required in the log channel by `/setup` |
   | Manage Webhooks | 536,870,912 | Logs are sent through webhooks |

   Manage Channels can be left out of the invite and granted instead as a channel permission in
   the channels where you use those three commands.

   To also log which invite a member joined with, use `permissions=537218224`: that adds Manage
   Server (32), because Discord shares a server's invites only with members that have it (and
   announces new invites only to those with Manage Channels).

   Attach Files (32,768) isn't included. The bot sends files (bulk-delete logs, `/archive`) only
   through its webhooks and slash command replies, and upstream's invite didn't ask for it either.
   This hasn't been tested against Discord yet: if those files don't appear, add it with
   `537250960` (or `537250992` with Manage Server).

6. Register the slash commands (once, and again after an update that changes them):

   Everywhere (global commands can take a while to appear):

   ```bash
   docker compose run --rm --no-deps logger node src/miscellaneous/setslashcmds.js
   ```

   Or in one server only, which is instant. `YOUR_SERVER_ID` is the server's ID, and the bot must
   already be in that server:

   ```bash
   docker compose run --rm --no-deps -e INIT_COMMANDS_GUILD_ID=YOUR_SERVER_ID logger node src/miscellaneous/setslashcmds.js --scope guild
   ```

   For the one-server form you can instead set `INIT_COMMANDS_GUILD_ID` in `.env` and leave out the
   `-e`. Server scope also registers the owner-only commands; global scope doesn't. Either way, check
   that the output ends with "Globally set N slash commands successfully" or "Guild set N slash
   commands successfully": the script exits without an error code even when Discord refuses the
   commands (for example with an empty or wrong server ID). Don't use the script's `--guild-id`
   option: it is ignored for now.

7. In your server, run `/setup` in the channel that should receive the logs.

## Building from source

Clone into your home folder on the main disk, for the same reasons as in step 1 of the quick start.
Paste it as one block:

```bash
cd ~ && git clone https://github.com/werewolfboy13/logger && cd ~/logger &&
  cp env.example .env && chmod 600 .env
```

If it stops with `destination path 'logger' already exists`, nothing was changed:
- If `~/logger` is an old install from upstream's `docker-compose.yml`, follow "Moving from
  upstream's `docker-compose.yml`" below instead.
- If you started the quick start first, rename that folder (`mv ~/logger ~/logger-pull`; pick a name
  that doesn't exist yet), paste the block again, and copy every value you filled in from
  `~/logger-pull/.env`, above all `AES_KEY` and `PGPASSWORD` (a database that has already started
  keeps its first password).

Do steps 2 and 3 of the quick start: create the bot (with its two intents) and fill in `.env`.

The image builds on [Docker Hardened Images](https://docs.docker.com/dhi/) by default, which needs a
free Docker account and `docker login dhi.io`. Without one, use the official Node images instead:
change the `NODE_IMAGE` and `NODE_DEV_IMAGE` lines that are already in `.env` to:

```bash
NODE_IMAGE=node:26-slim
NODE_DEV_IMAGE=node:26
```

Build from a clean checkout. The build copies everything under `src/` that isn't excluded in
`.dockerignore`, so a stray local file there (notes, a config with secrets) would end up in the
image. `git status --ignored src` shows anything that isn't part of the repository.

Then build and start. The build runs the test suite with networking turned off; a failing test stops
the build.

```bash
docker compose up -d --build
```

Check `docker compose ps` as in step 4 of the quick start, then carry on with steps 5 to 7 (invite,
slash commands, `/setup`).

A local build is tagged with the same name as the published image
(`werewolfboy13/logger:${LOGGER_TAG}`), so it replaces the pulled one. To go back to the published
image, run `docker compose pull && docker compose up -d`.

## Updating

If you built from a clone (Building from source), update with this instead of everything else in
this section:

```bash
cd ~/logger && git pull && docker compose up -d --build
```

It rebuilds the bot from the new source and also pulls the new Postgres and Redis. Don't run
`docker compose pull` in a clone: it would replace your build with the published image. A clone
follows the development branch (like the `edge` tag below), and `LOGGER_TAG` doesn't pin it.

With the published image:

```bash
docker compose pull
docker compose up -d
```

To stay on one version, set `LOGGER_TAG` in `.env` (for example `LOGGER_TAG=3.4` for 3.4.x fixes,
or `3.4.0` exactly). `latest` is the newest release; `edge` follows the development branch and may
break.

`compose.yaml` pins Postgres and Redis by digest. To update them, first download a newer
`compose.yaml` (only that file: never download `env.example` over your `.env`):

```bash
cd ~/logger && curl -fsSLO https://raw.githubusercontent.com/werewolfboy13/logger/development/compose.yaml
```

If you use the Docker Hardened Images databases, also download a newer `compose.dhi.yaml`:

```bash
cd ~/logger && curl -fsSLO https://raw.githubusercontent.com/werewolfboy13/logger/development/compose.dhi.yaml
```

Then run the two update commands above.

## Backups

Everything worth keeping is in Postgres, in the `pgdata` volume (`pgdata-dhi` if you switched to the
Docker Hardened Images databases below). Redis holds only a cache.

`docker compose down` keeps the volume. **`docker compose down -v` deletes it, and with it every
server's settings.**

Back up (replace `logger` with your `PGUSER` and `PGDATABASE` if you changed them). Each run writes a
new file named with the date and time and never replaces an existing one. `umask 077` makes the file
readable only by you from the start, since it holds every server's settings. The dump is written to
a temporary `.part` file, checked in full, and only then saved under its final name:

```bash
(umask 077 && f=logger-$(date +%F-%H%M%S).dump && p= && if [ ! -e "$f" ] && p=$(mktemp "$f.part.XXXXXX") && docker compose exec -T postgres pg_dump -U logger -d logger -Fc >| "$p" && \
  docker compose exec -T postgres pg_restore -f - < "$p" > /dev/null && sync && ln -- "$p" "$f"; then rm -f -- "$p"; echo "Dump OK: $f"; else [ -z "$p" ] || rm -f -- "$p"; echo "Backup failed, nothing kept"; false; fi)
```

Only count a run that printed `Dump OK` and a file name. A failed run prints
`Backup failed, nothing kept` and removes its temporary file. If two runs start in the same second,
one of them fails this way: run it again. A run you interrupt (Ctrl-C, a closed terminal) can leave
a temporary `logger-*.dump.part.*` file behind: delete it. The `.dump` files made by this guide's
commands are complete, checked backups.

Run the backup in the logger folder, kept in your home folder on the main disk. Its final step needs
a disk that supports hard links, as normal Linux, macOS and Windows (NTFS) disks do. USB drives
formatted exFAT or FAT32, and some network shares, don't. On such a drive the backup stops with an
`ln` error (`Operation not supported` on macOS, `failed to create hard link … Operation not
permitted` on Linux, WSL and Git Bash), then prints `Backup failed, nothing kept`. These drives, and
many network shares, also can't keep files readable only by you, so `.env` and the backups there may
be readable by other users even when a backup succeeds.

If the logger folder is on such a drive or share, move the whole folder, with its hidden `.env`, to
your home folder, then make the secrets private again (those drives don't keep that setting). If it
is a clone (Building from source), don't move it: clone again into your home folder as in Building
from source, copy `.env` and any `.dump` files across from the old folder, run `chmod 600` on each
copied file, then delete the old folder from the drive (files moved off these drives can't be read
by the image build). If `~/logger` is a link to that folder (`ls -ld ~/logger` shows `->`), remove
the link first (`rm ~/logger`). Edit the block before pasting it: type the folder's current path
inside the quotes on the first line, or delete `"/path/to/logger"`, quotes included, and put in its
place what the terminal types when you drag the folder onto its window. Add the name of each `.dump`
file you moved to the end of the last line. If the folder isn't called `logger`, use its real name
in the second line, in quotes if it has spaces (`cd ~/"My Bot"`). Then paste it as one block:

```bash
command mv "/path/to/logger" ~/ &&
  cd ~/logger &&
  chmod 600 .env
```

If the `mv:` line says `Directory not empty`, a different `~/logger` already exists and nothing was
moved: check what it is, rename it (to a name that doesn't exist yet), and paste the block again. If
the `mv:` line says `No such file or directory`, the path in the first line is wrong and nothing was
moved: fix it and paste the block again. If the `mv:` line says `are identical`, `cannot overwrite
non-directory` or `Not a directory`, `~/logger` is a link and nothing was moved: remove the link
(`rm ~/logger`) and paste the block again. If instead `cd` or `chmod` reports an error, the folder
was moved: fix that line and run it and the lines after it, not the whole block.

Delete any leftover `.part` file. If you copied the folder instead (a file manager does that between
drives), delete the old folder from the drive and empty the Trash: its `.env` holds your secrets. The
database is in a Docker volume, not in the folder, and `compose.yaml` names the project, so the moved
folder runs the same stack, even while it is running. Use only the moved folder from then on. Back up
there, and copy the `.dump` file to the drive if you want a copy on it: anyone who has the drive can
read it.

Keep a copy of `AES_KEY` with the backups, somewhere private: the stored messages in them can't be
read without it.

Restore into a running stack (put your backup's file name in both places). Paste it as one block:
the first command checks the dump before anything is touched, and `--single-transaction` makes the
restore all or nothing, so a failure leaves the current data as it was:

```bash
docker compose exec -T postgres pg_restore -f - < logger-2026-12-01-120000.dump > /dev/null && \
  docker compose stop logger && \
  docker compose exec -T postgres pg_restore -U logger -d logger --clean --if-exists --no-owner --single-transaction < logger-2026-12-01-120000.dump && \
  docker compose start logger
```

If it stops at the first command, the dump is damaged or missing and nothing was changed. If it
stops later, either the restore finished or the database is as it was (never half restored): run
`docker compose start logger`, or fix the cause and paste the block again.

## Optional: Postgres and Redis on Docker Hardened Images

`compose.dhi.yaml` swaps both for their Docker Hardened Images versions (needs `docker login dhi.io`).
The DHI Postgres uses its own volume, `pgdata-dhi`, because it keeps its files in a different folder
and as a different user. So switching moves the data with a backup and a restore. The commands below
use `logger` as the Postgres user and database; put yours in if you changed `PGUSER` or `PGDATABASE`.

### Switching to DHI

1. While the bot is still running, download `compose.dhi.yaml` next to `compose.yaml` (a clone
   already has it: skip the `curl` line, since a downloaded copy would block a later `git pull`) and
   pull the DHI images. This checks the file and your `dhi.io` login before
   anything is stopped:

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/werewolfboy13/logger/development/compose.dhi.yaml
   docker compose -f compose.yaml -f compose.dhi.yaml pull postgres redis
   ```

2. Stop the bot, so nothing is written after the backup, and back up:

   ```bash
   docker compose stop logger
   (umask 077 && docker compose exec -T postgres pg_dump -U logger -d logger -Fc >| logger-switch.dump.part && \
     docker compose exec -T postgres pg_restore -f - < logger-switch.dump.part > /dev/null && sync && \
     mv -f -- logger-switch.dump.part logger-switch.dump) && echo "Dump OK"
   ```

   Go on only when it prints `Dump OK`. If it doesn't, nothing has changed yet, and an earlier
   `logger-switch.dump` is left as it was: delete `logger-switch.dump.part`, run
   `docker compose start logger` and look at the error.

3. Stop the stack, and record the switch in `.env`, so that every later `docker compose` command
   (updates included) uses the DHI images. Compose then stops loading an override file by itself:
   if you have one (`compose.override.yaml`, `compose.override.yml`, or the `docker-compose.override`
   versions), add `:` and its file name to the end of the `COMPOSE_FILE` line afterwards:

   ```bash
   docker compose down
   printf '\nCOMPOSE_PATH_SEPARATOR=:\nCOMPOSE_FILE=compose.yaml:compose.dhi.yaml\n' >> .env
   ```

   `COMPOSE_PATH_SEPARATOR=:` makes the same `COMPOSE_FILE` line work on Linux, macOS and Windows.

4. Start only the databases, restore, and only then the bot. Paste it as one block: the `&&`s stop it
   at the first failure, so the bot doesn't start on an empty database.

   ```bash
   docker compose up -d --wait postgres redis && \
     docker compose exec -T postgres pg_restore -U logger -d logger --clean --if-exists --no-owner --single-transaction < logger-switch.dump && \
     docker compose up -d
   ```

   If it stops, the bot hasn't started. Fix the cause and paste the same block again; it is safe to
   repeat. To give up instead, run the two commands in step 2 of switching back, then
   `docker compose up -d`: the official images' data is untouched by a failed switch to DHI.

Once you're happy with the switch, delete `logger-switch.dump`, or keep it somewhere safe as a backup.

### Switching back to the official images

1. Stop the bot and back up, exactly as in step 2 above (the same `logger-switch.dump` name, which
   now holds the DHI data).

2. Stop the stack and remove the two lines from `.env`. `sed` keeps a copy named `.env.bak`, which
   holds your secrets, so the second command deletes it:

   ```bash
   docker compose down
   sed -i.bak -e '/^COMPOSE_FILE=/d' -e '/^COMPOSE_PATH_SEPARATOR=/d' .env && rm -f .env.bak
   ```

3. Restore, with the same block as in step 4 above. The official images' `pgdata` volume still
   holds the data from when you last switched to DHI; the restore replaces it with this newer
   backup.

   If it stops, the bot hasn't started. Fix the cause and paste the same block again; it is safe to
   repeat. Don't start the bot on the official images until it succeeds: until then `pgdata` holds
   only the older data from before you switched to DHI. To give up and stay on DHI instead, run the
   two commands in step 3 of switching to DHI (and its override note, if you have one), then
   `docker compose up -d`: the DHI data is untouched.

Again, delete `logger-switch.dump` or keep it somewhere safe once you're happy.

## Running without Docker

You need Node 26, Postgres 14 or newer, and Redis.

```bash
cd ~ && git clone https://github.com/werewolfboy13/logger && cd ~/logger &&
  cp env.example .env && chmod 600 .env &&
  npm ci --omit=dev
```

If it stops at `npm ci`, fix the cause and run `cd ~/logger && npm ci --omit=dev`; don't paste the
block again. If it stops with `destination path 'logger' already exists`, nothing was changed: if
that is this block's own earlier run, carry on in `~/logger` (if `npm ci` never finished, run
`cd ~/logger && npm ci --omit=dev`); otherwise see the same note in "Building from source".

Fill in `.env` with `PGHOST=localhost` and `REDIS_HOST=localhost`. Register the slash commands (once,
and again after an update that changes them), then start the bot, which runs in the foreground:

```bash
node src/miscellaneous/setslashcmds.js
node index.js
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

On Linux, the old `pgdata` and `redisdata` folders belong to the database containers' users, so
reading or deleting them needs `sudo` (the commands below show it). Docker Desktop on macOS and
Windows doesn't need it.

1. In the old folder, with the old compose file, stop the bot and dump the database. If you already
   renamed the old folder while its stack was running, rename it back to its exact old name first
   (move any new `~/logger` aside to a name that doesn't exist yet), so these commands find that
   stack. Current Compose refuses upstream's old `.env` because of its lines starting with `--`: put
   a `#` in front of each of them first.

   Then pin the old file's Postgres to the version that wrote the data: an unpinned `postgres` would
   now pull 18, which can't open an older folder. This shows the version (use plain `cat` on macOS):

   ```bash
   sudo cat pgdata/PG_VERSION
   ```

   In `docker-compose.yml`, change `image: postgres` to that version, for example
   `image: postgres:16`. Then stop the bot and dump:

   ```bash
   docker compose stop loggerbot
   docker compose up -d --wait postgres
   (umask 077 && docker compose exec -T postgres pg_dump -U YOUR_PGUSER -d YOUR_PGDATABASE -Fc >| logger.dump.part && \
     docker compose exec -T postgres pg_restore -f - < logger.dump.part > /dev/null && sync && \
     mv -f -- logger.dump.part logger.dump) && echo "Dump OK"
   ```

   Go on only when it prints `Dump OK`. The check reads the whole dump, so a cut-off file fails it
   and is left as `logger.dump.part`: delete it and look at the error.
   Then stop the old stack:

   ```bash
   docker compose down
   ```

2. If the old folder is `~/logger`, rename it now that its stack is stopped
   (`mv ~/logger ~/logger-old`; pick a name that doesn't exist yet), so the quick start makes a new
   folder instead of stopping; the old `.env` is then `~/logger-old/.env`.

   Set up the new stack as in the quick start, copying `BOT_TOKEN`, `PGUSER`, `PGPASSWORD`,
   `PGDATABASE` and, above all, **the old `AES_KEY`** from the old `.env`. Add a `REDIS_PASSWORD`.
   Don't start it yet, and copy `logger.dump` next to the new `compose.yaml`. If you build from a
   clone (Building from source), fill in `.env` the same way, then run `docker compose build`
   instead of its `docker compose up -d --build`.

3. Start only Postgres, restore, and only then start the bot. Paste this as one block: the `&&`s
   stop it at the first failure, so the bot doesn't start on an empty database.

   ```bash
   docker compose up -d --wait postgres &&
   docker compose exec -T postgres pg_restore -U YOUR_PGUSER -d YOUR_PGDATABASE --clean --if-exists --no-owner --single-transaction < logger.dump &&
   docker compose up -d
   ```

   **The bot must not start before the restore has succeeded.** On its first start it fills the
   empty database with default settings for every server it is in, and a restore without
   `--clean` would then fail on those rows.

   If `pg_restore` printed errors, nothing else was started. Fix the cause and paste the same block
   again: `--clean --if-exists` first drops whatever an earlier attempt (or a bot start) left
   behind, so it is safe to repeat. If the bot did start before a successful restore, run
   `docker compose stop logger` first, then the block. `logger.dump` and the old folder are
   untouched either way.

4. Once the bot works and your servers' settings are back, the old folders can be deleted. In the
   old folder (without `sudo` on macOS):

   ```bash
   sudo rm -rf pgdata redisdata
   ```

   The service is now called `logger` (it was `loggerbot`). Keep one copy of `logger.dump`
   somewhere safe as a backup, or delete both copies.
