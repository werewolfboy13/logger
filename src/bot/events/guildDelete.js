const { Events } = require('discord.js')

// The bot left the server, was removed, or the server was deleted: its settings and cached data are
// deleted. discord.js emits guildUnavailable instead during an outage, so an outage deletes nothing.
function createHandler ({ client, deleteGuild, inviteCache, stats }) {
  return async guild => {
    await deleteGuild(guild.id)
    delete client.guildSettingsCache[guild.id]
    await inviteCache.deleteInvites(guild.id)
    stats.incrementEvent('guildDelete')
  }
}

let handler = null
module.exports = {
  on: Events.GuildDelete,
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({
      client: global.bot,
      deleteGuild: require('../../db/interfaces/postgres/delete').deleteGuild,
      inviteCache: require('../modules/invitecache'),
      stats: require('../modules/statAggregator')
    })
    return handler(...args)
  }
}
