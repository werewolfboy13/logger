// The voice and emoji handlers on real discord.js objects, driven by raw gateway payloads through
// discord.js's own actions, with no login and no network. The client uses the bot's real options, so
// the voice-state and member caches behave as in production.
const test = require('node:test')
const assert = require('node:assert/strict')
const { Client, ClientUser, Events, PermissionFlagsBits, GuildAuditLogs, AuditLogEvent, SnowflakeUtil, ChannelType } = require('discord.js')
const { clientOptions } = require('../src/bot/client')
const { fakeLogger } = require('./helpers')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const load = name => require(`../src/bot/events/${name}.js`)

const rawUser = (id, extra = {}) => ({ id, username: `name${id}`, discriminator: '0', global_name: null, avatar: null, ...extra })
const rawMember = (id, extra = {}) => ({ user: rawUser(id), roles: [], joined_at: new Date(5000).toISOString(), nick: null, ...extra })
const rawChannel = (id, name, type) => ({ id, name, type, position: 0, permission_overwrites: [], guild_id: '100' })

function setup () {
  const client = new Client(clientOptions())
  client.user = new ClientUser(client, rawUser('300', { bot: true }))
  const guild = client.guilds._add({
    id: '100',
    name: 'G',
    owner_id: '700',
    features: [],
    member_count: 3,
    emojis: [],
    channels: [
      rawChannel('600', 'General', ChannelType.GuildVoice),
      rawChannel('601', 'Gaming', ChannelType.GuildVoice),
      rawChannel('602', 'Stage', ChannelType.GuildStageVoice)
    ],
    roles: [{ id: '100', name: '@everyone', permissions: String(PermissionFlagsBits.ViewAuditLog), position: 0, color: 0, hoist: false, managed: false, mentionable: false }],
    members: [{ ...rawMember('300'), user: rawUser('300', { bot: true }) }, rawMember('202')]
  })
  const settings = { isChannelIgnored: () => false }
  return { client, guild, settings }
}

// What GET /guilds/:id/audit-logs returns, for one entry made now.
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
function recorder () {
  const sent = []
  const send = async pkg => { sent.push(pkg) }
  send.sent = sent
  return send
}

test('a real voice session: each change is logged by exactly one of the four voice files, the rest by none', async () => {
  const { client, guild, settings } = setup()
  const send = recorder()
  let fetches = 0
  let auditChange = null
  guild.fetchAuditLogs = async ({ type }) => {
    fetches++
    assert.equal(type, AuditLogEvent.MemberUpdate)
    return auditPage(guild, { action_type: AuditLogEvent.MemberUpdate, target_id: '202', user_id: '400', changes: [auditChange] }, [rawUser('400')])
  }
  const fakeClient = { user: client.user, guildSettingsCache: { 100: settings } }
  const handlers = ['voiceChannelJoin', 'voiceChannelLeave', 'voiceChannelSwitch', 'voiceStateUpdate']
    .map(f => load(f).createHandler({ client: fakeClient, send, logger: fakeLogger() }))
  // As the registrar does: every voice file runs on every voiceStateUpdate.
  const running = []
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    for (const h of handlers) running.push(h(oldState, newState))
  })

  // The member's voice state, changed step by step as Discord would send it.
  let voice = { channel_id: null, mute: false, deaf: false, self_mute: false, self_deaf: false, self_video: false, suppress: false, request_to_speak_timestamp: null }
  async function step (changes, change = null) {
    voice = { ...voice, ...changes }
    auditChange = change
    const before = send.sent.length
    const fetchesBefore = fetches
    client.actions.VoiceStateUpdate.handle({ guild_id: '100', user_id: '202', session_id: 's', member: rawMember('202'), ...voice })
    await Promise.all(running.splice(0))
    return { logged: send.sent.slice(before).map(p => p.eventName), fetched: fetches - fetchesBefore, pkg: send.sent[before] }
  }

  // first seen: discord.js's old state is blank, with null flags
  assert.deepEqual(await step({ channel_id: '600' }), { logged: ['voiceChannelJoin'], fetched: 0, pkg: send.sent[0] })
  const mute = await step({ mute: true }, { key: 'mute', old_value: false, new_value: true })
  assert.deepEqual([mute.logged, mute.fetched], [['voiceStateUpdate'], 1])
  assert.equal(mute.pkg.embeds[0].fields[0].value, 'now mute')
  assert.match(mute.pkg.embeds[0].fields[2].value, /User = 202\nChannel = 600\nPerpetrator = 400/)
  assert.equal(mute.pkg.embeds[0].footer.text, 'name400')
  for (const quiet of [{ self_mute: true }, { self_deaf: true }, { self_stream: true }, { self_video: true }]) {
    assert.deepEqual((await step(quiet)), { logged: [], fetched: 0, pkg: undefined }, JSON.stringify(quiet))
  }
  const sw = await step({ channel_id: '602' })
  assert.deepEqual([sw.logged, sw.fetched], [['voiceChannelSwitch'], 0])
  assert.equal(sw.pkg.embeds[0].description, '**name202** moved from <#600> (General) to <#602> (Stage).')
  for (const quiet of [{ suppress: true }, { request_to_speak_timestamp: new Date().toISOString() }]) {
    assert.deepEqual((await step(quiet)).logged, [], JSON.stringify(quiet))
  }
  const unmute = await step({ mute: false }, { key: 'mute', old_value: true, new_value: false })
  assert.equal(unmute.pkg.embeds[0].fields[0].value, 'unmute')
  // a server mute the audit log does not show (as upstream: not logged)
  assert.deepEqual(await step({ deaf: true }, { key: 'nick', new_value: 'x' }), { logged: [], fetched: 1, pkg: undefined })
  const leave = await step({ channel_id: null })
  assert.deepEqual([leave.logged, leave.fetched], [['voiceChannelLeave'], 0])
  assert.equal(leave.pkg.embeds[0].description, '**name202** left stage channel: Stage.')
  // back in while still server deafened: a join, not a deafen
  assert.deepEqual((await step({ channel_id: '601' })).logged, ['voiceChannelJoin'])
  assert.equal(fetches, 3)
})

test('a real move and server mute in one voice update: logged as the move and the mute, as eris did', async () => {
  const { client, guild, settings } = setup()
  // the member is in General, then one API call moves them to Gaming and server mutes them
  client.actions.VoiceStateUpdate.handle({ guild_id: '100', user_id: '202', channel_id: '600', session_id: 's', mute: false, deaf: false, self_mute: false, self_deaf: false, self_video: false, suppress: false, member: rawMember('202') })
  guild.fetchAuditLogs = async ({ type }) => {
    assert.equal(type, AuditLogEvent.MemberUpdate)
    return auditPage(guild, { action_type: AuditLogEvent.MemberUpdate, target_id: '202', user_id: '400', changes: [{ key: 'mute', old_value: false, new_value: true }] }, [rawUser('400')])
  }
  const send = recorder()
  const fakeClient = { user: client.user, guildSettingsCache: { 100: settings } }
  const handlers = ['voiceChannelJoin', 'voiceChannelLeave', 'voiceChannelSwitch', 'voiceStateUpdate']
    .map(f => load(f).createHandler({ client: fakeClient, send, logger: fakeLogger() }))
  const running = []
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    for (const h of handlers) running.push(h(oldState, newState))
  })
  client.actions.VoiceStateUpdate.handle({ guild_id: '100', user_id: '202', channel_id: '601', session_id: 's', mute: true, deaf: false, self_mute: false, self_deaf: false, self_video: false, suppress: false, member: rawMember('202') })
  await Promise.all(running)
  assert.deepEqual(send.sent.map(p => p.eventName), ['voiceChannelSwitch', 'voiceStateUpdate'])
  assert.equal(send.sent[0].embeds[0].description, '**name202** moved from <#600> (General) to <#601> (Gaming).')
  assert.deepEqual(send.sent[1].embeds[0].fields.slice(0, 2), [{ name: 'Action', value: 'now mute' }, { name: 'Voice Channel', value: '<#601> (Gaming)' }])
  assert.equal(send.sent[1].embeds[0].footer.text, 'name400')
})

test('real emoji events: added, renamed, roles changed, removed', async () => {
  const { client, guild } = setup()
  let entry = null
  guild.fetchAuditLogs = async ({ type }) => auditPage(guild, { action_type: type, target_id: '800', user_id: '400', ...entry }, [rawUser('400')])
  const send = recorder()
  const deps = { send, wait: async () => {}, logger: fakeLogger() }
  const running = []
  for (const file of ['emojiCreate', 'emojiUpdate', 'emojiDelete']) {
    const mod = load(file)
    const h = mod.createHandler(deps)
    client.on(mod.on, (...args) => running.push(h(...args)))
  }
  async function emojis (list, auditEntry) {
    entry = auditEntry
    client.actions.GuildEmojisUpdate.handle({ guild_id: '100', emojis: list })
    await Promise.all(running.splice(0))
    return send.sent.splice(0)
  }
  const blob = { id: '800', name: 'blob', animated: false, managed: false, roles: [], require_colons: true, available: true }

  const [added] = await emojis([blob], {})
  assert.deepEqual(added.embeds[0].fields, [
    { name: 'Added emoji', value: 'Name = blob\nManaged = No\nAnimated = No\n<:blob:800>' },
    { name: 'ID', value: '```ini\nUser = 400\nEmoji = 800```' }
  ])
  assert.equal(added.embeds[0].author.name, 'name400')

  const [renamed] = await emojis([{ ...blob, name: 'blobby' }], { changes: [{ key: 'name', old_value: 'blob', new_value: 'blobby' }] })
  assert.equal(renamed.embeds[0].fields[0].value, 'Name = blobby\nManaged = No\nAnimated = No\nName was = blob')

  assert.deepEqual(await emojis([{ ...blob, name: 'blobby', roles: ['100'] }], { changes: [{ key: 'roles', new_value: ['100'] }] }), [])

  const [removed] = await emojis([], {})
  assert.equal(removed.embeds[0].fields[0].name, 'Removed emoji')
  assert.equal(removed.embeds[0].fields[0].value, 'Name = blobby\nManaged = No\nAnimated = No')
  assert.equal(removed.eventName, 'guildEmojisUpdate')
})

test('two renames of one emoji inside the audit wait: each is credited to the moderator who made it', async () => {
  const { client, guild } = setup()
  const blob = { id: '800', name: 'a', animated: false, managed: false, roles: [], require_colons: true, available: true }
  client.actions.GuildEmojisUpdate.handle({ guild_id: '100', emojis: [blob] })
  const t = Date.now()
  guild.fetchAuditLogs = async ({ type }) => new GuildAuditLogs(guild, {
    // newest first, as Discord lists them
    audit_log_entries: [
      { id: String(SnowflakeUtil.generate({ timestamp: t + 500 })), action_type: type, target_id: '800', user_id: '402', changes: [{ key: 'name', old_value: 'b', new_value: 'c' }] },
      { id: String(SnowflakeUtil.generate({ timestamp: t })), action_type: type, target_id: '800', user_id: '401', changes: [{ key: 'name', old_value: 'a', new_value: 'b' }] }
    ],
    users: [rawUser('401'), rawUser('402')],
    integrations: [],
    webhooks: [],
    guild_scheduled_events: [],
    application_commands: [],
    auto_moderation_rules: [],
    threads: []
  })
  const send = recorder()
  // The first rename's wait ends only after the second rename has patched the cached emoji.
  let release
  const gate = new Promise(resolve => { release = resolve })
  const mod = load('emojiUpdate')
  const h = mod.createHandler({ send, wait: () => gate, logger: fakeLogger() })
  const running = []
  client.on(mod.on, (...args) => running.push(h(...args)))
  client.actions.GuildEmojisUpdate.handle({ guild_id: '100', emojis: [{ ...blob, name: 'b' }] })
  client.actions.GuildEmojisUpdate.handle({ guild_id: '100', emojis: [{ ...blob, name: 'c' }] })
  release()
  await Promise.all(running)
  assert.deepEqual(send.sent.map(p => [p.embeds[0].fields[0].value, p.embeds[0].author.name]), [
    ['Name = b\nManaged = No\nAnimated = No\nName was = a', 'name401'],
    ['Name = c\nManaged = No\nAnimated = No\nName was = b', 'name402']
  ])
})
