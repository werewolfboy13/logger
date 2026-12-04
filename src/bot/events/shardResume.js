const { Events } = require('discord.js')

module.exports = {
  on: Events.ShardResume,
  handle: async (shardId, replayedEvents) => {
    global.logger.info(`Shard ${shardId} has resumed, replaying ${replayedEvents} events`)
  }
}
