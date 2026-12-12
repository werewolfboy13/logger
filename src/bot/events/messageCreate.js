const { Events, MessageType } = require('discord.js')
const { imageLogMaxBytes } = require('../config')
const { isIgnoredChannel } = require('../utils/logSettings')
const { downloadImageAttachments } = require('../utils/imageAttachments')

// Stores every message in servers (encrypted, in Postgres), so a later delete or edit can show what it
// said. Not a log by itself, so it runs for every server.
//
// Skipped: the bot's own messages, automod notices and context-menu command replies, messages without
// a member (webhooks), ignored channels and their threads, ignored users, and bots unless the server
// logs bots.
const SKIPPED_TYPES = [MessageType.ContextMenuCommand, MessageType.AutoModerationAction]

function createHandler ({
  client,
  cacheGuild,
  cacheMessage,
  attachImages = null,
  downloadImages = downloadImageAttachments,
  encrypt = null,
  env = process.env,
  logger = console
}) {
  return async message => {
    if (!message.inGuild() || SKIPPED_TYPES.includes(message.type) || !message.member) return
    if (message.author.id === client.user.id) return
    if (!client.guildSettingsCache[message.guildId]) await cacheGuild(message.guildId)
    const settings = client.guildSettingsCache[message.guildId]
    if (!settings) return
    if (isIgnoredChannel(settings, message.channelId, message.channel)) return
    if (settings.isUserIgnored?.(message.author.id, env)) return
    if (message.author.bot && !settings.isLogBots()) return

    // Buffer the message text BEFORE downloading images so a quick delete during CDN fetch
    // still logs the message text instead of losing the whole delete log.
    await cacheMessage(message)

    if (settings.isFeatureEnabled?.('imageLogging', env) && message.attachments?.size > 0) {
      const encryptBuf = encrypt ?? require('../../db/aes').encrypt
      const attachments = await downloadImages(message, {
        maxBytes: imageLogMaxBytes(env, logger),
        encrypt: encryptBuf,
        logger
      })
      if (attachments.length) {
        const attach = attachImages ?? require('../../db/interfaces/postgres/create').attachMessageImages
        await attach(message.id, attachments)
      }
    }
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
      cacheMessage: require('../../db/interfaces/postgres/create').cacheMessage,
      attachImages: require('../../db/interfaces/postgres/create').attachMessageImages,
      logger: global.logger
    })
    return handler(...args)
  }
}
