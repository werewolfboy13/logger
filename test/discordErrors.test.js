const test = require('node:test')
const assert = require('node:assert/strict')
const { loginGuidance } = require('../src/bot/discordErrors')

test('a bad token says to check BOT_TOKEN', () => {
  assert.match(loginGuidance({ code: 'TokenInvalid', message: 'An invalid token was provided.' }), /BOT_TOKEN/)
})

test('missing privileged intents say which switches to turn on', () => {
  assert.match(loginGuidance({ code: 4014 }), /Message Content Intent/)
  assert.match(loginGuidance({ message: 'Used disallowed intents (4014)' }), /Server Members Intent/)
})

test('anything else gets general advice', () => {
  assert.match(loginGuidance(new Error('getaddrinfo EAI_AGAIN discord.com')), /network/)
  assert.match(loginGuidance(undefined), /network/)
})
