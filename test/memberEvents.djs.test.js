// The 4a handlers on real discord.js objects built from raw gateway and REST payloads, with no login
// and no network: pins the shapes the hand-made fakes in memberEvents.test.js assume.
const test = require('node:test')
const assert = require('node:assert/strict')
const { Client, ClientUser, Events, Partials, PermissionFlagsBits, GuildAuditLogs, Invite, AuditLogEvent, SnowflakeUtil, Status } = require('discord.js')
const { fakeLogger } = require('./helpers')
const { findAuditEntry } = require('../src/bot/utils/auditLog')
const { createInviteCache } = require('../src/bot/modules/invitecache')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const load = name => require(`../src/bot/events/${name}.js`)

const rawRole = (id, name, extra = {}) => ({ id, name, permissions: '0', position: 1, color: 0, hoist: false, managed: false, mentionable: false, ...extra })
const rawUser = (id, extra = {}) => ({ id, username: `name${id}`, discriminator: '0', global_name: null, avatar: null, ...extra })
const READY = { status: Status.Ready }

function setup () {
  const client = new Client({ intents: [], partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.User] })
  client.user = new ClientUser(client, rawUser('300', { bot: true }))
  const guild = client.guilds._add({
    id: '100',
    name: 'G',
    owner_id: '700',
    features: [],
    member_count: 3,
    emojis: [],
    channels: [],
    roles: [
      rawRole('100', '@everyone', { position: 0, permissions: String(PermissionFlagsBits.ViewAuditLog | PermissionFlagsBits.ManageGuild) }),
      rawRole('500', 'Mods', { color: 255 })
    ],
    members: [
      { user: rawUser('300', { bot: true }), roles: [], joined_at: new Date(0).toISOString() },
      { user: rawUser('202'), roles: ['500'], joined_at: new Date(5000).toISOString(), nick: null }
    ]
  })
  client.guildSettingsCache = {}
  return { client, guild }
}

function settingsWith (logs, logBots = false) {
  return { getEventByName: n => logs[n], eventIsDisabled: () => false, isLogBots: () => logBots }
}
function recorder () {
  const sent = []
  const send = async pkg => { sent.push(pkg) }
  send.sent = sent
  return send
}
// What GET /guilds/:id/audit-logs returns, for one entry.
function auditPage (guild, entry, users) {
  return new GuildAuditLogs(guild, {
    audit_log_entries: [{ id: String(SnowflakeUtil.generate({ timestamp: Date.now() })), ...entry }],
    users,
    integrations: [],
    webhooks: [],
    guild_scheduled_events: [],
    application_commands: [],
    auto_moderation_rules: [],
    threads: []
  })
}
function emitted (client, event, act) {
  let args = null
  client.once(event, (...a) => { args = a })
  act()
  assert.ok(args, `${event} was emitted`)
  return args
}

test('a role change of an uncached member: old member partial, executor a full user, $add as { id, name }', async () => {
  const { client, guild } = setup()
  const [oldMember, member] = emitted(client, Events.GuildMemberUpdate, () => client.actions.GuildMemberUpdate.handle({
    guild_id: '100', user: rawUser('201'), roles: ['500'], joined_at: new Date(1000).toISOString(), nick: null
  }, READY))
  assert.equal(oldMember.partial, true)
  assert.equal(member.partial, false)

  const page = auditPage(guild, {
    action_type: AuditLogEvent.MemberRoleUpdate,
    target_id: '201',
    user_id: '401',
    reason: null,
    changes: [{ key: '$add', new_value: [{ id: '500', name: 'Mods' }] }]
  }, [rawUser('401', { bot: true })])
  guild.fetchAuditLogs = async () => page
  const entry = page.entries.first()
  assert.equal(entry.executor.bot, true)
  assert.equal(entry.executor.tag, 'name401')
  assert.deepEqual(entry.changes[0], { key: '$add', new: [{ id: '500', name: 'Mods' }] })

  const handler = (logBots, send) => load('guildMemberUpdate').createHandler({
    client: { ...client, guildSettingsCache: { 100: settingsWith({ guildMemberUpdate: 'log1' }, logBots) }, channels: client.channels },
    cacheGuild: async () => {},
    send,
    findEntry: findAuditEntry,
    logger: fakeLogger()
  })
  const quiet = recorder()
  await handler(false, quiet)(oldMember, member)
  assert.equal(quiet.sent.length, 0, 'a bot made it and the server does not log bots')
  const loud = recorder()
  await handler(true, loud)(oldMember, member)
  assert.equal(loud.sent[0].embeds[0].fields[0].value, '➕ **Mods**')
  assert.match(loud.sent[0].embeds[0].fields[1].value, /User = 201\nPerpetrator = 401/)
  assert.equal(loud.sent[0].embeds[0].color, 255)
})

test('a timeout from a real audit entry', async () => {
  const { client, guild } = setup()
  const until = new Date(Date.now() + 3600000).toISOString()
  const [oldMember, member] = emitted(client, Events.GuildMemberUpdate, () => client.actions.GuildMemberUpdate.handle({
    guild_id: '100', user: rawUser('202'), roles: ['500'], joined_at: new Date(5000).toISOString(), nick: null, communication_disabled_until: until
  }, READY))
  assert.equal(oldMember.partial, false)
  guild.fetchAuditLogs = async ({ type }) => {
    assert.equal(type, AuditLogEvent.MemberUpdate)
    return auditPage(guild, {
      action_type: AuditLogEvent.MemberUpdate,
      target_id: '202',
      user_id: '400',
      reason: 'calm',
      changes: [{ key: 'communication_disabled_until', new_value: until }]
    }, [rawUser('400')])
  }
  const send = recorder()
  await load('guildMemberUpdate').createHandler({
    client: { ...client, guildSettingsCache: { 100: settingsWith({ guildMemberUpdate: 'log1' }) }, channels: client.channels },
    cacheGuild: async () => {},
    send,
    logger: fakeLogger()
  })(oldMember, member)
  const s = Math.ceil(Date.parse(until) / 1000)
  assert.equal(send.sent[0].embeds[0].description, 'name202 (<@202>) was timed out')
  assert.deepEqual(send.sent[0].embeds[0].fields.map(f => f.value).slice(0, 3), ['name400', 'calm', `<t:${s}> (<t:${s}:R>)`])
})

test('a kick: cached member with roles from a real removal and audit entry', async () => {
  const { client, guild } = setup()
  const [member] = emitted(client, Events.GuildMemberRemove, () => client.actions.GuildMemberRemove.handle({ guild_id: '100', user: rawUser('202') }, READY))
  assert.equal(member.partial, false)
  guild.fetchAuditLogs = async () => auditPage(guild, { action_type: AuditLogEvent.MemberKick, target_id: '202', user_id: '400', reason: 'rude' }, [rawUser('400')])
  const send = recorder()
  await load('guildMemberRemove').createHandler({
    client: { user: client.user, guildSettingsCache: { 100: settingsWith({ guildMemberKick: 'log1' }) } },
    cacheGuild: async () => {},
    send,
    logger: fakeLogger()
  })(member)
  const pkg = send.sent[0]
  assert.equal(pkg.eventName, 'guildMemberKick')
  const fields = Object.fromEntries(pkg.embeds[0].fields.map(f => [f.name, f.value]))
  assert.equal(fields.Roles, 'Mods')
  assert.equal(fields.Reason, 'rude')
  assert.match(fields.ID, /Perpetrator = 400/)
  assert.equal(pkg.embeds[0].footer.text, 'name400')
})

test('two role changes moments apart are each logged once, though the cached member changed during the fetch', async () => {
  const { client, guild } = setup()
  // u2 starts with Mods (500); one moderator (400) removes it, then another (401) adds Verified (501),
  // while the first fetch runs
  guild.roles._add(rawRole('501', 'Verified'))
  let open
  const gate = new Promise(resolve => { open = resolve })
  const page = () => new GuildAuditLogs(guild, {
    audit_log_entries: [
      { id: String(SnowflakeUtil.generate({ timestamp: Date.now() })), action_type: AuditLogEvent.MemberRoleUpdate, target_id: '202', user_id: '401', changes: [{ key: '$add', new_value: [{ id: '501', name: 'Verified' }] }] },
      { id: String(SnowflakeUtil.generate({ timestamp: Date.now() - 500 })), action_type: AuditLogEvent.MemberRoleUpdate, target_id: '202', user_id: '400', changes: [{ key: '$remove', new_value: [{ id: '500', name: 'Mods' }] }] }
    ],
    users: [rawUser('400'), rawUser('401')],
    integrations: [],
    webhooks: [],
    guild_scheduled_events: [],
    application_commands: [],
    auto_moderation_rules: [],
    threads: []
  })
  guild.fetchAuditLogs = async () => { await gate; return page() }
  const send = recorder()
  const handle = load('guildMemberUpdate').createHandler({
    client: { ...client, guildSettingsCache: { 100: settingsWith({ guildMemberUpdate: 'log1' }) }, channels: client.channels },
    cacheGuild: async () => {},
    send,
    logger: fakeLogger()
  })
  const running = []
  // as the event middleware does for ungated events: the handler starts in the same tick as the emit
  client.on(Events.GuildMemberUpdate, (oldMember, member) => running.push(handle(oldMember, member)))
  const update = roles => client.actions.GuildMemberUpdate.handle({ guild_id: '100', user: rawUser('202'), roles, joined_at: new Date(5000).toISOString(), nick: null }, READY)
  update([])
  update(['501'])
  open()
  await Promise.all(running)
  assert.deepEqual(send.sent.map(p => p.embeds[0].fields[0].value).sort(), [':x: **Mods**', '➕ **Verified**'])
})

// GET /guilds/:id/audit-logs with several entries, newest first; ageMs is how long ago each was made.
function auditPageOf (guild, entries, users) {
  return new GuildAuditLogs(guild, {
    audit_log_entries: entries.map(({ ageMs = 0, ...e }) => ({ id: String(SnowflakeUtil.generate({ timestamp: Date.now() - ageMs })), ...e })),
    users,
    integrations: [],
    webhooks: [],
    guild_scheduled_events: [],
    application_commands: [],
    auto_moderation_rules: [],
    threads: []
  })
}
const timeoutEntry = (userId, until, ageMs = 0) => ({ action_type: AuditLogEvent.MemberUpdate, target_id: '202', user_id: userId, ageMs, changes: [{ key: 'communication_disabled_until', new_value: until }] })
const expiration = pkg => pkg.embeds[0].fields.find(f => f.name === 'Expiration').value
const tsOf = iso => { const s = Math.ceil(Date.parse(iso) / 1000); return `<t:${s}> (<t:${s}:R>)` }

test('two timeouts moments apart are each logged with their own entry, though the cached member changed during the fetch', async () => {
  const { client, guild } = setup()
  const first = new Date(Date.now() + 3600000).toISOString()
  const second = new Date(Date.now() + 7200000).toISOString()
  let open
  const gate = new Promise(resolve => { open = resolve })
  guild.fetchAuditLogs = async () => {
    await gate
    return auditPageOf(guild, [timeoutEntry('401', second), timeoutEntry('400', first, 500)], [rawUser('400'), rawUser('401')])
  }
  const send = recorder()
  const handle = load('guildMemberUpdate').createHandler({
    client: { ...client, guildSettingsCache: { 100: settingsWith({ guildMemberUpdate: 'log1' }) }, channels: client.channels },
    cacheGuild: async () => {},
    send,
    logger: fakeLogger()
  })
  const running = []
  client.on(Events.GuildMemberUpdate, (oldMember, member) => running.push(handle(oldMember, member)))
  const update = until => client.actions.GuildMemberUpdate.handle({ guild_id: '100', user: rawUser('202'), roles: ['500'], joined_at: new Date(5000).toISOString(), nick: null, communication_disabled_until: until }, READY)
  update(first)
  update(second) // discord.js patches the cached member in place: the first handler's member now has the second timeout
  open()
  await Promise.all(running)
  const logs = send.sent.map(p => [expiration(p), p.embeds[0].fields.at(-1).value.match(/Perpetrator = (\d+)/)[1]])
  assert.deepEqual(logs.sort(), [[tsOf(first), '400'], [tsOf(second), '401']].sort())
})

test('a change to the cached member while the settings load is not taken for this update', async () => {
  const { client, guild } = setup()
  const first = new Date(Date.now() + 3600000).toISOString()
  const second = new Date(Date.now() + 7200000).toISOString()
  guild.fetchAuditLogs = async () => auditPageOf(guild, [timeoutEntry('401', second), timeoutEntry('400', first, 500)], [rawUser('400'), rawUser('401')])
  let open
  const gate = new Promise(resolve => { open = resolve })
  const fakeClient = { ...client, guildSettingsCache: {}, channels: client.channels }
  const send = recorder()
  const handle = load('guildMemberUpdate').createHandler({
    client: fakeClient,
    // the settings are not cached yet: every update waits for them to load
    cacheGuild: async () => { await gate; fakeClient.guildSettingsCache[100] = settingsWith({ guildMemberUpdate: 'log1', guildMemberNickUpdate: 'log1' }) },
    send,
    logger: fakeLogger()
  })
  const running = []
  client.on(Events.GuildMemberUpdate, (oldMember, member) => running.push(handle(oldMember, member)))
  const update = (nick, until) => client.actions.GuildMemberUpdate.handle({ guild_id: '100', user: rawUser('202'), roles: ['500'], joined_at: new Date(5000).toISOString(), nick, communication_disabled_until: until }, READY)
  update('first', first)
  update('second', second)
  open()
  await Promise.all(running)
  const nicks = send.sent.filter(p => p.eventName === 'guildMemberNickUpdate').map(p => p.embeds[0].fields.slice(0, 2).map(f => f.value))
  assert.deepEqual(nicks.sort(), [['first', 'name202'], ['second', 'first']])
  const timeouts = send.sent.filter(p => p.eventName === 'guildMemberUpdate').map(expiration)
  assert.deepEqual(timeouts.sort(), [tsOf(first), tsOf(second)].sort())
})

test('a role deleted while the settings load does not make a kept role or the booster role look new', async () => {
  const { client, guild } = setup()
  guild.roles._add(rawRole('501', 'Verified'))
  guild.roles._add(rawRole('502', 'Server Booster', { tags: { premium_subscriber: null } }))
  assert.equal(guild.roles.premiumSubscriberRole.id, '502')
  const update = nick => client.actions.GuildMemberUpdate.handle({ guild_id: '100', user: rawUser('202'), roles: ['500', '501', '502'], joined_at: new Date(5000).toISOString(), nick }, READY)
  update(null) // u2 was given Verified and the booster role moments ago (logged then)
  let fetches = 0
  guild.fetchAuditLogs = async () => {
    fetches++
    return auditPageOf(guild, [{ action_type: AuditLogEvent.MemberRoleUpdate, target_id: '202', user_id: '400', changes: [{ key: '$add', new_value: [{ id: '501', name: 'Verified' }, { id: '502', name: 'Server Booster' }] }] }], [rawUser('400')])
  }
  let open
  const gate = new Promise(resolve => { open = resolve })
  const fakeClient = { ...client, guildSettingsCache: {}, channels: client.channels }
  const send = recorder()
  const handle = load('guildMemberUpdate').createHandler({
    client: fakeClient,
    cacheGuild: async () => { await gate; fakeClient.guildSettingsCache[100] = settingsWith({ guildMemberUpdate: 'log1', guildMemberBoostUpdate: 'log1' }) },
    send,
    logger: fakeLogger()
  })
  const [oldMember, member] = emitted(client, Events.GuildMemberUpdate, () => update('nick')) // only the nickname changed
  const running = handle(oldMember, member)
  // both roles are deleted while the settings load; discord.js works out members' roles from the server's
  client.actions.GuildRoleDelete.handle({ guild_id: '100', role_id: '501' })
  client.actions.GuildRoleDelete.handle({ guild_id: '100', role_id: '502' })
  open()
  await running
  assert.equal(fetches, 0, 'no role or timeout change to look up')
  assert.deepEqual(send.sent, [])
})

test('a gateway invite is stripped to code, channel id and uses', () => {
  const { client } = setup()
  const invite = new Invite(client, { code: 'abc', uses: 3, max_uses: 10, channel_id: '600', guild: { id: '100', name: 'G' } })
  assert.equal(invite.guild.id, '100')
  const cache = createInviteCache({ redis: {}, aes: { encrypt: s => s, decrypt: s => s } })
  assert.deepEqual(cache.formatInvite(invite, false), { code: 'abc', channel: '600', uses: '3/10' })
  const unlimited = new Invite(client, { code: 'def', uses: 0, max_uses: 0, channel_id: '600', guild: { id: '100', name: 'G' } })
  assert.equal(cache.formatInvite(unlimited, false).uses, '0')
})
