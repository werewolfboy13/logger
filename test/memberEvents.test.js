const test = require('node:test')
const assert = require('node:assert/strict')
const { Collection, Events, AuditLogEvent, GuildFeature, PermissionFlagsBits } = require('discord.js')
const { fakeLogger } = require('./helpers')
const { createInviteCache } = require('../src/bot/modules/invitecache')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const load = name => require(`../src/bot/events/${name}.js`)

// Objects shaped like discord.js structures.
const user = (id, extra = {}) => ({ id, username: `name${id}`, tag: `name${id}`, globalName: null, bot: false, createdTimestamp: 0, displayAvatarURL: () => `https://cdn/${id}.png`, ...extra })
const role = (id, name, extra = {}) => ({ id, name, position: 1, color: 0, ...extra })
function settingsWith ({ logs = {}, disabled = [], logBots = false } = {}) {
  return { getEventByName: n => logs[n], eventIsDisabled: n => disabled.includes(n), isLogBots: () => logBots }
}
const ALL = Object.fromEntries(['guildMemberKick', 'guildMemberRemove', 'guildMemberUpdate', 'guildMemberNickUpdate', 'guildMemberVerify', 'guildMemberBoostUpdate'].map(n => [n, 'log1']))

function guildWith ({ roles = [], perms = [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ViewAuditLog], features = [], invites, vanity = null } = {}) {
  const everyone = role('g1', '@everyone', { position: 0 })
  const cache = new Collection([everyone, ...roles].map(r => [r.id, r]))
  return {
    id: 'g1',
    memberCount: 1234,
    features,
    vanityURLCode: vanity,
    roles: { cache, everyone },
    members: { me: { permissions: { has: f => perms.includes(f) } } },
    invites: { fetch: async () => { if (invites instanceof Error) throw invites; return new Collection((invites ?? []).map(i => [i.code, i])) } }
  }
}
function memberOf (guild, u, { roles = [], nickname = null, joinedTimestamp = 5000, pending = false, premiumSinceTimestamp = null, communicationDisabledUntilTimestamp = null } = {}) {
  return {
    id: u.id,
    user: u,
    guild,
    nickname,
    pending,
    premiumSinceTimestamp,
    communicationDisabledUntilTimestamp,
    joinedTimestamp,
    get partial () { return this.joinedTimestamp === null },
    roles: { cache: new Collection([guild.roles.cache.get('g1'), ...roles].map(r => [r.id, r])) },
    displayAvatarURL: () => `https://cdn/m${u.id}.png`
  }
}
function clientWith (settings, channels = new Map()) {
  return { user: { id: 'bot' }, guildSettingsCache: settings ? { g1: settings } : {}, channels: { cache: channels } }
}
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
const fieldsOf = pkg => Object.fromEntries(pkg.embeds[0].fields.map(f => [f.name, f.value]))

test('the 4a events listen to the right discord.js events; only the single-setting logs are gated', () => {
  const expect = {
    guildBanAdd: [Events.GuildBanAdd, 'guildBanAdd'],
    guildBanRemove: [Events.GuildBanRemove, 'guildBanRemove'],
    guildMemberAdd: [Events.GuildMemberAdd, 'guildMemberAdd'],
    guildMemberRemove: [Events.GuildMemberRemove, undefined],
    guildMemberUpdate: [Events.GuildMemberUpdate, undefined],
    inviteCreate: [Events.InviteCreate, undefined],
    inviteDelete: [Events.InviteDelete, undefined],
    guildCreate: [Events.GuildCreate, undefined],
    guildDelete: [Events.GuildDelete, undefined]
  }
  for (const [file, [on, settingsName]] of Object.entries(expect)) {
    const mod = load(file)
    assert.equal(mod.on, on, file)
    assert.equal(mod.settingsName, settingsName, file)
    assert.equal(typeof mod.guildId, settingsName ? 'function' : 'undefined', file)
  }
  const guild = guildWith()
  assert.equal(load('guildBanAdd').guildId({ guild, user: user('u1') }), 'g1')
  assert.equal(load('guildMemberAdd').guildId(memberOf(guild, user('u1'))), 'g1')
})

// bans

test('a ban is logged with who banned and why', async () => {
  const send = recorder()
  const find = entries({ executor: user('mod'), reason: 'spam' })
  const handle = load('guildBanAdd').createHandler({ send, findEntry: find, wait: async () => assert.fail('no wait'), now: () => 9000 })
  await handle({ guild: guildWith(), user: user('u1'), reason: null })
  const pkg = send.sent[0]
  assert.equal(pkg.eventName, 'guildBanAdd')
  assert.equal(pkg.embeds[0].description, 'nameu1 was banned')
  assert.equal(fieldsOf(pkg).Reason, 'spam')
  assert.match(fieldsOf(pkg).ID, /User = u1\nPerpetrator = mod/)
  assert.equal(pkg.embeds[0].footer.text, 'namemod')
  assert.deepEqual(find.calls[0], { type: AuditLogEvent.MemberBanAdd, targetId: 'u1', maxAgeMs: 3000, since: 9000 })
})

test('a ban without an audit entry looks, waits, looks again, then is logged with an unknown perpetrator', async () => {
  const send = recorder()
  const steps = []
  let t = 9000
  const find = async (guild, opts) => { steps.push(['look', opts.since, opts.maxAgeMs]); return null }
  const handle = load('guildBanAdd').createHandler({ send, findEntry: find, wait: async ms => { steps.push(['wait', ms]); t += ms }, now: () => t++ })
  await handle({ guild: guildWith(), user: user('u1'), reason: null })
  // the window starts at the event for both looks, though the clock moved on; tight on the first
  assert.deepEqual(steps, [['look', 9000, 3000], ['wait', load('guildBanAdd').RETRY_MS], ['look', 9000, 15000]])
  assert.match(fieldsOf(send.sent[0]).ID, /Perpetrator = Unknown/)
  assert.equal(fieldsOf(send.sent[0]).Reason, 'None provided')
  assert.equal(send.sent[0].embeds[0].footer, undefined, 'the sender adds the bot footer')
})

test('a ban found on the second look uses that entry', async () => {
  const send = recorder()
  const handle = load('guildBanAdd').createHandler({ send, findEntry: entries(null, { executor: user('mod'), reason: null }), wait: async () => {} })
  await handle({ guild: guildWith(), user: user('u1'), reason: 'from the gateway' })
  assert.match(fieldsOf(send.sent[0]).ID, /Perpetrator = mod/)
  assert.equal(fieldsOf(send.sent[0]).Reason, 'from the gateway')
})

test('an unban is logged with or without an audit entry', async () => {
  const send = recorder()
  const handle = load('guildBanRemove').createHandler({ send, findEntry: entries({ executor: user('mod'), reason: 'appeal' }, null), now: () => 5 })
  await handle({ guild: guildWith(), user: user('u1') })
  await handle({ guild: guildWith(), user: user('u2', { bot: true }) })
  assert.equal(send.sent[0].embeds[0].description, 'nameu1 was unbanned')
  assert.equal(fieldsOf(send.sent[0]).Reason, 'appeal')
  assert.match(fieldsOf(send.sent[1]).ID, /User = u2\nPerpetrator = Unknown/)
  assert.match(fieldsOf(send.sent[1])['User Information'], /Is a bot/)
})

// joins

function inviteCacheWith (cached = []) {
  const saved = []
  return {
    saved,
    formatInvite: (i) => ({ code: i.code, channel: i.channelId, uses: `${i.uses}${i.maxUses ? `/${i.maxUses}` : ''}` }),
    getCachedInvites: async () => cached,
    cacheInvitesWhole: async (id, list) => { saved.push([id, list]) },
    recentlyDeleted: () => new Set()
  }
}

// The real invite cache over an in-memory Redis, with a log of reads, writes and fetches in order.
function realInviteCache (steps) {
  const data = new Map()
  const redis = {
    get: async k => { steps.push('read'); return data.get(k) ?? null },
    set: async (k, v) => { steps.push('write'); data.set(k, v) },
    del: async k => { data.delete(k) }
  }
  return createInviteCache({ redis, aes: { encrypt: s => `E:${s}`, decrypt: s => s.slice(2) } })
}
function guildFetching (steps, invites, extra) {
  const guild = guildWith(extra)
  guild.invites.fetch = async () => { steps.push('fetch'); return new Collection(invites.map(i => [i.code, i])) }
  return guild
}

test('a join shows the invite whose uses went up; the cache is read before the fetch, then refreshed', async () => {
  const steps = []
  const inviteCache = realInviteCache(steps)
  await inviteCache.cacheInvitesWhole('g1', [{ code: 'abc', uses: 3, maxUses: 0, channelId: 'c1' }, { code: 'def', uses: 1, maxUses: 0, channelId: 'c1' }])
  steps.length = 0
  const guild = guildFetching(steps, [{ code: 'abc', uses: 4, maxUses: 0, channelId: 'c1' }, { code: 'def', uses: 1, maxUses: 0, channelId: 'c1' }])
  const send = recorder()
  const handle = load('guildMemberAdd').createHandler({ inviteCache, send, logger: fakeLogger(), now: () => 86400000 * 10 })
  await handle(memberOf(guild, user('u1')))
  assert.deepEqual(steps, ['read', 'fetch', 'write'])
  const f = fieldsOf(send.sent[0])
  assert.equal(f['Invite Used'], 'abc with 4 uses')
  assert.equal(f['Account Age'], '**10** days')
  assert.equal(f['Member Count'], (1234).toLocaleString())
  assert.match(f.ID, /Member = u1\nGuild = g1/)
  assert.deepEqual((await inviteCache.getCachedInvites('g1')).map(i => i.uses), ['4', '1'])
})

test('a join through a one-use invite Discord just deleted shows that invite', async () => {
  const steps = []
  const inviteCache = realInviteCache(steps)
  await inviteCache.cacheInvitesWhole('g1', [{ code: 'once', uses: 0, maxUses: 1, channelId: 'c1' }, { code: 'stale', uses: 4, maxUses: 5, channelId: 'c1' }])
  // the delete arrives first; its cache removal waits (inviteDelete), the note is made at once
  load('inviteDelete').createHandler({ inviteCache, wait: () => new Promise(() => {}) })({ code: 'once', guild: { id: 'g1' } }) // never finishes waiting
  const send = recorder()
  const handle = load('guildMemberAdd').createHandler({ inviteCache, send, logger: fakeLogger() })
  await handle(memberOf(guildFetching(steps, [], { vanity: 'cool' }), user('u1')))
  assert.equal(fieldsOf(send.sent[0])['Invite Used'], 'once with 1/1 uses')
  // 'stale' also vanished at its last use but was never reported deleted: not credited (vanity shown)
  await inviteCache.cacheInvitesWhole('g1', [{ code: 'stale', uses: 4, maxUses: 5, channelId: 'c1' }])
  await handle(memberOf(guildFetching(steps, [], { vanity: 'cool' }), user('u2')))
  assert.equal(fieldsOf(send.sent[1])['Invite Used'], 'Server vanity')
})

test('a join when several invites went up shows no invite, not a guess', async () => {
  const steps = []
  const inviteCache = realInviteCache(steps)
  await inviteCache.cacheInvitesWhole('g1', [{ code: 'a', uses: 1, channelId: 'c1' }, { code: 'b', uses: 1, channelId: 'c1' }])
  const send = recorder()
  await load('guildMemberAdd').createHandler({ inviteCache, send, logger: fakeLogger() })(memberOf(guildFetching(steps, [{ code: 'a', uses: 2, channelId: 'c1' }, { code: 'b', uses: 2, channelId: 'c1' }], { vanity: 'cool' }), user('u1')))
  assert.equal(fieldsOf(send.sent[0])['Invite Used'], undefined)
})

test('a bot join is OAuth, without matching or refreshing the invites', async () => {
  const steps = []
  const inviteCache = realInviteCache(steps)
  const send = recorder()
  await load('guildMemberAdd').createHandler({ inviteCache, send, logger: fakeLogger() })(memberOf(guildFetching(steps, [{ code: 'a', uses: 2, channelId: 'c1' }]), user('b1', { bot: true })))
  assert.equal(fieldsOf(send.sent[0])['Invite Used'], 'OAuth flow')
  assert.deepEqual(steps, [])
  // also without Manage Server
  await load('guildMemberAdd').createHandler({ inviteCache, send, logger: fakeLogger() })(memberOf(guildFetching(steps, [], { perms: [] }), user('b2', { bot: true })))
  assert.equal(fieldsOf(send.sent[1])['Invite Used'], 'OAuth flow')
})

test('a join without Manage Server, or when the invites cannot be read, is still logged', async () => {
  const send = recorder()
  const logger = fakeLogger()
  const inviteCache = inviteCacheWith()
  const handle = load('guildMemberAdd').createHandler({ inviteCache, send, logger })
  await handle(memberOf(guildWith({ perms: [], invites: new Error('should not fetch') }), user('u1')))
  await handle(memberOf(guildWith({ invites: Object.assign(new Error('Missing Permissions'), { code: 50013 }) }), user('u2')))
  assert.equal(send.sent.length, 2)
  for (const pkg of send.sent) assert.equal(fieldsOf(pkg)['Invite Used'], undefined)
  assert.equal(logger.calls.warn.length, 1)
  assert.match(logger.calls.warn[0][0], /invite used to join g1 failed: 50013/)
})

test('a join with no invite to match shows OAuth for bots and the vanity link otherwise', async () => {
  const send = recorder()
  const handle = load('guildMemberAdd').createHandler({ inviteCache: inviteCacheWith(), send, logger: fakeLogger() })
  await handle(memberOf(guildWith({ vanity: 'cool' }), user('b1', { bot: true })))
  await handle(memberOf(guildWith({ vanity: 'cool' }), user('u1')))
  await handle(memberOf(guildWith(), user('u2')))
  assert.deepEqual(send.sent.map(p => fieldsOf(p)['Invite Used']), ['OAuth flow', 'Server vanity', undefined])
})

// leaves and kicks

function removeHandler ({ settings = settingsWith({ logs: ALL }), find = entries() } = {}) {
  const send = recorder()
  const handle = load('guildMemberRemove').createHandler({ client: clientWith(settings), cacheGuild: async () => {}, send, findEntry: find, now: () => 7000, logger: fakeLogger() })
  return { handle, send, find }
}

test('a member who left is logged with roles, join date and creation date', async () => {
  const { handle, send, find } = removeHandler()
  const guild = guildWith({ roles: [role('r1', 'Low', { position: 1 }), role('r2', 'High', { position: 5 })] })
  await handle(memberOf(guild, user('u1'), { roles: [guild.roles.cache.get('r1'), guild.roles.cache.get('r2')] }))
  const pkg = send.sent[0]
  assert.equal(pkg.eventName, 'guildMemberRemove')
  assert.equal(pkg.embeds[0].description, 'nameu1 left the server')
  const f = fieldsOf(pkg)
  assert.equal(f.Roles, 'High, Low')
  assert.equal(f['Joined At'], '<t:5:F> (<t:5:R>)')
  assert.equal(f.Reason, undefined)
  assert.match(f.ID, /User = u1```$/)
  assert.deepEqual(find.calls[0], { type: AuditLogEvent.MemberKick, targetId: 'u1', maxAgeMs: 10000, since: 7000 })
})

test('a kick is logged as guildMemberKick with who kicked and why', async () => {
  const { handle, send } = removeHandler({ find: entries({ executor: user('mod'), executorId: 'mod', reason: 'rude' }) })
  await handle(memberOf(guildWith(), user('u1')))
  const pkg = send.sent[0]
  assert.equal(pkg.eventName, 'guildMemberKick')
  assert.equal(pkg.embeds[0].description, 'nameu1 was kicked')
  assert.equal(fieldsOf(pkg).Reason, 'rude')
  assert.equal(fieldsOf(pkg).Roles, 'None')
  assert.match(fieldsOf(pkg).ID, /Perpetrator = mod/)
  assert.equal(pkg.embeds[0].footer.text, 'namemod')
})

test('a partial member (not cached) is logged without roles or join date', async () => {
  const { handle, send } = removeHandler()
  await handle(memberOf(guildWith(), user('u1'), { joinedTimestamp: null }))
  const f = fieldsOf(send.sent[0])
  assert.equal(f.Roles, undefined)
  assert.equal(f['Joined At'], undefined)
  assert.ok(f['Created At'])
})

test('a removal is not looked up when the server logs neither leaves nor kicks', async () => {
  for (const settings of [settingsWith({ logs: {} }), settingsWith({ logs: ALL, disabled: ['guildMemberKick', 'guildMemberRemove'] }), null]) {
    const { handle, send, find } = removeHandler({ settings })
    await handle(memberOf(guildWith(), user('u1')))
    assert.equal(find.calls.length, 0)
    assert.equal(send.sent.length, 0)
  }
  // one of the two is enough
  const { handle, find } = removeHandler({ settings: settingsWith({ logs: { guildMemberKick: 'log1' } }) })
  await handle(memberOf(guildWith(), user('u1')))
  assert.equal(find.calls.length, 1)
})

test('the bot itself being removed is not logged here', async () => {
  const { handle, send, find } = removeHandler()
  await handle(memberOf(guildWith(), user('bot')))
  assert.equal(find.calls.length + send.sent.length, 0)
})

// member updates

function updateHandler ({ settings = settingsWith({ logs: ALL }), find = entries(), channels, now = 1000 } = {}) {
  const send = recorder()
  const handle = load('guildMemberUpdate').createHandler({ client: clientWith(settings, channels), cacheGuild: async () => {}, send, findEntry: find, now: () => now, logger: fakeLogger() })
  return { handle, send, find }
}

test('a nickname change is logged as guildMemberNickUpdate, without an audit fetch', async () => {
  const { handle, send, find } = updateHandler()
  const guild = guildWith()
  const u = user('u1')
  await handle(memberOf(guild, u, { nickname: 'old_one' }), memberOf(guild, u, { nickname: null }))
  assert.equal(send.sent.length, 1)
  assert.equal(send.sent[0].eventName, 'guildMemberNickUpdate')
  assert.equal(fieldsOf(send.sent[0])['Old Name'], 'old\\_one')
  assert.equal(fieldsOf(send.sent[0])['New Name'], 'nameu1')
  assert.equal(find.calls.length, 0)
})

test('nickname changes of bots are logged only when the server logs bots', async () => {
  const guild = guildWith()
  const b = user('b1', { bot: true })
  const quiet = updateHandler()
  await quiet.handle(memberOf(guild, b, { nickname: 'a' }), memberOf(guild, b, { nickname: 'b' }))
  assert.equal(quiet.send.sent.length, 0)
  const loud = updateHandler({ settings: settingsWith({ logs: ALL, logBots: true }) })
  await loud.handle(memberOf(guild, b, { nickname: 'a' }), memberOf(guild, b, { nickname: 'b' }))
  assert.equal(loud.send.sent.length, 1)
})

test('passing screening is logged as guildMemberVerify where screening is on', async () => {
  const u = user('u1')
  const on = guildWith({ features: [GuildFeature.MemberVerificationGateEnabled] })
  const { handle, send } = updateHandler()
  await handle(memberOf(on, u, { pending: true }), memberOf(on, u))
  const off = guildWith()
  await handle(memberOf(off, u, { pending: true }), memberOf(off, u))
  assert.deepEqual(send.sent.map(p => p.eventName), ['guildMemberVerify'])
})

test('starting and stopping a boost are logged; the same boost date is not', async () => {
  const guild = guildWith()
  const u = user('u1')
  const { handle, send } = updateHandler()
  await handle(memberOf(guild, u), memberOf(guild, u, { premiumSinceTimestamp: 500 }))
  await handle(memberOf(guild, u, { premiumSinceTimestamp: 500 }), memberOf(guild, u))
  await handle(memberOf(guild, u, { premiumSinceTimestamp: 500 }), memberOf(guild, u, { premiumSinceTimestamp: 500 }))
  assert.deepEqual(send.sent.map(p => [p.eventName, p.embeds[0].description]), [
    ['guildMemberBoostUpdate', '<@u1> has boosted the server.'],
    ['guildMemberBoostUpdate', '<@u1> has stopped boosting the server.']
  ])
})

test('each of the split logs follows its own setting, not guildMemberUpdate', async () => {
  const guild = guildWith({ features: [GuildFeature.MemberVerificationGateEnabled] })
  const u = user('u1')
  const { handle, send, find } = updateHandler({ settings: settingsWith({ logs: { guildMemberBoostUpdate: 'log1' } }) })
  await handle(memberOf(guild, u, { nickname: 'a', pending: true }), memberOf(guild, u, { nickname: 'b', premiumSinceTimestamp: 1 }))
  assert.deepEqual(send.sent.map(p => p.eventName), ['guildMemberBoostUpdate'])
  assert.equal(find.calls.length, 0)
})

test('a role change is logged with the audit entry: who, and the roles added and removed', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods', { color: 255 }), role('r2', 'Old*Name')] })
  const u = user('u1')
  const entry = { action: AuditLogEvent.MemberRoleUpdate, executor: user('mod'), changes: [{ key: '$add', new: [{ id: 'r1', name: 'Mods' }] }, { key: '$remove', new: [{ id: 'r2', name: 'x' }] }] }
  const { handle, send, find } = updateHandler({ find: entries(entry) })
  await handle(memberOf(guild, u, { roles: [guild.roles.cache.get('r2')] }), memberOf(guild, u, { roles: [guild.roles.cache.get('r1')] }))
  const pkg = send.sent[0]
  assert.equal(pkg.eventName, 'guildMemberUpdate')
  assert.equal(fieldsOf(pkg).Changes, '➕ **Mods**\n:x: **Old\\*Name**')
  assert.match(fieldsOf(pkg).ID, /Perpetrator = mod/)
  assert.equal(pkg.embeds[0].color, 255)
  assert.equal(pkg.embeds[0].footer.text, 'namemod')
  const opts = find.calls[0]
  assert.equal(opts.type, AuditLogEvent.MemberRoleUpdate, 'only roles changed: only that type')
  assert.equal(opts.limit, 25)
  assert.equal(opts.targetId, 'u1')
  assert.equal(opts.matches(entry), true)
  assert.equal(opts.matches({ action: AuditLogEvent.MemberUpdate, changes: [{ key: 'communication_disabled_until' }] }), false, 'the timeout did not change')
})

test('a role change without an audit entry is not logged, like upstream', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const u = user('u1')
  const { handle, send, find } = updateHandler({ find: entries(null) })
  await handle(memberOf(guild, u), memberOf(guild, u, { roles: [guild.roles.cache.get('r1')] }))
  assert.equal(find.calls.length, 1)
  assert.equal(send.sent.length, 0)
})

test('the external plus emoji is used when @everyone may use external emojis in the log channel', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const channel = { permissionsFor: who => ({ has: f => who !== guild.roles.everyone || f === PermissionFlagsBits.UseExternalEmojis }) }
  const entry = { action: AuditLogEvent.MemberRoleUpdate, executor: user('mod'), changes: [{ key: '$add', new: [{ id: 'r1', name: 'Mods' }] }] }
  const { handle, send } = updateHandler({ channels: new Map([['log1', channel]]), find: entries(entry) })
  const u = user('u1')
  await handle(memberOf(guild, u), memberOf(guild, u, { roles: [guild.roles.cache.get('r1')] }))
  assert.equal(fieldsOf(send.sent[0]).Changes, '<:greenplus:562826499929931776> **Mods**')
})

test('role changes made by a bot are logged only when the server logs bots', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const u = user('u1')
  const byBot = () => entries({ action: AuditLogEvent.MemberRoleUpdate, executor: user('rolebot', { bot: true }), changes: [{ key: '$add', new: [{ id: 'r1' }] }] })
  const quiet = updateHandler({ find: byBot() })
  await quiet.handle(memberOf(guild, u), memberOf(guild, u, { roles: [guild.roles.cache.get('r1')] }))
  assert.equal(quiet.send.sent.length, 0)
  const loud = updateHandler({ settings: settingsWith({ logs: ALL, logBots: true }), find: byBot() })
  await loud.handle(memberOf(guild, u), memberOf(guild, u, { roles: [guild.roles.cache.get('r1')] }))
  assert.equal(loud.send.sent.length, 1)
})

test('a timeout is logged with who, why and when it ends; a removal shows when it was until', async () => {
  const guild = guildWith()
  const u = user('u1')
  const until = new Date(90000000).toISOString()
  const set = { action: AuditLogEvent.MemberUpdate, executor: user('mod'), reason: 'calm *down*', changes: [{ key: 'communication_disabled_until', old: null, new: until }] }
  const removed = { action: AuditLogEvent.MemberUpdate, executor: user('mod'), reason: null, changes: [{ key: 'communication_disabled_until', old: until }] }
  const { handle, send, find } = updateHandler({ find: entries(set, removed, null) })
  await handle(memberOf(guild, u), memberOf(guild, u, { communicationDisabledUntilTimestamp: 90000000 }))
  let f = fieldsOf(send.sent[0])
  assert.equal(send.sent[0].embeds[0].description, 'nameu1 (<@u1>) was timed out')
  assert.equal(f['Timeout Creator'], 'namemod')
  assert.equal(f.Reason, 'calm \\*down\\*')
  assert.equal(f.Expiration, '<t:90000> (<t:90000:R>)')
  assert.equal(find.calls[0].type, AuditLogEvent.MemberUpdate)
  assert.equal(find.calls[0].matches(set), true)
  assert.equal(find.calls[0].matches({ action: AuditLogEvent.MemberUpdate, changes: [{ key: 'nick' }] }), false, 'a nickname entry is not a timeout')

  // removed early
  await handle(memberOf(guild, u, { communicationDisabledUntilTimestamp: 90000000 }), memberOf(guild, u))
  f = fieldsOf(send.sent[1])
  assert.equal(send.sent[1].embeds[0].description, 'nameu1 (<@u1>) had their timeout removed')
  assert.equal(f.Expiration, 'Was until <t:90000> (<t:90000:R>)')
  assert.equal(f.Reason, undefined)
  assert.match(f.ID, /Perpetrator = mod/)

  // no audit entry: nothing, like upstream
  await handle(memberOf(guild, u), memberOf(guild, u, { communicationDisabledUntilTimestamp: 90000000 }))
  assert.equal(send.sent.length, 2)
})

test('a timeout that ran out is not a change', async () => {
  const guild = guildWith()
  const u = user('u1')
  const { handle, send, find } = updateHandler({ now: 5000 })
  await handle(memberOf(guild, u, { communicationDisabledUntilTimestamp: 4000 }), memberOf(guild, u, { communicationDisabledUntilTimestamp: null }))
  assert.equal(find.calls.length + send.sent.length, 0)
})

test('a timeout of an uncached member is taken from its audit entry', async () => {
  const guild = guildWith()
  const u = user('u1')
  const until = new Date(90000000).toISOString()
  const set = { action: AuditLogEvent.MemberUpdate, executor: user('mod'), reason: null, changes: [{ key: 'communication_disabled_until', new: until }] }
  const { handle, send, find } = updateHandler({ find: entries(set) })
  // the member's time is more than a second off the entry's: unknown before, so the entry is taken as it is
  await handle(memberOf(guild, u, { joinedTimestamp: null }), memberOf(guild, u, { communicationDisabledUntilTimestamp: 85000000 }))
  assert.equal(find.calls[0].matches(set), true)
  assert.equal(find.calls[0].matches({ action: AuditLogEvent.MemberUpdate, changes: [{ key: 'communication_disabled_until', new: new Date(1).toISOString() }] }), true, 'unknown before: any timeout entry')
  assert.equal(send.sent[0].embeds[0].description, 'nameu1 (<@u1>) was timed out')
  assert.equal(fieldsOf(send.sent[0]).Expiration, '<t:90000> (<t:90000:R>)')
})

test('an update with nothing logged changed does not fetch the audit log', async () => {
  const guild = guildWith()
  const u = user('u1')
  const same = updateHandler()
  await same.handle(memberOf(guild, u), memberOf(guild, u))
  assert.equal(same.find.calls.length, 0)
  const off = updateHandler({ settings: settingsWith({ logs: { guildMemberNickUpdate: 'log1' } }) })
  await off.handle(memberOf(guild, u, { joinedTimestamp: null }), memberOf(guild, u))
  assert.equal(off.find.calls.length + off.send.sent.length, 0)
})

test('an uncached old member: only the audit log says what changed', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const u = user('u1')
  const { handle, send, find } = updateHandler({ find: entries(null) })
  await handle(memberOf(guild, u, { joinedTimestamp: null, nickname: 'x' }), memberOf(guild, u, { nickname: 'y', roles: [guild.roles.cache.get('r1')] }))
  assert.equal(find.calls.length, 1)
  assert.equal(find.calls[0].type, undefined, 'either kind may have changed: every type')
  assert.equal(find.calls[0].limit, 50)
  assert.equal(send.sent.length, 0, 'no entry and nothing known: nothing to log')
})

test('an audit entry for another role change moments ago is not shown as this one', async () => {
  const guild = guildWith({ roles: [role('r1', 'Verified'), role('r2', 'Member')] })
  const u = user('u1')
  const newer = { action: AuditLogEvent.MemberRoleUpdate, executor: user('mod'), changes: [{ key: '$add', new: [{ id: 'r2', name: 'Member' }] }] }
  const { handle, send, find } = updateHandler({ find: entries(null) })
  // this update added r1; the newest entry (r2, a second later) does not match it
  await handle(memberOf(guild, u), memberOf(guild, u, { roles: [guild.roles.cache.get('r1')] }))
  assert.equal(find.calls[0].matches(newer), false)
  assert.equal(find.calls[0].matches({ ...newer, changes: [{ key: '$add', new: [{ id: 'r1' }] }] }), true)
  assert.equal(send.sent.length, 0)
})

test('a role entry must cover exactly the roles added and removed', async () => {
  const guild = guildWith({ roles: [role('r1', 'A'), role('r2', 'B'), role('r3', 'C')] })
  const u = user('u1')
  const r = id => guild.roles.cache.get(id)
  const roleEntry = changes => ({ action: AuditLogEvent.MemberRoleUpdate, changes })
  // added r1 and removed r2
  const swap = updateHandler({ find: entries(null) })
  await swap.handle(memberOf(guild, u, { roles: [r('r2')] }), memberOf(guild, u, { roles: [r('r1')] }))
  const matchesSwap = swap.find.calls[0].matches
  assert.equal(matchesSwap(roleEntry([{ key: '$add', new: [{ id: 'r1' }] }])), false, 'the removal is missing')
  assert.equal(matchesSwap(roleEntry([{ key: '$add', new: [{ id: 'r1' }] }, { key: '$remove', new: [{ id: 'r2' }] }])), true)
  // added r1 and r3
  const two = updateHandler({ find: entries(null) })
  await two.handle(memberOf(guild, u), memberOf(guild, u, { roles: [r('r1'), r('r3')] }))
  assert.equal(two.find.calls[0].matches(roleEntry([{ key: '$add', new: [{ id: 'r1' }] }])), false, 'only part of the change')
  assert.equal(two.find.calls[0].matches(roleEntry([{ key: '$add', new: [{ id: 'r3' }, { id: 'r1' }] }])), true)
  assert.equal(two.find.calls[0].matches(roleEntry([{ key: '$add', new: [{ id: 'r3' }, { id: 'r1' }, { id: 'r2' }] }])), false, 'more than the change')
})

test('a timeout entry must match the timeout the member has now', async () => {
  const guild = guildWith()
  const u = user('u1')
  const { handle, find } = updateHandler({ find: entries(null) })
  await handle(memberOf(guild, u, { communicationDisabledUntilTimestamp: 90000000 }), memberOf(guild, u))
  const set = { action: AuditLogEvent.MemberUpdate, changes: [{ key: 'communication_disabled_until', new: new Date(90000000).toISOString() }] }
  const removed = { action: AuditLogEvent.MemberUpdate, changes: [{ key: 'communication_disabled_until', old: new Date(90000000).toISOString() }] }
  assert.equal(find.calls[0].matches(set), false, 'the member is no longer timed out')
  assert.equal(find.calls[0].matches(removed), true)

  // set: the logged time may differ from the member's by up to a second
  const setting = updateHandler({ find: entries(null) })
  await setting.handle(memberOf(guild, u), memberOf(guild, u, { communicationDisabledUntilTimestamp: 90000000 }))
  const at = ms => ({ action: AuditLogEvent.MemberUpdate, changes: [{ key: 'communication_disabled_until', new: new Date(ms).toISOString() }] })
  assert.equal(setting.find.calls[0].matches(at(90000000 - 1000)), true)
  assert.equal(setting.find.calls[0].matches(at(90001000)), true)
  assert.equal(setting.find.calls[0].matches(at(90000000 - 1001)), false, 'another timeout')
  assert.equal(setting.find.calls[0].matches(removed), false, 'a removal is not this timeout')
})

test('roles and timeouts are not looked up when the log channel does not let the bot post', async () => {
  const guild = guildWith({ roles: [role('r1', 'Mods')] })
  const noWebhooks = { permissionsFor: () => ({ has: f => f !== PermissionFlagsBits.ManageWebhooks }) }
  const u = user('u1')
  const { handle, find } = updateHandler({ channels: new Map([['log1', noWebhooks]]) })
  await handle(memberOf(guild, u), memberOf(guild, u, { roles: [guild.roles.cache.get('r1')] }))
  assert.equal(find.calls.length, 0)
  const send = recorder()
  const removeFind = entries()
  await load('guildMemberRemove').createHandler({ client: clientWith(settingsWith({ logs: ALL }), new Map([['log1', noWebhooks]])), cacheGuild: async () => {}, send, findEntry: removeFind, logger: fakeLogger() })(memberOf(guild, u))
  assert.equal(removeFind.calls.length + send.sent.length, 0)
})

test('with a booster role, boosting follows the role (the boost date alone sends no update)', async () => {
  const guild = guildWith({ roles: [role('rb', 'Booster')] })
  guild.roles.premiumSubscriberRole = guild.roles.cache.get('rb')
  const u = user('u1')
  const { handle, send } = updateHandler()
  // the date was already set (an update discord.js did not emit); the role arrives now
  await handle(memberOf(guild, u, { premiumSinceTimestamp: 500 }), memberOf(guild, u, { premiumSinceTimestamp: 500, roles: [guild.roles.cache.get('rb')] }))
  await handle(memberOf(guild, u, { roles: [guild.roles.cache.get('rb')] }), memberOf(guild, u))
  assert.deepEqual(send.sent.filter(p => p.eventName === 'guildMemberBoostUpdate').map(p => p.embeds[0].description), ['<@u1> has boosted the server.', '<@u1> has stopped boosting the server.'])
})

// invites, joining and leaving servers

test('invite events keep the cache, in every server', async () => {
  const calls = []
  const inviteCache = { insertInvite: async (...a) => calls.push(['insert', ...a]), deleteInvite: async (...a) => calls.push(['delete', ...a]) }
  inviteCache.noteDeleted = (...a) => calls.push(['note', ...a])
  await load('inviteCreate').createHandler({ inviteCache })({ code: 'abc', guild: { id: 'g1' } })
  await load('inviteCreate').createHandler({ inviteCache })({ code: 'dm', guild: null })
  await load('inviteDelete').createHandler({ inviteCache, wait: async ms => calls.push(['wait', ms]) })({ code: 'abc', guild: { id: 'g1' } })
  // noted at once, removed from the cache after the wait
  assert.deepEqual(calls.map(c => c.map(x => x?.code ?? x)), [['insert', 'g1', 'abc'], ['note', 'g1', 'abc'], ['wait', load('inviteDelete').DELAY_MS], ['delete', 'g1', 'abc']])
})

test('joining a server creates and caches its settings; leaving deletes them', async () => {
  const calls = []
  const stats = { incrementEvent: e => calls.push(['stat', e]) }
  const guild = { id: 'g1', ownerId: 'o1' }
  await load('guildCreate').createHandler({ createGuild: async g => calls.push(['create', g.id]), cacheGuild: async id => calls.push(['cache', id]), stats })(guild)
  const client = { guildSettingsCache: { g1: {}, g2: {} } }
  await load('guildDelete').createHandler({ client, deleteGuild: async id => calls.push(['delete', id]), inviteCache: { deleteInvites: async id => calls.push(['invites', id]) }, stats })(guild)
  assert.deepEqual(calls, [['create', 'g1'], ['cache', 'g1'], ['stat', 'guildCreate'], ['delete', 'g1'], ['invites', 'g1'], ['stat', 'guildDelete']])
  assert.deepEqual(Object.keys(client.guildSettingsCache), ['g2'])
})
