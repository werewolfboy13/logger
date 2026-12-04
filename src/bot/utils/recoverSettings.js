const getAllDBGuilds = require('../../db/interfaces/postgres/read').getAllGuilds
const createGuild = require('../../db/interfaces/postgres/create').createGuild

// If the bot is in a server the database does not know, create a settings record for it.
module.exports = async (client = global.bot) => {
  const known = new Set((await getAllDBGuilds()).map(g => g.id))
  let created = 0
  for (const guild of client.guilds.cache.values()) {
    if (!known.has(guild.id)) {
      await createGuild(guild)
      created++
    }
  }
  global.logger.info(created ? `Created settings for ${created} servers missing from the database.` : 'Found no missing guild documents.')
}
