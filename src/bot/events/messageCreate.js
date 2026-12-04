const { Events, MessageType } = require('discord.js')

// Stores every message in servers (encrypted, in Postgres), so a later delete or edit can show what it
// said. Not a log by itself, so it runs for every server.
//
// Skipped: the bot's own messages, automod notices and context-menu command replies, messages without
// a member (webhooks), ignored channels and their threads, and bots unless the server logs bots.
const SKIPPED_TYPES = [MessageType.ContextMenuCommand, MessageType.AutoModerationAction]

function createHandler ({ client, cacheGuild, cacheMessage }) {
  return async message => {
    if (!message.inGuild() || SKIPPED_TYPES.includes(message.type) || !message.member) return
    if (message.author.id === client.user.id) return
    if (!client.guildSettingsCache[message.guildId]) await cacheGuild(message.guildId)
    const settings = client.guildSettingsCache[message.guildId]
    if (!settings) return
    if (settings.isChannelIgnored(message.channelId)) return
    if (message.channel.isThread?.() && settings.isChannelIgnored(message.channel.parentId)) return
    if (message.author.bot && !settings.isLogBots()) return
    await cacheMessage(message)
  }
}

let handler = null
module.exports = {
  on: Events.MessageCreate,
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({
      client: global.bot,
      cacheGuild: require('../utils/cacheGuild'),
      cacheMessage: require('../../db/interfaces/postgres/create').cacheMessage
    })
    return handler(...args)
  }
}
