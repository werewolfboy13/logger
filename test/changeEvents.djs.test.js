// The 4b handlers on real discord.js objects built from raw gateway and REST payloads, with no login
// and no network: pins the shapes the hand-made fakes in changeEvents.test.js assume.
const test = require('node:test')
const assert = require('node:assert/strict')
const { Client, ClientUser, Events, PermissionFlagsBits: P, GuildAuditLogs, AuditLogEvent, SnowflakeUtil } = require('discord.js')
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

test('server: a rename on a server whose widget was already on shows only the name (null to true is no change)', async () => {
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
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['ANIMATED_ICON', 'INVITE_SPLASH'] }))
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

  // With an emoji change (no key), a colors entry that changes only the second colour does not change
  // the colour compared, so it may be this one; one that changes the main colour is not.
  const [oldRole2, role2] = emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Mods', { color: 0x123456, colors: colors(0x123456), unicode_emoji: '🔥' }) }))
  const fits = async changes => {
    guild.fetchAuditLogs = async () => pageOf(guild, [{ at: T0, user_id: '401', action_type: AuditLogEvent.RoleUpdate, target_id: '500', changes }])
    const out = recorder()
    await load('guildRoleUpdate').createHandler(deps(out, { now: () => T0 }))(oldRole2, role2)
    return /Perpetrator = 401/.test(idOf(out.sent[0]))
  }
  assert.equal(await fits([{ key: 'colors', old_value: colors(0x123456), new_value: colors(0x123456, 0xff0000) }]), true)
  assert.equal(await fits([{ key: 'colors', old_value: colors(0x123456), new_value: colors(0xabcdef) }]), false)
})

// review round 3

// A fake GET /audit-logs that honours action_type and limit; visibleAt(clock) lists the entries Discord
// has written by then, newest first. Each fetch takes the next clock.
function fakeAudit (guild, visibleAt, clocks) {
  guild.fetchAuditLogs = async ({ type, limit = 50 } = {}) => pageOf(guild, visibleAt(clocks.shift()).filter(e => type === undefined || e.action_type === type).slice(0, limit))
}
const mods = { id: '500', type: '0', role_name: 'Mods' }

// Discord's entry for an overwrite change lists only the side (allow or deny) that changed. A (401)
// changes one side, B (402) the other 5 s later, and B's entry is late: A's entry still shows the value
// of its side, but it does not change a side that changed in B's event.
test('credit: a deny-only overwrite change is not credited to an earlier allow-only change by someone else', async () => {
  const { client, guild } = setup()
  client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: '0' }] }))
  const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.ViewChannel), deny: String(P.AddReactions) }] }))
  const a = { at: T0 - 5000, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: mods, changes: [{ key: 'allow', old_value: String(P.ViewChannel | P.SendMessages), new_value: String(P.ViewChannel) }] }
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
  const a = { at: T0 - 5000, user_id: '401', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: mods, changes: [{ key: 'deny', old_value: '0', new_value: String(P.AddReactions) }] }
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
  const c = { at: T0 - 4000, user_id: '402', action_type: AuditLogEvent.ChannelOverwriteUpdate, target_id: '600', options: mods, changes: [] }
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
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['ANIMATED_ICON', 'BANNER'] }))
  assert.equal(oldGuild.banner, newGuild.banner)
  const c = { at: T0 + 1000, user_id: '402', action_type: AuditLogEvent.GuildUpdate, target_id: '100', changes: [{ key: 'banner_hash', new_value: 'b1' }] }
  fakeAudit(guild, clock => clock >= T0 + 2000 ? [c] : [], [T0 + 10, T0 + 3010])
  const send = recorder()
  await load('guildUpdate').createHandler(deps(send, { now: () => T0 }))(oldGuild, newGuild)
  assert.equal(send.sent.length, 0, 'no entry for the features change, so nothing is logged (as upstream)')
})

test('credit: the system channel flags an update repeats unchanged are held against a later change of them', async () => {
  const { client, guild } = setup(undefined, { system_channel_flags: 4 })
  const [oldGuild, newGuild] = emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', features: ['ANIMATED_ICON'], system_channel_flags: 4 }))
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
