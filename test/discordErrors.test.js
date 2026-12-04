const test = require('node:test')
const assert = require('node:assert/strict')
const { loginGuidance, FATAL_CLOSE_CODES } = require('../src/bot/discordErrors')

test('a bad token says to check BOT_TOKEN', () => {
  assert.match(loginGuidance({ code: 'TokenInvalid', message: 'An invalid token was provided.' }), /BOT_TOKEN/)
})

// discord.js rejects login with these messages (from @discordjs/ws), without a code.
test('missing privileged intents say which switches to turn on', () => {
  assert.match(loginGuidance(new Error('Used disallowed intents')), /Message Content Intent/)
  assert.match(loginGuidance(new Error('Used disallowed intents')), /Server Members Intent/)
  assert.match(loginGuidance({ code: 4014 }), /Message Content Intent/)
})

test('each message discord.js rejects login with gets its own advice', () => {
  const advice = message => loginGuidance(new Error(message))
  assert.equal(advice('Authentication failed'), loginGuidance({ code: 'TokenInvalid' }))
  assert.equal(advice('Invalid shard'), FATAL_CLOSE_CODES[4010])
  assert.equal(advice('Sharding is required'), FATAL_CLOSE_CODES[4011])
  assert.equal(advice('Used an invalid API version'), FATAL_CLOSE_CODES[4012])
  assert.equal(advice('Used invalid intents'), FATAL_CLOSE_CODES[4013])
  assert.equal(advice('Used disallowed intents'), FATAL_CLOSE_CODES[4014])
})

test('a used-up daily login limit says so, not to check the network', () => {
  const advice = loginGuidance(new Error('Not enough sessions remaining to spawn 1 shards; only 0 remaining; resets at 2026-12-05T10:00:00.000Z'))
  assert.match(advice, /daily login limit/)
  assert.doesNotMatch(advice, /network/)
})

test('anything else gets general advice', () => {
  assert.match(loginGuidance(new Error('getaddrinfo EAI_AGAIN discord.com')), /network/)
  assert.match(loginGuidance(undefined), /network/)
})

test('failures on Discord\'s side or on the way count as transient, refusals do not', () => {
  const { isTransient } = require('../src/bot/discordErrors')
  assert.equal(isTransient({ status: 503 }), true)
  assert.equal(isTransient({ name: 'AbortError' }), true)
  assert.equal(isTransient({ code: 'UND_ERR_SOCKET' }), true)
  assert.equal(isTransient({ cause: { code: 'ECONNREFUSED' } }), true)
  assert.equal(isTransient({ cause: { code: 'ENETUNREACH' } }), true)
  assert.equal(isTransient({ code: 50035, status: 400 }), false)
  assert.equal(isTransient(undefined), false)
})
