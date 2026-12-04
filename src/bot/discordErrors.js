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

// What to tell the owner when login fails. discord.js rejects with code TokenInvalid for a bad token,
// and with the gateway close code (in the code or the message) when Discord closes during login.
function loginGuidance (error) {
  if (error?.code === 'TokenInvalid') return FATAL_CLOSE_CODES[4004]
  const code = Number(error?.code) || Number(String(error?.message ?? '').match(/\b(40\d\d)\b/)?.[1])
  return FATAL_CLOSE_CODES[code] ?? 'Check the network connection to Discord and the settings above.'
}

module.exports = { FATAL_CLOSE_CODES, loginGuidance }
