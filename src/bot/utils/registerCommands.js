const { REST, Routes } = require('discord.js')
const { buildCommands } = require('./slashcommandconstants')

// Registers slash commands via Discord REST (used by both /setcmds and src/miscellaneous/setslashcmds.js).
//   scope: 'global' (public commands only) or 'guild' (public + owner-only developer commands)
async function registerSlashCommands ({
  rest,
  applicationId,
  scope,
  guildId,
  disableInviteCommands = false,
  env = process.env
}) {
  if (scope !== 'global' && scope !== 'guild') {
    throw new Error(`Invalid scope "${scope}"; expected "global" or "guild".`)
  }
  if (scope === 'guild' && !guildId) {
    throw new Error('Cannot register guild commands without a guild ID (set INIT_COMMANDS_GUILD_ID or pass --guild-id).')
  }
  const body = buildCommands({
    disableInviteCommands,
    includeDeveloper: scope === 'guild',
    env
  })
  const route = scope === 'guild'
    ? Routes.applicationGuildCommands(applicationId, guildId)
    : Routes.applicationCommands(applicationId)
  await rest.put(route, { body })
  return body.length
}

// Fetches the bot's own application ID using only the bot token (no gateway connection).
async function fetchApplicationId (rest) {
  const app = await rest.get(Routes.oauth2CurrentApplication())
  if (!app?.id) throw new Error('Discord returned no application ID for the provided BOT_TOKEN.')
  return app.id
}

function createRest (token) {
  return new REST({ version: '10' }).setToken(token)
}

module.exports = { registerSlashCommands, fetchApplicationId, createRest }
