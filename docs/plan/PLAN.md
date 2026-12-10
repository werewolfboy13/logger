# Plan: Node 26 on Docker Hardened Images, discord.js, and self-host instructions

Status: draft 3, 2026-12-04. Every owner decision so far is recorded under "Decisions". Nothing is
built or published yet.

## Goal

Anyone can run Logger in one of two ways:

1. **Pull, no login.** Download `compose.yaml` and `env.example`, fill in `.env`, and run
   `docker compose up -d`. Every image comes from a public registry, `werewolfboy13/logger` on
   Docker Hub among them, so no account and no Node on the host are needed.
2. **Build from a clone.** Run `docker compose up --build`. By default this builds on Docker
   Hardened Images (DHI), which needs `docker login dhi.io`. Without a DHI login, set
   `NODE_IMAGE=node:26-slim` and `NODE_DEV_IMAGE=node:26` in `.env` first (decision 4).

The published images are public. Anyone can pull `werewolfboy13/logger` (`:latest`, `:X.Y.Z`, `:X.Y`,
`:edge`, `:sha-…`) anonymously and use it, with or without this compose file. Only *building* on
DHI needs a login.

The app image follows the usual DHI pattern: a `-dev` build stage, then a runtime
stage with no shell that runs as a non-root user, with SBOM and provenance attestations.

## Where things stand

- Fork: `github.com/werewolfboy13/logger` (public). `origin` is the fork and `upstream` is
  `curtisf/logger`, which is archived. All upstream branches were copied.
- The work is on `selfhost-docker`, which starts from `upstream/selfhost` (aab5f5d). That commit
  removes the cluster/sharder and Bezerk, creates the tables when the bot starts, adds
  `setslashcmds.js`, makes Sentry optional, and adds a first Dockerfile and compose file
  (`node:current`, with Postgres and Redis on published ports). Dead Zabbix code remains in
  `src/miscellaneous/workerlistener.js`, which nothing loads.
- The code is about 6,300 lines of JavaScript in about 100 files. `npm test` runs only `standard`,
  which already fails on the untouched code (tabs, quotes and similar style errors). There are no
  tests.

### Phase 0 probe (done, in `dhi.io/node:26-dev`: Node 26.13.1, npm 11.21.2, git 2.47.3)

- `npm ci` succeeds as the lockfile pins it. On this branch, eris is `abalabahaha/eris#dev`, locked
  to 737e9f7 (0.17.2). Curtis's `ff-dev` fork is only on `development`. The lockfile entry is
  `git+ssh://`. The discord.js rewrite removes the only git dependency.
- Every runtime dependency loads on Node 26.
- `npm audit --omit=dev` finds 6 problems: critical `form-data`, high `ws`, moderate `qs`, `moment`
  and `uuid`, low `formidable`. All but `uuid` have fixes that aren't breaking.
- No code writes to disk. Without a paste server, `archive.js` sends the archive as a Discord file
  attachment, and logs go to stdout. The container can therefore run read-only, with only a tmpfs
  `/tmp`.
- Redis is used through `ioredis` only (`src/db/clients/redis.js`: host and port, no password), for
  the webhook cache, the invite cache, the bulk queue and locks. The `redis` package is unused.
- Not tested yet: a real start against Postgres, Redis and Discord.

### Environment variables, as the code reads them today

| Variable | Today | Problem, and its fix (Phase 1) |
|---|---|---|
| `BOT_TOKEN` | required | — |
| `AES_KEY` | required | Encrypts stored messages (`src/db/aes.js`). Changing it makes old messages unreadable. The docs must say so |
| `PGUSER`, `PGPASSWORD`, `PGHOST`, `PGDATABASE` | required | `generateDB.js` hardcodes database `logger` and port 5432; use these values |
| `PGPORT` | optional (5432) | — |
| `REDIS_HOST`, `REDIS_PORT` | optional (localhost:6379) | Add `REDIS_PASSWORD` |
| `MESSAGE_BATCH_SIZE` | looks optional, **is required** | `submitBatch` runs `splice(0, process.env.MESSAGE_BATCH_SIZE)`. When the variable is unset that removes nothing, so the batch never empties and an empty INSERT runs. Fix: use the parsed `BATCH_SIZE` |
| `PASTE_CREATE_ENDPOINT` | must be **present but empty** to disable | The check is `!== ''`, so an unset variable posts to `undefined`. Fix: treat unset as disabled |
| `PASTE_CREATE_TOKEN`, `PASTE_BASE_URL` | optional | — |
| `DISCORD_WEBHOOK_URL` | optional | When it's unset, `webhooklogger.js` disables every sender except `custom`. Fix: disable `custom` too |
| `CREATOR_IDS` | optional | Compared with `===`, so only one ID works. Fix: split on commas |
| `SENTRY_URI` | optional | — |
| `INIT_COMMANDS_GUILD_ID` | optional | Read only by `setslashcmds.js`, not at startup, despite what `.env.example` says |
| `DISABLE_INVITE_COMMANDS` | optional | — |
| `ENABLE_TEXT_COMMANDS`, `GLOBAL_BOT_PREFIX` | — | Removed along with the text commands (decision 10) |
| `RETHINK_*`, `ZABBIX_HOST`, `STAT_SUBMISSION_INTERVAL`, `TWILIGHT_*` | dead | Remove |

The repository's file is `.env.example`. It is renamed to `env.example`, so it is visible and is the
file people download.

## Decisions

1. **Base branch:** `upstream/selfhost`, not `development`, which still needs the sharder, Bezerk and
   every variable filled in.
2. **Discord library:** rewrite to discord.js before the first release (Phase 1b). If the rewrite
   stalls, eris is the fallback; it works on Node 26.
3. **Postgres and Redis:** `compose.yaml` uses the official `postgres:18` and `redis:8` images,
   pinned by digest, which anyone can pull. A `compose.dhi.yaml` override switches both to
   `dhi.io/postgres` and `dhi.io/redis` for people who have a DHI login.
4. **Building without a DHI login:** the Dockerfile takes `ARG NODE_IMAGE=dhi.io/node:26` and
   `ARG NODE_DEV_IMAGE=dhi.io/node:26-dev`, and `compose.yaml` passes them as build args from `.env`
   (`${NODE_IMAGE:-dhi.io/node:26}`). CI always builds on DHI.
5. **Releases:**
   - Every merge to `development` publishes `:edge` and `:sha-xxxxxxx`.
   - A `vX.Y.Z` tag publishes `:X.Y.Z`, `:X.Y`, `:latest` and `:sha-xxxxxxx`.
   - Docker Hub only, never ghcr.io.
6. **Platforms:** `linux/amd64` and `linux/arm64`.
7. **CI runners:** self-hosted, using the pattern from
   [werewolfboy13/FileBrowser](https://github.com/werewolfboy13/FileBrowser) (details in Phase 5).
8. **Default branch of the fork:** stays `development`. The work merges into it.
9. **discord.js version:** the latest stable at the start, which is v14.28.1 (v15 has only dev
   builds as of 2026-12-04).
10. **Text (prefix) commands:** dropped. Slash commands remain. What the text commands did that no
    slash command does gets added:
    - `/reset`: wipes the server's settings after a confirm button. Manage Server permission only.
      This replaces the text `reset`.
    - Owner-only `/status`: uptime, shards, memory and guild count. This replaces `info` and
      `getcpu`.
    - Not replaced: `eval`, `reload` and `reindexcommands` (restart the container instead).
    - Covered already: `/setup` replaces `setchannel`, and the `setslashcmds.js` script replaces
      `setcmd`. `togglemodule` wrote `disabled_events`, which `/setup` never clears, so `/setup` will
      clear `disabled_events` for the events it turns on.
    - Owner-only commands (`/status`, and the existing `/setcmds` and `/reloadinteractions`) are
      registered only in the `INIT_COMMANDS_GUILD_ID` server and check `CREATOR_IDS` (a comma
      list).
11. **User display:** one `formatUser(user)` helper that uses discord.js's `user.tag` (`name` for
    migrated users, `name#1234` for bots and old accounts), plus the display name when it differs.
12. **Health check:** a heartbeat file in `/tmp`. While connected to Discord, the bot updates it
    every 30 s. `src/healthcheck.js` reports unhealthy when the file is older than 90 s. Docker does
    not restart unhealthy containers, so the bot also exits by itself after 5 minutes without a
    Discord connection, and the restart policy brings it back.
13. **Redis persistence:** none. No volume, and a read-only container. The caches refill after a
    restart.
14. **Published image base:** `dhi.io/node:26` (runtime) and `dhi.io/node:26-dev` (build). The owner
    accepted on 2026-12-09 that publishing an image built on DHI is allowed (Open checks, "DHI
    redistribution").
15. **Node version:** `package.json` requires Node 26 or newer (`"engines": { "node": ">=26" }`),
    the version the image runs, also when running without Docker.

## Open checks

Answered 2026-12-09 from the sources linked under each one. Quotes are exact; the rest is my reading
of them.

- **DHI redistribution (gates the first public push). Answer: yes, a derived image may be published
  to a public Docker Hub repository.**
  - Docker's DHI docs: "DHI's core features are free to use, share, and build on under Apache 2.0",
    and the Community tier includes the "Full catalog of open source images under Apache 2.0"
    ([docs.docker.com/dhi](https://docs.docker.com/dhi/), source:
    [docker/docs `content/manuals/dhi/_index.md`](https://github.com/docker/docs/blob/main/content/manuals/dhi/_index.md)).
  - Docker's DHI product page FAQ: "The full Docker Hardened Images catalog is free and open source
    under the Apache 2.0 license. Any developer can pull and use hardened images from Docker Hub at
    no cost, with no usage restrictions or paywalled catalog access"
    ([docker.com/products/hardened-images](https://www.docker.com/products/hardened-images/)).
  - Docker's Terms of Use for Website and Services ("Effective as of: August 26, 2026") define the
    term: "“Docker Image” means a container image, manifest, index, or other artifact hosted on or
    distributed through Docker Hub", where "“Docker Hub” means Docker’s container image registry
    service available at hub.docker.com". The redistribution clause: "Notwithstanding the
    foregoing, users may redistribute Docker Images made available in Docker Hub at no cost, to
    third parties but solely when bundled with or incorporated into its own software products, and
    not on a standalone basis, and solely in accordance with these Terms"
    ([docker.com/legal/docker-terms-service](https://www.docker.com/legal/docker-terms-service/)).
  - The Docker Subscription Service Agreement ("Last updated on August 26, 2026"), which governs
    paid subscriptions bought with an Order Form, words it differently: "Notwithstanding the
    foregoing, Customer may redistribute Docker Images to third parties but solely when bundled
    with or incorporated into its own software products, and not on a standalone basis, and solely
    in accordance with the terms of this Agreement, including the restrictions in Section 3
    herein". It has no "made available in Docker Hub at no cost", and "Docker Images" appears only
    in that sentence, undefined
    ([docker.com/legal/docker-subscription-service-agreement](https://www.docker.com/legal/docker-subscription-service-agreement/)).
  - The catalog's `LICENSE.txt` covers only the image definitions, patches and build scripts
    (Apache 2.0) ([docker-hardened-images/catalog](https://github.com/docker-hardened-images/catalog));
    the software inside keeps its own licences (Node.js MIT, Debian packages).
  - My reading: `werewolfboy13/logger` incorporates the DHI Node image as the base of our own
    software, which is the case the redistribution clauses allow; republishing the DHI images on
    their own would not be. Not legal advice.
  - The gap in that reading: the Terms define "Docker Image" as an artifact "hosted on or
    distributed through Docker Hub" (hub.docker.com), and our base is pulled from `dhi.io`. Whether
    `dhi.io` counts as distribution through Docker Hub isn't stated in either document. The Apache
    2.0 statements above speak about DHI directly.
  - **Owner's decision (2026-12-09):** publishing the DHI-based image is accepted as allowed. The
    published `werewolfboy13/logger` image is built on `dhi.io/node` (Decision 14).
- **Postgres data path. Answer: mount the named volume at `/var/lib/postgresql` for both images;
  the data folder inside differs.**
  - Official `postgres:18`: `PGDATA=/var/lib/postgresql/18/docker`, `VOLUME /var/lib/postgresql`
    (changed in 18; 17 and older used `/var/lib/postgresql/data`). Runs as root, then drops to the
    `postgres` user. Checked in the image config (`docker buildx imagetools inspect postgres:18`,
    18.7) and in the image's documentation, which says "Mounts and volumes should be targeted at
    the updated location"
    ([docker-library/docs `postgres/content.md`](https://github.com/docker-library/docs/blob/master/postgres/content.md),
    [docker-library/postgres `18/trixie/Dockerfile`](https://github.com/docker-library/postgres/blob/master/18/trixie/Dockerfile)).
  - DHI `dhi.io/postgres:18`: `PGDATA=/var/lib/postgresql/18/data`, no `VOLUME`, runs as uid 70.
    Its guide recommends mounting `/var/lib/postgresql`, not PGDATA (image config, and
    [docker-hardened-images/catalog `image/postgres/guides.md`](https://github.com/docker-hardened-images/catalog/blob/main/image/postgres/guides.md),
    `image/postgres/debian-13/18.yaml`).
  - Because the folder and the owner differ, `compose.dhi.yaml` uses its own volume (`pgdata-dhi`);
    switching images means dump and restore.
  - Related finding: `redis:8` (8.12.2) declares no `VOLUME` (image config), so the tmpfs on
    `/data` is there for the read-only filesystem, not to avoid an anonymous volume. DHI Redis
    runs as uid 65532, has no shell, and its config writes a PID file to `/var/run`, so the
    override passes `--pidfile ""`.
- **Base-image updates. Recommendation: Renovate** (the GitHub app, or self-hosted on the runners).
  - Its Dockerfile manager expands `ARG` defaults used in `FROM`, so it sees
    `ARG NODE_IMAGE=dhi.io/node:26`; its Compose manager handles `compose.yaml` and
    `compose.dhi.yaml`, and it updates digests next to tags (`image:tag@sha256:…`) with a PR per
    update ([manager/dockerfile readme](https://github.com/renovatebot/renovate/blob/main/lib/modules/manager/dockerfile/readme.md),
    [manager/docker-compose readme](https://github.com/renovatebot/renovate/blob/main/lib/modules/manager/docker-compose/readme.md),
    [docs/usage/docker.md](https://github.com/renovatebot/renovate/blob/main/docs/usage/docker.md)).
  - `dhi.io` lookups need a `hostRules` entry with a Docker Hub token (read-only), stored as a
    Renovate secret.
  - Duplication to keep in mind: `compose.yaml` passes `${NODE_IMAGE:-dhi.io/node:26}` as a build
    arg, which overrides the Dockerfile's default, and `env.example` repeats the value. If the
    Dockerfile's base is ever pinned by digest, those copies must be pinned the same way, or
    compose builds keep using the floating tag. The Renovate pages above cover `ARG` defaults in a
    Dockerfile and compose `image:` lines, not a `build.args` default or an env file, so those two
    copies probably need a Renovate custom (regex) manager. Not verified.
  - Today the Dockerfile uses floating tags (`dhi.io/node:26`), so every CI build picks up the
    latest patched base; a scheduled rebuild (for example weekly `:edge`) covers base-image fixes
    between merges. Postgres and Redis are pinned by digest in the compose files and need Renovate
    (or a manual bump on each release) to move. Until update tooling is set up, the compose files
    say their digests are bumped by hand on each release.

## Phases

### Phase 1: Make the app container-ready (small code changes)

- Fix the variable problems in the table above. Fail fast with one line that names every missing
  required variable.
- Startup: `generateTables` catches its own errors, so a database that can't be reached never stops
  startup. Make it throw, and exit non-zero so the container restarts.
- Shutdown on SIGTERM and SIGINT, and when the bot decides to exit (lost connection, fatal error),
  within a time limit:
  1. Destroy the Discord client, so no message arrives after the next step.
  2. Flush the message batch to Postgres. Today a restart loses every buffered message, because
     `submitBatch` only runs when the batch fills. The batch is also flushed every minute.
  3. Close the pg pool and Redis.
- Health check heartbeat and the 5-minute exit (decision 12).
- Privacy: a scheduled prune of stored messages (`MESSAGE_RETENTION_DAYS`, default 2), since the
  bot promises two days but nothing deletes them today. `/clearmydata` shows `OWNER_CONTACT`
  instead of the upstream support server. Details in [patron-features.md](patron-features.md).
- `npm audit fix` for the fixes that aren't breaking. Move to `uuid` 14 only if its use is trivial.
- Remove dead code and packages: `rethink.js`, `workerlistener.js` (Zabbix), the cluster IPC in
  `statAggregator.js`, the eris `hardReset` loop in `ready.js`, Twilight, `STAT_SUBMISSION_INTERVAL`,
  `redis`, `zabbix-promise`, `os-utils`.
- `npm test` runs the `node:test` suite; `standard` runs separately (`npm run lint`) on the files
  each change touches, because it fails on the untouched code today.
- Tests with Node's built-in `node:test`. None of them touch a database, Discord or the network; the
  test run uses `--network=none` to prove it. Dependencies are passed in, because
  `db/clients/redis.js` connects as soon as it is required.

### Phase 1b: Rewrite from eris to discord.js

The full list of eris calls is in [eris-inventory.md](eris-inventory.md). The order is:

1. Client, startup, shutdown, shard events, health. Remove the text commands.
2. The webhook sender and caches, plus `formatUser`.
3. Message events.
4. Member, ban, role, channel, guild and invite events, with audit logs.
5. The voice and emoji dispatchers.
6. Slash commands and `/setup`, plus the new `/reset` and `/status`. `setslashcmds.js` moves to
   REST.
7. Remove eris. A test fails if `require('eris')` appears anywhere.

Rules for every step:

- The bot stays runnable after every step. Only ported events are registered. Each event file
  declares the name stored in the database (`event_logs` and `disabled_events` keep their eris-era
  names), the discord.js event it listens to, and how to get the guild ID from it. This replaces the
  `getGuildIdByEvent` switch.
- Every step gets unit tests built on objects shaped like discord.js structures.
- The database schema and the stored settings format don't change.

Done when a test bot in a test server logs every event type the eris version logged, with the same
embeds. Exception: permission names in role and channel diffs change from eris's camelCase
(`manageGuild`) to discord.js names (`ManageGuild`); a map keeps them readable.

### Phase 1c: Former Patreon features

Who deleted a message, ignore users and image logging as per-server toggles under one `/features`
command, plus bigger archives as an instance limit (`ARCHIVE_MAX_MESSAGES`). Details in [patron-features.md](patron-features.md).

### Phase 2: Image

- `Dockerfile`:
  - Build stage on `${NODE_DEV_IMAGE}`: `npm ci`, `RUN --network=none npm test`,
    `npm prune --omit=dev`.
  - Runtime stage on `${NODE_IMAGE}`, with `WORKDIR` at the app root (the event and command indexers
    use paths relative to it), `NODE_ENV=production`, an explicit numeric non-root `USER` (the
    official `node:26-slim` fallback runs as root by default), and `CMD ["node", "index.js"]`.
  - Exec form everywhere in the runtime stage: the DHI runtime image has no shell.
  - `BUILDKIT_SBOM_SCAN_CONTEXT=true`, a `GIT_SHA` build arg, a smoke `RUN` in the runtime stage,
    and a `HEALTHCHECK` that runs `node src/healthcheck.js`, with a `start_period` long enough for
    login.
- `.dockerignore` becomes an allow-list.
- OCI labels point at `github.com/werewolfboy13/logger`, with licence `AGPL-3.0-or-later`. The AGPL
  needs the source of what runs to be available, and the labels and the README provide it.

### Phase 3: Compose for self-hosters

`compose.yaml` uses public images only:

- `logger`:
  - `image: werewolfboy13/logger:${LOGGER_TAG:-latest}`, plus `build:` with the two base-image args
    (decision 4).
  - A local build tags its result with that same image name, replacing the pulled image. The README
    says so, and that `docker compose pull` gets the published image back.
  - `restart: unless-stopped` (on all three services), `env_file: .env`, `init: true`, `read_only: true`, a tmpfs `/tmp`, `cap_drop: [ALL]`,
    `no-new-privileges`, a `mem_limit`, a `stop_grace_period` longer than the shutdown time limit,
    and log rotation.
  - `depends_on` waits for healthy Postgres and Redis.
- `postgres`: official image pinned by digest, a named volume, no published port, and `pg_isready`
  as the health check.
- `redis`: official image pinned by digest, with `--requirepass`, no persistence (`--save ''`,
  `--appendonly no`, and a tmpfs on `/data` as a writable scratch folder under the read-only
  filesystem; `redis:8` declares no `VOLUME`),
  read-only, no published port, and `redis-cli -e ping` with `REDISCLI_AUTH` as
  the health check, so that a refused password fails it.
- Networks: Postgres and Redis sit on an `internal: true` network. Only `logger` can reach the
  internet, to talk to Discord.
- Removed from the `selfhost` version: `version:`, `links:`, the published 5432 and 6379 ports, and
  the bind mounts.
- One-off commands run through the image:
  `docker compose run --rm logger node src/miscellaneous/setslashcmds.js [--scope guild]`, with the
  server in `INIT_COMMANDS_GUILD_ID` (the script's `--guild-id` is ignored until step 6).
- `compose.dhi.yaml` swaps in the DHI Postgres and Redis images, with their users, data paths and
  health checks.

`env.example` lists every variable in the table above plus the new ones from Phase 1 and 1c
(`REDIS_PASSWORD`, `MESSAGE_RETENTION_DAYS`, `OWNER_CONTACT`, `ARCHIVE_MAX_MESSAGES`,
`DEFAULT_WHO_DELETED`, `DEFAULT_IGNORE_USERS`, `DEFAULT_IMAGE_LOGGING`, `DISABLE_IMAGE_LOGGING`,
`IMAGE_LOG_MAX_BYTES`), with the Docker defaults
(`PGHOST=postgres`, `REDIS_HOST=redis`) and the commands that generate secrets (`openssl rand -hex 32`).

### Phase 4: Self-host documentation

Rewrite the README:

1. **Quick start, pull only:** `curl` the two files, edit `.env`, run `docker compose up -d`,
   register the slash commands and invite the bot. Discord developer portal steps: the privileged
   intents (Server Members, Message Content), the bot's permissions and an invite URL.
2. **Building from source:** with a DHI login, or with the two base-image variables.
3. **Updating:** `docker compose pull && docker compose up -d`. Pin `LOGGER_TAG` to stay on a
   version.
4. **Backups:** `pg_dump` through `docker compose exec`, and how to restore. Keep `AES_KEY` with the
   backup: messages can't be read without it.
5. **Without Docker:** Node 26, Postgres and Redis.
6. **What the image is:** no shell, non-root, read-only, and how to debug it.
7. **Moving from upstream's `docker-compose.yml`:**
   - Upstream used an unpinned `postgres` with `./pgdata`. The old data directory may be from
     another Postgres major version and won't start under 18.
   - So the move is `pg_dump` from the old stack, then a restore into the new one.
   - Keep the old `AES_KEY`, or the stored messages can't be read.

### Phase 5: CI and publishing

The workflow is built from FileBrowser's `ci.yaml`.

**Who and where jobs run:**
- On `[self-hosted, vars.BUILD_RUNNER]`, and only for pushes or for pull requests from a branch of
  this repository opened by the owner, a member or a collaborator.
- Pull requests from forks and from Dependabot run nothing. Running fork pull requests also needs a
  maintainer's approval, which is a repository setting.
- Docker logins stay in the job's own directory. BuildKit and QEMU are pinned by digest, and actions
  by commit SHA.

| Trigger | Logins | Does |
|---|---|---|
| Pull request | `dhi.io` | Builds the image for the runner's platform, running the tests; no push |
| Push to `development` | `dhi.io`, Docker Hub | Builds amd64 and arm64, pushes `:edge` and `:sha-…` (needs `vars.IMAGE_NAME`). This job is new; FileBrowser has only the tag release |
| `v*` tag | `dhi.io`, Docker Hub | Builds amd64 and arm64, pushes `:X.Y.Z`, `:X.Y`, `:latest` and `:sha-…` with provenance and an SBOM (needs `vars.IMAGE_NAME`) |

One-time setup, documented in `docs/SETUP.md`:
- Enable Actions on the fork.
- Add the `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` secrets, and the `BUILD_RUNNER` and
  `IMAGE_NAME` variables.
- Create the public Docker Hub repository `werewolfboy13/logger`.

### Phase 6: Check and release

- On a clean machine, pull only: follow the README word for word with a test bot and a test server.
  The bot logs, archives, and survives `docker compose restart` without losing buffered messages.
- Postgres data survives `docker compose down` followed by `up`. The README warns that `down -v`
  destroys it.
- An independent review of the Dockerfile, compose files, CI and README before release.
- Tag `v3.4.0`, the fork's first release. Check that an anonymous
  `docker pull werewolfboy13/logger:3.4.0` works.

## Later, out of scope here

- Sentry 7 to the current version, ESLint 8 to a flat config, and new majors of `superagent` and
  `redlock`.
- Fixing `standard` across the whole codebase.
- The `guildAuditLogEntryCreate` gateway event instead of fetching audit logs.
