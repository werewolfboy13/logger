const { Events } = require('discord.js')
const { presenceFor } = require('./ready')

module.exports = {
  on: Events.ShardReady,
  handle: async shardId => {
    global.logger.info(`Shard ${shardId} is fully ready`)
    global.webhook.warn(`Shard ${shardId} is fully ready`)
    // After a fresh login (IDENTIFY), Discord shows the presence from the client options, the
    // "Bot is booting" one, so set the real one again.
    const client = global.bot
    if (client?.user) client.user.setPresence(presenceFor(client.guilds.cache.size))
  }
}
