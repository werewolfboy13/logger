const { Events } = require('discord.js')
const statAggregator = require('../modules/statAggregator')

module.exports = {
  on: Events.ShardDisconnect,
  handle: async (closeEvent, shardId) => {
    statAggregator.incrementMisc('disconnect')
    global.logger.warn(`Shard ${shardId} disconnected (code ${closeEvent?.code})`)
  }
}
