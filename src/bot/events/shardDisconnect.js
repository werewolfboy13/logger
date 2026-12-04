const { Events } = require('discord.js')
const statAggregator = require('../modules/statAggregator')
const { FATAL_CLOSE_CODES } = require('../discordErrors')

// A close code discord.js will not recover from is logged with what to fix. The bot then stays down
// until the heartbeat (src/bot/heartbeat.js) shuts it down after 5 minutes; waiting that long keeps a
// restart loop from spending Discord's daily login limit.
module.exports = {
  on: Events.ShardDisconnect,
  FATAL_CLOSE_CODES,
  handle: async (closeEvent, shardId) => {
    statAggregator.incrementMisc('disconnect')
    const code = closeEvent?.code
    const fatal = FATAL_CLOSE_CODES[code]
    if (fatal) {
      global.logger.error(`Shard ${shardId} disconnected for good (code ${code}): ${fatal}`)
      global.webhook.error(`Shard ${shardId} disconnected for good (code ${code}): ${fatal}`)
    } else {
      global.logger.warn(`Shard ${shardId} disconnected (code ${code})`)
    }
  }
}
