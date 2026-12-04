const { Events } = require('discord.js')

// Connection errors of a shard. discord.js reconnects by itself; this only logs them.
module.exports = {
  on: Events.ShardError,
  handle: async (error, shardId) => {
    global.logger.warn(`Shard ${shardId} connection error: ${error?.message ?? error}`)
  }
}
