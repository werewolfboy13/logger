// The 4b handlers on real discord.js objects built from raw gateway and REST payloads, with no login
// and no network: pins the shapes the hand-made fakes in changeEvents.test.js assume.
const test = require('node:test')
const assert = require('node:assert/strict')
const { Client, ClientUser, Events, PermissionFlagsBits: P, GuildAuditLogs, AuditLogEvent, SnowflakeUtil, HTTPError } = require('discord.js')
const { fakeLogger } = require('./helpers')
const { findAuditEntry } = require('../src/bot/utils/auditLog')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const load = name => require(`../src/bot/events/${name}.js`)

const rawRole = (id, name, extra = {}) => ({ id, name, permissions: '0', position: 1, color: 0, hoist: false, managed: false, mentionable: false, ...extra })
const rawUser = (id, extra = {}) => ({ id, username: `name${id}`, discriminator: '0', global_name: null, avatar: null, ...extra })
const rawChannel = (extra = {}) => ({ id: '600', type: 0, guild_id: '100', name: 'general', position: 3, topic: null, nsfw: false, rate_limit_per_user: 0, permission_overwrites: [], ...extra })

function setup (channels = [rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }] })], extra = {}) {
  const client = new Client({ intents: [] })
  client.user = new ClientUser(client, rawUser('300', { bot: true }))
  const guild = client.guilds._add({
    id: '100',
    name: 'G',
    owner_id: '700',
    features: [],
    member_count: 3,
    emojis: [],
    afk_timeout: 300,
    verification_level: 1,
    channels,
    roles: [
      rawRole('100', '@everyone', { position: 0, permissions: String(P.ViewAuditLog) }),
      rawRole('500', 'Mods', { color: 255 })
    ],
    members: [
      { user: rawUser('300', { bot: true }), roles: [], joined_at: new Date(0).toISOString() },
      { user: rawUser('400'), roles: [], joined_at: new Date(0).toISOString(), nick: 'Boss' }
    ],
    ...extra
  })
  return { client, guild }
}
const settings = { getEventByName: n => `log-${n}`, eventIsDisabled: () => false, isLogBots: () => false, isChannelIgnored: () => false }
const clientFor = client => ({ user: client.user, channels: client.channels, guildSettingsCache: { 100: settings } })
function recorder () {
  const sent = []
  const send = async pkg => { sent.push(pkg) }
  send.sent = sent
  return send
}
// What GET /guilds/:id/audit-logs returns, for one entry.
function auditPage (guild, entry) {
  return new GuildAuditLogs(guild, {
    audit_log_entries: [{ id: String(SnowflakeUtil.generate({ timestamp: Date.now() })), user_id: '400', ...entry }],
    users: [rawUser('400')],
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
const fieldsOf = pkg => Object.fromEntries(pkg.embeds[0].fields.map(f => [f.name, f.value]))
const deps = (send, extra = {}) => ({ send, findEntry: findAuditEntry, wait: async () => {}, logger: fakeLogger(), ...extra })

test('roles: a real role update is diffed from the old clone, with readable permissions and a real audit entry', async () => {
  const { client, guild } = setup()
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({
    guild_id: '100', role: rawRole('500', 'Moderators', { color: 0x00ff00, permissions: String(P.ManageGuild) })
  }))
  assert.equal(role, guild.roles.cache.get('500'), 'the new role is the cached one, changed in place later')
  // Discord sends colour as color and, since gradient roles, also as colors; this payload has only color
  assert.equal(oldRole.colors, undefined)
  assert.equal(role.color, 0x00ff00)
  let types = []
  guild.fetchAuditLogs = async ({ type }) => {
    types.push(type)
    return auditPage(guild, { action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'name', old_value: 'Mods', new_value: 'Moderators' }] })
  }
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send))(oldRole, role)
  assert.deepEqual(types, [AuditLogEvent.RoleUpdate])
  assert.deepEqual(fieldsOf(send.sent[0]), {
    Name: 'Now: Moderators\nWas: Mods',
    Color: 'Now: #00ff00\nWas: #0000ff',
    'Permissions changed': '\n+ Manage Server',
    ID: '```ini\nRole = 500\nPerpetrator = 400```'
  })
  assert.equal(send.sent[0].embeds[0].author.name, 'name400')

  // with colors (the primary one is the role's colour)
  const [, gradient] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({
    guild_id: '100', role: rawRole('500', 'Moderators', { color: 0x00ff00, colors: { primary_color: 0xff0000, secondary_color: 0x0000ff, tertiary_color: null }, permissions: String(P.ManageGuild) })
  }))
  assert.equal(require('../src/bot/utils/changeLogs').colorOf(gradient), 0xff0000)

  // a bot's role, created and then deleted with no entry
  const [botRole] = emitted(client, Events.GuildRoleCreate, () => client.actions.GuildRoleCreate.handle({
    guild_id: '100', role: rawRole('501', 'SomeBot', { managed: true, tags: { bot_id: '900' } })
  }))
  assert.equal(botRole.tags.botId, '900')
  types = []
  guild.fetchAuditLogs = async ({ type }) => {
    types.push(type)
    return auditPage(guild, { action_type: AuditLogEvent.RoleCreate, target_id: '501' })
  }
  await load('guildRoleCreate').createHandler(deps(send))(botRole)
  assert.deepEqual(fieldsOf(send.sent[1]), { Name: 'SomeBot', Type: 'Bot', ID: '```ini\nRole = 501\nPerpetrator = 400```' })
  const [deleted] = emitted(client, Events.GuildRoleDelete, () => client.actions.GuildRoleDelete.handle({ guild_id: '100', role_id: '501' }))
  guild.fetchAuditLogs = async () => auditPage(guild, { action_type: AuditLogEvent.RoleDelete, target_id: '999' })
  await load('guildRoleDelete').createHandler(deps(send))(deleted)
  assert.match(fieldsOf(send.sent[2]).ID, /Role = 501\nPerpetrator = Deletion upon member leaving/)
})

test('channels: the old channel keeps its overwrites, and a real overwrite entry (options.id) is matched', async () => {
  const { client, guild } = setup()
  // ChannelUpdate is emitted by the gateway handler, not the action: take what the action returns
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({
    name: 'general',
    permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.ManageGuild), deny: String(P.SendMessages) }]
  }))
  assert.equal(updated, client.channels.cache.get('600'))
  assert.equal(old.permissionOverwrites.cache.get('500').allow.bitfield, P.ViewChannel | P.SendMessages)
  assert.equal(updated.permissionOverwrites.cache.get('500').deny.bitfield, P.SendMessages)

  const page = auditPage(guild, {
    action_type: AuditLogEvent.ChannelOverwriteUpdate,
    target_id: '600',
    options: { id: '500', type: '0', role_name: 'Mods' },
    changes: [{ key: 'allow', old_value: String(P.ViewChannel | P.SendMessages), new_value: String(P.ViewChannel | P.ManageGuild) }]
  })
  assert.equal(page.entries.first().extra.id, '500')
  assert.equal(page.entries.first().targetId, '600')
  guild.fetchAuditLogs = async () => page
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send) })(old, updated)
  const pkg = send.sent[0]
  assert.equal(fieldsOf(pkg)['role Mods'], '\nALLOW Manage Server\nDENY Send Messages')
  assert.equal(fieldsOf(pkg).ID, '```ini\nUser = 400\nChannel = 600```')
  assert.equal(pkg.embeds[0].author.name, 'name400 (Boss)')
  assert.equal(pkg.embeds[0].color, 255)
})

test('channels: real create and delete, with role overwrites and the position', async () => {
  const { client, guild } = setup()
  const [created] = emitted(client, Events.ChannelCreate, () => client.actions.ChannelCreate.handle(rawChannel({
    id: '601',
    name: 'mods-only',
    type: 2,
    position: 7,
    permission_overwrites: [
      { id: '100', type: 0, allow: '0', deny: String(P.ViewChannel) },
      { id: '500', type: 0, allow: String(P.ViewChannel | P.Connect), deny: '0' },
      { id: '400', type: 1, allow: String(P.ViewChannel), deny: '0' }
    ]
  })))
  guild.fetchAuditLogs = async () => auditPage(guild, { action_type: AuditLogEvent.ChannelCreate, target_id: '601' })
  const send = recorder()
  await load('channelCreate').createHandler({ client: clientFor(client), ...deps(send) })(created)
  assert.equal(send.sent[0].embeds[0].description, 'Voice channel created <#601>')
  assert.deepEqual(fieldsOf(send.sent[0]), { Name: 'mods-only', ID: '```ini\nUser = 400\nChannel = 601```', Mods: 'Type: role\nPermissions: View Channels, Connect' })

  const [deleted] = emitted(client, Events.ChannelDelete, () => client.actions.ChannelDelete.handle({ id: '601', guild_id: '100', type: 2 }))
  assert.equal(deleted.rawPosition, 7)
  guild.fetchAuditLogs = async () => auditPage(guild, { action_type: AuditLogEvent.ChannelDelete, target_id: '601' })
  await load('channelDelete').createHandler({ client: clientFor(client), ...deps(send) })(deleted)
  const fields = fieldsOf(send.sent[1])
  assert.equal(fields.Position, '7')
  assert.equal(fields['Creation date'], `<t:${Math.round(SnowflakeUtil.timestampFrom('601') / 1000)}:F>`)
  assert.equal(fields.Mods, 'Type: role\nPermissions: View Channels, Connect')
})

test('server: a real guild update is diffed from the old clone; widgetEnabled null to false is no change', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'New', afk_timeout: 900, features: ['COMMUNITY'], widget_enabled: false }))
  assert.equal(newGuild, guild)
  assert.equal(oldGuild.name, 'G')
  // the guild create payload had no widget_enabled; this update has it: null to false, shown the same
  assert.equal(oldGuild.widgetEnabled, null)
  assert.equal(newGuild.widgetEnabled, false)
  const page = auditPage(guild, { action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'G', new_value: 'New' }] })
  assert.equal(page.entries.first().targetId, '100')
  guild.fetchAuditLogs = async () => page
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send))(oldGuild, newGuild)
  assert.deepEqual(fieldsOf(send.sent[0]), {
    'AFK Timeout': '► Now: **15** minutes\n► Was: **5** minutes',
    Name: '► Now: **New**\n► Was: **G**',
    'Features ⚠ WARNING: This isn\'t changed very often!': '► Now: **COMMUNITY**\n► Was: **None**'
  })
  assert.equal(send.sent[0].embeds[0].author.name, 'name400 (Boss)')
})

// review round 1: which entry is credited, on real audit-log pages (newest entry first)

const T0 = 1_800_000_000_000
function pageOf (guild, entries) {
  return new GuildAuditLogs(guild, {
    audit_log_entries: entries.map(({ at, ...e }) => ({ id: String(SnowflakeUtil.generate({ timestamp: at })), ...e })),
    users: [rawUser('400'), rawUser('401'), rawUser('402'), rawUser('900', { bot: true })],
    integrations: [],
    webhooks: [],
    guild_scheduled_events: [],
    application_commands: [],
    auto_moderation_rules: [],
    threads: []
  })
}
const idOf = pkg => fieldsOf(pkg).ID

// A (401) makes the change at T0 - 100 ms, and Discord writes A's entry late, so the first look finds
// nothing. B (402) changes the same setting 1 s later. The second look sees both, B's first; the log is
// for A's change.
test('credit: a channel rename is credited to its author, not to a later rename seen on the second look', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'alpha', permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }] }))
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'name', old_value: 'alpha', new_value: 'beta' }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'name', old_value: 'general', new_value: 'alpha' }] }
    ])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0]).Name, 'Now: alpha\nWas: general')
  assert.match(idOf(send.sent[0]), /User = 401/)
})

test('credit: a channel rename whose entry is late is not credited to an older rename of the same channel', async () => {
  const { client, guild } = setup()
  client.actions.ChannelUpdate.handle(rawChannel({ name: 'alpha' }))
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'beta' }))
  const a = { at: T0 - 8000, user_id: '401', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'name', old_value: 'general', new_value: 'alpha' }] }
  const b = { at: T0, user_id: '402', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'name', old_value: 'alpha', new_value: 'beta' }] }
  const pages = [pageOf(guild, [a]), pageOf(guild, [b, a])]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 + 50 }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0]).Name, 'Now: beta\nWas: alpha')
  assert.match(idOf(send.sent[0]), /User = 402/)
})

test('credit: an overwrite change is credited to its author, not to a later change of the same overwrite', async () => {
  const { client, guild } = setup()
  const locked = String(P.SendMessages)
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }, { id: '100', type: 0, allow: '0', deny: locked }] }))
  // B (402) removes it and adds it again with nothing set; and a create entry for another overwrite (one
  // that did not change here) with that overwrite's allow and deny
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteCreate, target_id: '600', options: { id: '100', type: '0', role_name: '@everyone' }, changes: [{ key: 'id', new_value: '100' }, { key: 'type', new_value: 0 }, { key: 'allow', new_value: '0' }, { key: 'deny', new_value: '0' }] },
      { at: T0 + 500, user_id: '400', action_type: AuditLogEvent.ChannelOverwriteCreate, target_id: '600', options: { id: '500', type: '0', role_name: 'Mods' }, changes: [{ key: 'id', new_value: '500' }, { key: 'type', new_value: 0 }, { key: 'allow', new_value: String(P.ViewChannel | P.SendMessages) }, { key: 'deny', new_value: '0' }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteCreate, target_id: '600', options: { id: '100', type: '0', role_name: '@everyone' }, changes: [{ key: 'id', new_value: '100' }, { key: 'type', new_value: 0 }, { key: 'allow', new_value: '0' }, { key: 'deny', new_value: locked }] }
    ])
  ]
  const types = []
  guild.fetchAuditLogs = async ({ type }) => { types.push(type); return type === AuditLogEvent.ChannelOverwriteCreate ? pages.shift() : pageOf(guild, []) }
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.deepEqual(types, [AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteCreate])
  assert.match(idOf(send.sent[0]), /User = 401/)

  // the same with an overwrite update: B sets it back moments later
  const { old: old2, updated: updated2 } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: String(P.SendMessages) }, { id: '100', type: 0, allow: '0', deny: locked }] }))
  const pages2 = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: { id: '500', type: '0', role_name: 'Mods' }, changes: [{ key: 'allow', old_value: String(P.ViewChannel), new_value: String(P.ViewChannel | P.SendMessages) }, { key: 'deny', old_value: String(P.SendMessages), new_value: '0' }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: { id: '500', type: '0', role_name: 'Mods' }, changes: [{ key: 'allow', old_value: String(P.ViewChannel | P.SendMessages), new_value: String(P.ViewChannel) }, { key: 'deny', old_value: '0', new_value: String(P.SendMessages) }] }
    ])
  ]
  guild.fetchAuditLogs = async () => pages2.shift()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old2, updated2)
  assert.match(idOf(send.sent[1]), /User = 401/)
})

test('credit: a role rename is credited to its author, not to a later rename seen on the second look', async () => {
  const { client, guild } = setup()
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Alpha', { color: 255 }) }))
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1500, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'name', old_value: 'Alpha', new_value: 'Beta' }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'name', old_value: 'Mods', new_value: 'Alpha' }] }
    ])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

test('credit: a server rename is credited to its author, not to a later rename seen on the second look', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'Alpha' }))
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'Alpha', new_value: 'Beta' }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'G', new_value: 'Alpha' }] }
    ])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent[0].embeds[0].author.name, 'name401')
})

test('credit: an entry Discord sent without a new value (a cleared topic or icon) is read as clearing it', async () => {
  const { client, guild } = setup()
  client.actions.ChannelUpdate.handle(rawChannel({ topic: 'hello', permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }] }))
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ topic: null, permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }] }))
  const cleared = pageOf(guild, [{ at: T0, user_id: '401', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'topic', old_value: 'hello' }] }])
  assert.equal('new' in cleared.entries.first().changes[0], false, 'discord.js leaves new out')
  guild.fetchAuditLogs = async () => cleared
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)

  client.actions.GuildUpdate.handle({ id: '100', icon: 'abc' })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', icon: null }))
  guild.fetchAuditLogs = async () => pageOf(guild, [{ at: T0, user_id: '401', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'icon_hash', old_value: 'abc' }] }])
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent.length, 2, 'not dropped for want of an entry')
  assert.equal(send.sent[1].embeds[0].author.name, 'name401')
})

// A fake GET /audit-logs that honours action_type and limit as Discord does: newest first, filtered by
// type when given, cut to limit. A moderator (401) locks #general at T0 - 200 ms; Discord writes that
// entry late (visible from T0 + 500 ms); meanwhile a mod bot (900) bans raiders every 50 ms.
test('a channel lock during a burst of bans is still found: the lookup fetches only overwrite entries', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }, { id: '100', type: 0, allow: '0', deny: String(P.SendMessages) }] }))
  const auditLog = clock => {
    const bans = []
    for (let at = T0; at <= clock; at += 50) bans.unshift({ at, user_id: '900', action_type: AuditLogEvent.MemberBanAdd, target_id: String(10000 + at - T0) })
    const lock = { at: T0 - 200, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteCreate, target_id: '600', options: { id: '100', type: '0', role_name: '@everyone' }, changes: [{ key: 'allow', new_value: '0' }, { key: 'deny', new_value: String(P.SendMessages) }] }
    return clock >= T0 + 500 ? [...bans, lock] : bans
  }
  const clocks = [T0 + 50, T0 + 3050]
  const types = []
  guild.fetchAuditLogs = async ({ type, limit = 50 } = {}) => {
    types.push(type)
    return pageOf(guild, auditLog(clocks.shift()).filter(e => type === undefined || e.action_type === type).slice(0, limit))
  }
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.deepEqual(types, [AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteCreate])
  assert.equal(fieldsOf(send.sent[0])['Overwrite Created'], 'For: role @everyone')
  assert.match(idOf(send.sent[0]), /User = 401/)
})

test('server: a rename on a server whose widget was already on shows only the name (null to true, not in the entry, is not shown)', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'New', widget_enabled: true }))
  assert.equal(oldGuild.widgetEnabled, null)
  guild.fetchAuditLogs = async () => auditPage(guild, { action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'G', new_value: 'New' }] })
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send))(oldGuild, newGuild)
  assert.deepEqual(Object.keys(fieldsOf(send.sent[0])), ['Name'])
})

// A (401) sets a value and Discord writes A's entry late; B (402) clears it 1 s later. Discord leaves out
// new_value for a value reset to null, so B's entry has only old_value. It is read as a clear, so it does
// not fit A's change: the log is A's.
test('credit: a topic or role icon set by A is not credited to B, who cleared it a moment later', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ topic: 'rules', permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }] }))
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'topic', old_value: 'rules' }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'topic', new_value: 'rules' }] }
    ])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0]).Topic, 'Now: `rules`\nWas: `<no topic set>`')
  assert.match(idOf(send.sent[0]), /User = 401/)

  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, icon: 'abc' }) }))
  const rolePages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'icon_hash', old_value: 'abc' }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'icon_hash', new_value: 'abc' }] }
    ])
  ]
  guild.fetchAuditLogs = async () => rolePages.shift()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.equal(fieldsOf(send.sent[1]).Icon, 'Now: abc\nWas: None')
  assert.match(idOf(send.sent[1]), /Perpetrator = 401/)
})

// The same for an overwrite: an allow or deny Discord sent without a new value is read as none ('0').
test('credit: an overwrite change by A is not credited to B, whose entry clears the deny without a new value', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: String(P.SendMessages) }] }))
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: { id: '500', type: '0', role_name: 'Mods' }, changes: [{ key: 'deny', old_value: String(P.SendMessages) }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: { id: '500', type: '0', role_name: 'Mods' }, changes: [{ key: 'allow', old_value: String(P.ViewChannel | P.SendMessages), new_value: String(P.ViewChannel) }, { key: 'deny', old_value: '0', new_value: String(P.SendMessages) }] }
    ])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// A change with no audit-log key (a role's emoji, the server's features) may match an entry with none
// of the changed keys, but not one that changes a setting this event shows as unchanged.
test('credit: a role emoji change is not credited to a later rename of the role by someone else', async () => {
  const { client, guild } = setup()
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, unicode_emoji: '🔥' }) }))
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [{ at: T0 + 1500, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'name', old_value: 'Mods', new_value: 'Moderators' }] }])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.equal(fieldsOf(send.sent[0])['Unicode Emoji'], 'Now: 🔥\nWas: None')
  assert.match(idOf(send.sent[0]), /Perpetrator = Unknown/)
})

test('credit: a features change Discord made itself is not credited to an unrelated server rename', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['AUTO_MODERATION'] }))
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [{ at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'G', new_value: 'Other' }] }])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent.length, 0, 'no entry for the features change, so nothing is logged (as upstream)')
})

// A removes the overwrite, someone re-adds it with nothing set, and C removes it again within the window:
// C's entry has the allow and deny C removed, not those A removed.
test('credit: an overwrite removal is not credited to a later removal of the same overwrite', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  const opts = { id: '500', type: '0', role_name: 'Mods' }
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 2000, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteDelete, target_id: '600', options: opts, changes: [{ key: 'id', old_value: '500' }, { key: 'type', old_value: 0 }, { key: 'allow', old_value: '0' }, { key: 'deny', old_value: '0' }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteDelete, target_id: '600', options: opts, changes: [{ key: 'id', old_value: '500' }, { key: 'type', old_value: 0 }, { key: 'allow', old_value: String(P.ViewChannel | P.SendMessages) }, { key: 'deny', old_value: '0' }] }
    ])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0])['Overwrite Removed'], 'For: role Mods')
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// Deleting a role makes Discord update every channel with an overwrite for it, sometimes before the role
// delete. Each update looks once; by the second look the role is gone, nothing is left to log, and it
// does not look again.
test('channel updates for a deleted role\'s overwrites that arrive before the role delete look up once each', async () => {
  const N = 3
  const channels = Array.from({ length: N }, (_, i) => rawChannel({ id: String(600 + i), name: `c${i}`, permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: '0' }] }))
  const { client, guild } = setup(channels)
  let fetches = 0
  guild.fetchAuditLogs = async () => { fetches++; return pageOf(guild, []) }
  const send = recorder()
  // every handler is in its wait before the second look, then the role delete arrives
  let waiting = 0
  let release
  const allWaiting = new Promise(resolve => { release = resolve })
  const wait = async () => {
    if (++waiting === N) {
      client.actions.GuildRoleDelete.handle({ guild_id: '100', role_id: '500' })
      release()
    }
    await allWaiting
  }
  const handle = load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { wait }) })
  await Promise.all(channels.map(c => {
    const { old, updated } = client.actions.ChannelUpdate.handle({ ...c, permission_overwrites: [] })
    return handle(old, updated)
  }))
  assert.equal(waiting, N, 'each looked once and waited')
  assert.equal(fetches, N, 'and did not look again')
  assert.equal(send.sent.length, 0)
})

// discord-api-types has only `color`, but Discord may log a colour edit from the current client under
// `colors` ({ primary_color, secondary_color, tertiary_color }). Either is matched by the main colour.
test('a role colour edit logged under colors is matched by its primary colour', async () => {
  const colors = (primary, secondary = null) => ({ primary_color: primary, secondary_color: secondary, tertiary_color: null })
  const { client, guild } = setup()
  // gateway payloads carry colors; a role cached without them is cloned with the new ones
  client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255) }) })
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 0x123456, colors: colors(0x123456) }) }))
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'colors', old_value: colors(0x123456), new_value: colors(0xabcdef) }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'colors', old_value: colors(255), new_value: colors(0x123456) }] }
    ])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.equal(fieldsOf(send.sent[0]).Color, 'Now: #123456\nWas: #0000ff')
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)

  // With an emoji change (no key), a colors entry that changes any colour is not this one: the event
  // shows all three unchanged. One that changes none may be (it changes nothing the event shows).
  const [oldRole2, role2] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 0x123456, colors: colors(0x123456), unicode_emoji: '🔥' }) }))
  const fits = async changes => {
    guild.fetchAuditLogs = async () => pageOf(guild, [{ at: T0, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes }])
    const out = recorder()
    await load('guildRoleUpdate').createHandler(deps(out, { now: () => T0 }))(oldRole2, role2)
    return /Perpetrator = 401/.test(idOf(out.sent[0]))
  }
  assert.equal(await fits([{ key: 'colors', old_value: colors(0x123456), new_value: colors(0x123456, 0xff0000) }]), false)
  assert.equal(await fits([{ key: 'colors', old_value: colors(0x123456), new_value: colors(0xabcdef) }]), false)
  assert.equal(await fits([{ key: 'colors', old_value: colors(0x123456), new_value: colors(0x123456) }]), true)
})

// review round 3

// A fake GET /audit-logs that honours action_type and limit; visibleAt(clock) lists the entries Discord
// has written by then, newest first. Each fetch takes the next clock.
function fakeAudit (guild, visibleAt, clocks) {
  guild.fetchAuditLogs = async ({ type, limit = 50 } = {}) => pageOf(guild, visibleAt(clocks.shift()).filter(e => type === undefined || e.action_type === type).slice(0, limit))
}
const mods = { id: '500', type: '0', role_name: 'Mods' }

// Discord's entry for an overwrite change lists only the side (allow or deny) that changed. A (401)
// changes one side, B (402) the other 2 s later, and B's entry is late: A's entry still shows the value
// of its side, but it does not change a side that changed in B's event. (A's entry has no old value
// here, so only that check tells them apart; with one, the old value would not fit either.)
test('credit: a deny-only overwrite change is not credited to an earlier allow-only change by someone else', async () => {
  const { client, guild } = setup()
  client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: '0' }] }))
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: String(P.AddReactions) }] }))
  const a = { at: T0 - 2000, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: mods, changes: [{ key: 'allow', new_value: String(P.ViewChannel) }] }
  const b = { at: T0 - 50, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: mods, changes: [{ key: 'deny', old_value: '0', new_value: String(P.AddReactions) }] }
  fakeAudit(guild, clock => clock >= T0 + 500 ? [b, a] : [a], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0])['role Mods'], '\nDENY Add Reactions')
  assert.match(idOf(send.sent[0]), /User = 402/)
})

test('credit: an allow-only overwrite change is not credited to an earlier deny-only change by someone else', async () => {
  const { client, guild } = setup()
  client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: String(P.AddReactions) }] }))
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages | P.AttachFiles), deny: String(P.AddReactions) }] }))
  const a = { at: T0 - 2000, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: mods, changes: [{ key: 'deny', new_value: String(P.AddReactions) }] }
  const b = { at: T0 - 50, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: mods, changes: [{ key: 'allow', old_value: String(P.ViewChannel | P.SendMessages), new_value: String(P.ViewChannel | P.SendMessages | P.AttachFiles) }] }
  fakeAudit(guild, clock => clock >= T0 + 500 ? [b, a] : [a], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 402/)
})

test('credit: an overwrite update is not credited to an entry that changed neither side', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: '0' }] }))
  const b = { at: T0 - 50, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: mods, changes: [{ key: 'allow', old_value: String(P.ViewChannel | P.SendMessages), new_value: String(P.ViewChannel) }] }
  const c = { at: T0 - 2000, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: mods, changes: [] }
  fakeAudit(guild, clock => clock >= T0 + 500 ? [b, c] : [c], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// A change with no audit-log key (the emoji, the features) together with one that has a key: the entry
// for it has that key, so a later entry without it, by someone else, is not this one.
test('credit: a role rename with an emoji change is not credited to a later emoji-only edit by someone else', async () => {
  const { client, guild } = setup()
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Moderators', { color: 255, unicode_emoji: '🔥' }) }))
  const b = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'name', old_value: 'Mods', new_value: 'Moderators' }, { key: 'unicode_emoji', new_value: '🔥' }] }
  const c = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'unicode_emoji', old_value: '🔥', new_value: '🌊' }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [c, b] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

test('credit: a server rename with a features change is not credited to a later entry without the name', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'New', features: ['COMMUNITY'] }))
  const b = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'G', new_value: 'New' }] }
  // a setting neither compared nor held (a server's region, which servers no longer have)
  const c = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'region', old_value: 'a', new_value: 'b' }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [c, b] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent[0].embeds[0].author.name, 'name401')
})

// Discord changes the features itself (no entry); someone changes a setting not compared a moment
// later. The features event shows that setting unchanged, so that entry is not for it.
test('credit: a features change Discord made is not credited to a later banner change by someone else', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['AUTO_MODERATION'] }))
  assert.equal(oldGuild.banner, newGuild.banner)
  const c = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'banner_hash', new_value: 'b1' }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [c] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent.length, 0, 'no entry for the features change, so nothing is logged (as upstream)')
})

test('credit: the system channel flags an update repeats unchanged are held against a later change of them', async () => {
  const { client, guild } = setup(undefined, { system_channel_flags: 4 })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['AUTO_MODERATION'], system_channel_flags: 4 }))
  assert.notEqual(oldGuild.systemChannelFlags, newGuild.systemChannelFlags, 'a new bit field')
  assert.equal(oldGuild.systemChannelFlags.bitfield, newGuild.systemChannelFlags.bitfield)
  const c = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'system_channel_flags', old_value: 4, new_value: 5 }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [c] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent.length, 0)
})

// A (401) sets the description and Discord writes A's entry late; B (402) clears it 1 s later. B's entry
// has no new value, read as a clear, so it does not fit A's change.
test('credit: a server description set by A is not credited to B, who cleared it a moment later', async () => {
  const { client, guild } = setup(undefined, { description: 'old' })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', description: 'rules' }))
  const pages = [
    pageOf(guild, []),
    pageOf(guild, [
      { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'description', old_value: 'rules' }] },
      { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'description', old_value: 'old', new_value: 'rules' }] }
    ])
  ]
  guild.fetchAuditLogs = async () => pages.shift()
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(fieldsOf(send.sent[0])['Server Description'], '► Now: **rules**\n► Was: **old**')
  assert.equal(send.sent[0].embeds[0].author.name, 'name401')
})

// review round 4

// A fake GET /audit-logs like fakeAudit, that also counts the fetches.
function countedAudit (guild, visibleAt, clocks) {
  const calls = []
  guild.fetchAuditLogs = async ({ type, limit = 50 } = {}) => {
    calls.push(type)
    return pageOf(guild, visibleAt(clocks.length ? clocks.shift() : Infinity).filter(e => type === undefined || e.action_type === type).slice(0, limit))
  }
  return calls
}
const colors = (primary, secondary = null) => ({ primary_color: primary, secondary_color: secondary, tertiary_color: null })

// A long features list is shown cut at 450 characters; a change past the cut is still one.
test('a features change past the 450-character cut is logged, with what was added', async () => {
  const many = ['ANIMATED_BANNER', 'ANIMATED_ICON', 'AUTO_MODERATION', 'BANNER', 'COMMUNITY', 'CREATOR_MONETIZABLE_PROVISIONAL', 'CREATOR_STORE_PAGE', 'DISCOVERABLE', 'ENABLED_DISCOVERABLE_BEFORE', 'GUILD_ONBOARDING', 'GUILD_ONBOARDING_EVER_ENABLED', 'GUILD_ONBOARDING_HAS_PROMPTS', 'GUILD_SERVER_GUIDE', 'GUILD_WEB_PAGE_VANITY_URL', 'INVITE_SPLASH', 'MEMBER_PROFILES', 'MEMBER_VERIFICATION_GATE_ENABLED', 'NEWS', 'PARTNERED', 'PREVIEW_ENABLED', 'ROLE_ICONS', 'SEVEN_DAY_THREAD_ARCHIVE', 'SOUNDBOARD', 'THREE_DAY_THREAD_ARCHIVE', 'TICKETED_EVENTS_ENABLED', 'VANITY_URL', 'VERIFIED', 'VIP_REGIONS']
  assert.ok(many.join(', ').length > 450)
  const { client, guild } = setup(undefined, { features: many })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: [...many, 'WELCOME_SCREEN_ENABLED'] }))
  countedAudit(guild, () => [{ at: T0, user_id: '401', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [] }], [])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent.length, 1)
  assert.equal(fieldsOf(send.sent[0])['Features ⚠ WARNING: This isn\'t changed very often!'], '► Added: **WELCOME_SCREEN_ENABLED**\n► Removed: **None**')
})

// A role's second and third colours, flags and position are not shown, but the event's copy has them:
// with an emoji change (no key), an entry changing one it shows unchanged is not for it.
for (const [label, bChanges] of [
  ['only the second colour', [{ key: 'colors', old_value: colors(255), new_value: colors(255, 0xff0000) }]],
  ['only the role flags', [{ key: 'flags', old_value: 0, new_value: 1 }]],
  ['only the position', [{ key: 'position', old_value: 1, new_value: 2 }]]
]) {
  test(`credit: a role emoji change is not credited to a later edit of ${label} by someone else`, async () => {
    const { client, guild } = setup()
    client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255), flags: 0 }) })
    const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255), flags: 0, unicode_emoji: '🔥' }) }))
    const a = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [] }
    const b = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: bChanges }
    fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
    assert.equal(fieldsOf(send.sent[0])['Unicode Emoji'], 'Now: 🔥\nWas: None')
    assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
  })
}

// B edited only the second colour 1 s before A's emoji change, and A's entry is late: the first look
// sees only B's entry, which is not this one, so the bot looks again.
test('credit: a role emoji change whose entry is late is not credited to an earlier second-colour edit', async () => {
  const { client, guild } = setup()
  client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255, 0xff0000) }) })
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255, 0xff0000), unicode_emoji: '🔥' }) }))
  const b = { at: T0 - 1000, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'colors', old_value: colors(255), new_value: colors(255, 0xff0000) }] }
  const a = { at: T0 - 50, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [] }
  fakeAudit(guild, clock => clock >= T0 + 500 ? [a, b] : [b], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

// A changes the main colour and A's entry is late; B changes only the second colour 1 s later. B's
// colors entry still carries the main colour A set, but does not change it.
test('credit: a main-colour change is not credited to a later edit of only the second colour', async () => {
  const { client, guild } = setup()
  client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255) }) })
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 0x123456, colors: colors(0x123456) }) }))
  const a = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'colors', old_value: colors(255), new_value: colors(0x123456) }] }
  const b = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'colors', old_value: colors(0x123456), new_value: colors(0x123456, 0xff0000) }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.equal(fieldsOf(send.sent[0]).Color, 'Now: #123456\nWas: #0000ff')
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

// If Discord logs the emoji as unicode_emoji, a later emoji change by someone else has another value.
test('credit: a role emoji change is not credited to a later unicode_emoji entry with another emoji', async () => {
  const { client, guild } = setup()
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, unicode_emoji: '🔥' }) }))
  const a = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'unicode_emoji', new_value: '🔥' }] }
  const b = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'unicode_emoji', old_value: '🔥', new_value: '🌊' }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

// The same for a server's features, if Discord logs them.
test('credit: a features change is not credited to a later features entry with other features', async () => {
  const { client, guild } = setup(undefined, { features: ['NEWS'] })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['COMMUNITY', 'NEWS'] }))
  const a = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'features', old_value: ['NEWS'], new_value: ['NEWS', 'COMMUNITY'] }] }
  const b = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'features', old_value: ['COMMUNITY', 'NEWS'], new_value: ['NEWS'] }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent[0].embeds[0].author.name, 'name401')
})

// A turns NSFW on, C off, B on again; B's entry is late. A's entry has B's value, but is older than the
// window.
test('credit: a channel change is not credited to an entry for the same change older than 3 s', async () => {
  const { client, guild } = setup()
  client.actions.ChannelUpdate.handle(rawChannel({ nsfw: false }))
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ nsfw: true }))
  const a = { at: T0 - 3500, user_id: '401', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'nsfw', old_value: false, new_value: true }] }
  const b = { at: T0 - 50, user_id: '402', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'nsfw', old_value: false, new_value: true }] }
  fakeAudit(guild, clock => clock >= T0 + 500 ? [b, a] : [a], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 402/)
})

// An entry that fits in every respect but its age is not this change: without one, a channel update is
// logged as unknown, a role update with an unknown perpetrator, and a server update not at all.
test('an entry older than the 3 s window is not taken, for channel, role and server updates', async () => {
  const stale = { at: T0 - 3500, user_id: '401' }
  {
    const { client, guild } = setup()
    const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'alpha', permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }] }))
    countedAudit(guild, () => [{ ...stale, action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'name', old_value: 'general', new_value: 'alpha' }] }], [])
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.match(idOf(send.sent[0]), /User = Unknown, no audit log entry/)
  }
  {
    const { client, guild } = setup()
    const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Moderators', { color: 255 }) }))
    countedAudit(guild, () => [{ ...stale, action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'name', old_value: 'Mods', new_value: 'Moderators' }] }], [])
    const send = recorder()
    await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
    assert.match(idOf(send.sent[0]), /Perpetrator = Unknown/)
  }
  {
    const { client, guild } = setup()
    const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'X' }))
    countedAudit(guild, () => [{ ...stale, action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'G', new_value: 'X' }] }], [])
    const send = recorder()
    await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
    assert.equal(send.sent.length, 0)
  }
})

// A renames the server to X (entry late); B tries Y and sets X back. B's revert has X as its new value,
// but its old value (Y) is not what the server had (G).
test('credit: a server rename is not credited to someone else\'s quick revert to the same name', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'X' }))
  const a = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'G', new_value: 'X' }] }
  const b1 = { at: T0 + 500, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'X', new_value: 'Y' }] }
  const b2 = { at: T0 + 1500, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'name', old_value: 'Y', new_value: 'X' }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b2, b1, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent[0].embeds[0].author.name, 'name401')
})

// The same quick revert for a role and a channel setting.
test('credit: a role or channel rename is not credited to someone else\'s quick revert to the same name', async () => {
  {
    const { client, guild } = setup()
    const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'X', { color: 255 }) }))
    const a = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'name', old_value: 'Mods', new_value: 'X' }] }
    const b = { at: T0 + 1500, user_id: '402', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'name', old_value: 'Y', new_value: 'X' }] }
    fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
    assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
  }
  {
    const { client, guild } = setup()
    const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'x', permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }] }))
    const a = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'name', old_value: 'general', new_value: 'x' }] }
    const b = { at: T0 + 1500, user_id: '402', action_type: AuditLogEvent.ChannelUpdate, target_id: '600', changes: [{ key: 'name', old_value: 'y', new_value: 'x' }] }
    fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.match(idOf(send.sent[0]), /User = 401/)
  }
})

// Two channels may share a name: the server's channels are compared by id, and shown by name.
test('a server channel setting moved to another channel with the same name is logged, and matched by id', async () => {
  const { client, guild } = setup([rawChannel({ id: '601', name: 'rules' }), rawChannel({ id: '602', name: 'rules' })], { rules_channel_id: '601' })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', rules_channel_id: '602' }))
  const a = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'rules_channel_id', old_value: '601', new_value: '602' }] }
  // someone moves it back to the first channel called rules
  const b = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'rules_channel_id', new_value: '601' }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(fieldsOf(send.sent[0])['Rules Channel Location'], '► Now: **rules**\n► Was: **rules**')
  assert.equal(send.sent[0].embeds[0].author.name, 'name401')
})

// Once Discord has sent the widget settings, a widget channel of null is known: none.
test('credit: a features change holds a known empty widget channel against a later change of it', async () => {
  const { client, guild } = setup(undefined, { widget_enabled: true, widget_channel_id: null })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['AUTO_MODERATION'], widget_enabled: true, widget_channel_id: null }))
  const c = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'widget_channel_id', new_value: '601' }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [c] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent.length, 0)
})

// Boost perks have no entry: the bot looks once. Any other feature may be a moderator's, and keeps the
// second look.
test('a features change of only boost perks looks once for an entry; any other feature looks twice', async () => {
  for (const [features, looks] of [[['ANIMATED_ICON', 'BANNER'], 1], [['ANIMATED_ICON', 'COMMUNITY'], 2], [['AUTO_MODERATION'], 2]]) {
    const { client, guild } = setup()
    const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features }))
    const calls = countedAudit(guild, () => [], [])
    const send = recorder()
    await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
    assert.equal(calls.length, looks, features.join())
    assert.equal(send.sent.length, 0)
  }
  // a perk removed counts too, and a perk changed with a setting keeps the second look
  const { client, guild } = setup(undefined, { features: ['BANNER'] })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: [] }))
  const calls = countedAudit(guild, () => [], [])
  await load('guildUpdate').createHandler(deps(recorder(), { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(calls.length, 1)
  const [oldGuild2, newGuild2] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['BANNER'], name: 'Y' }))
  const calls2 = countedAudit(guild, () => [], [])
  await load('guildUpdate').createHandler(deps(recorder(), { now: () => T0 }))(oldGuild2, newGuild2)
  assert.equal(calls2.length, 2)
})

// A creates an overwrite that allows View Channel (entry late); B removes it and creates it again with
// nothing set. Discord leaves the allow out of B's entry (or sends it without a value), read as none,
// so it does not fit A's.
test('credit: a created overwrite is not credited to a later create of it whose entry leaves the allow out', async () => {
  const { client, guild } = setup([rawChannel()])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: '0' }] }))
  const a = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteCreate, target_id: '600', options: mods, changes: [{ key: 'id', new_value: '500' }, { key: 'type', new_value: 0 }, { key: 'allow', new_value: String(P.ViewChannel) }, { key: 'deny', new_value: '0' }] }
  for (const allow of [[], [{ key: 'allow' }]]) {
    const b = { at: T0 + 1500, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteCreate, target_id: '600', options: mods, changes: [{ key: 'id', new_value: '500' }, { key: 'type', new_value: 0 }, ...allow] }
    fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.match(idOf(send.sent[0]), /User = 401/)
  }
})

// A colour change of a gradient role, logged under colors with the second colour unchanged, is credited.
test('a main-colour change of a gradient role is credited to its colors entry', async () => {
  const { client, guild } = setup()
  client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255, 0xff0000) }) })
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 0x123456, colors: colors(0x123456, 0xff0000) }) }))
  fakeAudit(guild, () => [{ at: T0, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes: [{ key: 'colors', old_value: colors(255, 0xff0000), new_value: colors(0x123456, 0xff0000) }] }], [T0 + 10])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

// Each server setting not shown, on real objects: changed with the features, the entry with its key is
// for it; repeated unchanged, an entry changing it is not.
for (const [field, key, v0, v1] of [
  ['banner', 'banner_hash', 'b0', 'b1'],
  ['vanity_url_code', 'vanity_url_code', 'old', 'new'],
  ['system_channel_flags', 'system_channel_flags', 4, 5],
  ['premium_progress_bar_enabled', 'premium_progress_bar_enabled', false, true],
  ['safety_alerts_channel_id', 'safety_alerts_channel_id', '601', '602'],
  ['discovery_splash', 'discovery_splash_hash', 'd0', 'd1'],
  ['owner_id', 'owner_id', '700', '701'],
  ['widget_channel_id', 'widget_channel_id', '601', '602']
]) {
  test(`a features change with ${field}: its entry is credited when it changed, and held when it did not`, async () => {
    {
      const { client, guild } = setup(undefined, { [field]: v0 })
      const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['AUTO_MODERATION'], [field]: v1 }))
      fakeAudit(guild, () => [{ at: T0, user_id: '401', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key, old_value: v0, new_value: v1 }] }], [T0 + 10])
      const send = recorder()
      await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
      assert.equal(send.sent[0]?.embeds[0].author.name, 'name401')
    }
    {
      const { client, guild } = setup(undefined, { [field]: v0 })
      const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['AUTO_MODERATION'], [field]: v0 }))
      fakeAudit(guild, () => [{ at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key, old_value: v0, new_value: v1 }] }], [T0 + 10, T0 + 3010])
      const send = recorder()
      await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
      assert.equal(send.sent.length, 0)
    }
  })
}

// review round 5

// A (401) makes a change and Discord writes A's entry late. C reverts it, and B makes the same change
// again 1.5 s after A, together with a setting A's event shows unchanged. B's entry fits A's change by
// the shared key, but it changes a setting that did not change in A's event, so it is not A's.
const lateA = (a, b) => clock => clock >= T0 + 2000 ? [b, a] : []
const entryOf = (at, userId, action, target, changes) => ({ at, user_id: userId, action_type: action, target_id: target, changes })
for (const [label, extra, unchangedOf, firstLook] of [
  ['hoist', { key: 'hoist', old_value: false, new_value: true }, r => r.hoist],
  ['the permissions', { key: 'permissions', old_value: '0', new_value: String(P.KickMembers) }, r => r.permissions.bitfield],
  ['hoist, with both entries seen on the first look', { key: 'hoist', old_value: false, new_value: true }, r => r.hoist, true]
]) {
  test(`credit: a role rename is not credited to a later rename that also changed ${label}`, async () => {
    const { client, guild } = setup()
    const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'X', { color: 255 }) }))
    assert.equal(unchangedOf(oldRole), unchangedOf(role), 'the event shows it unchanged')
    const a = entryOf(T0 - 100, '401', AuditLogEvent.RoleUpdate, '500', [{ key: 'name', old_value: 'Mods', new_value: 'X' }])
    const b = entryOf(T0 + 1500, '402', AuditLogEvent.RoleUpdate, '500', [{ key: 'name', old_value: 'Mods', new_value: 'X' }, extra])
    fakeAudit(guild, firstLook ? () => [b, a] : lateA(a, b), [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
    assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
  })
}

test('credit: a channel rename is not credited to a later rename that also turned NSFW on', async () => {
  const { client, guild } = setup([rawChannel()])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'x' }))
  assert.equal(old.nsfw, updated.nsfw)
  const a = entryOf(T0 - 100, '401', AuditLogEvent.ChannelUpdate, '600', [{ key: 'name', old_value: 'general', new_value: 'x' }])
  const b = entryOf(T0 + 1500, '402', AuditLogEvent.ChannelUpdate, '600', [{ key: 'name', old_value: 'general', new_value: 'x' }, { key: 'nsfw', old_value: false, new_value: true }])
  fakeAudit(guild, lateA(a, b), [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// Discord left the old values out of both entries.
test('credit: a channel topic is not credited to a later entry setting the same topic and slow mode', async () => {
  const { client, guild } = setup([rawChannel()])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ topic: 'rules' }))
  assert.equal(old.rateLimitPerUser, updated.rateLimitPerUser)
  const a = entryOf(T0 - 100, '401', AuditLogEvent.ChannelUpdate, '600', [{ key: 'topic', new_value: 'rules' }])
  const b = entryOf(T0 + 1500, '402', AuditLogEvent.ChannelUpdate, '600', [{ key: 'topic', new_value: 'rules' }, { key: 'rate_limit_per_user', new_value: 10 }])
  fakeAudit(guild, lateA(a, b), [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})

test('credit: a server rename is not credited to a later rename that also changed the AFK timeout', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'X', afk_timeout: 300 }))
  assert.equal(oldGuild.afkTimeout, newGuild.afkTimeout)
  const a = entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'name', old_value: 'G', new_value: 'X' }])
  const b = entryOf(T0 + 1500, '402', AuditLogEvent.GuildUpdate, '100', [{ key: 'name', old_value: 'G', new_value: 'X' }, { key: 'afk_timeout', old_value: 300, new_value: 900 }])
  fakeAudit(guild, lateA(a, b), [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent[0].embeds[0].author.name, 'name401')
})

// If Discord lists a setting it did not change (old and new the same), the entry is still this one.
for (const [label, noOp] of [
  ['hoist', { key: 'hoist', old_value: false, new_value: false }],
  ['the permissions', { key: 'permissions', old_value: '0', new_value: '0' }],
  ['the colour', { key: 'color', old_value: 255, new_value: 255 }],
  ['the position', { key: 'position', old_value: 1, new_value: 1 }]
]) {
  test(`a role emoji change is credited to its entry, which also lists ${label} unchanged`, async () => {
    const { client, guild } = setup()
    const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, unicode_emoji: '🔥' }) }))
    fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.RoleUpdate, '500', [{ key: 'unicode_emoji', new_value: '🔥' }, noOp])], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
    assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
  })
}
for (const [label, noOp] of [
  ['the name', { key: 'name', old_value: 'G', new_value: 'G' }],
  ['the system channel flags', { key: 'system_channel_flags', old_value: 0, new_value: 0 }]
]) {
  test(`a server features change is credited to its entry, which lists only ${label} unchanged`, async () => {
    const { client, guild } = setup(undefined, { system_channel_flags: 0 })
    const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['INVITES_DISABLED'], system_channel_flags: 0 }))
    fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [noOp])], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
    assert.equal(send.sent[0]?.embeds[0].author.name, 'name401')
  })
}

// On a boosted server the gateway's features include those of its boost level, which the list Discord
// logs may not: a features entry is matched by what it added and removed, not by its lists.
const PERKS = ['ANIMATED_ICON', 'BANNER', 'INVITE_SPLASH', 'ROLE_ICONS']
for (const [label, before, after, extra, entryChanges] of [
  ['Community turned on, boosted, the entry with its settings and the logged lists', PERKS, [...PERKS, 'COMMUNITY', 'NEWS'], { rules_channel_id: '601', explicit_content_filter: 2 },
    [{ key: 'rules_channel_id', new_value: '601' }, { key: 'explicit_content_filter', old_value: 0, new_value: 2 }, { key: 'features', old_value: [], new_value: ['COMMUNITY', 'NEWS'] }]],
  ['Community turned on, boosted, the entry without features', PERKS, [...PERKS, 'COMMUNITY', 'NEWS'], { rules_channel_id: '601', explicit_content_filter: 2 },
    [{ key: 'rules_channel_id', new_value: '601' }, { key: 'explicit_content_filter', old_value: 0, new_value: 2 }]],
  ['invites paused, boosted, the logged lists', PERKS, [...PERKS, 'INVITES_DISABLED'], {}, [{ key: 'features', old_value: [], new_value: ['INVITES_DISABLED'] }]],
  ['invites paused, boosted, only the new logged list', PERKS, [...PERKS, 'INVITES_DISABLED'], {}, [{ key: 'features', new_value: ['INVITES_DISABLED'] }]],
  ['invites resumed, boosted, the logged lists', [...PERKS, 'INVITES_DISABLED'], PERKS, {}, [{ key: 'features', old_value: ['INVITES_DISABLED'], new_value: [] }]],
  ['invites paused, not boosted', [], ['INVITES_DISABLED'], {}, [{ key: 'features', old_value: [], new_value: ['INVITES_DISABLED'] }]]
]) {
  test(`a server features change is credited to its entry: ${label}`, async () => {
    const { client, guild } = setup(undefined, { premium_tier: before.length ? 2 : 0, features: before, rules_channel_id: null, explicit_content_filter: 0 })
    const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', premium_tier: before.length ? 2 : 0, features: after, rules_channel_id: null, explicit_content_filter: 0, ...extra }))
    fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', entryChanges)], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
    assert.equal(send.sent[0]?.embeds[0].author.name, 'name401')
  })
}

// Discord can change permissions on its side without an update the bot sees (as when it split Pin
// Messages from Manage Messages), so the bot's copy of the old bit field can be stale. The entry's old
// value is Discord's.
const stale = String(P.ManageMessages)
const migrated = String(P.ManageMessages | P.PinMessages)
test('credit: a role permission grant is credited to its entry, though the bot\'s copy of the old permissions is stale', async () => {
  const { client, guild } = setup()
  client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, permissions: stale }) })
  const granted = String(P.ManageMessages | P.PinMessages | P.BanMembers)
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, permissions: granted }) }))
  fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.RoleUpdate, '500', [{ key: 'permissions', old_value: migrated, new_value: granted }])], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

test('credit: an overwrite change is credited to its entry, though the bot\'s copy of the old allow is stale', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }] })])
  const allowed = String(P.ManageMessages | P.PinMessages | P.AttachFiles)
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: allowed, deny: '0' }] }))
  fakeAudit(guild, () => [{ ...entryOf(T0 - 100, '401', AuditLogEvent.ChannelOverwriteUpdate, '600', [{ key: 'allow', old_value: migrated, new_value: allowed }]), options: mods }], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// Features only Discord sets have no entry, so the bot looks once.
test('a features change of only ENHANCED_ROLE_COLORS, GUILD_TAGS or PIN_PERMISSION_MIGRATION_COMPLETE looks once', async () => {
  for (const features of [['ENHANCED_ROLE_COLORS'], ['GUILD_TAGS'], ['PIN_PERMISSION_MIGRATION_COMPLETE'], ['ROLE_ICONS', 'ENHANCED_ROLE_COLORS']]) {
    const { client, guild } = setup()
    const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features }))
    const calls = countedAudit(guild, () => [], [])
    await load('guildUpdate').createHandler(deps(recorder(), { now: () => T0 }))(oldGuild, newGuild)
    assert.equal(calls.length, 1, features.join())
  }
})

// review round 6

// Discord added Pin Messages to the overwrite on its side, without an update the bot saw. A moderator
// then removes the overwrite: Discord's delete entry lists the allow Discord had, with more bits than the
// bot's copy.
test('credit: an overwrite removal is credited to its entry, though the bot\'s copy of the allow is stale', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  const entry = { at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteDelete, target_id: '600', options: mods, changes: [{ key: 'id', old_value: '500' }, { key: 'type', old_value: 0 }, { key: 'allow', old_value: migrated }, { key: 'deny', old_value: '0' }] }
  fakeAudit(guild, () => [entry], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0])['Overwrite Removed'], 'For: role Mods')
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// Each side of a delete entry must have every bit the bot's copy had: A (401) removes an overwrite that
// denied Send Messages, and A's entry is late; B's (402) 1 s later removes the same overwrite, re-created
// without the deny.
test('credit: an overwrite removal is not credited to a later removal of it without the deny it had', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: String(P.SendMessages) }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  const removal = (at, userId, deny) => ({ at, user_id: userId, action_type: AuditLogEvent.ChannelOverwriteDelete, target_id: '600', options: mods, changes: [{ key: 'id', old_value: '500' }, { key: 'type', old_value: 0 }, { key: 'allow', old_value: String(P.ViewChannel) }, { key: 'deny', old_value: deny }] })
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [removal(T0 + 1000, '402', '0'), removal(T0 - 100, '401', String(P.SendMessages))] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// A (401) removes the Mods overwrite, and A's entry is late; B (402) removes the member overwrite 1 s
// later, which this event still shows. B's entry has the member overwrite's allow and deny as the bot's
// copy had them, but it is not for an overwrite this event removed.
test('credit: an overwrite removal is not credited to a later removal of another overwrite', async () => {
  const member = { id: '400', type: 1, allow: String(P.ViewChannel), deny: '0' }
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: '0' }, member] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [member] }))
  const b = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteDelete, target_id: '600', options: { id: '400', type: '1' }, changes: [{ key: 'id', old_value: '400' }, { key: 'type', old_value: 1 }, { key: 'allow', old_value: String(P.ViewChannel) }, { key: 'deny', old_value: '0' }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0])['Overwrite Removed'], 'For: role Mods')
  assert.doesNotMatch(idOf(send.sent[0]), /User = 402/)
})

// Channel settings are compared as shown: a region reset to automatic, in Discord's documented shape
// (new_value left out for null), and a video quality change from a copy that never had the mode (null),
// whose entry's old value is 1 (automatic).
const rawVoice = (extra = {}) => ({ id: '610', type: 2, guild_id: '100', name: 'Voice', position: 4, nsfw: false, rate_limit_per_user: 0, bitrate: 64000, user_limit: 0, rtc_region: null, permission_overwrites: [], ...extra })
test('a voice region reset to automatic and a first video quality change are credited to their entries', async () => {
  for (const [before, after, change] of [
    [{ rtc_region: 'rotterdam' }, { rtc_region: null }, { key: 'rtc_region', old_value: 'rotterdam' }],
    [{}, { video_quality_mode: 2 }, { key: 'video_quality_mode', old_value: 1, new_value: 2 }]
  ]) {
    const { client, guild } = setup([rawVoice(before)])
    const { old, updated } = client.actions.ChannelUpdate.handle(rawVoice(after))
    fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.ChannelUpdate, '610', [change])], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.match(idOf(send.sent[0]), /User = 401/, change.key)
  }
})

// Discord leaves a new value out when it is the default; for the channel type that is 0 (text), as the
// shown text of slow mode, bitrate and the rest reads a missing value as theirs.
test('an announcement channel turned into a text channel is credited to an entry that leaves the new type out', async () => {
  const { client, guild } = setup([rawChannel({ type: 5 })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ type: 0 }))
  fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.ChannelUpdate, '600', [{ key: 'type', old_value: 5 }])], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0]).Type, 'Now: Text channel\nWas: Announcement channel')
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// fitsSetting compares an old value only when the entry has one.
test('a channel rename is credited to an entry with the new name and no old one', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'alpha', permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }] }))
  fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.ChannelUpdate, '600', [{ key: 'name', new_value: 'alpha' }])], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0]).Name, 'Now: alpha\nWas: general')
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// The second colour is not shown, so a `colors` key for it alone is optional: it is not a key of this
// event, which a rename's entry must have. A (401) renames the role and sets its second colour, and A's
// entry is late; B's entry (402) 1 s later has only the same second-colour change.
test('credit: a role rename with a second-colour change is not credited to a later entry with only that colour change', async () => {
  const { client, guild } = setup()
  client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255) }) })
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'X', { color: 255, colors: colors(255, 0xff0000) }) }))
  const a = entryOf(T0 - 100, '401', AuditLogEvent.RoleUpdate, '500', [{ key: 'name', old_value: 'Mods', new_value: 'X' }, { key: 'colors', old_value: colors(255), new_value: colors(255, 0xff0000) }])
  const b = entryOf(T0 + 1000, '402', AuditLogEvent.RoleUpdate, '500', [{ key: 'colors', old_value: colors(255), new_value: colors(255, 0xff0000) }])
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.equal(fieldsOf(send.sent[0]).Name, 'Now: X\nWas: Mods')
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

// A held setting listed unchanged with no new value (Discord's shape for its default) is a no-op: its
// missing value is read as the default, for a role's hoist and a server's settings not shown.
test('a role rename is credited to its entry, which lists hoist unchanged at its default with no new value', async () => {
  const { client, guild } = setup()
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'X', { color: 255 }) }))
  fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.RoleUpdate, '500', [{ key: 'name', old_value: 'Mods', new_value: 'X' }, { key: 'hoist', old_value: false }])], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

for (const change of [{ key: 'premium_progress_bar_enabled', old_value: false, new_value: false }, { key: 'system_channel_flags', old_value: 0, new_value: 0 }]) {
  test(`a server rename is credited to its entry, which lists ${change.key} at its default though the server never sent it`, async () => {
    const { client, guild } = setup()
    const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'New' }))
    assert.equal(newGuild.premiumProgressBarEnabled ?? null, null)
    assert.equal(newGuild.systemChannelFlags?.bitfield ?? null, null)
    fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'name', old_value: 'G', new_value: 'New' }, change])], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
    assert.equal(send.sent[0].embeds[0].author.name, 'name401')
  })
}

// The guild create carried no widget settings (discord.js keeps null). From null to on, the widget is
// shown only when the entry for the update turns it on: a widget that was already on is not shown as
// just enabled (see 'a rename on a server whose widget was already on').
function widgetOnAfterStart (client, extra = {}) {
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', widget_enabled: true, widget_channel_id: null, ...extra }))
  assert.equal(oldGuild.widgetEnabled, null)
  return [oldGuild, newGuild]
}
// The options of each lookup, with the real findAuditEntry.
const lookups = () => {
  const calls = []
  const findEntry = (guild, opts, logger) => { calls.push(opts); return findAuditEntry(guild, opts, logger) }
  return { calls, findEntry }
}
test('server: the first widget toggle after a start is shown when its entry turns the widget on', async () => {
  for (const change of [{ key: 'widget_enabled', old_value: false, new_value: true }, { key: 'widget_enabled', new_value: true }]) {
    const { client, guild } = setup()
    const [oldGuild, newGuild] = widgetOnAfterStart(client)
    fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [change])], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
    assert.deepEqual(fieldsOf(send.sent[0]), { 'Widget Enabled': '► Now: **Enabled**\n► Was: **Disabled**' }, JSON.stringify(change))
    assert.equal(send.sent[0].embeds[0].author.name, 'name401')
  }
})

test('server: a widget from null to on with no entry turning it on is not logged, after a second look', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = widgetOnAfterStart(client)
  const calls = countedAudit(guild, () => [], [])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(calls.length, 2)
  assert.equal(send.sent.length, 0)

  // Entries in the window that do not turn the widget on are not this one: the widget channel set (not
  // known while the widget was not), or the widget listed on to on.
  const entries = [
    entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_channel_id', new_value: '600' }]),
    entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_enabled', old_value: true, new_value: true }]),
    entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_enabled', old_value: true, new_value: false }]),
    // nor one with only settings it leaves as they are: with nothing else changed, the entry must turn
    // the widget on
    entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'name', old_value: 'G', new_value: 'G' }]),
    entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_channel_id', new_value: null }])
  ]
  const { calls: looked, findEntry } = lookups()
  fakeAudit(guild, () => [], [T0 + 10, T0 + 3010])
  await load('guildUpdate').createHandler(deps(send, { now: () => T0, findEntry }))(oldGuild, newGuild)
  for (const e of entries) assert.equal(looked[0].matches(pageOf(guild, [e]).entries.first()), false, JSON.stringify(e.changes))
  assert.equal(send.sent.length, 0)
})

test('server: a rename after a start, whose entry lists the widget on to on, shows only the name', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = widgetOnAfterStart(client, { name: 'New' })
  fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'name', old_value: 'G', new_value: 'New' }, { key: 'widget_enabled', old_value: true, new_value: true }])], [T0 + 10, T0 + 3010])
  const { calls, findEntry } = lookups()
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0, findEntry }))(oldGuild, newGuild)
  assert.deepEqual(Object.keys(fieldsOf(send.sent[0])), ['Name'])
  assert.equal(send.sent[0].embeds[0].author.name, 'name401')
  // The widget key is optional with the name changed: an entry with only it is not for this rename.
  assert.equal(calls[0].matches(pageOf(guild, [entryOf(T0, '402', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_enabled', old_value: false, new_value: true }])]).entries.first()), false)
})

test('server: a rename after a start, whose entry also turns the widget on, shows both', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = widgetOnAfterStart(client, { name: 'New' })
  fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'name', old_value: 'G', new_value: 'New' }, { key: 'widget_enabled', old_value: false, new_value: true }])], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.deepEqual(fieldsOf(send.sent[0]), { Name: '► Now: **New**\n► Was: **G**', 'Widget Enabled': '► Now: **Enabled**\n► Was: **Disabled**' })
})

test('server: a known widget turned off shows it was on', async () => {
  const { client, guild } = setup(undefined, { widget_enabled: true, widget_channel_id: null })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', widget_enabled: false, widget_channel_id: null }))
  fakeAudit(guild, () => [entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_enabled', old_value: true, new_value: false }])], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.deepEqual(fieldsOf(send.sent[0]), { 'Widget Enabled': '► Now: **Disabled**\n► Was: **Enabled**' })
})

// A create entry's side Discord sent as null is none, as one it left out.
test('a created overwrite is credited to its entry, which lists the deny as null', async () => {
  const { client, guild } = setup([rawChannel()])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: '0' }] }))
  fakeAudit(guild, () => [{ at: T0 - 100, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteCreate, target_id: '600', options: mods, changes: [{ key: 'allow', new_value: String(P.ViewChannel) }, { key: 'deny', new_value: null }] }], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// review round 7

// The update that first carries the widget settings (the first after a start) holds them by their new
// value: A (401) renames the server, and that update carries the widget off with no channel; A's entry is
// late. C reverts the name, and B (402) renames it again, turning the widget on or setting a widget
// channel in the same save. B's entry fits on the name, but this update shows the widget off with no
// channel.
for (const [label, change] of [['turns the widget on', { key: 'widget_enabled', old_value: false, new_value: true }], ['sets a widget channel', { key: 'widget_channel_id', new_value: '651' }]]) {
  test(`credit: a server rename whose update carries the widget settings is not credited to a later rename that ${label}`, async () => {
    const { client, guild } = setup()
    const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'X', widget_enabled: false, widget_channel_id: null }))
    assert.equal(oldGuild.widgetEnabled, null)
    const a = entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'name', old_value: 'G', new_value: 'X' }])
    const b = entryOf(T0 + 1500, '402', AuditLogEvent.GuildUpdate, '100', [{ key: 'name', old_value: 'G', new_value: 'X' }, change])
    fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
    assert.equal(send.sent[0].embeds[0].author.name, 'name401')
  })
}
// ...and the widget turned on from null with no channel is not credited to B's later entry that turns it
// on and also sets a widget channel.
test('credit: the widget turned on from null with no channel is not credited to a later entry that also sets a widget channel', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = widgetOnAfterStart(client)
  const a = entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_enabled', old_value: false, new_value: true }])
  const b = entryOf(T0 + 1500, '402', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_enabled', old_value: false, new_value: true }, { key: 'widget_channel_id', new_value: '651' }])
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent[0].embeds[0].author.name, 'name401')
})

// A delete entry with the overwrite's sides as the bot's copy had them wins over one with more bits: A
// (401) removes the Mods overwrite, and A's entry is late; B (402) re-creates it with one more allow bit
// and removes it. B's entry fits only as a stale copy, so it is not taken while A's comes within the wait,
// whether B's is already in the page on the first look or comes with A's on the second.
const removalOf = (at, userId, allow, deny = '0') => ({ at, user_id: userId, action_type: AuditLogEvent.ChannelOverwriteDelete, target_id: '600', options: mods, changes: [{ key: 'id', old_value: '500' }, { key: 'type', old_value: 0 }, { key: 'allow', old_value: allow }, { key: 'deny', old_value: deny }] })
for (const [label, b, visible] of [
  ['comes with it on the second look', removalOf(T0 + 1500, '402', String(P.ViewChannel | P.SendMessages | P.EmbedLinks)), (a, b) => clock => clock >= T0 + 2000 ? [b, a] : []],
  ['is in the page on the first look', removalOf(T0 + 5, '402', String(P.ViewChannel | P.SendMessages | P.EmbedLinks)), (a, b) => clock => clock >= T0 + 2000 ? [b, a] : [b]]
]) {
  test(`credit: an overwrite removal is credited to its exact entry over a later one with more bits that ${label}`, async () => {
    const { client, guild } = setup()
    const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
    const a = removalOf(T0 - 100, '401', String(P.ViewChannel | P.SendMessages))
    const calls = countedAudit(guild, visible(a, b), [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.match(idOf(send.sent[0]), /User = 401/)
    assert.equal(calls.length, 2)
  })
}
// A removal whose only entry has more bits than the bot's copy (a stale copy) is still credited to it, on
// the second look.
test('credit: an overwrite removal whose only entry has more bits than the bot\'s copy is credited on the second look', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  const calls = countedAudit(guild, () => [removalOf(T0 - 100, '401', migrated)], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
  assert.equal(calls.length, 2)
})

// A removal whose only entry lacks a bit the bot's copy had (here the deny) is not credited to it, not
// even as a fallback: it is a removal of the overwrite re-created with fewer bits.
test('credit: an overwrite removal is not credited to its only entry, which lacks the deny the bot\'s copy had', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: String(P.SendMessages) }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  fakeAudit(guild, () => [removalOf(T0 - 100, '402', String(P.ViewChannel))], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /Unknown/)
})
// The fallback is taken on the second look, from every entry that fits with a stale copy by then: not an
// older one seen on the first look (402's, 2.5 s before the event, a removal of the same overwrite before
// it was re-created), when the event's own (401), closer to the event, comes on the second.
test('credit: a stale-copy removal is credited to a fitting entry that comes on the second look, not an older one seen on the first', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  const [older, own] = [removalOf(T0 - 2500, '402', migrated), removalOf(T0 - 100, '401', migrated)]
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [own, older] : [older], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// Each colour of a colours entry with old colours must be as the bot's copy had it: A (401) makes a
// gradient, setting the main colour and a second one; C reverts only the main colour, and B (402) sets
// it again. B's entry lists the second colour as already set, which A's event shows it was not.
test('credit: a gradient made by A is not credited to B, who later set only the main colour again', async () => {
  const { client, guild } = setup()
  client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255) }) })
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 0xff0000, colors: colors(0xff0000, 0x0000ff) }) }))
  const a = entryOf(T0 - 100, '401', AuditLogEvent.RoleUpdate, '500', [{ key: 'color', old_value: 255, new_value: 0xff0000 }, { key: 'colors', old_value: colors(255), new_value: colors(0xff0000, 0x0000ff) }])
  const b = entryOf(T0 + 1500, '402', AuditLogEvent.RoleUpdate, '500', [{ key: 'color', old_value: 255, new_value: 0xff0000 }, { key: 'colors', old_value: colors(255, 0x0000ff), new_value: colors(0xff0000, 0x0000ff) }])
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

// The server's fields are built from the copies at the event, before the wait: a channel in a field is
// named as it was then, though renamed during the wait.
test('server: a channel in a field is named as it was at the event, though renamed during the wait', async () => {
  const rules = { id: '652', type: 0, guild_id: '100', name: 'updates', position: 10, permission_overwrites: [] }
  const { client, guild } = setup([rawChannel(), rules], { rules_channel_id: null })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', rules_channel_id: '652' }))
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'rules_channel_id', new_value: '652' }])] : [], [T0 + 10, T0 + 3010])
  const wait = async () => { client.actions.ChannelUpdate.handle({ ...rules, name: 'renamed' }) }
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0, wait }))(oldGuild, newGuild)
  assert.equal(guild.channels.cache.get('652').name, 'renamed')
  assert.equal(fieldsOf(send.sent[0])['Rules Channel Location'], '► Now: **updates**\n► Was: **None**')
})

// The bot's copy of the overwrite's allow lacks Pin Messages (Discord added it on its side), and a
// moderator (401) denies Add Reactions: an entry that also lists the allow unchanged, as Discord has it,
// is credited when no entry fits in full, on the second look.
const migratedAllow = { key: 'allow', old_value: migrated, new_value: migrated }
const denied = { key: 'deny', old_value: '0', new_value: String(P.AddReactions) }
const staleOverwrite = () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: migrated, deny: String(P.AddReactions) }] }))
  return { client, guild, old, updated }
}
const overwriteChange = (at, userId, changes) => ({ ...entryOf(at, userId, AuditLogEvent.ChannelOverwriteUpdate, '600', changes), options: mods })
test('credit: an overwrite change is credited to its entry listing a side unchanged that the bot\'s copy has stale, on the second look', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  const calls = countedAudit(guild, () => [overwriteChange(T0 - 100, '401', [migratedAllow, denied])], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
  assert.equal(calls.length, 2)
})
// ...but not over an entry that fits in full: A (401) adds Pin Messages and denies Add Reactions in one
// save, and A's entry is late; C reverts the deny, and B (402) denies it again, with Discord listing the
// allow unchanged. B's entry fits only if the bot's copy were stale.
for (const [label, visible] of [['with it on the second look', (a, b) => clock => clock >= T0 + 2000 ? [b, a] : []], ['on the first look', (a, b) => clock => clock >= T0 + 2000 ? [b, a] : [b]]]) {
  test(`credit: an overwrite change is credited to its full entry over a later one listing a changed side unchanged, ${label}`, async () => {
    const { client, guild, old, updated } = staleOverwrite()
    const a = overwriteChange(T0 - 100, '401', [{ key: 'allow', old_value: stale, new_value: migrated }, denied])
    const b = overwriteChange(T0 + 1000, '402', [migratedAllow, denied])
    fakeAudit(guild, visible(a, b), [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.match(idOf(send.sent[0]), /User = 401/)
  })
}
// ...and an entry must still change a side that changed here: one listing only sides unchanged does not
// fit, even as a fallback, and nor does one listing the allow unchanged where the bot's copy had more bits.
test('credit: an overwrite change entry that changes no side, or lists unchanged a side that lost bits, does not fit', async () => {
  for (const changes of [[migratedAllow], [migratedAllow, { key: 'deny', old_value: String(P.AddReactions), new_value: String(P.AddReactions) }]]) {
    const { client, guild, old, updated } = staleOverwrite()
    fakeAudit(guild, () => [overwriteChange(T0 - 100, '401', changes)], [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.match(idOf(send.sent[0]), /Unknown/, JSON.stringify(changes))
  }

  const second = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: migrated, deny: '0' }] })])
  const changed = second.client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: String(P.AddReactions) }] }))
  fakeAudit(second.guild, () => [overwriteChange(T0 - 100, '401', [{ key: 'allow', old_value: stale, new_value: stale }, denied])], [T0 + 10, T0 + 3010])
  const sent = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(second.client), ...deps(sent, { now: () => T0 }) })(changed.old, changed.updated)
  assert.match(idOf(sent.sent[0]), /Unknown/)
})
// A fallback of one type is not taken over an entry of another type that fits in full: in one save, A
// (401) renames the channel and adds an allow bit and a deny to the Mods overwrite; A's overwrite entry
// never comes. B's (402) later overwrite entry redoes only the deny and lists the allow unchanged, which
// fits only if the bot's copy were stale; A's rename entry fits in full.
test('credit: a channel change is credited to an entry that fits in full over a newer fallback of another type', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'x', permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages | P.AttachFiles), deny: String(P.AddReactions) }] }))
  const allowNow = String(P.ViewChannel | P.SendMessages | P.AttachFiles)
  const a = entryOf(T0 - 100, '401', AuditLogEvent.ChannelUpdate, '600', [{ key: 'name', old_value: 'general', new_value: 'x' }])
  const b = overwriteChange(T0 + 1000, '402', [{ key: 'allow', old_value: allowNow, new_value: allowNow }, denied])
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], Array(8).fill(0).map((_, i) => i < 2 ? T0 + 10 : T0 + 3010))
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// review round 8

// Of the entries that fit only with a stale copy, the one closest to the event is taken, not the newest
// nor the oldest: the bot's copy of the Mods allow lacks Pin Messages, and 402 (2.5 s before the event),
// 401 (the event's own) and 403 (1 s after) each deny Add Reactions with the same entry, listing the allow
// unchanged as Discord has it (the others after someone reverted the deny).
test('credit: of identical stale-copy change entries, the one closest to the event is credited', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  const entries = [overwriteChange(T0 + 1000, '403', [migratedAllow, denied]), overwriteChange(T0 - 100, '401', [migratedAllow, denied]), overwriteChange(T0 - 2500, '402', [migratedAllow, denied])]
  fakeAudit(guild, () => entries, [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})
// The same for removals: the overwrite's copy is stale, and each entry lists the allow with Pin Messages.
test('credit: of identical stale-copy removal entries, the one closest to the event is credited', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  const entries = [removalOf(T0 + 1000, '403', migrated), removalOf(T0 - 100, '401', migrated), removalOf(T0 - 2500, '402', migrated)]
  fakeAudit(guild, () => entries, [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})
// A (401) denies Add Reactions on the Mods overwrite whose allow the bot has stale; Discord lists the
// allow unchanged, so A's entry fits only as a fallback, and it is in the page on the first look. C (403)
// reverts the deny and B (402) denies it again, with an entry identical to A's: A's, closer to the event,
// is credited, not B's, which is newer.
test('credit: a stale-copy change whose entry is on the first look is not credited to a later identical entry', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  const a = overwriteChange(T0 - 100, '401', [migratedAllow, denied])
  const c = overwriteChange(T0 + 500, '403', [migratedAllow, { key: 'deny', old_value: String(P.AddReactions), new_value: '0' }])
  const b = overwriteChange(T0 + 1000, '402', [migratedAllow, denied])
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, c, a] : [a], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})
// Across types too: in one save A (401) denies Add Reactions on the Mods overwrite and removes the
// @everyone one, both copies stale; A's removal entry comes (a fallback), A's change entry never does. B
// (402) later redoes the deny, with an entry that is also a fallback: A's removal, closer to the event, is
// credited, though B's is newer and of the type looked up first.
test('credit: of stale-copy fallbacks of two types, the one closest to the event is credited', async () => {
  const everyone = { id: '100', type: '0', role_name: '@everyone' }
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }, { id: '100', type: 0, allow: stale, deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: migrated, deny: String(P.AddReactions) }] }))
  const a = { ...removalOf(T0 - 100, '401', migrated), options: everyone, changes: [{ key: 'id', old_value: '100' }, { key: 'type', old_value: 0 }, { key: 'allow', old_value: migrated }, { key: 'deny', old_value: '0' }] }
  const b = overwriteChange(T0 + 1000, '402', [migratedAllow, denied])
  const types = countedAudit(guild, () => [b, a], [T0 + 10, T0 + 10, T0 + 3010, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.deepEqual(types, [AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete, AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete])
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// A side listed with the value it has now as the old value, but another as the new one, is not a no-op:
// an entry that turns the (stale) allow back and denies Add Reactions does not fit, even as a fallback.
test('credit: an overwrite change entry whose allow ends at another value does not fit, even as a fallback', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  fakeAudit(guild, () => [overwriteChange(T0 - 100, '401', [{ key: 'allow', old_value: migrated, new_value: stale }, denied])], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /Unknown/)
})

// The update that first carries the widget settings, with a widget channel set (651): the channel is held
// by its new value, so the entry turning the widget on and setting 651 is credited, and a later one that
// turns it on and sets 652 is not.
test('server: the first widget update with a channel is credited to its entry that sets that channel, not one that sets another', async () => {
  const { client, guild } = setup()
  const [oldGuild, newGuild] = widgetOnAfterStart(client, { widget_channel_id: '651' })
  assert.equal(oldGuild.widgetChannelId, null)
  const a = entryOf(T0 - 100, '401', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_enabled', old_value: false, new_value: true }, { key: 'widget_channel_id', new_value: '651' }])
  const b = entryOf(T0 + 1500, '402', AuditLogEvent.GuildUpdate, '100', [{ key: 'widget_enabled', old_value: false, new_value: true }, { key: 'widget_channel_id', old_value: '651', new_value: '652' }])
  for (const visible of [() => [a], clock => clock >= T0 + 2000 ? [b, a] : []]) {
    fakeAudit(guild, visible, [T0 + 10, T0 + 3010])
    const send = recorder()
    await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
    assert.equal(send.sent[0]?.embeds[0].author.name, 'name401')
  }
})

// Every colour's old value is compared, under colors: A (401) sets the main colour and a third one; C
// reverts only the main colour, and B (402) sets it again, listing the third colour as already set.
const colors3 = (primary, secondary, tertiary) => ({ primary_color: primary, secondary_color: secondary, tertiary_color: tertiary })
test('credit: a colour change with a third colour is not credited to a later change listing that colour as already set', async () => {
  const { client, guild } = setup()
  client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors3(255, 0x0000ff, null) }) })
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 0xff0000, colors: colors3(0xff0000, 0x0000ff, 0x00ff00) }) }))
  const a = entryOf(T0 - 100, '401', AuditLogEvent.RoleUpdate, '500', [{ key: 'colors', old_value: colors3(255, 0x0000ff, null), new_value: colors3(0xff0000, 0x0000ff, 0x00ff00) }])
  const b = entryOf(T0 + 1500, '402', AuditLogEvent.RoleUpdate, '500', [{ key: 'colors', old_value: colors3(255, 0x0000ff, 0x00ff00), new_value: colors3(0xff0000, 0x0000ff, 0x00ff00) }])
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})
// ...and the main colour's, in an entry with colors and no color key: A sets red, C green, B red again.
test('credit: a main colour change logged under colors only is not credited to a later change from another colour', async () => {
  const { client, guild } = setup()
  client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 255, colors: colors(255) }) })
  const [oldRole, role] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 0xff0000, colors: colors(0xff0000) }) }))
  const a = entryOf(T0 - 100, '401', AuditLogEvent.RoleUpdate, '500', [{ key: 'colors', old_value: colors(255), new_value: colors(0xff0000) }])
  const b = entryOf(T0 + 1500, '402', AuditLogEvent.RoleUpdate, '500', [{ key: 'colors', old_value: colors(0x00ff00), new_value: colors(0xff0000) }])
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, a] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildRoleUpdate').createHandler(deps(send, { now: () => T0 }))(oldRole, role)
  assert.match(idOf(send.sent[0]), /Perpetrator = 401/)
})

// review round 9

// The fallback kept from the first look still counts on the second, though other activity pushed it off
// the page: A (401) denies Add Reactions on the Mods overwrite whose allow the bot has stale, and A's
// entry (a fallback) is in the page on the first look. During the wait a lockdown bot (900) changes the
// @everyone overwrite on 50 other channels, so the second look's page of 50 overwrite changes no longer
// has A's entry. A is still credited.
const lockdown = (n, from) => Array.from({ length: n }, (_, i) => ({ ...entryOf(T0 + from + 20 * i, '900', AuditLogEvent.ChannelOverwriteUpdate, String(7000 + i), [{ key: 'deny', old_value: '0', new_value: String(P.SendMessages) }]), options: { id: '100', type: '0', role_name: '@everyone' } })).reverse()
const undenied = { key: 'deny', old_value: String(P.AddReactions), new_value: '0' }
test('credit: a stale-copy change whose entry is on the first look is credited, though a burst pushes it off the page by the second', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  const a = overwriteChange(T0 - 100, '401', [migratedAllow, denied])
  const visible = clock => clock >= T0 + 2000 ? [...lockdown(50, 200), a] : [a]
  assert.ok(!visible(T0 + 3010).slice(0, 50).includes(a), 'A\'s entry is off the second look\'s page')
  const calls = countedAudit(guild, visible, [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
  assert.equal(calls.length, 2)
})
// ...and is not passed over for a later identical entry that is on the second look's page: C (403)
// reverts the deny and B (402) denies it again during the wait, and the bot's 48 changes push A's entry off.
test('credit: a stale-copy change whose entry is pushed off the page is not credited to a later identical entry', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  const a = overwriteChange(T0 - 100, '401', [migratedAllow, denied])
  const c = overwriteChange(T0 + 500, '403', [migratedAllow, undenied])
  const b = overwriteChange(T0 + 1000, '402', [migratedAllow, denied])
  const visible = clock => clock >= T0 + 2000 ? [...lockdown(48, 1100), b, c, a] : [a]
  assert.ok(!visible(T0 + 3010).slice(0, 50).includes(a), 'A\'s entry is off the second look\'s page')
  fakeAudit(guild, visible, [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})
// Of two fallbacks as close to the time the handler started, the older is credited: the event's own entry
// is usually written before the bot handles the event. Two identical stale-copy change entries, 500 ms
// either side of it.
test('credit: of two stale-copy entries as close to the event, the older is credited', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  const a = overwriteChange(T0 - 500, '401', [migratedAllow, denied])
  const b = overwriteChange(T0 + 500, '402', [migratedAllow, denied])
  fakeAudit(guild, () => [b, a], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})
// The same across types, and whichever type is looked up first: the bot's copies of the Mods and the
// @everyone overwrites are stale; the Mods overwrite now denies Add Reactions and the @everyone one is
// gone. A change entry for Mods and a removal entry for @everyone each fit only as a fallback.
const twoStale = () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }, { id: '100', type: 0, allow: stale, deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: migrated, deny: String(P.AddReactions) }] }))
  return { client, guild, old, updated }
}
const everyoneRemoval = (at, userId) => ({ ...removalOf(at, userId, migrated), options: { id: '100', type: '0', role_name: '@everyone' }, changes: [{ key: 'id', old_value: '100' }, { key: 'type', old_value: 0 }, { key: 'allow', old_value: migrated }, { key: 'deny', old_value: '0' }] })
for (const [label, older, newer] of [
  ['the older in the type looked up last (removals)', at => everyoneRemoval(at, '401'), at => overwriteChange(at, '402', [migratedAllow, denied])],
  ['the older in the type looked up first (changes)', at => overwriteChange(at, '401', [migratedAllow, denied]), at => everyoneRemoval(at, '402')]
]) {
  test(`credit: of two stale-copy entries of two types as close to the event, the older is credited, ${label}`, async () => {
    const { client, guild, old, updated } = twoStale()
    const [a, b] = [older(T0 - 500), newer(T0 + 500)]
    const types = countedAudit(guild, () => [b, a], [T0 + 10, T0 + 10, T0 + 3010, T0 + 3010])
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.deepEqual(types, [AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete, AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete])
    assert.match(idOf(send.sent[0]), /User = 401/)
  })
}
// The closest fallback is credited when it is of the type looked up first, not only when it is of the
// last: A's (401) change entry for Mods, 100 ms before the event; B's (402) removal of @everyone, 1 s after.
test('credit: of stale-copy fallbacks of two types, the closest is credited when it is of the type looked up first', async () => {
  const { client, guild, old, updated } = twoStale()
  const a = overwriteChange(T0 - 100, '401', [migratedAllow, denied])
  const b = everyoneRemoval(T0 + 1000, '402')
  const types = countedAudit(guild, () => [b, a], [T0 + 10, T0 + 10, T0 + 3010, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.deepEqual(types, [AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete, AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete])
  assert.match(idOf(send.sent[0]), /User = 401/)
})

// review round 10

// Errors as discord.js raises them. A 5xx, after @discordjs/rest's retries, is an HTTPError with a
// status and no code. A body discord.js cannot build into a GuildAuditLogs is a plain TypeError, with
// neither (made here by building one from a body that has only audit_log_entries, so it is the error
// discord.js really throws).
const http500 = () => new HTTPError(500, 'Internal Server Error', 'GET', 'https://discord.com/api/v10/guilds/100/audit-logs', {})
const unreadablePage = guild => {
  let page
  try { page = new GuildAuditLogs(guild, { audit_log_entries: [] }) } catch (e) { return e }
  throw new Error(`the page was built: ${page}`)
}
// A fake GET /audit-logs like fakeAudit, that throws error(guild) (by default an HTTPError 500) on the
// fetches fails(clock, type) picks.
function failingAudit (guild, visibleAt, clocks, fails, error = http500) {
  guild.fetchAuditLogs = async ({ type, limit = 50 } = {}) => {
    const clock = clocks.shift()
    if (fails(clock, type)) throw error(guild)
    return pageOf(guild, visibleAt(clock).filter(e => type === undefined || e.action_type === type).slice(0, limit))
  }
}
test('the simulated Discord errors have the shapes discord.js raises', () => {
  const { guild } = setup()
  const e = http500()
  assert.ok(e instanceof HTTPError)
  assert.equal(e.status, 500)
  assert.equal(e.code, undefined)
  const t = unreadablePage(guild)
  assert.equal(t.constructor, TypeError)
  assert.equal(t.code, undefined)
  assert.equal(t.status, undefined)
})
// The second look fails in one of three ways: Discord fails the fetch (an HTTPError 500), the page
// cannot be read (a TypeError), or the bot loses View Audit Log during the wait (so the fetch is not
// made).
const secondLookFails = {
  throw: (guild, visibleAt) => { failingAudit(guild, visibleAt, [T0 + 10, T0 + 3010], clock => clock > T0 + 2000); return {} },
  typeError: (guild, visibleAt) => { failingAudit(guild, visibleAt, [T0 + 10, T0 + 3010], clock => clock > T0 + 2000, unreadablePage); return {} },
  perm: (guild, visibleAt, client) => {
    fakeAudit(guild, visibleAt, [T0 + 10, T0 + 3010])
    return { wait: async () => { client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('100', '@everyone', { position: 0, permissions: '0' }) }) } }
  }
}
// A (401) removes the Mods overwrite (the bot's copy is exact) and A's entry is late. B (402) re-created
// it with one more allow bit and removed it 105 ms later: B's entry fits only as a stale-copy fallback
// and is in the page on the first look. When the second look fails, the bot cannot see whether A's entry
// came, so B's is not taken: Unknown. With the second look working, A is credited.
for (const fail of Object.keys(secondLookFails)) {
  test(`credit: a stale-copy fallback seen on the first look is not taken when the second look fails (${fail})`, async () => {
    const a = removalOf(T0 - 100, '401', String(P.ViewChannel | P.SendMessages))
    const b = removalOf(T0 + 5, '402', String(P.ViewChannel | P.SendMessages | P.EmbedLinks))
    const visible = clock => clock >= T0 + 2000 ? [b, a] : [b]
    for (const failing of [false, true]) {
      const { client, guild } = setup()
      const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
      const extra = failing ? secondLookFails[fail](guild, visible, client) : (fakeAudit(guild, visible, [T0 + 10, T0 + 3010]), {})
      const send = recorder()
      const logger = fakeLogger()
      await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0, logger, ...extra }) })(old, updated)
      assert.match(idOf(send.sent[0]), failing ? /Unknown/ : /User = 401/)
      assert.equal(logger.calls.warn.length, failing && fail !== 'perm' ? 1 : 0)
    }
  })
}
// The same where the fallback is the author's own (the bot's copy is stale): it is given up on purpose,
// as the bot cannot tell it from the case above. A removal and a change, each A's stale-copy entry in
// the page on both looks; when the second look fails, Unknown.
for (const fail of Object.keys(secondLookFails)) {
  test(`credit: the author's own stale-copy entry seen on the first look is not taken when the second look fails (${fail})`, async () => {
    for (const [kind, now, a] of [
      ['removal', [], removalOf(T0 - 100, '401', migrated)],
      ['change', [{ id: '500', type: 0, allow: migrated, deny: String(P.AddReactions) }], overwriteChange(T0 - 100, '401', [migratedAllow, denied])]
    ]) {
      const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }] })])
      const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: now }))
      const extra = secondLookFails[fail](guild, () => [a], client)
      const send = recorder()
      await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0, ...extra }) })(old, updated)
      assert.match(idOf(send.sent[0]), /Unknown/, kind)
    }
  })
}
// A failure of any one type on the second look counts, the type looked up first or last; a failure on
// the first look does not, when the second reads every type. Two types are looked up (overwrite changes,
// then removals) and A's (401) stale-copy change entry is in the page on both looks.
for (const [label, fails, credit] of [
  ['the changes fetch on the second look fails', (clock, type) => clock > T0 + 2000 && type === AuditLogEvent.ChannelOverwriteUpdate, /Unknown/],
  ['the removals fetch on the second look fails', (clock, type) => clock > T0 + 2000 && type === AuditLogEvent.ChannelOverwriteDelete, /Unknown/],
  ['both fetches on the first look fail', clock => clock < T0 + 2000, /User = 401/],
  ['the removals fetch on the first look fails', (clock, type) => clock < T0 + 2000 && type === AuditLogEvent.ChannelOverwriteDelete, /User = 401/],
  ['no fetch fails', () => false, /User = 401/]
]) {
  test(`credit: a stale-copy fallback of two types looked up, when ${label}`, async () => {
    const { client, guild, old, updated } = twoStale()
    const a = overwriteChange(T0 - 100, '401', [migratedAllow, denied])
    failingAudit(guild, () => [a], [T0 + 10, T0 + 10, T0 + 3010, T0 + 3010], fails)
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.match(idOf(send.sent[0]), credit)
  })
}
// review round 11
// The gate holds for a fallback first seen on the failing second look, not only one kept from the first:
// in one save A (401) denies Add Reactions on Mods, whose allow the bot has stale (A's entry lists the
// allow unchanged: a fallback), and removes the @everyone overwrite (the bot's copy is exact). A's
// entries are written late, during the wait, and the removals fetch fails on the second look. The
// changes page on that look holds A's fallback, but the bot cannot see whether a removal entry that fits
// in full came: Unknown, the author's own fallback given up as above.
test('credit: a stale-copy change first seen on the second look is not taken when the removals fetch fails on that look', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }, { id: '100', type: 0, allow: String(P.ViewChannel), deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: migrated, deny: String(P.AddReactions) }] }))
  const change = overwriteChange(T0 - 100, '401', [migratedAllow, denied])
  const removal = { ...removalOf(T0 - 100, '401', String(P.ViewChannel)), options: { id: '100', type: '0', role_name: '@everyone' }, changes: [{ key: 'id', old_value: '100' }, { key: 'type', old_value: 0 }, { key: 'allow', old_value: String(P.ViewChannel) }, { key: 'deny', old_value: '0' }] }
  // 'change only': nothing fails and the removal entry never comes, so A is credited through the
  // change as a fallback. This pins that the change really is a fallback here, which the gate then holds.
  for (const run of ['no failure', 'change only', 'failing']) {
    const clocks = [T0 + 10, T0 + 10, T0 + 3010, T0 + 3010]
    const page = run === 'change only' ? [change] : [change, removal]
    failingAudit(guild, clock => clock >= T0 + 2000 ? page : [], clocks, (clock, type) => run === 'failing' && clock > T0 + 2000 && type === AuditLogEvent.ChannelOverwriteDelete)
    const send = recorder()
    await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
    assert.match(idOf(send.sent[0]), run === 'failing' ? /Unknown/ : /User = 401/, run)
    assert.equal(clocks.length, 0, 'both types fetched on both looks')
  }
})
// The removal twin of the round 9 burst test: A's (401) stale-copy removal is in the page on the first
// look, and a bot's (900) 50 removals of the @everyone overwrite on other channels push it off by the
// second. A is still credited.
const sweep = (n, from) => Array.from({ length: n }, (_, i) => ({ ...entryOf(T0 + from + 20 * i, '900', AuditLogEvent.ChannelOverwriteDelete, String(7000 + i), [{ key: 'id', old_value: '100' }, { key: 'type', old_value: 0 }, { key: 'allow', old_value: '0' }, { key: 'deny', old_value: String(P.SendMessages) }]), options: { id: '100', type: '0', role_name: '@everyone' } })).reverse()
test('credit: a stale-copy removal whose entry is on the first look is credited, though a burst pushes it off the page by the second', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  const a = removalOf(T0 - 100, '401', migrated)
  const visible = clock => clock >= T0 + 2000 ? [...sweep(50, 200), a] : [a]
  assert.ok(!visible(T0 + 3010).slice(0, 50).includes(a), 'A\'s entry is off the second look\'s page')
  const calls = countedAudit(guild, visible, [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
  assert.equal(calls.length, 2)
})
// The distance is from when the handler started, though the clock moves through the wait (it reads 3 s
// later on the second look): A's (401) stale-copy change is on the first look; C (403) reverts it and B
// (402) redoes it identically during the wait. From `since` A is closer; from the clock on the second
// look B would be.
test('credit: the closest stale-copy entry is measured from when the handler started, with a clock that moves through the wait', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  const a = overwriteChange(T0 - 100, '401', [migratedAllow, denied])
  const c = overwriteChange(T0 + 500, '403', [migratedAllow, undenied])
  const b = overwriteChange(T0 + 1000, '402', [migratedAllow, denied])
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [b, c, a] : [a], [T0 + 10, T0 + 3010])
  let later = false
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => later ? T0 + 3000 : T0, wait: async () => { later = true } }) })(old, updated)
  assert.equal(later, true)
  assert.match(idOf(send.sent[0]), /User = 401/)
})
// A failure does not hide an entry that fits in full: in one save A (401) renames the channel and grants
// Attach Files on the Mods overwrite. The fetch of one type fails, and A's entry of the other type, which
// fits in full, is credited, whether it is in the page on the first look (then without a second look)
// or comes on the second (the failing fetch failing on that look).
const renameAndGrant = () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'x', permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages | P.AttachFiles), deny: '0' }] }))
  return { client, guild, old, updated }
}
const renamed = () => entryOf(T0 - 100, '401', AuditLogEvent.ChannelUpdate, '600', [{ key: 'name', old_value: 'general', new_value: 'x' }])
const granted = () => overwriteChange(T0 - 100, '401', [{ key: 'allow', old_value: String(P.ViewChannel | P.SendMessages), new_value: String(P.ViewChannel | P.SendMessages | P.AttachFiles) }])
for (const [kind, entry, failing] of [
  ['a rename, while the overwrite changes fail', renamed, AuditLogEvent.ChannelOverwriteUpdate],
  ['an overwrite change, while the channel changes fail', granted, AuditLogEvent.ChannelUpdate]
]) {
  for (const [when, visible, fails, unused] of [
    ['on the first look', a => () => [a], (clock, type) => type === failing, 2],
    ['on the second look', a => clock => clock >= T0 + 2000 ? [a] : [], (clock, type) => clock > T0 + 2000 && type === failing, 0]
  ]) {
    test(`credit: ${kind}, is credited to its entry that fits in full, ${when}`, async () => {
      const { client, guild, old, updated } = renameAndGrant()
      const clocks = [T0 + 10, T0 + 10, T0 + 3010, T0 + 3010]
      failingAudit(guild, visible(entry()), clocks, fails)
      const send = recorder()
      await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0 }) })(old, updated)
      assert.match(idOf(send.sent[0]), /User = 401/)
      assert.equal(clocks.length, unused, 'fetches left unmade')
    })
  }
}

// A wait cut short by shutdown (the bot's delayed wait resolves to true, see modules/delayedWork): the
// second look comes at once, before an exact entry or a role delete has had time to arrive.
const cutShort = async () => true
test('cut short: an overwrite change whose only entry fits with a stale copy is logged as Unknown, not credited to it', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  const calls = countedAudit(guild, () => [overwriteChange(T0 - 100, '401', [migratedAllow, denied])], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0, wait: cutShort }) })(old, updated)
  assert.equal(calls.length, 2, 'it still looks a second time')
  assert.match(fieldsOf(send.sent[0])['role Mods'], /DENY Add Reactions/)
  assert.match(idOf(send.sent[0]), /User = Unknown, no audit log entry/)
})
test('cut short: an overwrite change is still credited to an entry that fits in full on the second look', async () => {
  const { client, guild, old, updated } = staleOverwrite()
  const full = overwriteChange(T0 - 100, '401', [{ key: 'allow', old_value: stale, new_value: migrated }, denied])
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [full] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0, wait: cutShort }) })(old, updated)
  assert.match(idOf(send.sent[0]), /User = 401/)
})
test('cut short: a removed role overwrite is still logged and credited with its own exact entry on the second look', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [removalOf(T0 - 100, '401', String(P.ViewChannel | P.SendMessages))] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0, wait: cutShort }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0])['Overwrite Removed'], 'For: role Mods')
  assert.match(idOf(send.sent[0]), /User = 401/)
})
// The role delete may still be on its way, so a removed role overwrite with no entry of its own is left
// out; the rest of the update is logged with its own entry.
test('cut short: a rename is credited and logged without the removed role overwrite that has no entry of its own', async () => {
  const { client, guild } = setup()
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'x', permission_overwrites: [] }))
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [renamed()] : [], Array(4).fill(0).map((_, i) => i < 2 ? T0 + 10 : T0 + 3010))
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0, wait: cutShort }) })(old, updated)
  assert.equal(send.sent.length, 1)
  assert.equal(fieldsOf(send.sent[0]).Name, 'Now: x\nWas: general')
  assert.equal(fieldsOf(send.sent[0])['Overwrite Removed'], undefined)
  assert.match(idOf(send.sent[0]), /User = 401/)
})
// A member overwrite is not removed by a role delete: with no entry it is logged as Unknown, as when the
// wait runs its full time.
test('cut short: a removed member overwrite with no entry is still logged, as Unknown', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '400', type: 1, allow: String(P.ViewChannel), deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  fakeAudit(guild, () => [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0, wait: cutShort }) })(old, updated)
  assert.equal(fieldsOf(send.sent[0])['Overwrite Removed'], 'For: member <@400>')
  assert.match(idOf(send.sent[0]), /User = Unknown, no audit log entry/)
})
// One removal's own entry does not prove another role removal had one: only the member removal is logged.
test('cut short: a member removal with its exact entry does not log a role removal that has none', async () => {
  const { client, guild } = setup([rawChannel({
    permission_overwrites: [
      { id: '400', type: 1, allow: String(P.ViewChannel), deny: '0' },
      { id: '500', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' }
    ]
  })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  const memberRemoval = {
    at: T0 - 100,
    user_id: '401',
    action_type: AuditLogEvent.ChannelOverwriteDelete,
    target_id: '600',
    options: { id: '400', type: '1' },
    changes: [{ key: 'id', old_value: '400' }, { key: 'type', old_value: 1 }, { key: 'allow', old_value: String(P.ViewChannel) }, { key: 'deny', old_value: '0' }]
  }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [memberRemoval] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0, wait: cutShort }) })(old, updated)
  assert.equal(send.sent.length, 1)
  const removedFields = send.sent[0].embeds[0].fields.filter(f => f.name === 'Overwrite Removed').map(f => f.value)
  assert.deepEqual(removedFields, ['For: member <@400>'])
  assert.match(idOf(send.sent[0]), /User = 401/)
})
// A stale-copy delete entry does not count as a role removal's own exact entry when the wait is cut short.
test('cut short: a removed role overwrite whose only entry is a stale copy is not logged', async () => {
  const { client, guild } = setup([rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: stale, deny: '0' }] })])
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  fakeAudit(guild, () => [removalOf(T0 - 100, '401', migrated)], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientFor(client), ...deps(send, { now: () => T0, wait: cutShort }) })(old, updated)
  assert.equal(send.sent.length, 0)
})
