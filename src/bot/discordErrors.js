// Gateway close codes after which discord.js does not reconnect. Most are setup mistakes, so the
// text says what to fix.
const FATAL_CLOSE_CODES = {
  4004: 'The bot token is invalid. Check BOT_TOKEN (Discord may have reset it).',
  4010: 'Discord rejected the shard settings.',
  4011: 'Discord requires more shards for this bot.',
  4012: 'Discord rejected the gateway version.',
  4013: 'The client asked for invalid intents.',
  4014: 'The bot asked for privileged intents it is not allowed. In the Discord developer portal, under Bot, turn on Server Members Intent and Message Content Intent.'
}

// The messages discord.js rejects login with when Discord closes the gateway during login. They carry
// no code, so they are matched by text.
const LOGIN_MESSAGES = [
  [/authentication failed/i, 4004],
  [/invalid shard/i, 4010],
  [/sharding is required/i, 4011],
  [/invalid api version/i, 4012],
  [/disallowed intents/i, 4014],
  [/invalid intents/i, 4013]
]

// What to tell the owner when login fails. discord.js rejects with code TokenInvalid for a bad token.
function loginGuidance (error) {
  if (error?.code === 'TokenInvalid') return FATAL_CLOSE_CODES[4004]
  const message = String(error?.message ?? '')
  const match = LOGIN_MESSAGES.find(([pattern]) => pattern.test(message))
  const code = match?.[1] ?? Number(error?.code)
  return FATAL_CLOSE_CODES[code] ?? 'Check the network connection to Discord and the settings above.'
}

module.exports = { FATAL_CLOSE_CODES, loginGuidance }
