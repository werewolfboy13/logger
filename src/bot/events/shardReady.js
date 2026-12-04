const { Events } = require('discord.js')

module.exports = {
  on: Events.ShardReady,
  handle: async shardId => {
    global.logger.info(`Shard ${shardId} is fully ready`)
    global.webhook.warn(`Shard ${shardId} is fully ready`)
  }
}
