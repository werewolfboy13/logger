const { Events } = require('discord.js')

// The bot joined a server: its settings row is created (kept as it was if the bot was there before)
// and cached. discord.js emits this only for servers joined while running, not on startup.
function createHandler ({ createGuild, cacheGuild, stats }) {
  return async guild => {
    await createGuild(guild)
    await cacheGuild(guild.id)
    stats.incrementEvent('guildCreate')
  }
}

let handler = null
module.exports = {
  on: Events.GuildCreate,
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({
      createGuild: require('../../db/interfaces/postgres/create').createGuild,
      cacheGuild: require('../utils/cacheGuild'),
      stats: require('../modules/statAggregator')
    })
    return handler(...args)
  }
}
