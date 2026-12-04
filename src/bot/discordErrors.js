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

// The messages discord.js rejects login with when Discord refuses it. They carry no code, so they are
// matched by text (from @discordjs/ws).
const LOGIN_MESSAGES = [
  [/authentication failed/i, FATAL_CLOSE_CODES[4004]],
  [/invalid shard/i, FATAL_CLOSE_CODES[4010]],
  [/sharding is required/i, FATAL_CLOSE_CODES[4011]],
  [/invalid api version/i, FATAL_CLOSE_CODES[4012]],
  [/disallowed intents/i, FATAL_CLOSE_CODES[4014]],
  [/invalid intents/i, FATAL_CLOSE_CODES[4013]],
  [/not enough sessions remaining/i, "Discord's daily login limit for this bot is used up; it resets at the time shown. Look for something restarting the bot over and over."]
]

// What to tell the owner when login fails. discord.js rejects with code TokenInvalid for a bad token.
function loginGuidance (error) {
  if (error?.code === 'TokenInvalid') return FATAL_CLOSE_CODES[4004]
  const message = String(error?.message ?? '')
  const match = LOGIN_MESSAGES.find(([pattern]) => pattern.test(message))
  return match?.[1] ?? FATAL_CLOSE_CODES[Number(error?.code)] ?? 'Check the network connection to Discord and the settings above.'
}

// Network codes of a request that failed on the way (undici, which discord.js uses, and Node).
const CONNECTION_CODES = ['UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN']

// True when Discord failed (5xx), the request timed out (AbortError) or the connection dropped, as
// opposed to Discord refusing the request.
function isTransient (e) {
  if (!e) return false
  return e.status >= 500 || e.name === 'AbortError' || CONNECTION_CODES.includes(e.code) || CONNECTION_CODES.includes(e.cause?.code)
}

module.exports = { FATAL_CLOSE_CODES, loginGuidance, isTransient }
