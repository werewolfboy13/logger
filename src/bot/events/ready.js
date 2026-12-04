const { ActivityType, Events } = require('discord.js')
const checkForMissingSettings = require('../utils/recoverSettings')
const statAggregator = require('../modules/statAggregator')

function presenceFor (guildCount) {
  return {
    status: 'online',
    activities: [{ name: `Use /help | In ${guildCount} servers`, type: ActivityType.Playing }]
  }
}

module.exports = {
  on: Events.ClientReady,
  once: true,
  presenceFor,
  handle: async client => {
    statAggregator.incrementMisc('ready')
    const guilds = client.guilds.cache.size
    const users = client.users.cache.size
    global.logger.info(`Logger is now ready to serve requests. ${guilds} guilds and ${users} users cached.`)
    global.webhook.generic(`Logger is now ready to serve requests. ${guilds} guilds and ${users} users cached.`)
    client.user.setPresence(presenceFor(guilds))
    // discord.js reconnects shards by itself, so the eris-era shard health loop is gone. A connection
    // that stays down ends the process (src/bot/heartbeat.js).
    await checkForMissingSettings(client)
  }
}
