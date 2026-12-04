const { Events } = require('discord.js')

module.exports = {
  on: Events.Warn,
  handle: async warning => {
    global.logger.warn(`[discord.js] ${warning}`)
  }
}
