// Step 4b: role, channel and server-setting logs, on objects shaped like discord.js structures.
const test = require('node:test')
const assert = require('node:assert/strict')
const { Collection, Events, AuditLogEvent, ChannelType, OverwriteType, PermissionFlagsBits: P, VideoQualityMode } = require('discord.js')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const load = name => require(`../src/bot/events/${name}.js`)

const user = (id, extra = {}) => ({ id, username: `name${id}`, tag: `name${id}`, globalName: null, bot: false, displayAvatarURL: () => `https://cdn/${id}.png`, ...extra })
const bits = n => ({ bitfield: BigInt(n) })
function guildWith ({ roles = [], members = [], channels = [], perms = [P.ViewAuditLog] } = {}) {
  const everyone = role('g1', '@everyone', { permissions: bits(0) })
  const guild = {
    id: 'g1',
    features: [],
    roles: { cache: new Collection([everyone, ...roles].map(r => [r.id, r])), everyone },
    members: { cache: new Map(members.map(m => [m.id, m])), me: { permissions: { has: f => perms.includes(f) } } },
    channels: { cache: new Map(channels.map(c => [c.id, c])) }
  }
  everyone.guild = guild
  for (const r of roles) r.guild = guild
  return guild
}
function role (id, name, extra = {}) {
  return { id, name, color: 0, colors: { primaryColor: extra.color ?? 0 }, hoist: false, mentionable: false, icon: null, unicodeEmoji: null, managed: false, tags: null, permissions: bits(0), ...extra }
}
const memberOf = (u, nickname) => ({ id: u.id, user: u, nickname, displayAvatarURL: () => `https://cdn/m${u.id}.png` })
const overwrite = (id, type, allow = 0n, deny = 0n) => ({ id, type, allow: bits(allow), deny: bits(deny) })
function channelOf (guild, extra = {}) {
  const { overwrites = [], ...rest } = extra
  return {
    id: '600',
    name: 'general',
    type: ChannelType.GuildText,
    topic: null,
    nsfw: false,
    rateLimitPerUser: 0,
    createdTimestamp: 1600000000000,
    rawPosition: 3,
    guild,
    permissionOverwrites: { cache: new Collection(overwrites.map(o => [o.id, o])) },
    ...rest
  }
}
function settingsWith ({ logs = { channelUpdate: 'log1' }, logBots = false, ignored = [] } = {}) {
  return { getEventByName: n => logs[n], eventIsDisabled: () => false, isLogBots: () => logBots, isChannelIgnored: id => ignored.includes(id) }
}
const clientWith = (settings = settingsWith(), channels = new Map()) => ({ user: { id: 'bot' }, guildSettingsCache: { g1: settings }, channels: { cache: channels } })
function recorder () {
  const sent = []
  const send = async pkg => { sent.push(pkg) }
  send.sent = sent
  return send
}
// findEntry stub: returns entries in turn, records the options.
function entries (...list) {
  const calls = []
  const find = async (guild, opts) => { calls.push(opts); return list.shift() ?? null }
  find.calls = calls
  return find
}
const noWait = async () => {}
const fieldsOf = pkg => Object.fromEntries(pkg.embeds[0].fields.map(f => [f.name, f.value]))
const names = pkg => pkg.embeds[0].fields.map(f => f.name)

test('the 4b events listen to the right discord.js events, with their eris-era settings names', () => {
  const expect = {
    guildRoleCreate: Events.GuildRoleCreate,
    guildRoleDelete: Events.GuildRoleDelete,
    guildRoleUpdate: Events.GuildRoleUpdate,
    channelCreate: Events.ChannelCreate,
    channelDelete: Events.ChannelDelete,
    channelUpdate: Events.ChannelUpdate,
    guildUpdate: Events.GuildUpdate
  }
  for (const [file, on] of Object.entries(expect)) {
    const mod = load(file)
    assert.equal(mod.on, on, file)
    assert.equal(mod.settingsName, file, file)
    assert.equal(typeof mod.createHandler, 'function', file)
  }
  const guild = guildWith()
  const r = role('r1', 'R', { guild })
  const c = channelOf(guild)
  assert.equal(load('guildRoleCreate').guildId(r), 'g1')
  assert.equal(load('guildRoleDelete').guildId(r), 'g1')
  assert.equal(load('guildRoleUpdate').guildId(r, r), 'g1')
  assert.equal(load('channelCreate').guildId(c), 'g1')
  assert.equal(load('channelDelete').guildId(c), 'g1')
  assert.equal(load('channelUpdate').guildId(c, c), 'g1')
  assert.equal(load('guildUpdate').guildId(guild, guild), 'g1')
})

// roles

test('a created role is logged with who created it; the reason gets its own field', async () => {
  const send = recorder()
  const find = entries({ executor: user('mod'), reason: 'for events' })
  const guild = guildWith()
  await load('guildRoleCreate').createHandler({ send, findEntry: find, wait: () => assert.fail('no wait'), now: () => 9000 })(role('r1', 'Events', { guild }))
  const pkg = send.sent[0]
  assert.equal(pkg.eventName, 'guildRoleCreate')
  assert.equal(pkg.embeds[0].description, 'A role was created')
  assert.deepEqual(fieldsOf(pkg), { Name: 'Events', Type: 'User', Reason: 'for events', ID: '```ini\nRole = r1\nPerpetrator = mod```' })
  assert.equal(pkg.embeds[0].author.name, 'namemod')
  assert.deepEqual(find.calls[0], { type: AuditLogEvent.RoleCreate, targetId: 'r1', maxAgeMs: 3000, since: 9000 })
})

test('a created role without an entry is looked up twice, then logged with an unknown perpetrator; a bot role says so', async () => {
  const guild = guildWith()
  const waits = []
  const send = recorder()
  const find = entries()
  const handle = load('guildRoleCreate').createHandler({ send, findEntry: find, wait: async ms => waits.push(ms) })
  await handle(role('r1', 'Events', { guild }))
  assert.equal(find.calls.length, 2)
  assert.deepEqual(waits, [load('guildRoleCreate').RETRY_MS])
  assert.deepEqual(fieldsOf(send.sent[0]), { Name: 'Events', Type: 'User', ID: '```ini\nRole = r1\nPerpetrator = Unknown```' })
  assert.equal(send.sent[0].embeds[0].author, undefined)

  await handle(role('r2', 'SomeBot', { guild, managed: true, tags: { botId: 'b1' } }))
  assert.equal(fieldsOf(send.sent[1]).Type, 'Bot')
  assert.match(fieldsOf(send.sent[1]).ID, /Perpetrator = Automatically created by invite/)
})

test('a deleted role is logged with who and why, in its colour; without an entry it says unknown, or a bot left', async () => {
  const guild = guildWith()
  const send = recorder()
  await load('guildRoleDelete').createHandler({ send, findEntry: entries({ executor: user('mod'), reason: 'unused' }), wait: noWait })(role('r1', 'Old', { guild, color: 0xff0000 }))
  assert.deepEqual(fieldsOf(send.sent[0]), { Name: 'Old', Reason: 'unused', ID: '```ini\nRole = r1\nPerpetrator = mod```' })
  assert.equal(send.sent[0].embeds[0].color, 0xff0000)
  assert.equal(send.sent[0].embeds[0].author.name, 'namemod')

  const handle = load('guildRoleDelete').createHandler({ send, findEntry: entries(), wait: noWait })
  await handle(role('r2', 'Plain', { guild }))
  assert.deepEqual(fieldsOf(send.sent[1]), { Name: 'Plain', Reason: 'None.', ID: '```ini\nRole = r2\nPerpetrator = Unknown```' })
  assert.equal(send.sent[1].embeds[0].color, 3553599)
  await handle(role('r3', 'SomeBot', { guild, managed: true, tags: { botId: 'b1' } }))
  assert.match(fieldsOf(send.sent[2]).ID, /Perpetrator = Deletion upon member leaving/)
})

test('a role update shows each change, permissions by readable name, and matches the entry by what changed', async () => {
  const guild = guildWith()
  const send = recorder()
  const find = entries({ executor: user('mod') })
  const before = role('r1', 'Mods', { guild, color: 0xff0000, permissions: bits(P.KickMembers | P.SendMessages) })
  const after = role('r1', 'Moderators', { guild, color: 0x00ff00, permissions: bits(P.ManageGuild | P.SendMessages) })
  await load('guildRoleUpdate').createHandler({ send, findEntry: find, wait: noWait, now: () => 9000 })(before, after)
  const pkg = send.sent[0]
  assert.equal(pkg.embeds[0].description, 'A role was updated (Moderators)')
  assert.deepEqual(fieldsOf(pkg), {
    Name: 'Now: Moderators\nWas: Mods',
    Color: 'Now: #00ff00\nWas: #ff0000',
    'Permissions changed': '\n+ Manage Server\n- Kick Members',
    ID: '```ini\nRole = r1\nPerpetrator = mod```'
  })
  assert.equal(pkg.embeds[0].color, 0x00ff00)
  const opts = find.calls[0]
  assert.equal(opts.type, AuditLogEvent.RoleUpdate)
  assert.equal(opts.targetId, 'r1')
  assert.equal(opts.since, 9000)
  assert.equal(opts.matches({ changes: [{ key: 'name', old: 'Mods', new: 'Moderators' }] }), true)
  assert.equal(opts.matches({ changes: [{ key: 'permissions', old: String(P.KickMembers | P.SendMessages), new: String(P.ManageGuild | P.SendMessages) }] }), true)
  assert.equal(opts.matches({ changes: [{ key: 'hoist', old: false, new: true }] }), false, 'an entry for another change of the role')
})

test('a role update of only the position is not logged and fetches nothing', async () => {
  const guild = guildWith()
  const send = recorder()
  const find = entries()
  await load('guildRoleUpdate').createHandler({ send, findEntry: find, wait: noWait })(role('r1', 'A', { guild, rawPosition: 1 }), role('r1', 'A', { guild, rawPosition: 2 }))
  assert.equal(send.sent.length, 0)
  assert.equal(find.calls.length, 0)
})

test('a role update shows the role as it was at the event, though discord.js changed it during the fetch', async () => {
  const guild = guildWith()
  const send = recorder()
  const after = role('r1', 'B', { guild })
  const find = async () => { after.name = 'C'; return null }
  await load('guildRoleUpdate').createHandler({ send, findEntry: find, wait: noWait })(role('r1', 'A', { guild }), after)
  assert.equal(fieldsOf(send.sent[0]).Name, 'Now: B\nWas: A')
  assert.match(fieldsOf(send.sent[0]).ID, /Perpetrator = Unknown/)
  assert.equal(send.sent[0].embeds[0].description, 'A role was updated (B)')
})

// channels

test('a created channel is logged with its creator and role overwrites by readable name', async () => {
  const mod = user('mod')
  const guild = guildWith({ roles: [role('r1', 'Mods'), role('r2', 'Gone')], members: [memberOf(mod, 'Boss')] })
  guild.roles.cache.delete('r2')
  const channel = channelOf(guild, {
    overwrites: [
      overwrite('g1', OverwriteType.Role, 0n, P.ViewChannel),
      overwrite('r1', OverwriteType.Role, P.ViewChannel | P.ManageMessages, P.SendTTSMessages),
      overwrite('r2', OverwriteType.Role, P.ViewChannel),
      overwrite('u9', OverwriteType.Member, P.ViewChannel)
    ]
  })
  const send = recorder()
  const find = entries({ executor: mod })
  await load('channelCreate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait, now: () => 9000 })(channel)
  const pkg = send.sent[0]
  assert.equal(pkg.embeds[0].description, 'Text channel created <#600>')
  assert.equal(pkg.embeds[0].author.name, 'namemod (Boss)')
  assert.deepEqual(fieldsOf(pkg), {
    Name: 'general',
    ID: '```ini\nUser = mod\nChannel = 600```',
    Mods: 'Type: role\nPermissions: View Channels, Manage Messages'
  })
  assert.deepEqual(find.calls[0], { type: AuditLogEvent.ChannelCreate, targetId: '600', maxAgeMs: 3000, since: 9000 })
})

test('a created channel without an audit entry is not logged (as upstream), after a second look', async () => {
  const send = recorder()
  const find = entries()
  await load('channelCreate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(channelOf(guildWith()))
  assert.equal(find.calls.length, 2)
  assert.equal(send.sent.length, 0)
})

test('channels a bot created or deleted are logged only when the server logs bots', async () => {
  for (const file of ['channelCreate', 'channelDelete']) {
    const quiet = recorder()
    await load(file).createHandler({ client: clientWith(settingsWith({ logBots: false })), send: quiet, findEntry: entries({ executor: user('b1', { bot: true }) }), wait: noWait })(channelOf(guildWith()))
    assert.equal(quiet.sent.length, 0, file)
    const loud = recorder()
    await load(file).createHandler({ client: clientWith(settingsWith({ logBots: true })), send: loud, findEntry: entries({ executor: user('b1', { bot: true }) }), wait: noWait })(channelOf(guildWith()))
    assert.equal(loud.sent.length, 1, file)
  }
})

test('a deleted channel without an entry is logged with an unknown user, its creation date and position', async () => {
  const send = recorder()
  await load('channelDelete').createHandler({ client: clientWith(), send, findEntry: entries(), wait: noWait })(channelOf(guildWith(), { type: ChannelType.GuildCategory }))
  const pkg = send.sent[0]
  assert.equal(pkg.embeds[0].description, 'Category deleted (general)')
  assert.equal(pkg.embeds[0].author.name, 'Unknown User')
  assert.deepEqual(fieldsOf(pkg), {
    Name: 'general',
    'Creation date': '<t:1600000000:F>',
    Position: '3',
    ID: '```ini\nUser = Unknown\nChannel = 600```'
  })
})

test('a deleted channel with many role overwrites stays within 25 fields', async () => {
  const roles = Array.from({ length: 40 }, (_, i) => role(`r${i}`, `Role ${i}`))
  const guild = guildWith({ roles })
  const channel = channelOf(guild, { overwrites: roles.map(r => overwrite(r.id, OverwriteType.Role, P.ViewChannel | P.SendMessages)) })
  const send = recorder()
  await load('channelDelete').createHandler({ client: clientWith(), send, findEntry: entries({ executor: user('mod') }), wait: noWait })(channel)
  const fields = send.sent[0].embeds[0].fields
  assert.equal(fields.length, 25)
  assert.deepEqual(fields.at(-1), { name: 'Not shown', value: '20 more did not fit in this log' })
})

test('a channel update shows changed settings with upstream texts, and matches only an entry for them', async () => {
  const guild = guildWith()
  const before = channelOf(guild, { type: ChannelType.GuildVoice, name: 'talk', bitrate: 64000, userLimit: 0, videoQualityMode: null, rtcRegion: null })
  const after = channelOf(guild, { type: ChannelType.GuildVoice, name: 'chat', bitrate: 96000, userLimit: 5, videoQualityMode: VideoQualityMode.Full, rtcRegion: 'rotterdam' })
  const send = recorder()
  const find = entries({ executor: user('mod') })
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait, now: () => 9000 })(before, after)
  const pkg = send.sent[0]
  assert.equal(pkg.embeds[0].description, 'Voice channel <#600> was updated (chat)')
  assert.deepEqual(fieldsOf(pkg), {
    'Creation date': '<t:1600000000:F>',
    Name: 'Now: chat\nWas: talk',
    Bitrate: 'Now: 96kbps\nWas: 64kbps',
    'User Limit': 'Now: 5\nWas: unrestricted',
    'Rtc Region': 'Now: rotterdam\nWas: Automatic',
    'Video Quality Mode': 'Now: 720p\nWas: Automatic',
    ID: '```ini\nUser = mod\nChannel = 600```'
  })
  const opts = find.calls[0]
  assert.equal(find.calls.length, 1, 'one type of change, one fetch')
  assert.equal(opts.type, AuditLogEvent.ChannelUpdate)
  assert.equal(opts.targetId, '600')
  assert.equal(opts.since, 9000)
  assert.equal(opts.matches({ action: AuditLogEvent.ChannelUpdate, changes: [{ key: 'name', old: 'talk', new: 'chat' }] }), true)
  assert.equal(opts.matches({ action: AuditLogEvent.ChannelUpdate, changes: [{ key: 'bitrate', old: 64000, new: 96000 }] }), true)
  assert.equal(opts.matches({ action: AuditLogEvent.ChannelUpdate, changes: [{ key: 'bitrate', old: 96000, new: 128000 }] }), false, 'a later change of the same setting')
  assert.equal(opts.matches({ action: AuditLogEvent.ChannelUpdate, changes: [{ key: 'name', new: 'chat' }, { key: 'bitrate', new: 128000 }] }), false)
  assert.equal(opts.matches({ action: AuditLogEvent.ChannelUpdate, changes: [{ key: 'topic', new: 'hi' }] }), false)
  assert.equal(opts.matches({ action: AuditLogEvent.ChannelOverwriteUpdate, extra: { id: 'r1' } }), false)
})

test('a topic change goes after the name, or into the description when long', async () => {
  const guild = guildWith()
  const send = recorder()
  const handle = load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: entries({ executor: user('mod') }, { executor: user('mod') }), wait: noWait })
  await handle(channelOf(guild, { topic: null }), channelOf(guild, { topic: 'hello *all*' }))
  assert.deepEqual(names(send.sent[0]), ['Creation date', 'Topic', 'ID'])
  assert.equal(fieldsOf(send.sent[0]).Topic, 'Now: `hello \\*all\\*`\nWas: `<no topic set>`')
  await handle(channelOf(guild, { topic: 'a'.repeat(600) }), channelOf(guild, { topic: 'b'.repeat(600) }))
  assert.deepEqual(names(send.sent[1]), ['Creation date', 'ID'])
  assert.match(send.sent[1].embeds[0].description, /\*\*__New topic__\*\*\n`b{600}`\n\n\*\*__Old topic__\*\*\n`a{600}`$/)
})

test('a channel update of only the position, one that shows the same, or in an ignored channel, is not logged and fetches nothing', async () => {
  const guild = guildWith()
  const send = recorder()
  const find = entries()
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(channelOf(guild, { rawPosition: 1 }), channelOf(guild, { rawPosition: 2 }))
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(
    channelOf(guild, { type: ChannelType.GuildVoice, videoQualityMode: null, rtcRegion: null, nsfw: undefined, topic: null }),
    channelOf(guild, { type: ChannelType.GuildVoice, videoQualityMode: VideoQualityMode.Auto, rtcRegion: '', nsfw: false, topic: '  ' }))
  await load('channelUpdate').createHandler({ client: clientWith(settingsWith({ ignored: ['600'] })), send, findEntry: find, wait: noWait })(channelOf(guild, { name: 'a' }), channelOf(guild, { name: 'b' }))
  assert.equal(send.sent.length, 0)
  assert.equal(find.calls.length, 0)
})

test('a changed overwrite lists each permission as allowed, denied or inherited, by readable name', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods', { color: 0x123456 })] })
  const before = channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel | P.SendMessages, P.AddReactions)] })
  const after = channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel | P.ManageGuild, P.SendMessages)] })
  const send = recorder()
  const find = entries({ executor: user('mod') })
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(before, after)
  const pkg = send.sent[0]
  assert.equal(fieldsOf(pkg)['role Mods'], '\nALLOW Manage Server\n⚖️ neutral/inherit Add Reactions\nDENY Send Messages')
  assert.equal(pkg.embeds[0].color, 0x123456)
  const { matches } = find.calls[0]
  // as Discord logs it: each side that changed, with its old and new value
  const changes = [{ key: 'allow', old: String(P.ViewChannel | P.SendMessages), new: String(P.ViewChannel | P.ManageGuild) }, { key: 'deny', old: String(P.AddReactions), new: String(P.SendMessages) }]
  assert.equal(matches({ action: AuditLogEvent.ChannelOverwriteUpdate, extra: { id: 'r1' }, changes }), true)
  assert.equal(matches({ action: AuditLogEvent.ChannelOverwriteUpdate, extra: { id: 'r2' }, changes }), false)
  assert.equal(matches({ action: AuditLogEvent.ChannelOverwriteCreate, extra: { id: 'r1' }, changes }), false)
  assert.equal(matches({ action: AuditLogEvent.ChannelOverwriteUpdate, extra: { id: 'r1' }, changes: [] }), false, 'an entry that changed nothing')
})

test('a long list of changed permissions continues in a second field, as upstream', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const everything = Object.values(P).reduce((a, b) => a | b, 0n)
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: entries({ executor: user('mod') }), wait: noWait })(
    channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, everything)] }),
    channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, 0n, everything)] }))
  const fields = send.sent[0].embeds[0].fields
  assert.deepEqual(fields.map(f => f.name), ['Creation date', 'role Mods', 'role Mods continued', 'ID'])
  assert.ok(fields[1].value.length <= 1000 && fields[2].value.length <= 1000)
  const lines = (fields[1].value + fields[2].value).split('\n').filter(Boolean)
  assert.equal(lines.length, 52, 'every permission once (two names share a bit)')
  assert.ok(lines.every(l => l.startsWith('DENY ')))
})

test('fitFields keeps an embed within 6,000 characters, saying how many fields it left out', () => {
  const { fitFields } = require('../src/bot/utils/embeds')
  const fields = Array.from({ length: 10 }, (_, i) => ({ name: `f${i}`, value: 'x'.repeat(998) }))
  const kept = fitFields(fields, { used: 500 })
  assert.equal(kept.length, 6)
  assert.deepEqual(kept.at(-1), { name: 'Not shown', value: '5 more did not fit in this log' })
  assert.ok(500 + kept.reduce((n, f) => n + f.name.length + f.value.length, 0) <= 6000)
  assert.equal(fitFields(fields.slice(0, 3)).length, 3)
})

test('overwrite switches show as emojis when @everyone may use external emojis in the log channel', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const logChannel = { permissionsFor: who => { assert.equal(who, guild.roles.everyone); return { has: f => f === P.UseExternalEmojis } } }
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientWith(settingsWith(), new Map([['log1', logChannel]])), send, findEntry: entries({ executor: user('mod') }), wait: noWait })(
    channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, 0n, P.ViewChannel)] }),
    channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel)] })
  )
  assert.equal(fieldsOf(send.sent[0])['role Mods'], '\n<:onswitch:827651433750855710> View Channels')
})

test('created and removed overwrites, for members too, each get a field and match their own entry', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods', { color: 0xabcdef })] })
  const before = channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel)] })
  const after = channelOf(guild, { overwrites: [overwrite('u9', OverwriteType.Member, P.ViewChannel)] })
  const send = recorder()
  const find = entries({ executor: user('mod') })
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(before, after)
  const pkg = send.sent[0]
  assert.deepEqual(pkg.embeds[0].fields.slice(1, 3), [
    { name: 'Overwrite Created', value: 'For: member <@u9>' },
    { name: 'Overwrite Removed', value: 'For: role Mods' }
  ])
  assert.equal(pkg.embeds[0].color, 0xabcdef)
  const { matches } = find.calls[0]
  const allow = side => [{ key: 'allow', [side]: String(P.ViewChannel) }]
  assert.equal(matches({ action: AuditLogEvent.ChannelOverwriteCreate, extra: { id: 'u9' }, changes: allow('new') }), true)
  assert.equal(matches({ action: AuditLogEvent.ChannelOverwriteDelete, extra: { id: 'r1' }, changes: allow('old') }), true)
  assert.equal(matches({ action: AuditLogEvent.ChannelOverwriteDelete, extra: { id: 'u9' }, changes: allow('old') }), false)
  // a create or delete entry leaves out a side that is none
  assert.equal(matches({ action: AuditLogEvent.ChannelOverwriteCreate, extra: { id: 'u9' }, changes: [] }), false, 'this one allows View Channel')
  assert.equal(matches({ action: AuditLogEvent.ChannelOverwriteDelete, extra: { id: 'r1' }, changes: [] }), false)
})

test('a channel update without an entry is logged as unknown; one by a bot only when the server logs bots', async () => {
  const guild = guildWith()
  const send = recorder()
  const find = entries()
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(channelOf(guild, { nsfw: false }), channelOf(guild, { nsfw: true }))
  assert.equal(find.calls.length, 2)
  assert.equal(send.sent[0].embeds[0].author.name, 'Unknown User')
  assert.equal(fieldsOf(send.sent[0]).Nsfw, 'Now: enabled\nWas: disabled')
  assert.equal(fieldsOf(send.sent[0]).ID, '```ini\nUser = Unknown, no audit log entry\nChannel = 600```')

  const bot = recorder()
  await load('channelUpdate').createHandler({ client: clientWith(), send: bot, findEntry: entries({ executor: user('b1', { bot: true }) }), wait: noWait })(channelOf(guild, { nsfw: false }), channelOf(guild, { nsfw: true }))
  assert.equal(bot.sent.length, 0)
})

test('a channel update shows the channel as it was at the event, though discord.js changed it during the fetch', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const after = channelOf(guild, { name: 'b', overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel)] })
  const find = async () => {
    after.name = 'c'
    after.permissionOverwrites.cache.set('r1', overwrite('r1', OverwriteType.Role, P.ViewChannel | P.SendMessages))
    return null
  }
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(
    channelOf(guild, { name: 'a', overwrites: [overwrite('r1', OverwriteType.Role)] }), after)
  assert.equal(fieldsOf(send.sent[0]).Name, 'Now: b\nWas: a')
  assert.equal(fieldsOf(send.sent[0])['role Mods'], '\nALLOW View Channels')
  assert.equal(send.sent[0].embeds[0].description, 'Text channel <#600> was updated (b)')
})

test('a stage channel update with a known user says whether it was opened or closed, as upstream', async () => {
  const guild = guildWith()
  const send = recorder()
  const after = channelOf(guild, { type: ChannelType.GuildStageVoice, name: 'stage', topic: null, bitrate: 32000 })
  // the next update (opening it, renamed) arrives during the fetch
  const find = async () => { Object.assign(after, { name: 'renamed', topic: 'open' }); return { executor: user('mod') } }
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(
    channelOf(guild, { type: ChannelType.GuildStageVoice, name: 'stage', topic: null, bitrate: 64000 }), after)
  assert.equal(send.sent[0].embeds[0].description, 'Stage Channel **stage** was closed')
})

// server

function serverWith (extra = {}) {
  const guild = guildWith({ channels: [{ id: 'c1', name: 'afk' }, { id: 'c2', name: 'lobby' }], members: [memberOf(user('mod'), 'Boss')] })
  return Object.assign(guild, { name: 'G', icon: null, splash: null, afkChannelId: null, afkTimeout: 300, systemChannelId: null, defaultMessageNotifications: 0, verificationLevel: 1, mfaLevel: 0, explicitContentFilter: 0, widgetEnabled: null, rulesChannelId: null, publicUpdatesChannelId: null, preferredLocale: 'en-US', description: null, premiumTier: 0 }, extra)
}

test('a server update shows the changed settings with upstream texts, and matches an entry by its keys', async () => {
  const send = recorder()
  const find = entries({ executor: user('mod') })
  const before = serverWith()
  const after = serverWith({ name: 'New *G*', afkChannelId: 'c1', afkTimeout: 900, verificationLevel: 3, icon: 'abc', features: ['COMMUNITY'] })
  await load('guildUpdate').createHandler({ send, findEntry: find, wait: noWait, now: () => 9000 })(before, after)
  const pkg = send.sent[0]
  assert.equal(pkg.eventName, 'guildUpdate')
  assert.equal(pkg.embeds[0].description, 'The guild was updated')
  assert.equal(pkg.embeds[0].author.name, 'namemod (Boss)')
  assert.deepEqual(fieldsOf(pkg), {
    'AFK Timeout': '► Now: **15** minutes\n► Was: **5** minutes',
    'AFK Channel': '► Now: **afk**\n► Was: **None**',
    Name: '► Now: **New \\*G\\***\n► Was: **G**',
    Icon: '► Now: **[This](https://cdn.discordapp.com/icons/g1/abc.png)**\n► Was: **None**',
    'Features ⚠ WARNING: This isn\'t changed very often!': '► Now: **COMMUNITY**\n► Was: **None**',
    'Verification Level': 'High - 10 minutes of membership required'
  })
  const opts = find.calls[0]
  assert.equal(opts.type, AuditLogEvent.GuildUpdate)
  assert.equal(opts.targetId, 'g1')
  assert.equal(opts.since, 9000)
  // features has no audit-log key, but settings with a key changed too, so the entry has one of those
  // keys: one without (a banner change, or nothing) is not this one
  assert.equal(opts.matches({ changes: [{ key: 'banner_hash', new: 'b1' }] }), false)
  assert.equal(opts.matches({ changes: [] }), false)
  assert.equal(opts.matches({ changes: [{ key: 'description', new: 'hi' }] }), false)

  const again = entries({ executor: user('mod') })
  await load('guildUpdate').createHandler({ send, findEntry: again, wait: noWait })(serverWith(), serverWith({ name: 'H', icon: 'abc' }))
  assert.equal(again.calls[0].matches({ changes: [{ key: 'icon_hash', new: 'abc' }] }), true)
  assert.equal(again.calls[0].matches({ changes: [{ key: 'description', new: 'hi' }] }), false)
})

test('a server update without an entry is not logged (as upstream), after a second look', async () => {
  const send = recorder()
  const find = entries()
  await load('guildUpdate').createHandler({ send, findEntry: find, wait: noWait })(serverWith(), serverWith({ name: 'H' }))
  assert.equal(find.calls.length, 2)
  assert.equal(send.sent.length, 0)
})

test('a server update Discord made itself (boost tier), or that shows the same (widget null to false), is not logged and fetches nothing', async () => {
  const send = recorder()
  const find = entries()
  await load('guildUpdate').createHandler({ send, findEntry: find, wait: noWait })(serverWith(), serverWith({ premiumTier: 2, features: [] }))
  await load('guildUpdate').createHandler({ send, findEntry: find, wait: noWait })(serverWith({ widgetEnabled: null }), serverWith({ widgetEnabled: false }))
  await load('guildUpdate').createHandler({ send, findEntry: find, wait: noWait })(serverWith({ description: null, afkTimeout: 0 }), serverWith({ description: '', afkTimeout: null }))
  assert.equal(find.calls.length, 0)
  assert.equal(send.sent.length, 0)
})

test('a server update with an uncached channel or an emptied description shows the id and None (upstream threw)', async () => {
  const send = recorder()
  await load('guildUpdate').createHandler({ send, findEntry: entries({ executor: user('mod') }), wait: noWait })(
    serverWith({ description: 'old', rulesChannelId: 'c2' }),
    serverWith({ description: null, rulesChannelId: 'c404' }))
  assert.deepEqual(fieldsOf(send.sent[0]), {
    'Rules Channel Location': '► Now: **c404**\n► Was: **lobby**',
    'Server Description': '► Now: **None**\n► Was: **old**'
  })
})

test('a server update shows the server as it was at the event, though discord.js changed it during the fetch', async () => {
  const send = recorder()
  const after = serverWith({ name: 'B' })
  const find = async () => { after.name = 'C'; return { executor: user('mod'), changes: [{ key: 'name' }] } }
  await load('guildUpdate').createHandler({ send, findEntry: find, wait: noWait })(serverWith({ name: 'A' }), after)
  assert.equal(fieldsOf(send.sent[0]).Name, '► Now: **B**\n► Was: **A**')
})

// review round 1

test('a role, channel or server name with < and > shows them as typed, as upstream', async () => {
  const guild = guildWith()
  const send = recorder()
  await load('guildRoleUpdate').createHandler({ send, findEntry: entries(), wait: noWait })(role('r1', 'fans', { guild }), role('r1', '<3 *fans*', { guild }))
  assert.equal(send.sent[0].embeds[0].description, 'A role was updated (<3 \\*fans\\*)')
  assert.equal(fieldsOf(send.sent[0]).Name, 'Now: <3 \\*fans\\*\nWas: fans')

  const chan = recorder()
  const stage = { type: ChannelType.GuildStageVoice, topic: null }
  await load('channelUpdate').createHandler({ client: clientWith(), send: chan, findEntry: entries({ executor: user('mod') }), wait: noWait })(
    channelOf(guild, { name: 'a', ...stage }), channelOf(guild, { name: '<b>', ...stage }))
  assert.equal(fieldsOf(chan.sent[0]).Name, 'Now: <b>\nWas: a')
  assert.equal(chan.sent[0].embeds[0].description, 'Stage Channel **<b>** was closed')
  await load('channelUpdate').createHandler({ client: clientWith(), send: chan, findEntry: entries(), wait: noWait })(channelOf(guild, { name: 'a' }), channelOf(guild, { name: '<b>' }))
  assert.equal(chan.sent[1].embeds[0].description, 'Text channel <#600> was updated (<b>)')

  const server = recorder()
  const before = serverWith({ name: 'G' })
  before.channels.cache.set('c3', { id: 'c3', name: '<rules>' })
  const after = serverWith({ name: '<G>', rulesChannelId: 'c3' })
  after.channels = before.channels
  await load('guildUpdate').createHandler({ send: server, findEntry: entries({ executor: user('mod') }), wait: noWait })(before, after)
  assert.equal(fieldsOf(server.sent[0]).Name, '► Now: **<G>**\n► Was: **G**')
  assert.equal(fieldsOf(server.sent[0])['Rules Channel Location'], '► Now: **<rules>**\n► Was: **None**')
})

test('a created role is logged with the name it had at the event, though renamed during the lookup', async () => {
  const guild = guildWith()
  const created = role('r1', 'new role', { guild })
  let looks = 0
  const find = async () => {
    if (++looks === 1) { Object.assign(created, { name: 'Moderators', managed: true, tags: { botId: 'b1' } }); return null }
    return { executor: null, executorId: 'u1' }
  }
  const send = recorder()
  await load('guildRoleCreate').createHandler({ send, findEntry: find, wait: noWait })(created)
  assert.deepEqual(fieldsOf(send.sent[0]), { Name: 'new role', Type: 'User', ID: '```ini\nRole = r1\nPerpetrator = u1```' })
})

test('a created channel is logged as it was at the event, though discord.js changed it during the lookup', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const channel = channelOf(guild, { name: 'new-channel', overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel)] })
  let looks = 0
  const find = async () => {
    if (++looks === 1) {
      Object.assign(channel, { name: 'renamed', type: ChannelType.GuildVoice })
      channel.permissionOverwrites.cache.set('r1', overwrite('r1', OverwriteType.Role, P.ViewChannel | P.SendMessages))
      return null
    }
    return { executor: null, executorId: 'u1' }
  }
  const send = recorder()
  await load('channelCreate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(channel)
  assert.equal(send.sent[0].embeds[0].description, 'Text channel created <#600>')
  assert.equal(fieldsOf(send.sent[0]).Name, 'new-channel')
  assert.equal(fieldsOf(send.sent[0]).Mods, 'Type: role\nPermissions: View Channels')
})

test('a role emoji change, which has no audit-log key, matches any entry for the role that does not contradict it', async () => {
  const guild = guildWith()
  const find = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    role('r1', 'A', { guild, unicodeEmoji: '🔥' }), role('r1', 'A', { guild, unicodeEmoji: '🌊' }))
  const { matches } = find.calls[0]
  assert.equal(matches({ changes: [] }), true)
  assert.equal(matches({ changes: [{ key: 'flags', old: 0, new: 1 }] }), false, 'the flags are not shown, but did not change here')
  assert.equal(matches({ changes: [{ key: 'position', old: 1, new: 2 }] }), false, 'nor the position')
  assert.equal(matches({ changes: [{ key: 'region', old: 'a', new: 'b' }] }), true, 'a key roles do not have')
  assert.equal(matches({ changes: [{ key: 'hoist', old: false, new: true }] }), false, 'hoist did not change here')
  assert.equal(matches({ changes: [{ key: 'permissions', old: '0', new: String(P.SendMessages) }] }), false, 'nor the permissions')

  const both = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: both, wait: noWait })(
    role('r1', 'A', { guild, unicodeEmoji: '🔥' }), role('r1', 'B', { guild, unicodeEmoji: '🌊' }))
  assert.equal(both.calls[0].matches({ changes: [{ key: 'name', old: 'A', new: 'B' }] }), true)
  assert.equal(both.calls[0].matches({ changes: [{ key: 'name', old: 'B', new: 'C' }] }), false, 'a later rename by someone else')
  assert.equal(both.calls[0].matches({ changes: [] }), false, 'the entry for a rename has the name')
  assert.equal(both.calls[0].matches({ changes: [{ key: 'flags', old: 0, new: 1 }] }), false)

  // the same when the permissions changed with the emoji: the entry has the permissions
  const perms = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: perms, wait: noWait })(
    role('r1', 'A', { guild, unicodeEmoji: '🔥' }), role('r1', 'A', { guild, unicodeEmoji: '🌊', permissions: bits(P.SendMessages) }))
  assert.equal(perms.calls[0].matches({ changes: [{ key: 'permissions', old: '0', new: String(P.SendMessages) }] }), true)
  assert.equal(perms.calls[0].matches({ changes: [] }), false)
  assert.equal(perms.calls[0].matches({ changes: [{ key: 'flags', old: 0, new: 1 }] }), false)
})

test('a role or server setting reset with no new value in the entry is read as its default', async () => {
  const guild = guildWith()
  const role0 = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: role0, wait: noWait })(
    role('r1', 'A', { guild, hoist: true, mentionable: true, permissions: bits(P.SendMessages) }), role('r1', 'A', { guild }))
  const off = role0.calls[0].matches
  assert.equal(off({ changes: [{ key: 'hoist', old: true }] }), true, 'hoist turned off')
  assert.equal(off({ changes: [{ key: 'mentionable', old: true }] }), true, 'mentionable turned off')
  assert.equal(off({ changes: [{ key: 'permissions', old: String(P.SendMessages) }] }), true, 'no permissions')
  const role1 = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: role1, wait: noWait })(
    role('r1', 'A', { guild }), role('r1', 'A', { guild, hoist: true, mentionable: true, permissions: bits(P.SendMessages) }))
  const on = role1.calls[0].matches
  assert.equal(on({ changes: [{ key: 'hoist', old: false }] }), false, 'a reset, not this change to on')
  assert.equal(on({ changes: [{ key: 'mentionable', old: false }] }), false)
  assert.equal(on({ changes: [{ key: 'permissions', old: '0' }] }), false)

  const settings = [['verificationLevel', 'verification_level'], ['explicitContentFilter', 'explicit_content_filter'], ['defaultMessageNotifications', 'default_message_notifications']]
  for (const [prop, key] of settings) {
    const down = entries({ executor: user('mod') })
    await load('guildUpdate').createHandler({ send: recorder(), findEntry: down, wait: noWait })(serverWith({ [prop]: 1 }), serverWith({ [prop]: 0 }))
    assert.equal(down.calls[0].matches({ changes: [{ key, old: 1 }] }), true, `${key} reset to 0`)
    const up = entries({ executor: user('mod') })
    await load('guildUpdate').createHandler({ send: recorder(), findEntry: up, wait: noWait })(serverWith({ [prop]: 0 }), serverWith({ [prop]: 1 }))
    assert.equal(up.calls[0].matches({ changes: [{ key, old: 0 }] }), false, `${key}: a reset, not this change to 1`)
  }
})

test('a role, server or topic update matches an entry by its new value, a missing one read as cleared', async () => {
  const guild = guildWith()
  const topic = entries()
  await load('channelUpdate').createHandler({ client: clientWith(), send: recorder(), findEntry: topic, wait: noWait })(channelOf(guild, { topic: 'a' }), channelOf(guild, { topic: 'b' }))
  const topicEntry = (changes) => ({ action: AuditLogEvent.ChannelUpdate, changes })
  assert.equal(topic.calls[0].matches(topicEntry([{ key: 'topic', old: 'a', new: 'b' }])), true)
  assert.equal(topic.calls[0].matches(topicEntry([{ key: 'topic', old: 'b', new: 'c' }])), false, 'a later topic change')
  assert.equal(topic.calls[0].matches(topicEntry([{ key: 'topic', old: 'a' }])), false, 'a clear, not this change to b')

  const find = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    role('r1', 'A', { guild, icon: 'abc', permissions: bits(P.SendMessages) }), role('r1', 'A', { guild, icon: null, permissions: bits(P.SendMessages | P.KickMembers) }))
  const { matches } = find.calls[0]
  assert.equal(matches({ changes: [{ key: 'icon_hash', old: 'abc' }] }), true, 'a cleared icon has no new value')
  assert.equal(matches({ changes: [{ key: 'icon_hash', old: 'abc', new: 'def' }] }), false)
  assert.equal(matches({ changes: [{ key: 'permissions', old: String(P.SendMessages), new: String(P.SendMessages | P.KickMembers) }] }), true)
  assert.equal(matches({ changes: [{ key: 'permissions', old: '0', new: String(P.SendMessages) }] }), false)

  const server = entries({ executor: user('mod') })
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: server, wait: noWait })(serverWith({ description: 'old', afkTimeout: 300 }), serverWith({ description: null, afkTimeout: 900 }))
  const fits = server.calls[0].matches
  assert.equal(fits({ changes: [{ key: 'description', old: 'old' }] }), true, 'an emptied description has no new value')
  assert.equal(fits({ changes: [{ key: 'afk_timeout', old: 300, new: 900 }] }), true)
  assert.equal(fits({ changes: [{ key: 'afk_timeout', old: 900, new: 1800 }] }), false)
})

test('a server update with features changed still rejects an entry that contradicts another change', async () => {
  const find = entries({ executor: user('mod') })
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(serverWith({ name: 'G' }), serverWith({ name: 'H', features: ['COMMUNITY'] }))
  const { matches } = find.calls[0]
  assert.equal(matches({ changes: [{ key: 'name', old: 'G', new: 'H' }] }), true)
  assert.equal(matches({ changes: [{ key: 'banner_hash', new: 'b1' }] }), false, 'the name changed too, so the entry has the name')
  assert.equal(matches({ changes: [] }), false)
  assert.equal(matches({ changes: [{ key: 'verification_level', old: 1, new: 2 }] }), false, 'the verification level did not change here')
  assert.equal(matches({ changes: [{ key: 'name', old: 'H', new: 'I' }] }), false)
})

test('a server features change does not hold an entry for an unknown widget setting (null) against it', async () => {
  const find = entries({ executor: user('mod') })
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(serverWith({ widgetEnabled: null }), serverWith({ widgetEnabled: null, features: ['COMMUNITY'] }))
  assert.equal(find.calls[0].matches({ changes: [{ key: 'widget_enabled', old: false, new: true }] }), true, 'not known to be unchanged')
  const known = entries({ executor: user('mod') })
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: known, wait: noWait })(serverWith({ widgetEnabled: false }), serverWith({ widgetEnabled: false, features: ['COMMUNITY'] }))
  assert.equal(known.calls[0].matches({ changes: [{ key: 'widget_enabled', old: false, new: true }] }), false, 'known, and unchanged')
})

test('a server features change holds the settings not compared that it shows unchanged against an entry', async () => {
  const held = { banner: 'b0', vanityURLCode: 'old', premiumProgressBarEnabled: false, safetyAlertsChannelId: 'c1', discoverySplash: 'd0', ownerId: 'u1', widgetChannelId: 'c2' }
  // a new bit field on each update, with the same value
  const flags = () => ({ systemChannelFlags: { bitfield: 4 } })
  const find = entries()
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(serverWith({ ...held, ...flags() }), serverWith({ ...held, ...flags(), features: ['COMMUNITY'] }))
  const { matches } = find.calls[0]
  assert.equal(matches({ changes: [] }), true, 'a features change has no key')
  for (const key of ['banner_hash', 'vanity_url_code', 'system_channel_flags', 'premium_progress_bar_enabled', 'safety_alerts_channel_id', 'discovery_splash_hash', 'owner_id', 'widget_channel_id']) {
    assert.equal(matches({ changes: [{ key, old: 'x', new: 'y' }] }), false, `${key} did not change here`)
  }
  assert.equal(matches({ changes: [{ key: 'region', old: 'x', new: 'y' }] }), true, 'a setting not held')

  // a banner that changed in this event is not held; a widget channel not known (null) is not either
  const changed = entries()
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: changed, wait: noWait })(serverWith({ banner: 'b0', widgetChannelId: null }), serverWith({ banner: 'b1', widgetChannelId: null, features: ['COMMUNITY'] }))
  assert.equal(changed.calls[0].matches({ changes: [{ key: 'banner_hash', old: 'b0', new: 'b1' }] }), true)
  assert.equal(changed.calls[0].matches({ changes: [{ key: 'widget_channel_id', old: null, new: 'c2' }] }), true, 'not known to be unchanged')
})

test('a changed or created overwrite matches only an entry with its allow and deny as they are now', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const before = channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel)] })
  const after = channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel, P.SendMessages), overwrite('u9', OverwriteType.Member, P.ViewChannel)] })
  const find = entries({ executor: user('mod') })
  await load('channelUpdate').createHandler({ client: clientWith(), send: recorder(), findEntry: find, wait: noWait })(before, after)
  assert.deepEqual(find.calls.map(c => c.type), [AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteUpdate])
  const { matches } = find.calls[0]
  const update = changes => ({ action: AuditLogEvent.ChannelOverwriteUpdate, extra: { id: 'r1' }, changes })
  assert.equal(matches(update([{ key: 'deny', old: '0', new: String(P.SendMessages) }])), true)
  assert.equal(matches(update([{ key: 'deny', old: String(P.SendMessages), new: '0' }])), false, 'a later change back')
  assert.equal(matches(update([{ key: 'allow', old: String(P.ViewChannel), new: '0' }])), false)
  // an entry must change a side that changed here: only the deny did
  assert.equal(matches(update([])), false, 'an entry that changed nothing')
  assert.equal(matches(update([{ key: 'allow', old: String(P.ViewChannel | P.SendMessages), new: String(P.ViewChannel) }])), false, 'an earlier change of the allow, which still shows its value')
  assert.equal(matches(update([{ key: 'allow', old: String(P.ViewChannel), new: String(P.ViewChannel) }, { key: 'deny', old: '0', new: String(P.SendMessages) }])), true, 'both sides listed')
  const create = changes => ({ action: AuditLogEvent.ChannelOverwriteCreate, extra: { id: 'u9' }, changes })
  assert.equal(matches(create([{ key: 'allow', new: String(P.ViewChannel) }, { key: 'deny', new: '0' }])), true)
  assert.equal(matches(create([{ key: 'allow', new: String(P.SendMessages) }, { key: 'deny', new: '0' }])), false)
})

test('a channel update looks up each type of change seen, and takes the newest fitting entry', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const before = channelOf(guild, { name: 'a', overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel)] })
  const after = channelOf(guild, { name: 'b', overwrites: [overwrite('u9', OverwriteType.Member, P.ViewChannel)] })
  const find = entries({ executor: user('old'), createdTimestamp: 1000 }, null, { executor: user('new'), createdTimestamp: 2000 })
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(before, after)
  assert.deepEqual(find.calls.map(c => c.type), [AuditLogEvent.ChannelUpdate, AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteDelete])
  assert.ok(find.calls.every(c => c.limit === 50 && c.targetId === '600'))
  assert.match(fieldsOf(send.sent[0]).ID, /User = new/)
})

test('a removed overwrite for a role already deleted is not logged, and fetches nothing', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  guild.roles.cache.delete('r1')
  const send = recorder()
  const find = entries()
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: find, wait: noWait })(
    channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel)] }), channelOf(guild))
  assert.equal(find.calls.length, 0)
  assert.equal(send.sent.length, 0)
})

test('a removed overwrite for a role deleted during the lookup is not logged; the rest of the update is', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods', { color: 0xff0000 }), role('r2', 'Helpers', { color: 0x00ff00 })] })
  const gone = async () => { guild.roles.cache.delete('r1'); return null }

  const quiet = recorder()
  const find = async (g, opts) => { find.calls.push(opts); return gone() }
  find.calls = []
  await load('channelUpdate').createHandler({ client: clientWith(), send: quiet, findEntry: find, wait: noWait })(
    channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel)] }), channelOf(guild))
  assert.deepEqual(find.calls.map(c => c.type), [AuditLogEvent.ChannelOverwriteDelete], 'looked up at the event, not again: nothing is left to log')
  assert.equal(quiet.sent.length, 0)

  guild.roles.cache.set('r1', role('r1', 'Mods', { color: 0xff0000, guild }))
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: gone, wait: noWait })(
    channelOf(guild, { name: 'a', overwrites: [overwrite('r2', OverwriteType.Role, P.ViewChannel), overwrite('r1', OverwriteType.Role, P.ViewChannel)] }),
    channelOf(guild, { name: 'b' }))
  assert.deepEqual(names(send.sent[0]), ['Creation date', 'Name', 'Overwrite Removed', 'ID'])
  assert.equal(fieldsOf(send.sent[0])['Overwrite Removed'], 'For: role Helpers')
  assert.equal(send.sent[0].embeds[0].color, 0x00ff00, 'not the deleted role\'s colour')
})

test('a removed overwrite for a role that still exists, or for a member, is still logged', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const send = recorder()
  await load('channelUpdate').createHandler({ client: clientWith(), send, findEntry: entries(), wait: noWait })(
    channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel), overwrite('u9', OverwriteType.Member, P.ViewChannel)] }), channelOf(guild))
  assert.deepEqual(send.sent[0].embeds[0].fields.filter(f => f.name === 'Overwrite Removed').map(f => f.value), ['For: role Mods', 'For: member <@u9>'])
})

test('a server update from an unknown widget setting (null) to on is not shown without an entry turning it on', async () => {
  const send = recorder()
  const find = entries({ executor: user('mod') })
  await load('guildUpdate').createHandler({ send, findEntry: find, wait: noWait })(serverWith({ widgetEnabled: null }), serverWith({ widgetEnabled: true, name: 'H' }))
  assert.deepEqual(Object.keys(fieldsOf(send.sent[0])), ['Name'])
  await load('guildUpdate').createHandler({ send, findEntry: find, wait: noWait })(serverWith({ widgetEnabled: null }), serverWith({ widgetEnabled: true }))
  assert.equal(send.sent.length, 1)
  await load('guildUpdate').createHandler({ send, findEntry: entries({ executor: user('mod') }), wait: noWait })(serverWith({ widgetEnabled: false }), serverWith({ widgetEnabled: true }))
  assert.equal(fieldsOf(send.sent[1])['Widget Enabled'], '► Now: **Enabled**\n► Was: **Disabled**')
})

// review round 4

test('a role colour entry must change the main colour: one with no old value that sets the old default does not', async () => {
  const guild = guildWith()
  const find = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    role('r1', 'A', { guild, color: 0xff0000 }), role('r1', 'A', { guild, color: 0 }))
  const { matches } = find.calls[0]
  const colors = primary => ({ primary_color: primary, secondary_color: null, tertiary_color: null })
  assert.equal(matches({ changes: [{ key: 'color', old: 0xff0000 }] }), true, 'reset, no new value')
  assert.equal(matches({ changes: [{ key: 'color', new: 0 }] }), false, 'no old value: from 0 to 0')
  assert.equal(matches({ changes: [{ key: 'colors', old: colors(0xff0000), new: colors(0) }] }), true)
  assert.equal(matches({ changes: [{ key: 'colors', new: colors(0) }] }), false, 'no old value: from 0 to 0')
  assert.equal(matches({ changes: [{ key: 'colors', old: colors(0xff0000), new: { ...colors(0), secondary_color: 0xabcdef } }] }), false, 'another second colour than the role has')
})

test('a role update with optional or unshown settings changed: an entry with their keys must have their values', async () => {
  const guild = guildWith()
  const find = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    role('r1', 'A', { guild, unicodeEmoji: null, flags: { bitfield: 0 } }), role('r1', 'A', { guild, unicodeEmoji: '🔥', flags: { bitfield: 1 } }))
  const { matches } = find.calls[0]
  assert.equal(matches({ changes: [] }), true, 'no key: the fallback')
  assert.equal(matches({ changes: [{ key: 'unicode_emoji', new: '🔥' }] }), true)
  assert.equal(matches({ changes: [{ key: 'unicode_emoji', old: '🔥', new: '🌊' }] }), false)
  assert.equal(matches({ changes: [{ key: 'flags', old: 0, new: 1 }] }), true)
  assert.equal(matches({ changes: [{ key: 'flags', old: 0, new: 2 }] }), false)
  assert.equal(matches({ changes: [{ key: 'hoist', old: false, new: true }] }), false, 'still held')

  // with a change that has a key, an optional key does not stand in for it
  const named = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: named, wait: noWait })(
    role('r1', 'A', { guild }), role('r1', 'B', { guild, unicodeEmoji: '🔥' }))
  assert.equal(named.calls[0].matches({ changes: [{ key: 'unicode_emoji', new: '🔥' }] }), false)
  assert.equal(named.calls[0].matches({ changes: [{ key: 'name', old: 'A', new: 'B' }, { key: 'unicode_emoji', new: '🔥' }] }), true)
  assert.equal(named.calls[0].matches({ changes: [{ key: 'name', old: 'A', new: 'B' }, { key: 'unicode_emoji', new: '🌊' }] }), false)

  // an emoji the event shows unchanged is held
  const managed = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: managed, wait: noWait })(
    role('r1', 'A', { guild, unicodeEmoji: '🔥' }), role('r1', 'A', { guild, unicodeEmoji: '🔥', managed: true }))
  assert.equal(managed.calls[0].matches({ changes: [{ key: 'unicode_emoji', old: '🔥', new: '🌊' }] }), false)
})

test('a role or server entry whose old value is not what the setting had is not this change', async () => {
  const guild = guildWith()
  const find = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    role('r1', 'A', { guild, permissions: bits(P.SendMessages) }), role('r1', 'A', { guild, hoist: true, permissions: bits(P.KickMembers) }))
  const { matches } = find.calls[0]
  assert.equal(matches({ changes: [{ key: 'hoist', old: false, new: true }] }), true)
  assert.equal(matches({ changes: [{ key: 'hoist', new: true }] }), true, 'no old value: not compared')
  assert.equal(matches({ changes: [{ key: 'hoist', old: true, new: true }] }), false)
  assert.equal(matches({ changes: [{ key: 'permissions', old: String(P.SendMessages), new: String(P.KickMembers) }] }), true)
  assert.equal(matches({ changes: [{ key: 'permissions', old: String(P.BanMembers), new: String(P.KickMembers) }] }), false)

  const server = entries({ executor: user('mod') })
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: server, wait: noWait })(serverWith({ verificationLevel: 1 }), serverWith({ verificationLevel: 3 }))
  assert.equal(server.calls[0].matches({ changes: [{ key: 'verification_level', old: 1, new: 3 }] }), true)
  assert.equal(server.calls[0].matches({ changes: [{ key: 'verification_level', old: 2, new: 3 }] }), false)
})

test('a server update: a features entry must have the features now, and a held setting that changed its value', async () => {
  const find = entries()
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(serverWith({ banner: 'b0', features: ['NEWS'] }), serverWith({ banner: 'b1', features: ['COMMUNITY', 'NEWS'] }))
  const { matches } = find.calls[0]
  assert.equal(matches({ changes: [] }), true, 'no key: the fallback')
  assert.equal(matches({ changes: [{ key: 'features', old: ['NEWS'], new: ['NEWS', 'COMMUNITY'] }] }), true, 'in any order')
  assert.equal(matches({ changes: [{ key: 'features', old: ['COMMUNITY', 'NEWS'], new: ['NEWS'] }] }), false)
  assert.equal(matches({ changes: [{ key: 'banner_hash', old: 'b0', new: 'b1' }] }), true)
  assert.equal(matches({ changes: [{ key: 'banner_hash', old: 'b1', new: 'b2' }] }), false)

  // with a change that has a key, a features entry does not stand in for it
  const named = entries()
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: named, wait: noWait })(serverWith({ features: [] }), serverWith({ name: 'H', features: ['COMMUNITY'] }))
  assert.equal(named.calls[0].matches({ changes: [{ key: 'features', old: [], new: ['COMMUNITY'] }] }), false)
})

test('an overwrite update entry whose old allow or deny is not what the overwrite had is not this change', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const before = channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel)] })
  const after = channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ViewChannel | P.SendMessages)] })
  const find = entries({ executor: user('mod') })
  await load('channelUpdate').createHandler({ client: clientWith(), send: recorder(), findEntry: find, wait: noWait })(before, after)
  const update = changes => ({ action: AuditLogEvent.ChannelOverwriteUpdate, extra: { id: 'r1' }, changes })
  const { matches } = find.calls[0]
  assert.equal(matches(update([{ key: 'allow', old: String(P.ViewChannel), new: String(P.ViewChannel | P.SendMessages) }])), true)
  assert.equal(matches(update([{ key: 'allow', new: String(P.ViewChannel | P.SendMessages) }])), true, 'no old value: not compared')
  assert.equal(matches(update([{ key: 'allow', old: '0', new: String(P.ViewChannel | P.SendMessages) }])), false)
  assert.equal(matches(update([{ key: 'allow', old: String(P.ViewChannel), new: String(P.ViewChannel | P.AttachFiles) }])), false, 'its new allow is not this one')
  assert.equal(matches(update([{ key: 'allow', old: String(P.ViewChannel) }])), false, 'no new value: the allow cleared, not this one')
})

test('a role update is coloured as the role was at the event, though discord.js changed it during the lookup', async () => {
  const guild = guildWith()
  const after = role('r1', 'A', { guild, color: 0x00ff00 })
  let looks = 0
  const find = async () => {
    if (++looks === 1) { Object.assign(after, { color: 0x0000ff, colors: { primaryColor: 0x0000ff } }); return null }
    return { executor: null, executorId: 'u1' }
  }
  const send = recorder()
  await load('guildRoleUpdate').createHandler({ send, findEntry: find, wait: noWait })(role('r1', 'A', { guild, color: 0xff0000 }), after)
  assert.equal(fieldsOf(send.sent[0]).Color, 'Now: #00ff00\nWas: #ff0000')
  assert.equal(send.sent[0].embeds[0].color, 0x00ff00)
})

test('a managed role that is not a bot\'s (booster, integration) is not shown as a bot role when created or deleted', async () => {
  const guild = guildWith()
  const send = recorder()
  const create = load('guildRoleCreate').createHandler({ send, findEntry: entries(), wait: noWait })
  const remove = load('guildRoleDelete').createHandler({ send, findEntry: entries(), wait: noWait })
  for (const tags of [{ premiumSubscriberRole: true }, { integrationId: 'i1' }]) {
    const r = role('r9', 'Managed', { guild, managed: true, tags })
    await create(r)
    assert.equal(fieldsOf(send.sent.at(-1)).Type, 'User')
    assert.match(fieldsOf(send.sent.at(-1)).ID, /Perpetrator = Unknown/)
    await remove(r)
    assert.match(fieldsOf(send.sent.at(-1)).ID, /Perpetrator = Unknown/)
  }
})

// review round 5

test('a role update holds every setting it shows unchanged against any entry, by value', async () => {
  const guild = guildWith()
  const find = entries({ executor: user('mod') })
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    role('r1', 'A', { guild, rawPosition: 2, flags: { bitfield: 0 }, permissions: bits(P.SendMessages) }), role('r1', 'B', { guild, rawPosition: 2, flags: { bitfield: 0 }, permissions: bits(P.SendMessages) }))
  const { matches } = find.calls[0]
  const name = { key: 'name', old: 'A', new: 'B' }
  assert.equal(matches({ changes: [name] }), true)
  for (const [held, noOp] of [
    [{ key: 'hoist', old: false, new: true }, { key: 'hoist', old: false, new: false }],
    [{ key: 'hoist', new: true }, { key: 'hoist', new: false }],
    [{ key: 'color', old: 0, new: 255 }, { key: 'color', old: 0, new: 0 }],
    [{ key: 'permissions', old: String(P.SendMessages), new: String(P.SendMessages | P.KickMembers) }, { key: 'permissions', old: String(P.SendMessages), new: String(P.SendMessages) }],
    [{ key: 'permissions', old: '0', new: String(P.SendMessages) }, { key: 'permissions', new: String(P.SendMessages) }],
    [{ key: 'position', old: 1, new: 2 }, { key: 'position', old: 2, new: 2 }],
    [{ key: 'flags', old: 0, new: 1 }, { key: 'flags', old: 0, new: 0 }],
    [{ key: 'unicode_emoji', new: '🔥' }, { key: 'unicode_emoji', old: null, new: null }]
  ]) {
    assert.equal(matches({ changes: [name, held] }), false, `${JSON.stringify(held)} changes a setting that did not change`)
    assert.equal(matches({ changes: [name, noOp] }), true, `${JSON.stringify(noOp)} is a no-op`)
  }
})

test('a channel update holds every setting it shows unchanged against any entry, but the video quality', async () => {
  const guild = guildWith()
  const find = entries({ executor: user('mod') })
  await load('channelUpdate').createHandler({ client: clientWith(), send: recorder(), findEntry: find, wait: noWait })(
    channelOf(guild, { videoQualityMode: VideoQualityMode.Full, topic: 'old' }), channelOf(guild, { name: 'b', videoQualityMode: VideoQualityMode.Full, topic: 'old' }))
  const matches = e => find.calls[0].matches({ action: AuditLogEvent.ChannelUpdate, ...e })
  const name = { key: 'name', old: 'general', new: 'b' }
  assert.equal(matches({ changes: [name, { key: 'nsfw', old: false, new: true }] }), false)
  assert.equal(matches({ changes: [name, { key: 'nsfw', old: false, new: false }] }), true)
  assert.equal(matches({ changes: [name, { key: 'rate_limit_per_user', new: 10 }] }), false)
  assert.equal(matches({ changes: [name, { key: 'rate_limit_per_user', old: 0, new: 0 }] }), true)
  assert.equal(matches({ changes: [name, { key: 'topic', old: 'old', new: 'new' }] }), false)
  assert.equal(matches({ changes: [name, { key: 'topic', old: 'old', new: 'old' }] }), true)
  // after a reset to automatic, the bot's copy can still say 720p
  assert.equal(matches({ changes: [name, { key: 'video_quality_mode', old: 2, new: 1 }] }), true, 'not held')
})

test('a server update holds every setting it shows unchanged against any entry, by value, the widget only when known', async () => {
  const find = entries()
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    serverWith({ banner: 'b0', widgetEnabled: null }), serverWith({ name: 'H', banner: 'b0', widgetEnabled: null }))
  const { matches } = find.calls[0]
  const name = { key: 'name', old: 'G', new: 'H' }
  assert.equal(matches({ changes: [name, { key: 'afk_timeout', old: 300, new: 900 }] }), false)
  assert.equal(matches({ changes: [name, { key: 'afk_timeout', old: 300, new: 300 }] }), true)
  assert.equal(matches({ changes: [name, { key: 'banner_hash', old: 'b0', new: 'b1' }] }), false)
  assert.equal(matches({ changes: [name, { key: 'banner_hash', old: 'b0', new: 'b0' }] }), true)
  assert.equal(matches({ changes: [name, { key: 'features', old: [], new: ['COMMUNITY'] }] }), false)
  assert.equal(matches({ changes: [name, { key: 'features', old: ['NEWS'], new: ['NEWS'] }] }), true, 'adds and removes nothing')
  assert.equal(matches({ changes: [name, { key: 'widget_enabled', old: false, new: true }] }), true, 'not known')
})

test('a features entry is matched by what it added and removed, not by its lists', async () => {
  const find = entries()
  await load('guildUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    serverWith({ features: ['BANNER', 'NEWS'] }), serverWith({ features: ['BANNER', 'COMMUNITY'] }))
  const { matches } = find.calls[0]
  const features = (old, now) => ({ changes: [{ key: 'features', ...(old ? { old } : {}), new: now }] })
  assert.equal(matches(features(['NEWS'], ['COMMUNITY'])), true, 'without the boost perks')
  assert.equal(matches(features(['BANNER', 'NEWS'], ['COMMUNITY', 'BANNER'])), true)
  assert.equal(matches(features(['NEWS'], ['NEWS', 'COMMUNITY'])), false, 'NEWS not removed')
  assert.equal(matches(features([], ['COMMUNITY'])), false, 'NEWS not removed')
  assert.equal(matches(features(['NEWS'], ['COMMUNITY', 'DISCOVERABLE'])), false, 'another feature added')
  assert.equal(matches(features(['NEWS', 'COMMUNITY'], ['NEWS'])), false, 'the opposite change')
  assert.equal(matches(features(null, ['COMMUNITY'])), true, 'no old list: the new one has the added and none of the removed')
  assert.equal(matches(features(null, ['COMMUNITY', 'NEWS'])), false, 'no old list, NEWS still in')
  assert.equal(matches(features(null, [])), false, 'no old list, COMMUNITY missing')
  assert.equal(matches({ changes: [{ key: 'features', old: ['NEWS'] }] }), false, 'no new list: none')
})

test('a permission entry is compared on the bits that changed: the bot\'s copy of the others may be stale', async () => {
  const guild = guildWith()
  const find = entries({ executor: user('mod') })
  // the bot's copy lacks Pin Messages, which Discord added on its side; a moderator then grants Ban Members
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    role('r1', 'A', { guild, permissions: bits(P.ManageMessages) }), role('r1', 'A', { guild, permissions: bits(P.ManageMessages | P.PinMessages | P.BanMembers) }))
  const { matches } = find.calls[0]
  const perms = (old, now) => ({ changes: [{ key: 'permissions', old: String(old), new: String(now) }] })
  const now = P.ManageMessages | P.PinMessages | P.BanMembers
  assert.equal(matches(perms(P.ManageMessages | P.PinMessages, now)), true, 'the stale bit is not changed by the entry')
  assert.equal(matches(perms(P.ManageMessages, now)), true)
  assert.equal(matches(perms(P.ManageMessages | P.PinMessages | P.KickMembers, now)), false, 'it changes a bit that did not change here')
  assert.equal(matches(perms(now, now)), false, 'it changes nothing')
  assert.equal(matches(perms(P.ManageMessages, now | P.KickMembers)), false, 'its new value is not this one')
  assert.equal(matches({ changes: [{ key: 'permissions', old: 'x', new: String(now) }] }), false, 'not a bit field')
})

test('an overwrite update entry is compared on the bits that changed; a side that did not change must be a no-op', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const before = channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ManageMessages, P.SendMessages)] })
  const after = channelOf(guild, { overwrites: [overwrite('r1', OverwriteType.Role, P.ManageMessages | P.PinMessages | P.AttachFiles, P.SendMessages)] })
  const find = entries({ executor: user('mod') })
  await load('channelUpdate').createHandler({ client: clientWith(), send: recorder(), findEntry: find, wait: noWait })(before, after)
  const update = changes => ({ action: AuditLogEvent.ChannelOverwriteUpdate, extra: { id: 'r1' }, changes })
  const { matches } = find.calls[0]
  const now = String(P.ManageMessages | P.PinMessages | P.AttachFiles)
  assert.equal(matches(update([{ key: 'allow', old: String(P.ManageMessages | P.PinMessages), new: now }])), true, 'the stale bit is not changed by the entry')
  assert.equal(matches(update([{ key: 'allow', old: String(P.ManageMessages | P.PinMessages | P.KickMembers), new: now }])), false, 'it changes a bit that did not change here')
  assert.equal(matches(update([{ key: 'allow', old: now, new: now }])), false, 'it changes nothing')
  const allow = { key: 'allow', old: String(P.ManageMessages), new: now }
  assert.equal(matches(update([allow, { key: 'deny', old: String(P.SendMessages), new: String(P.SendMessages) }])), true, 'the deny listed as a no-op')
  assert.equal(matches(update([allow, { key: 'deny', old: '0', new: String(P.SendMessages) }])), false, 'the deny did not change here')
})

test('a role colours entry has every colour as the bot\'s copy had it, and changes no colour that did not change', async () => {
  const guild = guildWith()
  const find = entries({ executor: user('mod') })
  const gradient = (primary, secondary) => ({ color: primary, colors: { primaryColor: primary, secondaryColor: secondary, tertiaryColor: null } })
  // the bot's copy has the second colour 0x111111; Discord had 0x222222
  await load('guildRoleUpdate').createHandler({ send: recorder(), findEntry: find, wait: noWait })(
    role('r1', 'A', { guild, ...gradient(0xff0000, 0x111111) }), role('r1', 'A', { guild, ...gradient(0x00ff00, 0x222222) }))
  const colors = (primary, secondary, tertiary = null) => ({ primary_color: primary, secondary_color: secondary, tertiary_color: tertiary })
  const { matches } = find.calls[0]
  assert.equal(matches({ changes: [{ key: 'colors', old: colors(0xff0000, 0x222222), new: colors(0x00ff00, 0x222222) }] }), false, 'the second colour left as it is, from another value than the bot\'s copy had')
  assert.equal(matches({ changes: [{ key: 'colors', old: colors(0xff0000, 0x111111), new: colors(0x00ff00, 0x222222) }] }), true)
  assert.equal(matches({ changes: [{ key: 'colors', old: colors(0xff0000, 0x333333), new: colors(0x00ff00, 0x222222) }] }), false, 'the second colour from another value')
  assert.equal(matches({ changes: [{ key: 'colors', old: colors(0xff0000, 0x222222, 0x444444), new: colors(0x00ff00, 0x222222) }] }), false, 'the third colour did not change here')
  assert.equal(matches({ changes: [{ key: 'colors', new: colors(0x00ff00, 0x222222) }] }), true, 'no old colours')
  assert.equal(matches({ changes: [{ key: 'colors', new: colors(0x00ff00, 0x333333) }] }), false, 'no old colours, another second colour than the role has')
})
