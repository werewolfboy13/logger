const { Events, AuditLogEvent, ChannelType } = require('discord.js')
const { findAuditEntry } = require('../utils/auditLog')
const { getAuthorField, idField, fitFields, embedSize } = require('../utils/embeds')
const { roleOverwriteFields } = require('../utils/changeLogs')
const { truncate } = require('../utils/messageText')

const CHANNEL_TYPE_MAP = {
  [ChannelType.GuildText]: 'Text channel',
  [ChannelType.GuildVoice]: 'Voice channel',
  [ChannelType.GuildCategory]: 'Category channel',
  [ChannelType.GuildAnnouncement]: 'Announcement channel',
  [ChannelType.GuildStageVoice]: 'Stage channel',
  [ChannelType.GuildForum]: 'Forum channel',
  [ChannelType.GuildMedia]: 'Media channel'
}
const UNKNOWN_AUTHOR = { name: 'Unknown User', icon_url: 'https://logger.bot/staticfiles/red-x.png' }

// How old (from the event) a channel-create entry may be to count as this one, as upstream (3 s).
const MAX_AGE_MS = 3000
// When the first look finds no entry, the bot looks once more after this long. Shutdown cuts the
// wait short (see modules/delayedWork) and waits for the handler to finish
// (with no entry by then, nothing is logged).
const RETRY_MS = 3000

// A server channel was created, with who created it and its role overwrites. discord.js emits this only
// for server channels (threads are threadCreate, which upstream did not log either).
//
// Like upstream, nothing is logged without the audit-log entry (upstream: "if (!log) return"), nor
// when a bot created the channel and the server does not log bots.
function createHandler ({ client, send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async (channel, snapshot) => {
    const { guild } = channel
    if (!guild) return
    const since = snapshot?.since ?? now()
    // discord.js changes the cached channel in place on a later update (a rename during the lookup),
    // so what is shown is read now, before any wait.
    const name = snapshot ? snapshot.name : channel.name
    const type = snapshot ? snapshot.type : channel.type
    const overwriteFields = snapshot ? snapshot.overwriteFields : roleOverwriteFields(channel)
    const look = () => findEntry(guild, { type: AuditLogEvent.ChannelCreate, targetId: channel.id, maxAgeMs: MAX_AGE_MS, since }, logger)
    let entry = await look()
    if (!entry) {
      await wait(RETRY_MS)
      entry = await look()
    }
    if (!entry) return
    const user = entry.executor ?? null
    if (user?.bot && !client.guildSettingsCache[guild.id]?.isLogBots()) return

    const embed = {
      author: user ? getAuthorField(guild.members.cache.get(user.id) ?? user) : UNKNOWN_AUTHOR,
      description: `${CHANNEL_TYPE_MAP[type] ?? 'Unsupported channel type'} created <#${channel.id}>`,
      fields: [
        { name: 'Name', value: truncate(name, 1000) },
        idField({ User: user?.id ?? entry.executorId ?? 'Unknown', Channel: channel.id })
      ],
      color: 3553599
    }
    embed.fields.push(...fitFields(overwriteFields, { used: embedSize(embed) + 100, slots: 23 }))
    await send({ guildID: guild.id, eventName: 'channelCreate', embeds: [embed] })
  }
}

let handler = null
module.exports = {
  on: Events.ChannelCreate,
  guildId: channel => channel.guild?.id,
  settingsName: 'channelCreate',
  capture: channel => ({ name: channel.name, type: channel.type, overwriteFields: channel.guild ? roleOverwriteFields(channel) : [], since: Date.now() }),
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ client: global.bot, send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
