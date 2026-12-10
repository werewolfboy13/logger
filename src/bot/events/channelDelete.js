const { Events, AuditLogEvent, ChannelType } = require('discord.js')
const { findAuditEntry } = require('../utils/auditLog')
const { getAuthorField, idField, fitFields, embedSize } = require('../utils/embeds')
const { roleOverwriteFields } = require('../utils/changeLogs')
const { truncate } = require('../utils/messageText')

const CHANNEL_TYPE_MAP = {
  [ChannelType.GuildText]: 'Text channel',
  [ChannelType.GuildVoice]: 'Voice channel',
  [ChannelType.GuildCategory]: 'Category',
  [ChannelType.GuildAnnouncement]: 'Announcement',
  [ChannelType.GuildStageVoice]: 'Stage Channel',
  [ChannelType.GuildForum]: 'Forum channel',
  [ChannelType.GuildMedia]: 'Media channel'
}
const UNKNOWN_AUTHOR = { name: 'Unknown User', icon_url: 'https://logger.bot/staticfiles/red-x.png' }

// How old (from the event) a channel-delete entry may be to count as this one, as upstream (3 s).
const MAX_AGE_MS = 3000
// When the first look finds no entry, the bot looks once more after this long. Shutdown cuts the
// wait short (see modules/delayedWork) and waits for the handler to finish
// (with no entry by then, it is logged with an unknown user).
const RETRY_MS = 3000

// A server channel was deleted, with who deleted it from the audit log (or an unknown user), and its
// role overwrites. Like upstream, nothing is logged when a bot deleted it and the server does not log
// bots.
//
// Differences from upstream:
// - Upstream sent nothing when the audit-log fetch failed; here that is logged like a missing entry
//   (this handler does not tell them apart).
// - Upstream added a "Last message" field from a Redis key named after the channel's last message ID,
//   but nothing ever wrote such keys, so the field never showed. It is left out.
function createHandler ({ client, send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async channel => {
    const { guild } = channel
    if (!guild) return
    const since = now()
    const look = () => findEntry(guild, { type: AuditLogEvent.ChannelDelete, targetId: channel.id, maxAgeMs: MAX_AGE_MS, since }, logger)
    let entry = await look()
    if (!entry) {
      await wait(RETRY_MS)
      entry = await look()
    }
    const user = entry?.executor ?? null
    if (user?.bot && !client.guildSettingsCache[guild.id]?.isLogBots()) return

    const embed = {
      author: user ? getAuthorField(guild.members.cache.get(user.id) ?? user) : UNKNOWN_AUTHOR,
      description: `${CHANNEL_TYPE_MAP[channel.type] ?? 'Unsupported channel type'} deleted (${truncate(channel.name, 200)})`,
      fields: [
        { name: 'Name', value: truncate(channel.name, 1000) },
        { name: 'Creation date', value: `<t:${Math.round(channel.createdTimestamp / 1000)}:F>` },
        // rawPosition: discord.js's position getter counts the channels still cached
        { name: 'Position', value: String(channel.rawPosition ?? 'Unknown') },
        idField({ User: user?.id ?? entry?.executorId ?? 'Unknown', Channel: channel.id })
      ],
      color: 3553599
    }
    embed.fields.push(...fitFields(roleOverwriteFields(channel), { used: embedSize(embed) + 100, slots: 21 }))
    await send({ guildID: guild.id, eventName: 'channelDelete', embeds: [embed] })
  }
}

let handler = null
module.exports = {
  on: Events.ChannelDelete,
  guildId: channel => channel.guild?.id,
  settingsName: 'channelDelete',
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ client: global.bot, send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
