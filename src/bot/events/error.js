const { Events } = require('discord.js')

module.exports = {
  on: Events.Error,
  handle: async e => {
    global.logger.error_nosentry('[discord.js] ERROR:', e)
  }
}
