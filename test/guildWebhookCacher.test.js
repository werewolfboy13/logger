const test = require('node:test')
const assert = require('node:assert/strict')
const util = require('node:util')
const { DiscordAPIError } = require('discord.js')
const { Collection, PermissionFlagsBits, PermissionsBitField } = require('discord.js')
const { createWebhookCacher } = require('../src/bot/modules/guildWebhookCacher')
const { fakeLogger } = require('./helpers')

const apiError = code => Object.assign(new Error('api'), { code })

function setup ({ hooks = [], perms = [PermissionFlagsBits.ManageWebhooks], fetchError, createError, logger = fakeLogger() } = {}) {
  let t = 0
  const calls = { fetch: 0, create: [], cached: [], cleared: [] }
  const channel = {
    id: 'c1',
    permissionsFor: () => new PermissionsBitField(perms),
    fetchWebhooks: async () => {
      calls.fetch++
      await new Promise(resolve => setImmediate(resolve))
      if (fetchError) throw fetchError
      return new Collection(hooks.map(h => [h.id, h]))
    },
    createWebhook: async options => {
      calls.create.push(options)
      if (createError) throw createError
      return { id: 'new', token: 'newtoken' }
    }
  }
  const ensure = createWebhookCacher({
    client: { user: { id: 'bot' }, application: { id: 'app' } },
    webhookCache: { setWebhook: async (...args) => calls.cached.push(args) },
    clearLogChannel: async (...args) => calls.cleared.push(args),
    logger,
    avatar: 'data:image/png;base64,AAAA',
    retryDelayMs: 1000,
    now: () => t
  })
  return { ensure, channel, calls, guild: { id: 'g1' }, advance: ms => { t += ms } }
}

test('the bot\'s own webhook in the channel is found and cached', async () => {
  const { ensure, channel, guild, calls } = setup({
    hooks: [
      { id: 'follow', token: null, channelId: 'c1', applicationId: null }, // a channel follow
      { id: 'other', token: 'x', channelId: 'c1', applicationId: 'someone-else' },
      { id: 'mine', token: 'tok', channelId: 'c1', applicationId: 'app' }
    ]
  })
  assert.deepEqual(await ensure(guild, channel), { id: 'mine', token: 'tok' })
  assert.deepEqual(calls.cached, [['c1', 'mine', 'tok']])
  assert.equal(calls.create.length, 0)
})

test('without one, a webhook is created with a data-URI avatar', async () => {
  const { ensure, channel, guild, calls } = setup()
  assert.deepEqual(await ensure(guild, channel), { id: 'new', token: 'newtoken' })
  assert.equal(calls.create.length, 1)
  assert.match(calls.create[0].avatar, /^data:image\/png;base64,/)
  assert.deepEqual(calls.cached, [['c1', 'new', 'newtoken']])
})

test('the real avatar is a data URI, which discord.js does not read as a file path', () => {
  assert.match(require('../src/bot/utils/webhookAvatar'), /^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
})

test('events arriving together share one lookup', async () => {
  const { ensure, channel, guild, calls } = setup()
  const results = await Promise.all([ensure(guild, channel), ensure(guild, channel), ensure(guild, channel)])
  assert.equal(calls.fetch, 1)
  assert.equal(calls.create.length, 1)
  assert.deepEqual(results[2], { id: 'new', token: 'newtoken' })
})

test('after a failure the channel is left alone for a while, and its settings stay', async () => {
  const { ensure, channel, guild, calls, advance } = setup({ fetchError: Object.assign(new Error('Service Unavailable'), { status: 503 }) })
  assert.equal(await ensure(guild, channel), null)
  assert.equal(await ensure(guild, channel), null)
  assert.equal(calls.fetch, 1)
  advance(1001)
  await ensure(guild, channel)
  assert.equal(calls.fetch, 2)
  assert.deepEqual(calls.cleared, [])
})

test('a full webhook list (create fails) does not clear the settings', async () => {
  const { ensure, channel, guild, calls } = setup({ createError: apiError(30007) })
  assert.equal(await ensure(guild, channel), null)
  assert.deepEqual(calls.cleared, [])
})

test('the log channel is cleared only when Discord says it does not exist', async () => {
  const { ensure, channel, guild, calls } = setup({ fetchError: apiError(10003) })
  assert.equal(await ensure(guild, channel), null)
  assert.deepEqual(calls.cleared, [['g1', 'c1']])
})

test('nothing is fetched without Manage Webhooks', async () => {
  const { ensure, channel, guild, calls } = setup({ perms: [] })
  assert.equal(await ensure(guild, channel), null)
  assert.equal(calls.fetch, 0)
})

test('a failed lookup is logged without any webhook token', async () => {
  const logger = fakeLogger()
  const error = new DiscordAPIError({ code: 30007, message: 'Maximum number of webhooks reached (15)' }, 30007, 400, 'POST', 'https://discord.com/api/v10/webhooks/h1/SECRET-TOKEN', { body: {} })
  const { ensure, channel, guild } = setup({ createError: error, logger })
  await ensure(guild, channel)
  assert.equal(logger.calls.warn.length, 1)
  assert.doesNotMatch(util.format(...logger.calls.warn[0]), /SECRET-TOKEN/)
})
