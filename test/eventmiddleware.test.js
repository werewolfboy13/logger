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

test('capture runs synchronously before cacheGuild awaits, freezing live mutable objects', async () => {
  let releaseCache
  const client = new EventEmitter()
  client.user = { id: 'bot' }
  client.guildSettingsCache = {}
  const logChannel = { permissionsFor: () => new PermissionsBitField(ALL) }
  client.channels = { cache: new Map([['log1', logChannel]]) }
  client.guilds = { cache: new Map([['g1', { id: 'g1', available: true }]]) }
  const cacheGuild = id => new Promise(resolve => {
    releaseCache = () => {
      client.guildSettingsCache[id] = settingsWith({ guildRoleUpdate: 'log1' })
      resolve()
    }
  })
  const register = createEventRegistrar({ client, cacheGuild, logger: fakeLogger() })
  const seen = []
  let captures = 0
  register({
    on: 'roleUpdate',
    settingsName: 'guildRoleUpdate',
    guildId: (o, n) => n.guild.id,
    capture: (o, n) => { captures++; return { oldName: o.name, newName: n.name } },
    handle: async (o, n, snap) => { seen.push({ live: n.name, snap }) }
  })

  const oldRole = { guild: { id: 'g1' }, name: 'Before' }
  const liveRole = { guild: { id: 'g1' }, name: 'First' }
  client.emit('roleUpdate', oldRole, liveRole)
  // Mutated in place by a subsequent gateway update before cacheGuild resolves.
  liveRole.name = 'Second'
  releaseCache()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(captures, 1)
  assert.deepEqual(seen, [{ live: 'Second', snap: { oldName: 'Before', newName: 'First' } }])
})

test('capture runs synchronously before confirmLogChannel awaits, and at most once when both await', async () => {
  let releaseCache
  let releaseConfirm
  const client = new EventEmitter()
  client.user = { id: 'bot' }
  client.guildSettingsCache = {}
  const logChannel = { permissionsFor: () => new PermissionsBitField(ALL) }
  client.channels = { cache: new Map() }
  client.guilds = { cache: new Map([['g1', { id: 'g1', available: true }]]) }
  const cacheGuild = id => new Promise(resolve => {
    releaseCache = () => {
      client.guildSettingsCache[id] = settingsWith({ channelUpdate: 'log1' })
      resolve()
    }
  })
  const confirmLogChannel = () => new Promise(resolve => {
    releaseConfirm = () => resolve(logChannel)
  })
  const register = createEventRegistrar({ client, cacheGuild, confirmLogChannel, logger: fakeLogger() })
  const seen = []
  let captures = 0
  register({
    on: 'channelUpdate',
    settingsName: 'channelUpdate',
    guildId: (o, n) => n.guild.id,
    capture: (o, n) => { captures++; return { name: n.name } },
    handle: async (o, n, snap) => { seen.push({ live: n.name, snap }) }
  })

  const live = { guild: { id: 'g1' }, name: 'Original' }
  client.emit('channelUpdate', { guild: { id: 'g1' }, name: 'Old' }, live)
  live.name = 'MutatedDuringCache'
  releaseCache()
  await new Promise(resolve => setImmediate(resolve))
  live.name = 'MutatedDuringConfirm'
  releaseConfirm()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(captures, 1)
  assert.deepEqual(seen, [{ live: 'MutatedDuringConfirm', snap: { name: 'Original' } }])
})

test('capture is skipped when cached settings show the event is disabled', async () => {
  const { client, register } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }, ['guildBanAdd']) })
  client.guildSettingsCache.g1 = settingsWith({ guildBanAdd: 'log1' }, ['guildBanAdd'])
  let captures = 0
  register(guildEvent([], { capture: () => { captures++; return {} } }))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.equal(captures, 0)
})

test('a throwing capture hook is logged and does not crash the listener', async () => {
  const { client, register, logger } = setup({ settings: settingsWith({ guildBanAdd: 'log1' }) })
  register(guildEvent([], { capture: () => { throw new Error('capture boom') } }))
  await emit(client, 'guildBanAdd', { guild: { id: 'g1' } })
  assert.equal(logger.calls.error.length, 1)
})

test('all 12 capture-declaring handlers preserve pre-mutation state across slow cacheGuild', async () => {
  const { ChannelType } = require('discord.js')
  const roleUpdate = require('../src/bot/events/guildRoleUpdate')
  const roleCreate = require('../src/bot/events/guildRoleCreate')
  const channelUpdate = require('../src/bot/events/channelUpdate')
  const channelCreate = require('../src/bot/events/channelCreate')
  const guildUpdate = require('../src/bot/events/guildUpdate')
  const voiceState = require('../src/bot/events/voiceStateUpdate')
  const voiceJoin = require('../src/bot/events/voiceChannelJoin')
  const voiceLeave = require('../src/bot/events/voiceChannelLeave')
  const voiceSwitch = require('../src/bot/events/voiceChannelSwitch')
  const emojiCreate = require('../src/bot/events/emojiCreate')
  const emojiDelete = require('../src/bot/events/emojiDelete')
  const emojiUpdate = require('../src/bot/events/emojiUpdate')

  const makeHarness = (mod, makeHandler) => {
    const client = new EventEmitter()
    client.user = { id: 'bot' }
    client.guildSettingsCache = {}
    const logChannel = { permissionsFor: () => new PermissionsBitField(ALL) }
    client.channels = { cache: new Map([['log1', logChannel]]) }
    client.guilds = { cache: new Map([['g1', { id: 'g1', available: true }]]) }
    const sent = []
    const send = async pkg => sent.push(pkg)
    let releaseCache
    const cacheGuild = id => new Promise(resolve => {
      releaseCache = () => {
        client.guildSettingsCache[id] = {
          event_logs: { [mod.settingsName]: 'log1' },
          eventIsDisabled: () => false,
          isChannelIgnored: () => false,
          isLogBots: () => true
        }
        resolve()
      }
    })
    const register = createEventRegistrar({ client, cacheGuild, logger: fakeLogger() })
    register({ ...mod, handle: makeHandler({ client, send }) })
    return { client, sent, flush: async () => { releaseCache(); await new Promise(resolve => setTimeout(resolve, 10)) } }
  }

  const modUser = { id: 'mod', username: 'mod', tag: 'mod', bot: false, displayAvatarURL: () => '' }
  const executorEntry = extra => ({ executor: modUser, executorId: 'mod', ...extra })
  const wait = async () => false

  // 1. guildRoleUpdate
  {
    const h = makeHarness(roleUpdate, ({ send }) => roleUpdate.createHandler({ send, findEntry: async () => null, wait, logger: fakeLogger() }))
    const oldR = { guild: { id: 'g1' }, id: 'r1', name: 'Old', color: 0, hoist: false, mentionable: false, managed: false, permissions: { bitfield: 0n } }
    const newR = { guild: { id: 'g1' }, id: 'r1', name: 'First', color: 0, hoist: false, mentionable: false, managed: false, permissions: { bitfield: 0n } }
    h.client.emit(roleUpdate.on, oldR, newR)
    newR.name = 'Mutated'
    await h.flush()
    assert.match(h.sent[0].embeds[0].fields[0].value, /Now: First/)
  }

  // 2. guildRoleCreate
  {
    const h = makeHarness(roleCreate, ({ send }) => roleCreate.createHandler({ send, findEntry: async () => executorEntry(), wait, logger: fakeLogger() }))
    const role = { guild: { id: 'g1' }, id: 'r1', name: 'CreatedName', managed: false }
    h.client.emit(roleCreate.on, role)
    role.name = 'Mutated'
    await h.flush()
    assert.equal(h.sent[0].embeds[0].fields[0].value, 'CreatedName')
  }

  // 3. channelUpdate
  {
    const h = makeHarness(channelUpdate, ({ client, send }) => channelUpdate.createHandler({ client, send, findEntry: async () => null, wait, logger: fakeLogger() }))
    const guild = { id: 'g1', roles: { cache: new Map() }, members: { cache: new Map() } }
    const oldC = { guild, id: 'c1', name: 'old', type: ChannelType.GuildText, createdTimestamp: 1000, permissionOverwrites: { cache: new Map() } }
    const newC = { guild, id: 'c1', name: 'first', type: ChannelType.GuildText, createdTimestamp: 1000, permissionOverwrites: { cache: new Map() } }
    h.client.emit(channelUpdate.on, oldC, newC)
    newC.name = 'mutated'
    await h.flush()
    assert.match(h.sent[0].embeds[0].fields[1].value, /Now: first/)
  }

  // 4. channelCreate
  {
    const h = makeHarness(channelCreate, ({ client, send }) => channelCreate.createHandler({ client, send, findEntry: async () => executorEntry(), wait, logger: fakeLogger() }))
    const guild = { id: 'g1', roles: { cache: new Map() }, members: { cache: new Map() } }
    const ch = { guild, id: 'c1', name: 'fresh', type: ChannelType.GuildText, permissionOverwrites: { cache: new Map() } }
    h.client.emit(channelCreate.on, ch)
    ch.name = 'mutated'
    await h.flush()
    assert.equal(h.sent[0].embeds[0].fields[0].value, 'fresh')
  }

  // 5. guildUpdate
  {
    const h = makeHarness(guildUpdate, ({ send }) => guildUpdate.createHandler({ send, findEntry: async () => executorEntry({ changes: [{ key: 'name', old: 'OldG', new: 'FirstG' }] }), wait, logger: fakeLogger() }))
    const oldG = { id: 'g1', name: 'OldG', features: [], members: { cache: new Map() }, channels: { cache: new Map() } }
    const newG = { id: 'g1', name: 'FirstG', features: [], members: { cache: new Map() }, channels: { cache: new Map() } }
    h.client.emit(guildUpdate.on, oldG, newG)
    newG.name = 'MutatedG'
    await h.flush()
    assert.match(h.sent[0].embeds[0].fields[0].value, /Now: \*\*FirstG\*\*/)
  }

  // 6–9. voiceStateUpdate, voiceChannelJoin, voiceChannelLeave, voiceChannelSwitch
  const makeVoice = () => {
    const ch1 = { id: 'v1', name: 'Alpha', type: ChannelType.GuildVoice, isThread: () => false }
    const ch2 = { id: 'v2', name: 'Beta', type: ChannelType.GuildVoice, isThread: () => false }
    const guild = { id: 'g1', channels: { cache: new Map([['v1', ch1], ['v2', ch2]]) } }
    const u = { id: 'u1', username: 'alice', tag: 'alice', globalName: null, displayAvatarURL: () => '' }
    const member = { id: 'u1', user: u, nickname: 'BeforeNick', displayAvatarURL: () => '' }
    const vs = fields => ({ guild, id: 'u1', channelId: null, serverMute: false, serverDeaf: false, ...fields, get member () { return member } })
    return { ch1, ch2, member, vs }
  }
  {
    const { ch1, member, vs } = makeVoice()
    const h = makeHarness(voiceState, ({ client, send }) => voiceState.createHandler({ client, send, findEntry: async () => executorEntry({ changes: [{ key: 'mute', old: false, new: true }] }), logger: fakeLogger() }))
    const live = vs({ channelId: 'v1', serverMute: true })
    h.client.emit(voiceState.on, vs({ channelId: 'v1', serverMute: false }), live)
    live.serverMute = false
    member.nickname = 'AfterNick'
    ch1.name = 'Renamed'
    await h.flush()
    assert.match(h.sent[0].embeds[0].description, /BeforeNick/)
    assert.equal(h.sent[0].embeds[0].fields[1].value, '<#v1> (Alpha)')
  }
  {
    const { ch1, member, vs } = makeVoice()
    const h = makeHarness(voiceJoin, ({ client, send }) => voiceJoin.createHandler({ client, send }))
    const live = vs({ channelId: 'v1' })
    h.client.emit(voiceJoin.on, vs({}), live)
    live.channelId = null
    member.nickname = 'AfterNick'
    ch1.name = 'Renamed'
    await h.flush()
    assert.match(h.sent[0].embeds[0].description, /BeforeNick.*Alpha/)
  }
  {
    const { ch1, member, vs } = makeVoice()
    const h = makeHarness(voiceLeave, ({ client, send }) => voiceLeave.createHandler({ client, send }))
    const live = vs({})
    h.client.emit(voiceLeave.on, vs({ channelId: 'v1' }), live)
    live.channelId = 'v1'
    member.nickname = 'AfterNick'
    ch1.name = 'Renamed'
    await h.flush()
    assert.match(h.sent[0].embeds[0].description, /BeforeNick.*Alpha/)
  }
  {
    const { ch1, ch2, member, vs } = makeVoice()
    const h = makeHarness(voiceSwitch, ({ client, send }) => voiceSwitch.createHandler({ client, send }))
    const live = vs({ channelId: 'v2' })
    h.client.emit(voiceSwitch.on, vs({ channelId: 'v1' }), live)
    live.channelId = 'v1'
    member.nickname = 'AfterNick'
    ch1.name = 'Renamed1'
    ch2.name = 'Renamed2'
    await h.flush()
    assert.match(h.sent[0].embeds[0].description, /BeforeNick.*Alpha.*Beta/)
  }

  // 10–12. emojiCreate, emojiDelete, emojiUpdate
  for (const [mod, makeArgs, mutate, expected] of [
    [emojiCreate, () => [{ guild: { id: 'g1' }, id: 'e1', name: 'orig', managed: false, animated: false }], ([e]) => { e.name = 'mutated' }, /Name = orig/],
    [emojiDelete, () => [{ guild: { id: 'g1' }, id: 'e1', name: 'gone', managed: false, animated: false }], ([e]) => { e.name = 'mutated' }, /Name = gone/],
    [emojiUpdate, () => [{ guild: { id: 'g1' }, id: 'e1', name: 'before', managed: false, animated: false }, { guild: { id: 'g1' }, id: 'e1', name: 'after', managed: false, animated: false }], ([, e]) => { e.name = 'mutated' }, /Name = after/]
  ]) {
    const h = makeHarness(mod, ({ send }) => mod.createHandler({ send, findEntry: async () => executorEntry({ changes: [{ key: 'name', old: 'before', new: 'after' }] }), wait, logger: fakeLogger() }))
    const args = makeArgs()
    h.client.emit(mod.on, ...args)
    mutate(args)
    await h.flush()
    assert.match(h.sent[0].embeds[0].fields[0].value, expected, mod.on)
  }
})
