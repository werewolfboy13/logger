# Former Patreon features, rebuilt for self-hosters (Phase 1c)

Status: draft, 2026-12-04. The owner chose all four features below, as ordinary features rather than a
paid tier. Three are per-server toggles that any server's admins (Manage Server) can switch: who
deleted a message, ignore users, and image logging. Bigger archives is an instance limit set in env.

## How the toggles work

- New column `guilds.features JSONB DEFAULT '{}'`, added by `generateDB.js` at startup
  (`ADD COLUMN IF NOT EXISTS`). Missing keys fall back to the instance defaults below.
- One command, `/features`, lists the three toggles with their state and switches them with buttons
  (Manage Server only). `/setup` links to it.
- Instance defaults in env: `DEFAULT_WHO_DELETED=true`, `DEFAULT_IGNORE_USERS=true` (the toggle
  only enables the `/ignoreuser` list), `DEFAULT_IMAGE_LOGGING=false`. The owner can also force a
  feature off for every server with `DISABLE_IMAGE_LOGGING=true`.
- Archive size (`ARCHIVE_MAX_MESSAGES`) and message retention (`MESSAGE_RETENTION_DAYS`) are
  instance limits (env), not per-server toggles.
- The `premium` stub in `GuildSettings` goes.

## What the hosted Logger offered

Logger's Patreon bot was private. Its code was never published, and self-host guides said so: "none
of the public code will have the premium features" ([self-host guide](https://gist.github.com/SUPERCHIEFYT/b80d50e75a774180487ce70efc7c366b)).
The bot's own help text listed what patrons got ([alternative.me](https://alternative.me/discord/bots/logger/commands),
[alternative.me](https://alternative.me/discord/bots/logger)):

- "image logging, see who deletes messages, ignore users"
- "archive up to 10,000 messages, messages are saved longer"
- "fetch 10,000 messages & upgraded log site", plus prettified archive and bulk-delete logs

There was no wiki (wikis are off on `curtisf/logger`, and there is no `logger.wiki.git`). The
`logger.bot` site and the Patreon page were not readable here.

The public code has stubs only:

- `GuildSettings` has `premium` and `ignoredUsers` / `isUserIgnored()`, but the `guilds` table has
  neither column, and nothing calls them.
- `messages.attachment_b64` exists, but `cacheMessage` always writes `''`.
- `guildMemberRemove.js:71`: "copy from patron bot eventually".

## Privacy fixes that come first (Phase 1, not optional)

1. **Message retention.** `/clearmydata` and `/help` promise "all messages stored are removed
   automatically after two days", but nothing in this code deletes old messages. The hosted bot must
   have done it outside the code. Add a scheduled prune: `DELETE FROM messages WHERE ts < now() -
   interval`, run hourly in batches, with `MESSAGE_RETENTION_DAYS` (default 2). `messages.ts` has no
  index, so `generateDB.js` adds `CREATE INDEX IF NOT EXISTS messages_ts_idx ON messages (ts)`. Every text that
   mentions retention must use that value.
2. **`/clearmydata`** points at Curtis's support server and `piero#5432`. Decided: it shows the
   instance owner's contact from `OWNER_CONTACT` (free text, such as a Discord invite or an email)
   and the real retention period. When `OWNER_CONTACT` is unset, it says to contact the server's
   admins. The owner deletes data by hand; the README gives the SQL (`DELETE FROM messages WHERE
   author_id = $1`).
3. Remove the other upstream links (support server, Patreon, `logger.bot` dashboard) from help and
   embeds, or make them configurable.

## The four features

### 1. Bigger archives (and a configurable retention)

- `/archive` up to 10,000 messages: page with `channel.messages.fetch({ limit: 100, before })`.
  Mind the rate limits: about 100 requests, so show progress and respect the REST queue.
- Upper bound configurable (`ARCHIVE_MAX_MESSAGES`, default 10,000).
- Today the slash command registers `max_value: 100`, and its validation doesn't `return` after
  the error reply. Fix both when raising the limit.
- Retention: the same `MESSAGE_RETENTION_DAYS` as above. Owners may raise it; the README says what
  that means for privacy and disk.
- "Upgraded log site": the archive goes to the paste server when one is set, otherwise a `.txt`
  attachment. A nicer HTML attachment is optional, decided later.

### 2. Who deleted a message

- On `messageDelete`, fetch the audit log (`AuditLogEvent.MessageDelete`) and match by target user,
  channel, and an entry that is new, or whose `extra.count` increased since the cached value. Discord does not log self-deletes or
  deletes by bots in all cases, so the embed says "unknown" or "probably the author" when there's no
  match.
- Discord groups repeated deletes into one entry with a count, so the match keeps a short per-guild
  cache of entry IDs and counts.
- Needs View Audit Log, which the bot already requires.

### 3. Ignore users

- `/ignoreuser user:<member>`, which toggles, plus a list option (Manage Server only).
- Schema: `ALTER TABLE guilds ADD COLUMN IF NOT EXISTS ignored_users TEXT[] DEFAULT '{}'`, run by
  `generateDB.js` at startup. Existing rows get an empty list.
- Ignored users' messages are not stored, and their events are not logged. Today ignored channels
  are checked inside each event file, not in the middleware, and `messageCreate` bypasses the
  middleware's settings checks. So the check goes before `cacheMessage` in `messageCreate`, and
  into each event's declared user and guild getters (the Phase 1b registration design).

### 4. Image logging

- On `messageCreate`, for image attachments under a size cap (`IMAGE_LOG_MAX_BYTES`, default 8 MB),
  download from Discord's CDN, encrypt with `AES_KEY`, and store it in a separate `message_attachments` table (message_id
  REFERENCES messages(id) ON DELETE CASCADE, filename, content_type, data BYTEA). On delete,
  re-upload it to the log channel's webhook as a file. The cascade means the retention prune and
  any manual delete from `messages` remove the images too. Messages reach Postgres in batches, so the
  image is held with its message in the batch, and `submitBatch` writes the images in the same
  transaction, right after the messages INSERT. The shutdown flush therefore saves them too. `attachment_b64` stays unused.
- A per-server toggle, off by default (`DEFAULT_IMAGE_LOGGING=false`), because it stores members'
  images. The instance owner can disable it everywhere with `DISABLE_IMAGE_LOGGING=true`.
- Discord CDN links expire, so the bot must download when the message is created, not when it's
  deleted.

## Order

Privacy fixes in Phase 1, with the discord.js port. The four features follow in Phase 1c, after
Phase 1b: ignore users, who deleted, bigger archives, then image logging (the largest, with storage
and privacy questions).
