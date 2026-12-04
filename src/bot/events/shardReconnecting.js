const { Events } = require('discord.js')

module.exports = {
  on: Events.ShardReconnecting,
  handle: async shardId => {
    global.logger.info(`Shard ${shardId} is reconnecting`)
  }
}
