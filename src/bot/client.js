const { ActivityType, Client, GatewayIntentBits, Options, Partials } = require('discord.js')

// The options of the Discord client. Kept apart from the client itself so a test can check them
// without connecting.
function clientOptions () {
  return {
    // As many shards as Discord recommends; one process runs them all.
    shards: 'auto',
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildExpressions,
      GatewayIntentBits.GuildInvites,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildModeration
    ],
    // Logging must see deletes and updates of things that are not cached. Message content comes from
    // Postgres, so the partial message only needs its id and channel.
    partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.User],
    // The bot never pings anyone: no @everyone, roles or users.
    allowedMentions: { parse: [] },
    // Messages are stored in Postgres, not in memory (eris ran with messageLimit: 0).
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      MessageManager: 0
    }),
    // client.user does not exist before login, so the booting status is set here.
    presence: {
      status: 'dnd',
      activities: [{ name: 'Bot is booting', type: ActivityType.Playing }]
    }
  }
}

function createClient () {
  return new Client(clientOptions())
}

module.exports = { clientOptions, createClient }
