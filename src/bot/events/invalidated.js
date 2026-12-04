const { Events } = require('discord.js')

// Discord invalidated the session and discord.js will not reconnect by itself. Exit so the container
// restart policy starts a fresh process.
module.exports = {
  on: Events.Invalidated,
  exit: code => process.exit(code),
  handle: async function () {
    global.logger.error('The Discord session was invalidated, exiting so the bot restarts.')
    global.webhook.error('The Discord session was invalidated, exiting so the bot restarts.')
    module.exports.exit(1)
  }
}
