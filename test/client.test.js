const test = require('node:test')
const assert = require('node:assert/strict')
const { GatewayIntentBits, GuildMessageManager, IntentsBitField, LimitedCollection, Message, MessageManager, Partials } = require('discord.js')
const { clientOptions, createClient } = require('../src/bot/client')

test('intents cover what logging needs', () => {
  const intents = new IntentsBitField(clientOptions().intents)
  for (const name of ['Guilds', 'GuildMembers', 'GuildMessages', 'MessageContent', 'GuildModeration', 'GuildVoiceStates', 'GuildInvites', 'GuildExpressions']) {
    assert.ok(intents.has(GatewayIntentBits[name]), name)
  }
})

test('partials let deletes and updates of uncached things through', () => {
  const partials = clientOptions().partials
  for (const name of ['Message', 'Channel', 'GuildMember', 'User']) {
    assert.ok(partials.includes(Partials[name]), name)
  }
})

test('the bot mentions nobody', () => {
  assert.deepEqual(clientOptions().allowedMentions, { parse: [] })
})

test('messages are not cached in memory', () => {
  // discord.js calls makeCache(managerType, holds, manager); a server channel's messages use
  // GuildMessageManager, which falls back to the MessageManager setting.
  for (const manager of [MessageManager, GuildMessageManager]) {
    const cache = clientOptions().makeCache(MessageManager, Message, manager)
    assert.ok(cache instanceof LimitedCollection, manager.name)
    assert.equal(cache.maxSize, 0, manager.name)
  }
})

test('the booting presence is set through options, before login', () => {
  const { presence } = clientOptions()
  assert.equal(presence.status, 'dnd')
  assert.equal(presence.activities[0].name, 'Bot is booting')
})

test('the client can be built and destroyed without connecting', async () => {
  const client = createClient()
  assert.equal(client.user, null)
  await client.destroy()
})

test('Discord decides the shard count', () => {
  assert.equal(clientOptions().shards, 'auto')
})
