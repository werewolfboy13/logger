const listenerIndexer = require('../../miscellaneous/listenerIndexer')
const { createEventRegistrar } = require('../modules/eventmiddleware')
const cacheGuild = require('./cacheGuild')

module.exports = (client = global.bot, logger = global.logger) => {
  const { ported, skipped } = listenerIndexer()
  const register = createEventRegistrar({ client, cacheGuild, logger })
  ported.forEach(register)
  logger.info(`Registered ${ported.length} events.${skipped.length ? ` Not yet ported to discord.js: ${skipped.length}.` : ''}`)
}
