# Phase 1b.0: Inventory of eris usage, with the discord.js v14 replacements

Taken from branch `selfhost-docker` (= `upstream/selfhost`, aab5f5d) on 2026-12-04, using greps over
`src/**/*.js` plus reads of the main files, then corrected after an independent review. The codebase is
6,280 lines of JS across about 100 files. Text commands (`src/bot/commands`, 19 files) are being
dropped (PLAN decision 10), so their eris calls need no port; counts below include them unless noted.
Target: discord.js 14.28.1. Names below must be checked against the installed package when used.

## Summary: how big it is

| Area | Files | Effort | Why |
|---|---|---|---|
| Client setup, intents, status, shards | `src/bot/index.js`, `ready.js`, `shard*.js` | S | Mostly a direct mapping |
| Event signatures | 35 files in `src/bot/events` | **L** | Eris passes `(guild, x)`, discord.js passes `(x)` with `x.guild`. Six eris events have no discord.js equivalent |
| Audit-log lookups | 13 event files | M | `guild.getAuditLog(...)` → `guild.fetchAuditLogs({ type, limit })`; entries change shape |
| Sending messages | 88 `createMessage` calls | M | Mostly mechanical: `channel.createMessage(x)` → `channel.send(x)`; interactions → `reply` / `editReply` |
| Permissions | 9 `permissionsOf(...).json.x`, 3 `permissions.has('x')` | S | `channel.permissionsFor(id).has(PermissionFlagsBits.X)` |
| Avatars and names | 24 `dynamicAvatarURL`, 63 `avatarURL` property reads, **93 `discriminator`** | M | eris's `avatarURL` falls back to the default avatar; discord.js `avatarURL()` returns null, so every use maps to `displayAvatarURL()`. Discriminators: `formatUser` (decision 11) |
| Caches and collections | ~110 `.get/.find/.filter/.size` calls | S | Eris `Collection` and discord.js `Collection` are both Map-based. `.find`/`.filter` take the same callbacks, but `.filter` returns a Collection, not an array |
| camelCase IDs | 46 `.guildID`, 9 `.channelID`, 14 `.ownerID`, 3 `.applicationID`, 2 `.userID`, 1 `.lastMessageID` (all hits, ours included) | S | Rename only the eris ones (`guildId`, `channelId`, `ownerId`, `applicationId`, `lastMessageId`). Our own fields keep their names: `GuildSettings.ownerID`, the stored `feeds[].channelID` (`GuildSettings.js:18-22`), the internal `pkg.guildID` (`webhooksender.js`, `bulkqueue.js`, ~21 hits) and both `.userID` hits |
| Interactions, slash commands, components | `interactionCreate.js`, `setup.js` (~450 lines), `slashcommandconstants.js` (~280), `slashcommands/setcmds.js`, `setslashcmds.js` | **L** | Different interaction classes, component builders, and command registration |
| Webhooks | `webhooksender.js`, `guildWebhookCacher.js`, `webhookcache.js` | S | `bot.executeWebhook(id, token, body)` → `client.rest.post(Routes.webhook(id, token))`. The stored `id|token` format stays |
| Message storage | `messageDelete`, `messageUpdate`, `messageDeleteBulk`, `messageCreate`, `messageBatcher` | S | Messages come from Postgres, not eris's cache (`messageLimit: 0`), so discord.js needs no message cache. Only the partial handling changes |

Overall: large, but mostly mechanical. The real risks are the six missing events, the
discriminator change, and the interaction and setup flow, which users click through.

## 1. Client

| Eris (today) | discord.js v14 |
|---|---|
| `new Eris(token, { intents: [...strings], restMode, messageLimit: 0, autoreconnect, allowedMentions, defaultImageFormat })` | `new Client({ intents: [GatewayIntentBits.Guilds, GuildVoiceStates, GuildExpressions (older v14: GuildEmojisAndStickers), GuildInvites, GuildMembers, GuildMessages, MessageContent, GuildModeration], partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.User], allowedMentions: { parse: [] }, makeCache: Options.cacheWithLimits({ MessageManager: 0, ... }) })`. `restMode` has no equivalent and isn't needed; `defaultImageFormat` moves to the per-call `extension: 'png'` option |
| `bot.connect()` / `bot.disconnect()` | `client.login(token)` / `client.destroy()` |
| `bot.editStatus('dnd', { name })` | Before login (`index.js` sets "Bot is booting" before `connect()`): the `presence` client option, since `client.user` is null until login. After: `client.user.setPresence({ status, activities: [{ name }] })` |
| `bot.shards.get/filter/find/forEach`, `shard.latency`, `shard.status` | `client.ws.shards` (Collection of `WebSocketShard`, `.ping`, `.status`). Internal sharding in one process with `shards: 'auto'` |
| `bot.requestHandler.closeConn()` (Twilight proxy) | Remove; this was only for the hosted instance |
| `bot.on/once/removeListener/removeAllListeners` | The same (EventEmitter) |
| `bot.user.username/id/avatarURL/discriminator` | `client.user.username`, `.id`, `.displayAvatarURL()`, and `formatUser(client.user)` instead of the discriminator |
| `bot.guilds.get(id)`, `bot.users.get(id)`, `bot.getChannel(id)` | `client.guilds.cache.get(id)`, `client.users.cache.get(id)`, `client.channels.cache.get(id)` |
| `bot.getRESTUser(id)`, `guild.getRESTMember(id)` | `client.users.fetch(id)`, `guild.members.fetch(id)` |
| `guild.members.add(member, bot)` (manual cache insert) | Not needed; `members.fetch` caches the result |
| `guild.leave()` | `guild.leave()` |
| `user.getDMChannel()` then `createMessage` | `user.send(...)` |
| `channel.getMessages({ limit })` (`slashcommands/archive.js:24`; the slash command allows 100, the text command allowed 1000, and the Patreon bot 10,000; Phase 1c raises the limit to `ARCHIVE_MAX_MESSAGES`) | `channel.messages.fetch({ limit: 100, before })` in a loop; discord.js fetches at most 100 per call |
| `guild.getInvites()` (`guildMemberAdd.js:43`) | `guild.invites.fetch()` (a Collection) |
| `message.addReaction(emoji)` (text commands only) | `message.react(emoji)`; not needed once text commands go |
| `bot.createChannelWebhook(channelID, opts)`, `channel.getWebhooks()` | `channel.createWebhook({ name, avatar })`, `channel.fetchWebhooks()` |
| `bot.executeWebhook(id, token, { embeds, ... })` | `client.rest.post(Routes.webhook(id, token), { body, auth: false })`, as discord.js's own `Webhook#send` does. One REST client for all webhooks, and the embeds are already in Discord's field names (done in step 2) |
| `bot.bulkEditCommands(cmds)` / `bot.bulkEditGuildCommands(guildID, cmds)` | `client.application.commands.set(cmds)` / `.set(cmds, guildId)`, or `REST` + `Routes.applicationCommands` in `setslashcmds.js`, which only needs REST and no gateway login |
| `require('eris').Constants` (`MessageFlags.EPHEMERAL`, `ComponentTypes`, permission bits) | `MessageFlags.Ephemeral`, `ComponentType`, `PermissionFlagsBits` from `discord.js` |
| `Eris.Permission` (in `channelUpdate.js`, overwrite diffs) | `PermissionsBitField` (`new PermissionsBitField(bits).toArray()`) |
| `Eris.User` (in `guildMemberRemove.js`) | `User` class, or just check for `.user` |
| `Eris.VoiceChannel`, thread classes, `instanceof` checks | `channel.type === ChannelType.GuildVoice`, `channel.isThread()`, `channel.isVoiceBased()` |

## 2. Events: signature changes

discord.js passes the structure and hangs the guild off it. Every event file changes its signature, and
any code that reads a separate `guild` argument has to read `x.guild` instead.

| Eris event (file) | Eris args | discord.js event | discord.js args | Notes |
|---|---|---|---|---|
| channelCreate | `(channel)` | channelCreate | `(channel)` | |
| channelDelete | `(channel)` | channelDelete | `(channel)` | |
| channelUpdate | `(channel, oldChannel)` | channelUpdate | `(oldChannel, newChannel)` | **Order flips.** Eris's `oldChannel` was a plain object of old fields; discord.js gives a full old structure (if cached) |
| guildBanAdd / guildBanRemove | `(guild, user)` | guildBanAdd / guildBanRemove | `(ban)` → `ban.guild`, `ban.user` | |
| guildCreate / guildDelete | `(guild)` | guildCreate / guildDelete | `(guild)` | |
| guildEmojisUpdate | `(guild, emojis, oldEmojis)` | **none** | — | Replace with `emojiCreate(emoji)`, `emojiDelete(emoji)`, `emojiUpdate(old, new)`; the current diff logic splits into three handlers |
| guildMemberAdd | `(guild, member)` | guildMemberAdd | `(member)` | |
| guildMemberRemove | `(guild, member)` | guildMemberRemove | `(member)` | Eris could pass a bare `{ id, user }` for uncached members; discord.js passes a partial `GuildMember` (needs `Partials.GuildMember`) |
| guildMemberUpdate | `(guild, member, oldMember)` | guildMemberUpdate | `(oldMember, newMember)` | **Order flips.** Eris's `oldMember` was `{ roles, nick, ... }` or `null`; discord.js's old member may be partial |
| guildRoleCreate / Delete | `(guild, role)` | roleCreate / roleDelete | `(role)` | Renamed |
| guildRoleUpdate | `(guild, role, oldRole)` | roleUpdate | `(oldRole, newRole)` | Renamed, order flips |
| guildUpdate | `(newGuild, oldGuild)` | guildUpdate | `(oldGuild, newGuild)` | Order flips |
| inviteCreate / inviteDelete | `(guild, invite)` | inviteCreate / inviteDelete | `(invite)` → `invite.guild` | |
| interactionCreate | `(interaction)` | interactionCreate | `(interaction)` | Different classes (see 4) |
| messageCreate | `(message)` | messageCreate | `(message)` | Message logging needs the MessageContent intent (already used) |
| messageDelete | `(message)` (may be `{ id, channel }`) | messageDelete | `(message)` (partial) | Already only uses `id`, `channel`, plus the DB copy; it fits partials well |
| messageDeleteBulk | `(messages)` | messageDeleteBulk | `(messages, channel)` | A Collection, not an array |
| messageUpdate | `(newMessage, oldMessage)` | messageUpdate | `(oldMessage, newMessage)` | Order flips; old comes from the DB anyway |
| voiceStateUpdate | `(member, oldState)` | voiceStateUpdate | `(oldState, newState)` | eris fires this when mute, deaf, selfMute, selfDeaf, selfStream or selfVideo change, and its `oldState` has no channel ID, so `voiceStateUpdate.js:9` (`!state.channelID \|\| oldState.channelID`) only means "in a channel now". discord.js fires it for every change and `oldState.channelId` is set, so a literal port returns every time. Route here only when server mute or server deaf changed, and drop that guard. The file also calls `getAuditLogs` (plural) |
| voiceChannelJoin | `(member, channel)` | **none** | — | Derive from `voiceStateUpdate`: `!old.channelId && new.channelId` |
| voiceChannelLeave | `(member, channel)` | **none** | — | `old.channelId && !new.channelId` |
| voiceChannelSwitch | `(member, channel, oldChannel)` | **none** | — | `old.channelId && new.channelId && old.channelId !== new.channelId` |
| ready | `()` | clientReady (`Events.ClientReady`; `ready` is deprecated since 14.22) | `(client)` | |
| shardReady / shardResume | `(id)` | shardReady / shardResume | `(id, unavailableGuilds)` / `(id, replayed)` | |
| shardDisconnect | `(err, id)` | shardDisconnect | `(closeEvent, id)` | |
| shardPreReady | `(id)` | **none** | — | Drop, or log on `shardReconnecting`; it only posts a status message |
| debug / warn / error / disconnect | | debug / warn / error / (none) | | `disconnect` → `shardDisconnect` / `invalidated` |

The three voice events can become one `voiceStateUpdate` dispatcher that calls the existing join, leave
and switch handlers, so their embeds and settings names (used in the database's `event_logs` and
`disabled_events`) stay the same. The same goes for `guildEmojisUpdate`: keep the stored event name
and dispatch to it from the three emoji events.

## 3. Audit logs (13 event files)

`guild.getAuditLog({ actionType: 12, limit })` (raw numbers in the code, e.g. 10, 12, 20, 22, 23, 24,
30–32; `guildUpdate.js` and `voiceStateUpdate.js` use the plural `getAuditLogs`) →
`guild.fetchAuditLogs({ type: AuditLogEvent.ChannelDelete, limit })`. Replace each number with its
named constant.

| Eris entry | discord.js entry |
|---|---|
| `log.entries[0]` | `logs.entries.first()` |
| `entry.user` | `entry.executor` |
| `entry.targetID` | `entry.targetId` |
| `entry.before` / `entry.after` | `entry.changes` (array of `{ key, old, new }`) |
| `entry.reason` | `entry.reason` |
| `entry.createdAt` | `entry.createdTimestamp` |
| `entry.actionType` (`guildMemberUpdate.js:91-92`) | `entry.action` |
| `logs.entries.find(...)` (array) | `logs.entries.find(...)` (Collection; same callback) |

Option: switch to the `guildAuditLogEntryCreate` gateway event later, which removes the fetch race.
Not part of this phase; it would change behaviour.

## 4. Interactions, components and slash commands

| Eris | discord.js |
|---|---|
| `interaction instanceof Eris.CommandInteraction` | `interaction.isChatInputCommand()` |
| `interaction instanceof Eris.ComponentInteraction` | `interaction.isStringSelectMenu()` / `isButton()` |
| `interaction.data.name`, `interaction.data.options`, `interaction.data.custom_id`, `interaction.data.values` | `interaction.commandName`, `interaction.options.getString(...)` etc., `interaction.customId`, `interaction.values` |
| `interaction.member.user.id` | `interaction.user.id` |
| `interaction.createMessage({ ..., flags: EPHEMERAL })` | `interaction.reply({ ..., flags: MessageFlags.Ephemeral })` |
| `interaction.editOriginalMessage(...)` | `interaction.editReply(...)` |
| `interaction.acknowledge()` | `interaction.deferReply()` / `deferUpdate()` |
| `{ type: ComponentTypes.ACTION_ROW, components: [{ type: SELECT_MENU, ... }] }` | Raw objects still work with `ComponentType.ActionRow` / `ComponentType.StringSelect`; or `ActionRowBuilder` + `StringSelectMenuBuilder` |
| Command definitions in `slashcommandconstants.js` (raw JSON) | Raw JSON keeps working with `application.commands.set`; only the type constants change (`ApplicationCommandOptionType`) |

`setup.js` (453 lines) is the interactive setup with select menus and timeouts (`waitingCustomIDs`,
`waitingTimeouts` in `interactionCreate.js`). It is user-facing click-through flow, so it needs the
most testing.

## 5. Permissions

| Eris | discord.js |
|---|---|
| `channel.permissionsOf(id).json.manageWebhooks` | `channel.permissionsFor(id)?.has(PermissionFlagsBits.ManageWebhooks)` |
| `member.permissions.has('administrator')` | `member.permissions.has(PermissionFlagsBits.Administrator)` |
| Permission names as camelCase strings (`botPerms` / `userPerms` in slash command files, `requiredPerms` in `setup.js`, `permissions.json.x` in `guildMemberAdd.js`) | `PermissionFlagsBits.ManageGuild` etc.; a small map from the old strings keeps the command files' declarations unchanged |
| `channel.permissionOverwrites.map/get/forEach/size` | `channel.permissionOverwrites.cache.*`; `overwrite.allow`/`deny` are `PermissionsBitField` |

Note: `commandhandler.js:32` has a bug (`permissions.has('administrator' || ...)`, so the owner check
is dropped). The file goes with the text commands, so it is not fixed.

## 6. Users, avatars, discriminators

- `user.dynamicAvatarURL('png', 512)` → `user.displayAvatarURL({ extension: 'png', size: 512 })`.
- `user.avatarURL` (property, falls back to the default avatar) → `user.displayAvatarURL()`, never
  `avatarURL()`, which returns null without a custom avatar.
- **93 references to `discriminator`**, mostly `${user.username}#${user.discriminator}` in embeds.
  Discord's username migration means most users now have discriminator `"0"`, so today's embeds
  already show `name#0`. Decided: one `formatUser(user)` helper built on `user.tag`, plus `globalName`
  when it differs, used everywhere.

## 6b. Structure fields that change shape

eris lets code read user fields straight off a member and returns plain numbers and arrays where
discord.js returns Dates, managers and Collections. Counts are outside the text commands.

| eris | discord.js | Where |
|---|---|---|
| `member.username` (30), `member.discriminator` (28), `member.avatarURL` (11), `member.createdAt` (5) | `member.user.username`, `formatUser(member)`, `member.displayAvatarURL()`, `member.user.createdTimestamp` | event and slash files |
| `member.mention` (9) | `member.toString()` or `` `<@${id}>` `` | |
| `member.nick` (43) | `member.nickname` | |
| `member.roles` (array of IDs), `arrayCompare(member.roles, …)`, `.roles.includes(id)` | `member.roles.cache` (Collection); use `[...member.roles.cache.keys()]` for the compare | `guildMemberUpdate.js` |
| `guild.roles/members/channels.get/find` (25 calls) | `guild.roles.cache.get/find` etc. | |
| `member.premiumSince` (number) | `member.premiumSinceTimestamp`. Comparing two Dates with `!=` is always true, which would silently stop role and timeout logs for every booster (`guildMemberUpdate.js:70`) | |
| `member.communicationDisabledUntil` (number) | `member.communicationDisabledUntilTimestamp` (`guildMemberUpdate.js:88`) | |
| `message.timestamp`, `message.attachments` (array), `attachment.filename` | `message.createdTimestamp`, `message.attachments` (Collection), `attachment.name` | `slashcommands/archive.js:28` |
| `role.permissions.json`, `overwrite.json` (camelCase keys shown in embeds) | `permissions.toArray()` (PascalCase). Map the names so the role and channel diff embeds stay readable (`guildRoleUpdate.js:38-49`, `channelUpdate.js:142-186`); include eris aliases such as `viewAuditLogs` (`setup.js`) | |

`formatUser` accepts a user or a member, so a nickname still shows when there is one.

## 7. Sending messages

- `channel.createMessage(content | { content, embeds }, file?)` (eris takes the file as a second argument) → `channel.send({ content, embeds, files: [{ attachment: buffer, name }] })`.
- Eris's `file: { name, file: Buffer }` argument (the archive's text-file fallback) → `files: [new AttachmentBuilder(buffer, { name })]`.
- Embeds stay raw objects; `timestamp` must be an ISO string or Date (both accepted).

## 8. Things that don't change

- Postgres schema, the AES message storage, Redis locks and the webhook cache format (`id|token`).
- Event names stored in `event_logs` / `disabled_events`. Today the file's event name is at the same
  time the gateway event name and the settings key (`listenerIndexer.js`, `eventmiddleware.js`), and
  `getGuildIdByEvent` reads arguments by position. Each event file will declare the stored name, the
  discord.js event, and a guild-ID getter separately.

## 9. Proposed order

1. Client, `ready`, shards, logging, health and shutdown (bot logs in and stays up).
2. Webhook sender and caches (nothing can log without them), plus `formatUser`.
3. Message events (create, delete, update, bulk). These are the most-used logs.
4. Member, ban, role, channel, guild and invite events, with audit logs.
5. Voice dispatcher and emoji dispatcher.
6. Slash commands and `setup.js`, the new `/reset` and owner `/status`; `setslashcmds.js` on REST.
7. Remove eris; a test fails if `require('eris')` appears anywhere.

Each step gets unit tests with fixture objects shaped like discord.js structures (no Discord,
database or network), and the end-to-end checklist in the plan's Phase 1b is checked in a test server.

## Decided

- discord.js 14.28.1 (latest stable on 2026-12-04; v15 only has dev builds).
- Text commands are dropped (PLAN decision 10); `/reset` and owner `/status` are added.
- Users are shown through one `formatUser(user)` helper based on `user.tag` (PLAN decision 11).
