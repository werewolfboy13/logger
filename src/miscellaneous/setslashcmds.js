const { ArgumentParser } = require('argparse')
const { registerSlashCommands, fetchApplicationId, createRest } = require('../bot/utils/registerCommands')

function parseArgs (argv) {
  const argParser = new ArgumentParser({
    description: 'Utility to register Logger slash commands globally or in a specific guild'
  })
  argParser.add_argument('--scope', {
    help: 'The scope to set the commands, either global or guild',
    default: 'global'
  })
  argParser.add_argument('--guild-id', {
    help: 'The guild ID to set the commands in (required when --scope is guild; overrides INIT_COMMANDS_GUILD_ID)',
    required: false
  })
  argParser.add_argument('--bot-token', {
    help: 'The bot token to use to register commands (defaults to BOT_TOKEN)',
    required: false
  })
  return argParser.parse_args(argv)
}

async function run ({
  argv = process.argv.slice(2),
  env = process.env,
  makeRest = createRest,
  getAppId = fetchApplicationId,
  register = registerSlashCommands,
  log = console
} = {}) {
  const args = parseArgs(argv)
  const scope = args.scope || 'global'
  const guildId = args.guild_id || env.INIT_COMMANDS_GUILD_ID || ''
  const token = args.bot_token || env.BOT_TOKEN || ''

  if (!token) {
    throw new Error('Cannot create commands without BOT_TOKEN set or --bot-token passed.')
  }
  if (scope !== 'global' && scope !== 'guild') {
    throw new Error(`Invalid --scope "${scope}": expected "global" or "guild".`)
  }
  if (scope === 'guild' && !guildId) {
    throw new Error('Cannot create guild commands without INIT_COMMANDS_GUILD_ID set or --guild-id passed.')
  }

  log.log(`Setting commands using ${scope} scope${scope === 'guild' ? ` in guild ${guildId}` : ''}`)
  const rest = makeRest(token)
  const applicationId = await getAppId(rest)
  const count = await register({
    rest,
    applicationId,
    scope,
    guildId,
    disableInviteCommands: env.DISABLE_INVITE_COMMANDS === 'true',
    env
  })
  log.log(`Registered ${count} ${scope} slash command(s) successfully.`)
  return count
}

if (require.main === module) {
  require('dotenv').config()
  run()
    .then(() => process.exit(0))
    .catch(e => {
      console.error('Failed to register slash commands:', e?.message ?? e)
      process.exit(1)
    })
}

module.exports = { parseArgs, run }
