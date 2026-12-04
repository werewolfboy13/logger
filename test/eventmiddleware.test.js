const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PermissionFlagsBits, PermissionsBitField } = require('discord.js')
const { createEventRegistrar } = require('../src/bot/modules/eventmiddleware')
const { fakeLogger } = require('./helpers')

const ALL = [PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ViewAuditLog, PermissionFlagsBits.ManageGuild]

function setup ({ settings, channelPerms = ALL, channelExists = true, confirmLogChannel } = {}) {
  const client = new EventEmitter()
  client.user = { id: 'bot' }
  client.guildSettingsCache = {}
  const permChecks = []
  const logChannel = { permissionsFor: id => { permChecks.push(id); return new PermissionsBitField(channelPerms) } }
  client.channels = { cache: new Map(channelExists ? [['log1', logChannel]] : []) }
  const cached = []
  const cacheGuild = async id => {
    cached.push(id)
    if (settings) client.guildSettingsCache[id] = settings
  }
  const logger = fakeLogger()
  client.guilds = { cache: new Map([['g1', { id: 'g1', available: true }]]) }
  const register = createEventRegistrar({ client, cacheGuild, logger, confirmLogChannel })
  return { client, register, cached, logger, permChecks, logChannel }
}

const settingsWith = (eventLogs, disabled = []) => ({
  event_logs: eventLogs,
  eventIsDisabled: name => disabled.includes(name)
})

// Emits and waits for the async dispatch to finish.
const emit = async (client, name, ...args) => {
  client.emit(name, ...args)
  await new Promise(resolve => setImmediate(resolve))
}

function guildEvent (calls, extra = {}) {
  return {
    on: 'guildBanAdd',
    settingsName: 'guildBanAdd',
    guildId: ban => ban.guild.id,
    handle: async (...args) => { calls.push(args) },
    ...extra
  }
}

test('an event without guildId runs directly with discord.js arguments', async () => {
  const { client, register } = setup()
  const calls = []
  register({ on: 'shardReady', handle: async (...args) => { calls.push(args) } })
  await emit(client, 'shardReady', 3, null)
  assert.deepEqual(calls, [[3, null]])
})

test('a once event runs only once', async () => {
  const { client, register } = setup()
  let runs = 0
  register({ on: 'clientReady', once: true, handle: async () => { runs++ } })
  await emit(client, 'clientReady')
  await emit(client, 'clientReady')
  assert.equal(runs, 1)
})

test('a server log runs when a log channel is set and the bot has the permissions', async () => {
  const { client, register, cached } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }) })
  const calls = []
  register(guildEvent(calls))
  const ban = { guild: { id: 'g1' } }
  await emit(client, 'guildBanAdd', ban)
  assert.deepEqual(cached, ['g1'])
  assert.deepEqual(calls, [[ban]])
})

test('a server log is skipped, without looking up permissions, when no log channel is set', async () => {
  // Even a channel that exists and allows everything must not be used when the setting is empty.
  const { client, register, permChecks } = setup({ settings: settingsWith({ guildBanAdd: '' }) })
  client.channels.cache.set('', client.channels.cache.get('log1'))
  const calls = []
  register(guildEvent(calls))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.deepEqual(calls, [])
  assert.deepEqual(permChecks, [])
})

test('a server log is skipped when the log channel no longer exists', async () => {
  const { client, register, logger } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }), channelExists: false })
  const calls = []
  register(guildEvent(calls))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.deepEqual(calls, [])
  assert.equal(logger.calls.error.length, 0)
})

test('a log channel missing from the cache is checked with Discord before the log is skipped', async () => {
  const confirms = []
  const { client, register } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }), channelExists: false, confirmLogChannel: async (guild, id) => { confirms.push([guild.id, id]); return null } })
  const calls = []
  register(guildEvent(calls))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.deepEqual(confirms, [['g1', 'log1']])
  assert.deepEqual(calls, [])
})

test('a log channel that exists after all (a stale cache) still gets the log', async () => {
  const calls = []
  const existing = { permissionsFor: () => new PermissionsBitField(ALL) }
  const { client, register } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }), channelExists: false, confirmLogChannel: async () => existing })
  register(guildEvent(calls))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.equal(calls.length, 1)
})

test('a server log is skipped, without errors, when the server has no settings', async () => {
  const { client, register, cached, logger } = setup({ settings: undefined })
  const calls = []
  register(guildEvent(calls))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.deepEqual(cached, ['g1'])
  assert.deepEqual(calls, [])
  assert.equal(logger.calls.error.length, 0)
})

test('the bot\'s own permissions are checked, in the log channel', async () => {
  const { client, register, permChecks } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }) })
  register(guildEvent([]))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.deepEqual(permChecks, ['bot'])
})

test('a server log is skipped without Manage Webhooks or View Audit Log', async () => {
  const { client, register } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }), channelPerms: [PermissionFlagsBits.ManageWebhooks] })
  const calls = []
  register(guildEvent(calls))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.deepEqual(calls, [])
})

test('a server log is skipped when an extra required permission is missing', async () => {
  const { client, register } = setup({
    settings: settingsWith({ guildBanAdd: 'log1' }),
    channelPerms: [PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ViewAuditLog]
  })
  const calls = []
  register(guildEvent(calls, { requiredPerms: ['manageGuild'] }))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.deepEqual(calls, [])
})

test('a server log is skipped when the server disabled the event', async () => {
  const { client, register } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }, ['guildBanAdd']) })
  const calls = []
  register(guildEvent(calls))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.deepEqual(calls, [])
})

test('a server log is skipped, with a warning, when no guild id comes back', async () => {
  const { client, register, logger } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }) })
  const calls = []
  register(guildEvent(calls, { guildId: () => null }))
  await emit(client, 'guildBanAdd', {})
  assert.deepEqual(calls, [])
  assert.equal(logger.calls.warn.length, 1)
})

test('events are ignored once the client is destroyed', async () => {
  const { client, register } = setup()
  const calls = []
  register({ on: 'shardReady', handle: async (...args) => { calls.push(args) } })
  client.ws = { destroyed: true }
  await emit(client, 'shardReady', 0)
  assert.deepEqual(calls, [])
})

test('a handler that throws is logged and does not crash the listener', async () => {
  const { client, register, logger } = setup()
  register({ on: 'shardReady', handle: async () => { throw new Error('boom') } })
  await emit(client, 'shardReady', 0)
  assert.equal(logger.calls.error.length, 1)
})
