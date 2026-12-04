const { Events } = require('discord.js')
const statAggregator = require('../modules/statAggregator')

// Close codes after which discord.js does not reconnect. Most are setup mistakes, so the log says
// what to fix. The bot then stays down until the heartbeat (src/bot/heartbeat.js) shuts it down after
// 5 minutes; waiting that long keeps a restart loop from sending Discord an IDENTIFY every few
// seconds.
const FATAL_CLOSE_CODES = {
  4004: 'The bot token is invalid. Check BOT_TOKEN (Discord may have reset it).',
  4010: 'Discord rejected the shard settings.',
  4011: 'Discord requires more shards for this bot.',
  4012: 'Discord rejected the gateway version.',
  4013: 'The client asked for invalid intents.',
  4014: 'The bot asked for privileged intents it is not allowed. In the Discord developer portal, under Bot, turn on Server Members Intent and Message Content Intent.'
}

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
